class Lines:
    def __init__(self, limit):
        self.limit = limit
        self.clear()

    def clear(self):
        self.partial = bytearray()
        self.overflow = False
        self.ready = []

    def feed(self, block):
        for byte in block:
            if byte == 10:
                self.ready.append(None if self.overflow else bytes(self.partial).rstrip(b"\r"))
                self.partial = bytearray()
                self.overflow = False
            elif len(self.partial) < self.limit:
                self.partial.append(byte)
            else:
                self.overflow = True


class Server:
    def __init__(self, port, app, limit=1024):
        self.port, self.app = port, app
        self.lines = Lines(limit)
        self.epoch = port.generation
        self.output = b""

    def step(self, now):
        port = self.port
        if self.epoch != port.generation:
            self.epoch = port.generation
            self.lines.clear()
            self.output = b""
            if port.received and port.received_generation != self.epoch:
                port.received = 0
            port.sent = 0
            self.app.disconnect(now)
        updates = self.app.poll(now)
        if port.dtr:
            self.output += updates
        if self.output:
            self.output = self.output[port.write(self.output) :]
        elif port.dtr and self.app.can_receive():
            if not self.lines.ready:
                self.lines.feed(port.read())
            if self.lines.ready:
                self.output = self.app.receive(self.lines.ready.pop(0), now)
