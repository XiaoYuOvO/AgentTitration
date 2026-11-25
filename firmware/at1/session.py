from at1.wire import ProtocolError, Refused, Registry, decode, encode, fields
from devices.operations import Done


class Record:
    def __init__(self, number, op, args):
        self.number, self.op, self.args = number, op, args
        self.result = None

    def finish(self, result):
        self.result = result
        return encode("R", self.number, result.code, result.data)

    def replay(self):
        ack = encode("A", self.number, "REGISTERED", "-")
        return ack + self.finish(self.result) if self.result else ack


class Session:
    def __init__(self, machine, groups, elapsed):
        self.device, self.registry, self.elapsed = machine, Registry(groups), elapsed
        self.synced = False
        self.last_live = 0
        self.number = 0
        self.last = None

    def can_receive(self):
        return True

    def shutdown(self, clock):
        device = self.device
        if not (device.job or device.control or device.enabled):
            return
        if not device.control:
            device.begin_stop(None, clock.ticks_ms(), "NONE")
        while device.control:
            device.poll(clock.ticks_ms())
            clock.sleep_ms(1)

    def disconnect(self, now):
        self.synced = False
        self.device.revoke()

    def error(self, code, received=None):
        return encode("E", 0, "ERROR", fields(code, received, self.number + 1, self.device.version))

    def sync(self, number, challenge, now):
        if (
            number != 0
            or len(challenge) != 32
            or not all(c in "0123456789abcdef" for c in challenge)
        ):
            self.disconnect(now)
            return self.error("BAD_ARGUMENT", number)
        self.device.revoke()
        self.device.version += 1
        self.synced, self.last_live = True, now
        return encode(
            "R",
            0,
            "OK",
            fields(
                "NONE,N,SW",
                challenge,
                self.device.profile.identity,
                self.device.profile.version,
                self.number,
                "SYNCED",
                self.device.mode,
                self.device.version,
                *self.device.slots(),
                1024,
                2,
                3000,
                60000,
            ),
        )

    def receive(self, line, now):
        try:
            number, op, raw = decode(line)
        except ProtocolError as exc:
            self.disconnect(now)
            return self.error(str(exc))
        if op == "SYNC":
            return self.sync(number, raw, now)
        if not self.synced:
            return self.error("NEED_SYNC", number)
        command = self.registry.commands.get(op)
        try:
            parsed = command.parse(raw) if command else raw
            valid = True
        except Refused:
            parsed, valid = raw, False
        if number <= self.number:
            saved = (
                self.last if self.last and self.last.number == number else self.device.find(number)
            )
            if not saved:
                return self.error("STALE_ID", number)
            if (saved.op, saved.args) == (op, parsed):
                return saved.replay()
            self.disconnect(now)
            return self.error("ID_CONFLICT", number)
        if number != self.number + 1:
            self.disconnect(now)
            return self.error("SEQUENCE_GAP", number)
        self.number = number
        self.last = record = Record(number, op, parsed)
        reply = record.replay()
        try:
            if command is None:
                raise Refused("UNSUPPORTED")
            if not valid:
                raise Refused("BAD_ARGUMENT")
            outcome = command.execute(self, record, now, *parsed)
            if outcome is not None:
                reply += record.finish(Done(outcome))
        except Refused as exc:
            reply += record.finish(Done(fields(str(exc), "N,SW"), "REJECTED"))
        return reply

    def poll(self, now):
        output = b""
        if self.synced and self.elapsed(now, self.last_live) >= 3000:
            self.disconnect(now)
            output = self.error("HEARTBEAT_TIMEOUT")
        completed = self.device.poll(now)
        return output + (completed if self.synced else b"")
