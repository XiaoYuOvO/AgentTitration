"""One-off MicroPython syringe speed measurement using an existing ctr.

    import pump_speed_calibration as cal
    results = cal.run(ctr)
    cal.print_samples(results)

Check the physical stroke and fluid path before run(). Importing does not move.
"""

import time

last_results = []
last_samples = []


def _request(ctr, body):
    frame = (body + ctr.check_sum(body)).encode("ascii")
    if ctr.uart_2.write(frame) != len(frame):
        raise ValueError("Incomplete UART write")
    reply = ctr.read_command(ctr.uart_2)
    if not reply:
        raise ValueError("No response to " + body)
    return reply.strip()


def _payload(ctr, body):
    reply = _request(ctr, body)
    parts = reply.split(b"*")
    if len(parts) < 3:
        raise ValueError("Unexpected reply: %r" % reply)
    return parts[1]


def _position(ctr):
    fields = _payload(ctr, "#ALLPulse,1,0*").split(b",")
    if len(fields) != 5:
        raise ValueError("Expected five motor positions: %r" % fields)
    return int(float(fields[0]))


def _status(ctr):
    bits = _payload(ctr, "#ALLRunStatus,1,0*")
    if len(bits) != 5 or any(bit not in (48, 49) for bit in bits):
        raise ValueError("Unexpected motor status: %r" % bits)
    return bits


def _line_fit(points):
    n = len(points)
    if n < 3:
        raise ValueError("Too few samples; increase stroke or use a lower speed")
    mean_x = sum(x for x, y in points) / n
    mean_y = sum(y for x, y in points) / n
    xx = sum((x - mean_x) ** 2 for x, y in points)
    if xx == 0:
        raise ValueError("No span in regression input")
    slope = sum((x - mean_x) * (y - mean_y) for x, y in points) / xx
    intercept = mean_y - slope * mean_x
    total = sum((y - mean_y) ** 2 for x, y in points)
    residual = sum((y - slope * x - intercept) ** 2 for x, y in points)
    r2 = 1 - residual / total if total else 0.0
    return slope, intercept, r2


def _measure(ctr, speed, delta, lower, upper, timeout_s):
    global last_samples
    last_samples = []
    if _status(ctr) != b"11111":
        raise ValueError("Motor board 2 must be idle before measurement")
    start = _position(ctr)
    target = start + delta
    if not lower <= start <= upper or not lower <= target <= upper:
        raise ValueError("Stroke %d -> %d outside [%d, %d]" % (start, target, lower, upper))
    print("RUN speed=%d start=%d target=%d" % (speed, start, target))
    origin = time.ticks_us()
    reply = _request(ctr, "#RUN,1,0,%d,%d*" % (delta, speed))
    if not reply.endswith(b"*OK"):
        raise ValueError("RUN not accepted: %r" % reply)
    while True:
        before = time.ticks_us()
        position = _position(ctr)
        after = time.ticks_us()
        t0 = time.ticks_diff(before, origin)
        t1 = time.ticks_diff(after, origin)
        last_samples.append((t0 + (t1 - t0) // 2, position, t1 - t0))
        if not lower <= position <= upper:
            raise ValueError("Position outside configured limits")
        if time.ticks_diff(time.ticks_us(), origin) > timeout_s * 1000000:
            raise ValueError("Motion timeout")
        if _status(ctr)[0] == 49:
            break
        time.sleep_ms(50)
    end = _position(ctr)
    if abs(end - target) > 50:
        raise ValueError("Stopped at %d; expected %d" % (end, target))
    points = [(t / 1e6, p - start) for t, p, width in last_samples
              if 0.2 <= (p - start) / delta <= 0.8]
    slope, intercept, r2 = _line_fit(points)
    result = {"speed": speed, "direction": 1 if delta > 0 else -1,
              "start": start, "end": end, "pulse_s": abs(slope),
              "k": abs(slope) / speed, "r2": r2, "fit_n": len(points),
              "max_query_ms": max(width for t, p, width in last_samples) / 1000,
              "samples": last_samples}
    print("RESULT speed=%d direction=%+d pulse_s=%.6f k=%.6f R2=%.6f n=%d max_query_ms=%.3f" %
          (speed, result["direction"], result["pulse_s"], result["k"], r2,
           result["fit_n"], result["max_query_ms"]))
    return result


def run(ctr, speeds=(100, 200, 400), stroke=20000,
        lower=-190000, upper=190000, timeout_s=60):
    """Run paired strokes; limits are pulse coordinates, not verified mechanics."""
    global last_results, last_samples
    last_results = []
    last_samples = []
    speeds = tuple(speeds)
    if not speeds or any(type(s) is not int or s <= 0 for s in speeds):
        raise ValueError("Speeds must be positive integers")
    if type(stroke) is not int or stroke <= 0 or lower >= upper or not 0 < timeout_s <= 120:
        raise ValueError("Invalid stroke, limits or timeout (maximum 120 seconds)")
    try:
        for speed in speeds:
            position = _position(ctr)
            delta = stroke if position + stroke <= upper else -stroke
            for step in (delta, -delta):
                last_results.append(_measure(ctr, speed, step, lower, upper, timeout_s))
    except BaseException:
        # 不等待读缓冲清空或应答，先把停止帧发出去。
        try:
            body = "#STOP,1,0,11111*"
            frame = (body + ctr.check_sum(body)).encode("ascii")
            written = ctr.uart_2.write(frame)
            print("STOP attempted: written=%s expected=%d; check the motor" % (written, len(frame)))
        except BaseException as stop_error:
            print("STOP failed:", repr(stop_error))
        raise
    points = [(r["speed"], r["pulse_s"]) for r in last_results]
    k = sum(s * v for s, v in points) / sum(s * s for s, v in points)
    print("MODEL pulse_s = %.9f * speed" % k)
    if len(set(s for s, v in points)) >= 2:
        a, b, r2 = _line_fit(points)
        print("MODEL_WITH_INTERCEPT pulse_s = %.9f * speed + %.9f; R2=%.6f" % (a, b, r2))
    return last_results


def print_samples(results):
    """Print stored samples as CSV after motion finishes."""
    print("leg,speed,direction,time_us,pulse,query_us")
    for index, result in enumerate(results):
        for stamp, position, query_us in result["samples"]:
            print("%d,%d,%d,%d,%d,%d" %
                  (index, result["speed"], result["direction"], stamp, position, query_us))
