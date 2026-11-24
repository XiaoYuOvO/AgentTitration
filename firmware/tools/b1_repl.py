import time


_b1_uart = None


def _b1_checksum(body):
    return ("%02X" % (sum(body) & 255)).encode()


def _b1_frame(command):
    text = command.rstrip("\r\n")
    if text.startswith("#"):
        text = text[1:]
    parts = text.split("*")
    body = parts[0].encode()
    if (len(parts) > 2 or not body or b"#" in body or
            any(ch < 33 or ch > 126 for ch in body)):
        raise ValueError("expected one ASCII command")
    body = b"#" + body + b"*"
    checksum = _b1_checksum(body)
    if len(parts) == 2 and parts[1] and parts[1].upper().encode() != checksum:
        raise ValueError("expected checksum " + checksum.decode())
    return body + checksum


def _b1_exchange(frame):
    global _b1_uart
    if _b1_uart is None:
        from machine import Pin, UART
        _b1_uart = UART(0, baudrate=115200, bits=8, parity=None, stop=1,
                        tx=Pin(0), rx=Pin(1), timeout=0, timeout_char=0,
                        txbuf=256, rxbuf=512)
    prior = _b1_uart.read(512)
    if prior and not frame.startswith(b"#STOP,"):
        raise OSError("pending UART bytes; command not sent", prior)
    written = _b1_uart.write(frame)
    print("TX", frame)
    if written != len(frame):
        raise OSError("short write; outcome unknown", written)
    reply = bytearray()
    start = time.ticks_ms()
    while time.ticks_diff(time.ticks_ms(), start) < 800:
        part = _b1_uart.read(128)
        if part:
            reply.extend(part)
            if len(reply) > 512:
                raise OSError("reply too long", bytes(reply))
            end = reply.find(b"\r\n")
            if end >= 0:
                if end + 2 != len(reply):
                    raise OSError("extra UART bytes", bytes(reply))
                return bytes(reply)
        else:
            time.sleep_ms(1)
    raise OSError("reply timed out; outcome unknown", bytes(reply))


def send(command):
    return _b1_exchange(_b1_frame(command))


def _b1_all(op, expected):
    frame = _b1_frame(op + ",1,0,1111")
    ack = _b1_exchange(frame)
    print("RX", ack)
    if ack != frame[:-2] + b"OK\r\n":
        raise OSError("board did not confirm " + op, ack)
    status = send("ALLRunStatus,1,0")
    print("RX", status)
    body = b"#ALLRunStatus,1,0*" + expected.encode() + b"*"
    if status != body + _b1_checksum(body) + b"\r\n":
        raise OSError("board state not confirmed", status)
    return expected


def stop_all():
    return _b1_all("STOP", "0000")


def enable_all():
    return _b1_all("ENABLE", "1111")
