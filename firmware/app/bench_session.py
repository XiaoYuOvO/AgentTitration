from app.session import DiagnosticSession, RESOURCES, FIELDS, canonical_data
from app.bench_motion import Axis, Member, fields, limits, require, Rejection
from drivers.bench_boards import BenchBoards, CHANNELS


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


class BenchSession(DiagnosticSession):
    def __init__(self, elapsed, delay=120):
        super().__init__(1024, 3000, elapsed)
        self.delay = delay
        self.boards = BenchBoards(elapsed)
        self.axes = {name: Axis() for name in CHANNELS}
        self.armed = False
        self.mode = "UNARMED"
        self.fault = "NONE"
        self.platform = self.valve_version = 1
        self.output = None
        self.last = self.active = self.terminal = self.control = self.stop_result = self.upgraded = None
        self.prior_abort = None
        self.members = []
        self.started = 0
        self.timed_out = False
        self.stop_started = 0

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
            return (("R", 0, "OK", fields("NONE,N,SW", raw, "at-bench.1", 1, self.last_id, "SYNCED",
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

    def platform_fields(self):
        values = [self.platform]
        for name in ("X", "Y", "Z"):
            axis = self.axes[name]
            values.extend((axis.reference, axis.position))
        return fields(*values)

    def z_safe(self):
        return self.axes["Z"].position == 0 and not self.busy("Z")

    def busy(self, name):
        return any(any(resource == name for resource, _ in m.targets) or
                   (name == "VALVE" and m.op == "VALVE") for m in self.members)

    def state(self, name, now):
        prefix = fields("NONE,N,SW", self.version)
        if name == "SYSTEM":
            return fields(prefix, self.mode, int(self.armed), "SYNCED", self.last_id, self.execution(),
                          max(0, self.heartbeat_ms - self.elapsed(now, self.last_live)), self.fault)
        if name == "PLATFORM":
            return fields(prefix, self.platform_fields(), int(self.z_safe()))
        if name == "VALVE":
            return fields(prefix, self.valve_version, "NONE,?,?,UNKNOWN", self.output, int(self.busy(name)), 0, self.fault)
        require(name in self.axes)
        axis = self.axes[name]
        return fields(prefix, axis.version, axis.reference, axis.position, self.boards.counts(name)[0], "COMMAND",
                      None, int(self.busy(name)), max(0, self.elapsed(now, axis.updated)), self.fault)

    def caps(self, page):
        require(page < len(RESOURCES))
        name = RESOURCES[page]
        start = fields("NONE,N,SW", page, page + 1 if page + 1 < len(RESOURCES) else -1, name)
        if name.startswith("PAR_"):
            return fields(start, "NONE,1,0,0,1,1,1,?,?,?,?,?,1")
        if name == "VALVE":
            return fields(start, "US,1,0,0,1,0,0,500,2500,?,?,?,1")
        lo, hi, maximum = limits(name)
        return fields(start, "STEP", 1, int(name in ("PLATFORM", "Z")), int(name in ("SYRINGE", "WATER", "UV")),
                      1, 1, 1, lo, hi, maximum, 1, 10000, 1)

    def dispatch(self, rec, now):
        op = rec.op
        args = arguments(op, rec.data) if op != "PAR" else []
        if op == "STATE":
            return self.state(args[0], now)
        if op == "CAPS":
            return self.caps(args[0])
        if op == "PING":
            require(args[0] == "-")
            self.last_live = now
            return fields("NONE,N,SW", self.version, self.heartbeat_ms)
        if op == "RESULT":
            item = self.retained(args[0])
            require(item and item is not rec and item.op in MOTION + ("HALT", "ABORT"), "RESULT_EXPIRED")
            if item.reply:
                phase, code, payload = "TERMINAL", item.reply[2], item.reply[3]
            else:
                phase, code = self.mode, "NONE"
                payload = self.motion_result(now)[1] if item is self.active else self.control_snapshot(item, now)
            return "NONE,N,SW;" + fields(item.id, item.op, phase, code) + ";" + payload
        if op == "PROBE":
            require(args[0] in self.boards.boards and 0 < args[1] <= 60000)
            board = self.boards.boards[args[0]]
            counts = [board.counts[name] for name in board.axes]
            if len(counts) == 4:
                counts.append(None)
            return fields("NONE,N,BOARD", self.version, args[0], "IDLE" if board.stopped() else "RUNNING", "COMMAND", *counts)
        if op in ("ABORT", "HALT"):
            return self.stop(rec, args, now)
        require(self.active is None and self.control is None, "BUSY")
        if op in MOTION:
            require(self.armed and self.mode == "IDLE", "NOT_ARMED")
            if op == "PAR":
                groups = rec.data.split(";")
                require(len(groups) == 3 and groups[0] == "2")
                members = []
                for group in groups[1:]:
                    pair = group.split(",", 1)
                    require(len(pair) == 2 and pair[0] in ("MXY", "PMOVE"))
                    members.append(Member(self, pair[0], arguments(pair[0], pair[1])))
                a, b = members
                require(b.op == "PMOVE" and b.targets[0][0] == "WATER" and
                        (a.op == "MXY" or a.targets[0][0] == "SYRINGE"), "RESOURCE_CONFLICT")
            else:
                members = [Member(self, op, args)]
            self.members, self.active, self.started = members, rec, now
            for member in members:
                member.begin(now)
            self.mode = "RUNNING"
        elif op == "ENABLE":
            require(args[0] in self.boards.boards)
            require(self.mode == "UNARMED", "INVALID_STATE")
            self.boards.boards[args[0]].enabled = True
            self.version += 1
            return fields("NONE,F,BOARD", self.version, args[0], "CONFIRMED")
        elif op == "REF":
            name, position, version = args
            require(name in self.axes)
            axis = self.axes[name]
            require(self.mode == "UNARMED", "INVALID_STATE")
            require(axis.version == version, "VERSION_MISMATCH")
            lo, hi, _ = limits(name)
            require(lo <= position <= hi, "OUT_OF_RANGE")
            axis.reference, axis.position, axis.updated = "MANUAL", position, now
            axis.version += 1
            if name in ("X", "Y", "Z"):
                self.platform += 1
            self.version += 1
            return fields("NONE,F,OPERATOR", axis.version, "MANUAL", position)
        else:
            require(op in ("ARM", "RECOVER", "DISARM"), "UNSUPPORTED")
            require(args[0] == self.version and (op == "DISARM" or args[1] == 1), "VERSION_MISMATCH")
            if op == "ARM":
                require(self.mode == "UNARMED" and all(b.enabled for b in self.boards.boards.values()), "INVALID_STATE")
                self.armed, self.mode = True, "IDLE"
            elif op == "RECOVER":
                require(self.mode == "HOLD" and self.fault == "NONE", "INVALID_STATE")
                self.mode = "UNARMED"
            else:
                self.revoke()
            self.version += 1
            return fields("NONE,F,SW", self.version, self.mode)
        self.version += 1

    def stop(self, rec, args, now):
        target = self.active
        if rec.op == "ABORT":
            require(self.control is None, "BUSY")
            if target is None and self.terminal and self.terminal.id == args[0] and self.terminal.op == "PMOVE":
                require(self.terminal.reply[2] in ("OK", "ABORTED"), "INVALID_STATE")
                self.stop_result = rec
                return self.abort_fields(self.terminal, False)
            require(target and args[0] == target.id, "TARGET_MISMATCH")
            require(target.op == "PMOVE", "UNSUPPORTED")
            self.boards.boards["B2"].request_stop(now)
            self.mode = "ABORTING"
        else:
            require((args[0] > 0) != (args[1] > 0))
            require(self.control is None or self.control.op == "ABORT", "BUSY")
            require(args[0] == (target.id if target else 0), "TARGET_MISMATCH")
            require(target or args[1] == self.version, "STALE_STATE")
            self.upgraded = self.control
            self.revoke()
            self.mode = "HALTING"
            for board in self.boards.boards.values():
                board.request_stop(now)
                board.enabled = False
        if not self.control:
            self.stop_started = now
        self.control = rec
        self.version += 1

    def motion_result(self, now, stopped=None, commit=False):
        age = self.elapsed(now, self.started)
        parts = [m.result(now, age, stopped, commit) for m in self.members]
        if self.active.op != "PAR":
            return parts[0]
        code = stopped or "OK"
        groups = [fields(i, m.op, "TERMINAL" if commit else self.mode, rc if commit else "NONE", data)
                  for i, (m, (rc, data)) in enumerate(zip(self.members, parts))]
        effects = [data.split(",", 3)[1] for _, data in parts]
        reason = "EXECUTION_TIMEOUT" if code == "FAILED" else "NONE"
        effect = "N" if all(e == "N" for e in effects) else "P" if stopped else "F"
        header = "STOP_UNCONFIRMED,U,UNKNOWN" if code == "UNKNOWN" else fields(reason, effect, "BOARD")
        return code, header + ";2;" + ";".join(groups)

    def abort_fields(self, target, upgraded):
        _, _, rc, data = target.reply
        slots = data.split(",")
        header = "HALT_INTERVENED,P,BOARD" if upgraded else "NONE,F,BOARD"
        if rc == "UNKNOWN":
            header = "STOP_UNCONFIRMED,U,UNKNOWN"
        return fields(header, target.id, self.version, self.mode, target.data.split(",")[0], slots[3],
                      self.stop_state("B1") if upgraded else "NOT_SENT", self.stop_state("B2"),
                      slots[4], slots[6], "TERMINAL", rc) + ";" + data

    def stop_state(self, board):
        return "CONFIRMED" if self.boards.boards[board].stopped() else "UNKNOWN"

    def control_snapshot(self, control, now):
        target = self.active
        boards = self.boards.boards
        state = lambda name: "CONFIRMED" if boards[name].stopped() else "SENT"
        data = self.motion_result(now)[1] if target else "-"
        if control.op == "ABORT":
            slots = data.split(",")
            return fields("NONE,N,SW", target.id, self.version, self.mode, target.data.split(",")[0],
                          slots[3], "NOT_SENT", state("B2"), slots[4], slots[6], self.mode, "NONE") + ";" + data
        return fields("NONE,N,SW", target.id if target else 0, self.version, self.mode, state("B1"),
                      state("B2"), target.op if target else "NONE", self.mode if target else "NONE", "NONE") + ";" + data

    def tick(self, now):
        events = list(super().tick(now))
        target, control = self.active, self.control
        age = self.elapsed(now, self.started)
        if target and not self.timed_out and not control:
            if any(m.timeout < m.duration and age >= m.timeout for m in self.members):
                self.timed_out = True
                self.stop_started = now
                self.revoke()
                self.fault, self.mode = "EXECUTION_TIMEOUT", "HALTING"
                for board in self.boards.boards.values():
                    board.request_stop(now)
        self.boards.tick(now)
        if not target and not control:
            return events
        stopped = None
        if self.timed_out or control:
            if all(b.stopped() for b in self.boards.boards.values()):
                if self.timed_out:
                    self.mode, stopped = "FAULT", "FAILED"
                else:
                    stopped = "ABORTED" if control.op == "ABORT" else "HALTED"
            elif self.elapsed(now, self.stop_started) < 250:
                return events
            else:
                self.revoke()
                self.mode, self.fault, stopped = "FAULT", "STOP_UNCONFIRMED", "UNKNOWN"
            self.timed_out = False
        elif age < min(min(m.duration, m.timeout) for m in self.members):
            return events
        elif any(age < m.duration for m in self.members):
            return events
        self.version += 1
        if target:
            code, data = self.motion_result(now, stopped, True)
            events.append(target.finish(code, data))
            self.terminal, self.active, self.members = target, None, []
        if self.fault == "NONE":
            self.mode = "IDLE" if self.armed else "HOLD"
        if control:
            if self.upgraded:
                events.append(self.upgraded.finish("UNKNOWN" if stopped == "UNKNOWN" else "FAILED", self.abort_fields(target, True)))
            if control.op == "ABORT":
                result = self.abort_fields(target, False)
            else:
                suffix = fields(target.op, "TERMINAL", target.reply[2]) + ";" + target.reply[3] if target else "NONE,NONE,NONE;-"
                header = "STOP_UNCONFIRMED,U,UNKNOWN" if stopped == "UNKNOWN" else "NONE,F,BOARD"
                result = fields(header, target.id if target else 0, self.version, self.mode,
                                self.stop_state("B1"), self.stop_state("B2"), suffix)
            events.append(control.finish("UNKNOWN" if stopped == "UNKNOWN" else "OK", result))
            self.prior_abort, self.upgraded = self.upgraded, None
            self.stop_result, self.control = control, None
        return events if self.synced else [e for e in events if e[0] == "E"]
