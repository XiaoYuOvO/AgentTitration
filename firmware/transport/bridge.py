from devices.board import BoardFault, valid_packet


def error(code):
    return b"ERR:" + code.encode() + b"\r\n"


class RawBoard:
    def __init__(self, link):
        self.uart, self.elapsed = link.uart, link.elapsed
        self.request = None
        self.pending = bytearray()
        self.late = {}

    def abandon(self):
        if self.request is not None:
            self.late[self.request] = self.late.get(self.request, 0) + 1
            self.request = None

    def begin(self, packet, now):
        echo = packet[:-2]
        stop = packet.startswith(b"#STOP,")
        if self.request is None:
            self.poll(now)
        query = packet.split(b",", 1)[0] in (
            b"#ALLRunStatus",
            b"#ALLPulse",
            b"#Pulse",
            b"#SwitchStatus",
            b"#Error_Value",
        )
        if self.request or (self.late and not stop and (not query or echo in self.late)):
            raise BoardFault("BOARD_BUSY")
        self.request, self.start = echo, now
        try:
            written = self.uart.write(packet)
        except OSError:
            self.abandon()
            raise
        if written != len(packet):
            self.abandon()
            raise BoardFault("SHORT_WRITE")
        if echo in self.late:
            self.abandon()
            raise BoardFault("STOP_UNCONFIRMED")

    def poll(self, now):
        block = self.uart.read(128)
        if block:
            self.pending.extend(block)
        if len(self.pending) > 512:
            self.pending = bytearray()
            self.abandon()
            raise BoardFault("FRAME_LIMIT")
        expired = self.request is not None and self.elapsed(now, self.start) >= 1000
        if expired:
            self.abandon()
        reply = None
        while True:
            end = self.pending.find(b"\r\n")
            if end < 0:
                break
            line = bytes(self.pending[: end + 2])
            self.pending = self.pending[end + 2 :]
            star = line.find(b"*")
            echo = line[: star + 1]
            if echo in self.late:
                self.late[echo] -= 1
                if not self.late[echo]:
                    del self.late[echo]
            elif echo == self.request:
                self.request = None
                reply = line
            elif self.request is not None:
                self.abandon()
                raise BoardFault("BOARD_PROTOCOL")
        if expired:
            raise BoardFault("BOARD_TIMEOUT")
        return reply


class BoardBridge:
    def __init__(self, buses):
        self.buses = {name.encode(): RawBoard(bus) for name, bus in buses.items()}
        self.active = None

    def can_receive(self):
        return self.active is None

    def receive(self, line, now):
        if line is None:
            return error("FRAME_LIMIT")
        board, separator, packet = line.partition(b":")
        if not separator or board not in self.buses:
            return error("BOARD_PREFIX")
        if not valid_packet(packet):
            return error("BAD_PACKET")
        try:
            self.buses[board].begin(packet, now)
        except (OSError, BoardFault) as exc:
            return error(str(exc))
        self.active = board
        return b""

    def poll(self, now):
        for board, bus in self.buses.items():
            try:
                raw = bus.poll(now)
            except (OSError, BoardFault) as exc:
                if board == self.active:
                    bus.abandon()
                    self.active = None
                    return error(str(exc))
                continue
            if raw is not None and board == self.active:
                self.active = None
                return board + b":" + raw
        return b""

    def disconnect(self, now):
        if self.active is not None:
            self.buses[self.active].abandon()
        self.active = None
