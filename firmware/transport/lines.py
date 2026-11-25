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

    def refresh_connection(self, now):
        port = self.port
        if self.epoch == port.generation:
            return
        self.epoch = port.generation
        self.lines.clear()
        self.output = b""
        port.sent = 0
        self.app.disconnect(now)

    def step(self, now):
        port = self.port
        self.refresh_connection(now)
        updates = self.app.poll(now)
        if port.dtr:
            self.output += updates
        self.refresh_connection(now)
        if self.output:
            self.output = self.output[port.write(self.output) :]
            return
        if not port.dtr or not self.app.can_receive():
            return
        if not self.lines.ready:
            packet = port.read()
            self.refresh_connection(now)
            if packet and packet[0] == self.epoch:
                self.lines.feed(packet[1])
        self.refresh_connection(now)
        if self.lines.ready:
            self.output = self.app.receive(self.lines.ready.pop(0), now)
