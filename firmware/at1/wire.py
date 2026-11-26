class ProtocolError(ValueError):
    pass


def crc16(data):
    crc = 65535
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ (0x1021 if crc & 32768 else 0)) & 65535
    return crc


def encode(kind, number, op, payload):
    body = ("AT1|%s|%d|%s|%s" % (kind, number, op, payload)).encode()
    return body + ("*%04X\n" % crc16(body)).encode()


def decode(line):
    if line is None:
        raise ProtocolError("FRAME_TOO_LONG")
    if len(line) < 6 or line[-5:-4] != b"*":
        raise ProtocolError("BAD_FRAME")
    body = line[:-5]
    if line[-4:] != ("%04X" % crc16(body)).encode():
        raise ProtocolError("BAD_CRC")
    if not all(32 <= b <= 126 for b in body):
        raise ProtocolError("BAD_FRAME")
    parts = body.decode().split("|")
    if len(parts) != 5 or parts[:2] != ["AT1", "Q"] or not parts[2].isdigit():
        raise ProtocolError("BAD_FRAME")
    number = int(parts[2])
    if number > 2147483647 or not parts[3] or not parts[4]:
        raise ProtocolError("BAD_FRAME")
    return number, parts[3], parts[4]


def fields(*values):
    return ",".join("?" if v is None else str(v) for v in values)


class Refused(ValueError):
    pass


def require(ok, reason="BAD_ARGUMENT"):
    if not ok:
        raise Refused(reason)


class Command:
    def __init__(self, pattern, execute):
        self.pattern, self.execute = pattern, execute

    def parse(self, data):
        if self.pattern is None:
            return (data,)
        values = data.split(",")
        pattern = self.pattern
        if pattern.endswith("?"):
            pattern = pattern[:-1] if len(values) == len(pattern) - 1 else pattern[:-2]
        require(len(values) == len(pattern))
        parsed = []
        for kind, value in zip(pattern, values):
            if kind == "t":
                parsed.append(value)
            else:
                digits = value[1:] if value.startswith("-") and kind == "s" else value
                require(digits.isdigit() and len(digits) <= 10)
                n = int(value)
                require(-2147483648 <= n <= 2147483647)
                parsed.append(n)
        return tuple(parsed)


class Registry:
    def __init__(self, groups):
        self.commands = {}
        for group in groups:
            for op, pattern, action in group:
                if op in self.commands:
                    raise ValueError("duplicate AT1 operation: " + op)
                self.commands[op] = Command(pattern, action)
