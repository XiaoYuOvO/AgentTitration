import select
import sys
import time


class ReplProbeLink:
    def __init__(self, decoder, session, encode):
        self.decoder = decoder
        self.session = session
        self.encode = encode
        self.poll = select.poll()
        self.poll.register(sys.stdin, select.POLLIN)

    def send(self, replies):
        for reply in replies:
            sys.stdout.buffer.write(self.encode(reply, self.session.frame_limit))

    def step(self):
        self.send(self.session.tick(time.ticks_ms()))
        if self.poll.poll(10):
            byte = sys.stdin.buffer.read(1)
            if byte:
                for frame in self.decoder.push(byte):
                    if isinstance(frame, ValueError):
                        self.send(self.session.lose_sync(frame.reason, frame.received))
                    else:
                        self.send(self.session.handle(frame, time.ticks_ms()))
                    return 1
        return 0
