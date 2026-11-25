class BoardFault(ValueError):
    pass


def checksum(body):
    return ("%02X" % (sum(body) & 255)).encode()


def command(operation, address, axis, *values):
    parts = [operation, str(address), str(axis)]
    parts.extend(str(value) for value in values)
    body = ("#" + ",".join(parts) + "*").encode()
    return body + checksum(body)


def valid_packet(packet):
    return (
        len(packet) >= 6
        and packet.startswith(b"#")
        and packet[-3:-2] == b"*"
        and packet[-2:] == checksum(packet[:-2])
        and all(32 <= b < 127 for b in packet)
    )


def rtu_frame(body):
    crc = 65535
    for octet in body:
        crc ^= octet
        for _ in range(8):
            crc = (crc >> 1) ^ (0xA001 if crc & 1 else 0)
    return body + bytes((crc & 255, crc >> 8))


class Exchange:
    def __init__(self, uart, elapsed):
        self.uart, self.elapsed = uart, elapsed
        self.request = None
        self.pending = bytearray()
        self.expired = False
        self.superseded = None

    def abandon(self):
        self.superseded = self.request[:-2] if self.request else None
        self.request = None
        self.pending = bytearray()
        self.expired = False

    def begin(self, request, now, timeout, reply_bytes=0):
        if self.request is not None:
            raise BoardFault("BOARD_BUSY")
        self.pending = bytearray()
        stale = self.uart.read(512)
        if stale:
            expected = (
                self.superseded is not None
                and stale.startswith(self.superseded)
                and stale.endswith(b"\r\n")
            )
            if not expected and not request.startswith(b"#STOP,"):
                raise BoardFault("STALE_REPLY")
            if expected:
                self.superseded = None
        self.reply_bytes = reply_bytes
        self.request, self.start, self.timeout = request, now, timeout
        self.expired = False
        if self.uart.write(request) != len(request):
            self.expired = True
            raise BoardFault("SHORT_WRITE")

    def complete(self):
        if self.reply_bytes:
            return self.reply_bytes if len(self.pending) >= self.reply_bytes else 0
        end = self.pending.find(b"\r\n")
        if end >= 0 and self.superseded:
            old = self.pending[:end].startswith(self.superseded)
            if old and not self.pending[:end].startswith(self.request[:-2]):
                self.pending = self.pending[end + 2 :]
                end = self.pending.find(b"\r\n")
            self.superseded = None
        return end + 2 if end >= 0 else 0

    def poll(self, now):
        if self.request is None:
            return None
        block = self.uart.read(128)
        if block:
            self.pending.extend(block)
        if len(self.pending) > 512:
            self.expired = True
            self.pending = bytearray()
            raise BoardFault("FRAME_LIMIT")
        length = self.complete()
        late = self.elapsed(now, self.start) >= self.timeout
        if length:
            data = bytes(self.pending)
            prefix = b"" if self.reply_bytes else self.request[:-2]
            self.request = None
            if late or self.expired:
                raise BoardFault("BOARD_TIMEOUT")
            if length != len(data) or not data.startswith(prefix):
                raise BoardFault("BOARD_PROTOCOL")
            return data
        if late and not self.expired:
            self.expired = True
            raise BoardFault("BOARD_TIMEOUT")
        return None


def counters(packet, response, width, compact=False):
    if response == packet[:-2] + b"NG\r\n":
        raise BoardFault("BOARD_REJECTED")
    body = response[:-2]
    if not valid_packet(body) or not body.startswith(packet[:-2]):
        raise BoardFault("BOARD_PROTOCOL")
    payload = body[len(packet) - 2 : -3]
    tokens = [payload[i : i + 1] for i in range(len(payload))] if compact else payload.split(b",")
    if len(tokens) != width:
        raise BoardFault("BOARD_PROTOCOL")
    values = []
    for token in tokens:
        digits = token[1:] if token[:1] in (b"+", b"-") else token
        if not digits or not all(48 <= b <= 57 for b in digits) or len(digits) > 10:
            raise BoardFault("BOARD_PROTOCOL")
        value = int(token)
        if not -2147483648 <= value <= 2147483647:
            raise BoardFault("BOARD_PROTOCOL")
        values.append(value)
    return tuple(values)
