from drivers.axis_cycle import AxisCycle
from drivers.four_axis import BoardError


def maintenance_axis(bus, axis, steps, speed, deadline, trigger, clock, cancelled=lambda: False):
    if type(steps) is not int or steps == 0:
        raise ValueError("axis commissioning limits")
    z_up = bus.board == "B1" and axis == 3 and steps < 0
    min_steps = -20000 if z_up else -1000
    max_ms = 10000 if z_up else 5000
    max_forward = 2000 if bus.board == "B1" and axis == 2 else 1000
    if not (type(axis) is int and axis in range(4) and min_steps <= steps <= max_forward and
            type(speed) is int and 1 <= speed <= 360 and type(deadline) is int and 1 <= deadline <= max_ms and trigger in (0, 1)):
        raise ValueError("axis commissioning limits")
    cycle = AxisCycle(bus, {axis: (steps, speed)}, {axis: trigger}, enable=True)
    started = clock.ticks_ms()
    stopping = None
    reason = None
    while True:
        now = clock.ticks_ms()
        try:
            if stopping is None and (cancelled() or clock.ticks_diff(now, started) >= deadline):
                reason = "CANCEL_OR_TIMEOUT"
                if not cycle.issued:
                    return {"requested": steps, "measured": None, "before": cycle.before, "after": None,
                            "complete": False, "reason": reason, "stop_confirmed": False, "move_written": False}
                stopping = now
                cycle.stop("STOP")
            if stopping is not None and clock.ticks_diff(now, stopping) >= 1000:
                raise BoardError("STOP_UNCONFIRMED")
            cycle.step(now)
            if cycle.phase == "ready":
                cycle.phase = "issue"
            if cycle.phase == "done":
                delta = cycle.after[axis] - cycle.before[axis] if cycle.before is not None else None
                return {"requested": steps, "measured": delta, "before": cycle.before, "after": cycle.after,
                        "complete": reason is None and delta == steps, "reason": reason,
                        "stop_confirmed": cycle.confirmed, "move_written": cycle.move_written}
            clock.sleep_ms(1)
        except (KeyboardInterrupt, ValueError, OSError) as err:
            if stopping is not None and (cycle.phase == "stop" or cycle.stop_sent or str(err) == "STOP_UNCONFIRMED"):
                raise BoardError("STOP_UNCONFIRMED")
            if not cycle.issued:
                raise
            stopping = clock.ticks_ms() if stopping is None else stopping
            cycle.stop("STOP")
            if bus.sent is None:
                cycle.phase = "stop"
            reason = str(err) or "CANCEL"
