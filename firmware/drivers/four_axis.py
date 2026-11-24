QUERIES = ("ALLRunStatus", "ALLPulse", "Pulse", "Error_Value", "SwitchStatus")
PINS = {"B1": (0, 0, 1), "B2": (1, 4, 5)}
BAUD_RATES = (4800, 9600, 19200, 38400, 57600, 115200)


class BoardError(ValueError):
    pass


def checksum(body):
    return ("%02X" % (sum(body) & 255)).encode()


def command_frame(op, address, axis, *args):
    if type(address) is not int or not 0 <= address <= 65534 or type(axis) is not int or not 0 <= axis < 4:
        raise ValueError("board address or axis")
    if op not in QUERIES and op not in ("ENABLE", "RUN", "STOP", "PAUSE", "ALLRUN", "ORGRST", "ALLORGRST"):
        raise ValueError("board operation")
    body = ("#%s,%d,%d%s*" % (op, address, axis, "".join("," + str(x) for x in args))).encode()
    return body + checksum(body)


def parse_reply(op, sent, line, board=None):
    if line.startswith(sent) and line.endswith(b"NG"):
        raise BoardError("BOARD_REJECTED")
    if op not in QUERIES:
        echo = sent[:-2] if board in ("B1", "B2") else sent
        if line == echo + b"OK":
            return ()
        if board in ("B1", "B2") and line.startswith(echo) and line.endswith(b"NG"):
            raise BoardError("BOARD_REJECTED")
        raise BoardError("BAD_ACK")
    prefix = sent[:-2]
    if not line.startswith(prefix) or line[-3:-2] != b"*" or checksum(line[:-2]) != line[-2:]:
        raise BoardError("BAD_REPLY")
    payload = line[len(prefix):-3]
    channels = 5 if board == "B2" else 4
    if op in ("ALLPulse", "Pulse"):
        raw = payload.split(b",")
        expected = 1 if op == "Pulse" else channels
    else:
        expected = 2 * channels if op == "SwitchStatus" else channels
        if board is None and b"," in payload:
            raw = payload.split(b",")
        else:
            if len(payload) != expected:
                raise BoardError("BAD_COUNT")
            raw = [payload[i:i+1] for i in range(expected)]
    if len(raw) != expected:
        raise BoardError("BAD_COUNT")
    values = []
    for token in raw:
        digits = token[1:] if token[:1] in (b"+", b"-") else token
        if not digits or len(digits) > 10 or not all(48 <= c <= 57 for c in digits):
            raise BoardError("BAD_VALUE")
        n = int(token)
        if not -2147483648 <= n <= 2147483647:
            raise BoardError("BAD_VALUE")
        if op in ("ALLRunStatus", "Error_Value") and not 0 <= n <= 4 or op == "SwitchStatus" and n not in (0, 1):
            raise BoardError("BAD_VALUE")
        values.append(n)
    return tuple(values)


class FourAxisBus:
    def __init__(self, uart, address, elapsed, board=None):
        self.uart, self.address, self.elapsed = uart, address, elapsed
        self.board = board
        self.sent = None
        self.op = None
        self.rx = bytearray()

    def check_write(self, request):
        if self.board == "B2":
            raise BoardError("UNSUPPORTED")

    def begin(self, request, now, timeout=250):
        if self.sent is not None:
            raise BoardError("BUSY")
        op, axis = request[:2]
        if op not in QUERIES:
            self.check_write(request)
        sent = command_frame(op, self.address, axis, *request[2:])
        if self.uart.read(512) and op != "STOP":
            raise BoardError("STALE_REPLY")
        self.op, self.sent, self.start, self.timeout = op, sent, now, timeout
        self.rx = bytearray()
        try:
            if self.uart.write(sent) != len(sent):
                raise BoardError("SHORT_WRITE")
        except (ValueError, OSError):
            self.sent = None
            raise

    def poll(self, now):
        if self.sent is None:
            raise BoardError("NO_REQUEST")
        try:
            if self.elapsed(now, self.start) >= self.timeout:
                raise BoardError("BOARD_TIMEOUT")
            data = self.uart.read(128)
            if not data:
                return None
            self.rx.extend(data)
            if len(self.rx) > 512:
                raise BoardError("FRAME_LIMIT")
            end = self.rx.find(b"\r\n")
            if end < 0:
                return None
            if end + 2 != len(self.rx):
                raise BoardError("EXTRA_REPLY")
            result = parse_reply(self.op, self.sent, bytes(self.rx[:end]), self.board)
            self.sent = None
            return result
        except (ValueError, OSError):
            self.sent = None
            raise


def open_bus(name, address, baud, elapsed):
    from machine import Pin, UART
    if baud not in BAUD_RATES or not 0 <= address <= 65534:
        raise ValueError("UART configuration")
    index, tx, rx = PINS[name]
    uart = UART(index, baudrate=baud, bits=8, parity=None, stop=1, tx=Pin(tx), rx=Pin(rx),
                timeout=0, timeout_char=1, txbuf=256, rxbuf=512)
    return FourAxisBus(uart, address, elapsed, name)
