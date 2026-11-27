from devices.board import checksum, valid_packet, rtu_frame


class MemoryUart:
    def __init__(self, width, home_switches=None):
        self.width = width
        self.travel_mode = 0
        self.counts = [0] * width
        self.states = [0] * width
        self.switches = [1] * (2 * width)
        self.faults = [0] * width
        self.moving = {}
        self.home_switches = dict(home_switches or {})
        self.home_paths = {}
        self.reply = b""
        self.handlers = {
            "ALLPulse": lambda a, p: self.values(self.counts, True),
            "Pulse": lambda a, p: self.values([self.counts[a]], True),
            "Error_Value": lambda a, p: self.values(self.faults),
            "SwitchStatus": lambda a, p: self.values(self.switches),
            "ALLRunStatus": self.status,
            "ENABLE": lambda a, p: self.control(a, p, 1),
            "PAUSE": lambda a, p: self.control(a, p, 1),
            "STOP": lambda a, p: self.control(a, p, 0),
            "RUN": lambda a, p: self.move(a, p, False),
            "ORGRST": lambda a, p: self.move(a, p, True),
            "ALLRUN": lambda a, p: self.group(p, False),
            "ALLORGRST": lambda a, p: self.group(p, True),
        }

    def values(self, entries, signed=False):
        return (
            ",".join("%+d" % n for n in entries) if signed else "".join(str(n) for n in entries)
        ).encode()

    def selected(self, axis, args):
        return [i for i, c in enumerate(args[0]) if c == "1"] if args else [axis]

    def control(self, axis, args, state):
        for i in self.selected(axis, args):
            if i in self.moving:
                delta, remaining, home = self.moving.pop(i)
                if home:
                    del self.home_paths[i]
                else:
                    self.counts[i] += delta // 2
            self.states[i] = state

    def move(self, axis, args, home):
        if self.states[axis] != 1:
            raise ValueError("disabled")
        delta = int(args[0])
        if delta:
            if home:
                start = self.counts[axis]
                direction, switch = self.home_switches.get(axis, (0, 0))
                distance = (switch - start) * direction
                hit = delta * direction > 0 and 0 <= distance <= abs(delta)
                self.home_paths[axis] = (start, switch if hit else start + delta, hit)
            self.states[axis] = 2 if home else 3
            self.moving[axis] = (delta, 3, home)

    def group(self, args, home):
        stride = 3 if home else 2
        for axis, offset in enumerate(range(0, len(args), stride)):
            if int(args[offset]):
                self.move(axis, args[offset : offset + stride], home)

    def status(self, axis, args):
        for i, (delta, left, home) in tuple(self.moving.items()):
            side = 2 * i + int(delta > 0)
            if left:
                self.moving[i] = (delta, left - 1, home)
                if home:
                    start, end, hit = self.home_paths[i]
                    self.counts[i] = start + (end - start) * (3 - left) // 2
                    if left == 1 and hit:
                        self.switches[side] = 0
            else:
                if home:
                    start, end, hit = self.home_paths.pop(i)
                    self.counts[i] = 0 if hit else end
                    if hit:
                        self.home_switches[i] = (self.home_switches[i][0], 0)
                else:
                    self.counts[i] += delta
                self.switches[side] = 1
                self.states[i] = 1
                del self.moving[i]
        return self.values(self.states)

    def write(self, packet):
        if (
            len(packet) == 8
            and packet[1:6] == bytes((3, 0, 150, 0, 1))
            and packet == rtu_frame(packet[:-2])
        ):
            self.reply += rtu_frame(bytes((packet[0], 3, 2, 0, self.travel_mode)))
            return len(packet)
        if not valid_packet(packet):
            return len(packet)
        head = packet[:-2]
        op, address, axis, *args = packet[1:-3].decode().split(",")
        try:
            result = self.handlers[op](int(axis), args)
            if result is None:
                self.reply += head + b"OK\r\n"
            else:
                body = head + result + b"*"
                self.reply += body + checksum(body) + b"\r\n"
        except (KeyError, ValueError, IndexError):
            self.reply += head + b"NG\r\n"
        return len(packet)

    def read(self, size):
        data, self.reply = self.reply[:size], self.reply[size:]
        return data


class MemoryValve:
    def write(self, pulse):
        self.pulse = pulse

    def close(self):
        pass
