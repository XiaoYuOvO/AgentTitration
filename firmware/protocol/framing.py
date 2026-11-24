MAX_ID = 2147483647
_HEX = b"0123456789ABCDEF"


def crc16(data):
    value = 0xffff
    for byte in data:
        value ^= byte << 8
        for _ in range(8):
            value = ((value << 1) ^ (0x1021 if value & 0x8000 else 0)) & 0xffff
    return value


class FrameError(ValueError):
    def __init__(self, reason, received=None):
        super().__init__(reason)
        self.reason = reason
        self.received = received


def _envelope(kind, number, code, data):
    if kind not in ("Q", "A", "R", "E") or not 0 <= number <= MAX_ID:
        raise FrameError("BAD_FRAME", number)
    if (kind == "Q" and (code == "SYNC") != (number == 0)) or (kind == "A" and not number):
        raise FrameError("BAD_FRAME", number)
    if not code or not all(c in "._-" or "a" <= c <= "z" or "A" <= c <= "Z" or "0" <= c <= "9" for c in code):
        raise FrameError("BAD_FRAME", number)
    if not data or any(not 33 <= ord(c) <= 126 or c in "|*" for c in data):
        raise FrameError("BAD_FRAME", number)
    return kind, number, code, data


def encode_frame(frame, limit):
    body = ("AT1|%s|%d|%s|%s" % _envelope(*frame)).encode()
    if len(body) + 6 > limit:
        raise FrameError("FRAME_TOO_LONG")
    return body + ("*%04X\n" % crc16(body)).encode()


def _decode(line):
    if line.endswith(b"\r"):
        line = line[:-1]
    if len(line) < 6 or line[-5] != 42 or 42 in line[:-5] or any(not 33 <= b <= 126 for b in line):
        raise FrameError("BAD_FRAME")
    checksum = line[-4:]
    if any(b not in _HEX for b in checksum):
        raise FrameError("BAD_FRAME")
    body = line[:-5]
    if crc16(body) != int(checksum, 16):
        raise FrameError("BAD_CRC")
    parts = body.decode().split("|")
    if len(parts) != 5 or parts[0] != "AT1" or not parts[2].isdigit():
        raise FrameError("BAD_FRAME")
    digits = parts[2].lstrip("0") or "0"
    if len(digits) > 10 or int(digits) > MAX_ID:
        raise FrameError("BAD_FRAME")
    return _envelope(parts[1], int(digits), parts[3], parts[4])


class FrameDecoder:
    def __init__(self, limit):
        if limit < 1:
            raise ValueError("invalid frame limit")
        self.buffer = bytearray(limit - 1)
        self.reset()

    def reset(self):
        self.used = 0
        self.discarding = False

    def push(self, chunk):
        for byte in chunk:
            if self.discarding:
                if byte == 10:
                    self.discarding = False
            elif byte == 10:
                line = bytes(self.buffer[:self.used])
                self.used = 0
                try:
                    result = _decode(line)
                except FrameError as error:
                    result = error
                yield result
            elif self.used == len(self.buffer):
                self.used = 0
                self.discarding = True
                yield FrameError("FRAME_TOO_LONG")
            else:
                self.buffer[self.used] = byte
                self.used += 1
