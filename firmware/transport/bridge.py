from devices.board import BoardFault, valid_packet


def error(code):
    return b"ERR:" + code.encode() + b"\r\n"


class BoardBridge:
    def __init__(self, buses):
        self.buses = {name.encode(): bus for name, bus in buses.items()}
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
            self.buses[board].begin(packet, now, 1000)
        except (OSError, BoardFault) as exc:
            return error(str(exc))
        self.active = board
        return b""

    def poll(self, now):
        for board, bus in self.buses.items():
            if bus.request is None:
                continue
            try:
                raw = bus.poll(now)
            except (OSError, BoardFault) as exc:
                if board == self.active:
                    self.active = None
                    return error(str(exc))
                continue
            if raw is not None and board == self.active:
                self.active = None
                return board + b":" + raw
        return b""

    def disconnect(self, now):
        if self.active is not None:
            self.buses[self.active].expired = True
        self.active = None
