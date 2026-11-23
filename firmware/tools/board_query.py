import binascii


PINS = {"B1": (0, 0, 1), "B2": (1, 4, 5)}
QUERIES = {"status": b"#ALLRunStatus,1,0*98", "counter": b"#ALLPulse,1,0*E8"}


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


def sample(controller, query):
    import gc
    import time
    from machine import Pin, UART

    index, tx, rx = PINS[controller]
    frame = QUERIES[query]
    uart = UART(index, baudrate=115200, bits=8, parity=None, stop=1, tx=Pin(tx), rx=Pin(rx),
                timeout=0, timeout_char=1, txbuf=256, rxbuf=512)
    try:
        gc.collect()
        available = gc.mem_free()
        record = capture(uart, frame, time)
        record.update({"controller": controller, "query": query, "uart": index, "tx_gpio": tx, "rx_gpio": rx,
                       "baud_rate": 115200, "heap_free_before": available, "heap_free_after": gc.mem_free()})
        return record
    finally:
        uart.deinit()
