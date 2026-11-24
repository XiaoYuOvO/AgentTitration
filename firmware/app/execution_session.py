from app.session import DiagnosticSession, RESOURCES, FIELDS, canonical_data
from app.bench_motion import fields, require, Rejection


MOTION = ("MXY", "MZ", "PMOVE", "CMOVE", "RMOVE", "VALVE", "HOME", "PAR")
KINDS = dict(FIELDS)
KINDS.update({"ENABLE": "t", "STATE": "t", "PING": "t"})


def arguments(op, data):
    kinds = KINDS.get(op)
    require(kinds is not None, "UNSUPPORTED")
    values = data.split(",")
    require(len(values) == len(kinds))
    for i, kind in enumerate(kinds):
        if kind == "t":
            continue
        raw = values[i]
        digits = raw[1:] if kind == "s" and raw.startswith("-") else raw
        require(0 < len(digits) <= 10 and digits.isdigit())
        values[i] = int(raw)
        require(-2147483648 <= values[i] <= 2147483647)
    return values


class Record:
    def __init__(self, number, op, data):
        self.id, self.op, self.data = number, op, data
        self.reply = None

    def finish(self, code, data):
        self.reply = ("R", self.id, code, data)
        return self.reply

    def replay(self):
        ack = ("A", self.id, "REGISTERED", "-")
        return (ack, self.reply) if self.reply else (ack,)


class ExecutionSession(DiagnosticSession):
    def revoke(self):
        self.armed = False
        if self.mode == "IDLE":
            self.mode = "UNARMED"

    def disconnect(self):
        self.revoke()
        super().disconnect()

    def lose_sync(self, reason, received=None):
        self.revoke()
        return super().lose_sync(reason, received)

    def retained(self, number):
        for entry in (self.active, self.control, self.terminal, self.stop_result, self.upgraded, self.prior_abort, self.last):
            if entry and entry.id == number:
                return entry

    def execution(self):
        return fields(self.active.id if self.active else 0, self.active.op if self.active else "NONE",
                      len(self.members), self.terminal.id if self.terminal else 0,
                      self.control.id if self.control else 0, self.control.op if self.control else "NONE")

    def handle(self, frame, now):
        kind, number, op, raw = frame
        if kind != "Q":
            return self.lose_sync("BAD_FRAME", number)
        if op == "SYNC":
            reply = super().handle(frame, now)
            if reply[0][0] != "R":
                return reply
            self.revoke()
            return (("R", 0, "OK", fields("NONE,N,SW", raw, self.identity, self.profile_version, self.last_id, "SYNCED",
                    self.mode, self.version, self.execution(), self.frame_limit, 2, self.heartbeat_ms, 60000)),)
        if not self.synced:
            return self._error("NEED_SYNC", number)
        data = canonical_data(op, raw)
        if number <= self.last_id:
            prior = self.retained(number)
            if not prior:
                return self._error("STALE_ID", number)
            if (op, data) != (prior.op, prior.data):
                return self.lose_sync("ID_CONFLICT", number)
            return prior.replay()
        if number != self.last_id + 1:
            return self.lose_sync("SEQUENCE_GAP", number)
        self.last_id = number
        self.last = rec = Record(number, op, data)
        ack = rec.replay()
        try:
            result = self.dispatch(rec, now)
            if result is not None:
                rec.finish("OK", result)
        except Rejection as err:
            rec.finish("REJECTED", fields(str(err), "N", "SW"))
        return ack + ((rec.reply,) if rec.reply else ())
