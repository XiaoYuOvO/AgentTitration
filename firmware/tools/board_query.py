import binascii


PINS = {"B1": (0, 0, 1), "B2": (1, 4, 5)}
QUERIES = {"status": "ALLRunStatus", "counter": "ALLPulse", "fault": "Error_Value",
           "limits": "SwitchStatus", "axis-counter": "Pulse"}
BAUD_RATES = (4800, 9600, 19200, 38400, 57600, 115200)
UART_CONTROL = (0x40034030, 0x40038030)
UART_LOOPBACK_ENABLE = 1 << 7


def query_frame(query, address=1, axis=None, controller="B1"):
    if not 0 <= address <= 65534:
        raise ValueError("ASCII address must be in 0..65534")
    if query == "axis-counter":
        count = {"B1": 4, "B2": 5}[controller]
        if axis not in range(count):
            raise ValueError("axis-counter requires --axis 0..%d for %s" % (count - 1, controller))
    elif axis is not None:
        raise ValueError("--axis is only for axis-counter")
    body = ("#%s,%d,%d*" % (QUERIES[query], address, axis or 0)).encode()
    return body + ("%02X" % (sum(body) & 255)).encode()


def capture(uart, frame, clock):
    prior = uart.read(512) or b""
    start = clock.ticks_us()
    written = uart.write(frame)
    chunks = []
    total = 0
    limited = False
    while clock.ticks_diff(clock.ticks_us(), start) < 2000000:
        data = uart.read(min(64, 512 - total))
        if not data:
            clock.sleep_ms(1)
            continue
        chunks.append({"elapsed_us": clock.ticks_diff(clock.ticks_us(), start),
                       "rx_hex": binascii.hexlify(data).decode()})
        total += len(data)
        if total == 512 or len(chunks) == 32:
            limited = True
            break
    return {"tx_hex": binascii.hexlify(frame).decode(), "bytes_written": written,
            "short_write": written != len(frame), "prior_hex": binascii.hexlify(prior).decode(),
            "prior_limit_reached": len(prior) == 512, "chunks": chunks, "received_bytes": total,
            "rx_silent": total == 0, "capture_limited": limited, "elapsed_us": clock.ticks_diff(clock.ticks_us(), start)}


def capture_loopback(uart, frame, clock, registers, address):
    previous = registers[address]
    try:
        registers[address] = previous | UART_LOOPBACK_ENABLE
        return capture(uart, frame, clock)
    finally:
        registers[address] = previous


def sample(controller, query, loopback=False, address=1, baud_rate=115200, axis=None):
    import gc
    import time
    from machine import Pin, UART, mem32

    index, tx, rx = PINS[controller]
    frame = query_frame(query, address, axis, controller)
    uart = UART(index, baudrate=baud_rate, bits=8, parity=None, stop=1, tx=Pin(tx), rx=Pin(rx),
                timeout=0, timeout_char=1, txbuf=256, rxbuf=512)
    try:
        gc.collect()
        available = gc.mem_free()
        control = UART_CONTROL[index]
        if loopback:
            record = capture_loopback(uart, frame, time, mem32, control)
        else:
            if mem32[control] & UART_LOOPBACK_ENABLE:
                raise ValueError("unexpected UART loopback")
            record = capture(uart, frame, time)
        record.update({"controller": controller, "query": query, "uart": index, "tx_gpio": tx, "rx_gpio": rx,
                       "address": address, "axis": axis, "baud_rate": baud_rate,
                       "heap_free_before": available, "heap_free_after": gc.mem_free()})
        return record
    finally:
        uart.deinit()


def verify_loopback(controller, query, record):
    frame = query_frame(query)
    received = "".join(chunk["rx_hex"] for chunk in record["chunks"])
    if (record["controller"] != controller or record["uart"] != PINS[controller][0]
            or record["query"] != query or record["tx_hex"] != frame.hex()
            or record["prior_hex"] or record["bytes_written"] != len(frame)
            or record["capture_limited"] or record["received_bytes"] != len(frame)
            or received != frame.hex()):
        raise ValueError("UART 回环核对失败 %s %s: %r" % (controller, query, record))
