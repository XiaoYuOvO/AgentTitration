from drivers.four_axis import QUERIES, checksum


class ReplayUart:
    def __init__(self):
        self.counts = [0] * 4
        self.states = [0] * 4
        self.switches = [1] * 8
        self.pending = {}
        self.rx = b""
        self.drop = None
        self.writes = 0

    def write(self, data):
        if checksum(data[:-2]) != data[-2:]:
            raise ValueError("invalid test request")
        parts = data[1:-3].decode().split(",")
        op, axis = parts[0], int(parts[2])
        args = parts[3:]
        self.writes += 1
        if op in QUERIES:
            if op == "ALLRunStatus":
                for i, (delta, left, home) in list(self.pending.items()):
                    if left:
                        if home:
                            if left == 3:
                                self.switches[2*i + int(delta > 0)] = 0
                            elif left == 2:
                                self.states[i] = 1
                            elif left == 1:
                                self.switches[2*i + int(delta > 0)] = 1
                        self.pending[i] = (delta, left - 1, home)
                    else:
                        self.counts[i] = 0 if home else self.counts[i] + delta
                        self.states[i] = 1
                        del self.pending[i]
            values = {"ALLRunStatus": self.states, "ALLPulse": self.counts, "Pulse": [self.counts[axis]],
                      "Error_Value": (0, 0, 0, 0), "SwitchStatus": self.switches}[op]
            body = data[:-2] + ",".join(str(v) for v in values).encode() + b"*"
            reply = body + checksum(body)
        else:
            reply = data + b"OK"
            if op in ("ENABLE", "PAUSE", "STOP"):
                axes = [i for i, bit in enumerate(args[0]) if bit == "1"] if args else [axis]
                for i in axes:
                    if i in self.pending:
                        self.counts[i] += self.pending.pop(i)[0] // 2
                    self.states[i] = 0 if op == "STOP" else 1
            else:
                home = op.endswith("ORGRST")
                stride = 3 if home else 2
                moves = enumerate(args[::stride]) if op.startswith("ALL") else [(axis, args[0])]
                for i, delta in moves:
                    if int(delta):
                        self.states[i] = 2 if home else 3
                        self.pending[i] = (int(delta), 4, home)
        if self.drop == op:
            self.drop = None
        else:
            self.rx += reply + b"\r\n"
        return len(data)

    def read(self, n):
        n = min(n, 13)
        packet, self.rx = self.rx[:n], self.rx[n:]
        return packet or None
