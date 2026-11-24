from app.session import RESOURCES
from app.bench_motion import Axis, fields, require
from app.execution_session import ExecutionSession, MOTION, arguments
from app.field_profile import ROUTES
from app.field_motion import FieldMember, MotionTransaction
from drivers.axis_cycle import mask
from drivers.four_axis import BoardError


class BoardQuery:
    def __init__(self, bus, timeout, started, commands):
        self.bus, self.timeout, self.started = bus, timeout, started
        self.commands = commands
        self.results = []

    def step(self, now):
        if self.bus.elapsed(now, self.started) >= self.timeout:
            self.bus.sent = None
            raise BoardError("BOARD_TIMEOUT")
        if self.bus.sent is not None:
            value = self.bus.poll(now)
            if value is None:
                return False
            self.results.append(value)
            if hasattr(self, "channels"):
                expected = ((0, 1), (0,), (), (1,))[len(self.results) - 1]
                if expected and (any(value[c] not in expected for c in self.channels) or self.bus.board == "B2" and any(value[1:])):
                    raise BoardError("BOARD_FAULT")
        if len(self.results) == len(self.commands):
            return True
        self.bus.begin(self.commands[len(self.results)], now, min(250, self.timeout))
        return False


class FieldSession(ExecutionSession):
    def __init__(self, elapsed, buses, profile, valve=None):
        super().__init__(1024, 3000, elapsed)
        self.buses, self.profile, self.valve = buses, profile, valve
        self.identity, self.profile_version = profile["identity"], profile["version"]
        self.axes = {name: Axis() for name in ROUTES}
        self.armed = False
        self.mode, self.fault = "UNARMED", "NONE"
        self.platform = self.valve_version = 1
        self.output = None
        self.last = self.active = self.terminal = self.control = self.stop_result = self.upgraded = self.prior_abort = None
        self.members = []
        self.query = self.query_rec = None
        self.preempted = None
        self.counts = {}
        self.raw_counts = {}
        self.enabled = set()
        self.transaction = None

    def retained(self, number):
        if self.query_rec and self.query_rec.id == number:
            return self.query_rec
        return super().retained(number)

    def platform_fields(self):
        data = [self.platform]
        for name in ("X", "Y", "Z"):
            axis = self.axes[name]
            data.extend((axis.reference, axis.position))
        return fields(*data)

    def z_safe(self):
        z = self.axes["Z"]
        return z.reference in ("MANUAL", "HOME") and z.position == self.profile.get("safe_z") and not self.active

    def state(self, name, now):
        header = fields("NONE,N,SW", self.version)
        if name == "SYSTEM":
            return fields(header, self.mode, int(self.armed), "SYNCED", self.last_id, self.execution(),
                          max(0, self.heartbeat_ms - self.elapsed(now, self.last_live)), self.fault)
        if name == "PLATFORM":
            return fields(header, self.platform_fields(), int(self.z_safe()))
        if name == "VALVE":
            return fields(header, self.valve_version, "NONE,?,?,UNKNOWN", self.output, int(bool(self.active and self.active.op == "VALVE")), 0, self.fault)
        require(name in RESOURCES[1:9])
        axis = self.axes.get(name)
        if axis is None:
            return fields(header, "1,NONE,?,?,UNKNOWN,?,0,0", self.fault)
        count = self.counts.get(name)
        busy = any(name in m.targets for m in self.members)
        return fields(header, axis.version, axis.reference, axis.position, count, "UNKNOWN" if count is None else "COMMAND",
                      None, int(busy), max(0, self.elapsed(now, axis.updated)), self.fault)

    def check_counters(self, board, counts, now):
        for name, cfg in self.profile["axes"].items():
            if cfg["board"] != board or name not in self.raw_counts:
                continue
            actual = tuple(counts[i] for i in cfg["channels"])
            if actual != self.raw_counts[name]:
                axis = self.axes[name]
                axis.reference, axis.position, axis.updated = "UNKNOWN", None, now
                axis.version += 1
                self.counts[name] = actual[0] * cfg["directions"][0]
                self.raw_counts[name] = actual
                if name in ("X", "Y", "Z"):
                    self.platform += 1

    def caps(self, page):
        require(0 <= page < len(RESOURCES))
        name = RESOURCES[page]
        start = fields("NONE,N,SW", page, page + 1 if page + 1 < len(RESOURCES) else -1, name)
        a = self.profile["axes"].get(name)
        if a:
            return fields(start, "STEP", 1, int(bool(a.get("home"))), int(bool(a.get("abort_test"))), 1, 1, 1,
                          a["min"], a["max"], a["delta"], 1, a["speed"], 1)
        if name == "PLATFORM" and all(n in self.profile["axes"] for n in ("X", "Y", "Z")):
            axes = [self.profile["axes"][n] for n in ("X", "Y", "Z")]
            return fields(start, "STEP,1", int(all(a.get("home") for a in axes)), "0,1,1,1", min(a["min"] for a in axes),
                          max(a["max"] for a in axes), min(a["delta"] for a in axes), 1, min(a["speed"] for a in axes), 1)
        if name in self.profile["groups"]:
            return fields(start, "NONE,1,0,0,1,1,1,?,?,?,?,?,1")
        if name == "VALVE" and self.valve:
            outputs = self.profile["valve"]["outputs"]
            return fields(start, "US,1,0,0,1,0,0", min(outputs), max(outputs), "?,?,?,1")
        return fields(start, "NONE,0,0,0,0,0,0,?,?,?,?,?,0")

    def dispatch(self, rec, now):
        args = arguments(rec.op, rec.data) if rec.op != "PAR" else []
        if rec.op == "PING":
            require(args[0] == "-")
            self.last_live = now
            return fields("NONE,N,SW", self.version, self.heartbeat_ms)
        if rec.op == "CAPS":
            return self.caps(args[0])
        if rec.op == "STATE":
            return self.state(args[0], now)
        if rec.op == "PROBE":
            name, timeout = args
            require(name in self.buses and 0 < timeout <= 60000)
            require(self.query is None and self.active is None and self.control is None, "BUSY")
            self.query = BoardQuery(self.buses[name], timeout, now, (("ALLRunStatus", 0), ("ALLPulse", 0)))
            self.query_rec = rec
            return
        return self.control_command(rec, args, now)

    def control_command(self, rec, args, now):
        op = rec.op
        if op == "RESULT":
            item = self.retained(args[0])
            require(item and item.op in MOTION + ("ABORT", "HALT"), "RESULT_EXPIRED")
            if item.reply:
                phase, code, data = "TERMINAL", item.reply[2], item.reply[3]
            else:
                phase, code = self.mode, "NONE"
                data = self.motion_report(None, "NONE", False, now)[1] if item is self.active else self.stop_report(item, False, now)
            return "NONE,N,SW;" + fields(item.id, item.op, phase, code) + ";" + data
        if op in ("ABORT", "HALT"):
            return self.request_stop(rec, args, now)
        require(not (self.active or self.control or self.query), "BUSY")
        if op in MOTION:
            require(self.armed and self.mode == "IDLE", "NOT_ARMED")
            if op == "PAR":
                groups = rec.data.split(";")
                require(len(groups) == 3 and groups[0] == "2")
                parts = [group.split(",", 1) for group in groups[1:]]
                require(all(len(p) == 2 for p in parts) and parts[1][0] == "PMOVE" and parts[1][1].startswith("WATER,"))
                combo = "PAR_MOVE_WATER" if parts[0][0] == "MXY" else "PAR_SYRINGE_WATER"
                require(parts[0][0] == "MXY" or parts[0][0] == "PMOVE" and parts[0][1].startswith("SYRINGE,"))
                require(combo in self.profile["groups"], "UNSUPPORTED")
            else:
                parts = ((op, rec.data),)
            members = [FieldMember(self, name, data) for name, data in parts]
            self.transaction = MotionTransaction(self, members, now)
            self.members, self.active, self.mode = members, rec, "RUNNING"
        elif op == "ENABLE":
            name = args[0]
            require(self.mode == "UNARMED" and name in self.buses, "INVALID_STATE")
            channels = [i for cfg in self.profile["axes"].values() if cfg["board"] == name for i in cfg["channels"]]
            require(channels, "UNSUPPORTED")
            enable = ("ENABLE", 0, mask(channels))
            if self.buses[name].board == "B2":
                require(channels == [0], "UNSUPPORTED")
                enable = ("ENABLE", 0)
            self.query = BoardQuery(self.buses[name], 1500, now, (("ALLRunStatus", 0), ("Error_Value", 0),
                                    enable, ("ALLRunStatus", 0)))
            self.query.channels = channels
            self.query_rec = rec
        elif op == "REF":
            name, position, version = args
            cfg = self.profile["axes"].get(name)
            require(cfg and self.mode == "UNARMED", "INVALID_STATE")
            require(self.axes[name].version == version, "VERSION_MISMATCH")
            require(cfg["min"] <= position <= cfg["max"], "OUT_OF_RANGE")
            self.query = BoardQuery(self.buses[cfg["board"]], 750, now, (("ALLRunStatus", 0), ("ALLPulse", 0)))
            self.query_rec = rec
        else:
            require(op in ("ARM", "DISARM", "RECOVER"), "UNSUPPORTED")
            require(args[0] == self.version and (op == "DISARM" or args[1] == self.profile_version), "VERSION_MISMATCH")
            if op == "ARM":
                require(self.mode == "UNARMED" and self.enabled and self.fault == "NONE", "INVALID_STATE")
                self.armed, self.mode = True, "IDLE"
            elif op == "RECOVER":
                require(self.mode == "HOLD" and self.fault == "NONE", "INVALID_STATE")
                self.mode = "UNARMED"
            else:
                self.revoke()
            self.version += 1
            return fields("NONE,F,SW", self.version, self.mode)
        self.version += 1

    def request_stop(self, rec, args, now):
        target = self.active
        if rec.op == "ABORT":
            require(not self.control, "BUSY")
            if target is None and self.terminal and self.terminal.id == args[0] and self.terminal.op == "PMOVE":
                item = self.terminal
                name = item.data.split(",")[0]
                require(self.profile["axes"][name].get("abort_test") and item.reply[2] in ("OK", "ABORTED"), "INVALID_STATE")
                slots = item.reply[3].split(",")
                self.stop_result = rec
                return fields("NONE,N,BOARD", item.id, self.version, self.mode, name, slots[3], "NOT_SENT,CONFIRMED",
                              slots[4], slots[6], "TERMINAL", item.reply[2]) + ";" + item.reply[3]
            require(target and target.id == args[0], "TARGET_MISMATCH")
            require(target.op == "PMOVE" and self.profile["axes"][target.data.split(",")[0]].get("abort_test"), "UNSUPPORTED")
            self.mode = "ABORTING"
            self.transaction.stop("PAUSE", now)
        else:
            require(self.profile["axes"] and all(b.get("stop_all_test") for b in self.profile["boards"].values()), "UNSUPPORTED")
            require(not self.control or self.control.op == "ABORT", "BUSY")
            require(args == ([target.id, 0] if target else [0, self.version]), "TARGET_MISMATCH")
            if self.query:
                self.interrupt_query()
            self.upgraded = self.control
            self.transaction = self.transaction or MotionTransaction(self, [], now)
            self.transaction.stop("STOP", now)
            self.revoke()
            self.mode = "HALTING"
        self.control = rec
        self.version += 1

    def interrupt_query(self):
        item = self.query_rec
        name = item.data.split(",")[0]
        if item.op == "ENABLE":
            self.preempted = item.finish("UNKNOWN", fields("HALT_INTERVENED,U,UNKNOWN", self.version, name, "UNKNOWN"))
        elif item.op == "REF":
            a = self.axes[name]
            self.preempted = item.finish("FAILED", fields("HALT_INTERVENED,N,SW", a.version, a.reference, a.position))
        else:
            self.preempted = item.finish("FAILED", fields("HALT_INTERVENED,N,UNKNOWN", self.version, name, "UNKNOWN,UNKNOWN,?,?,?,?,?"))
        self.query.bus.sent = None
        self.query = None

    def motion_report(self, code, reason, commit, now):
        parts = [m.report(self.transaction, code, reason, commit, now) for m in self.members]
        if self.active.op != "PAR":
            return parts[0]
        codes = [rc for rc, _ in parts]
        rc = "UNKNOWN" if "UNKNOWN" in codes else "FAILED" if "FAILED" in codes else code or "OK"
        effects = [data.split(",")[1] for _, data in parts]
        effect = "U" if rc == "UNKNOWN" else "N" if all(e == "N" for e in effects) else "F" if rc == "OK" else "P"
        groups = [fields(i, m.op, "TERMINAL" if commit else self.mode, sub if commit else "NONE", data)
                  for i, (m, (sub, data)) in enumerate(zip(self.members, parts))]
        return rc, fields(reason, effect, "UNKNOWN" if effect == "U" else "BOARD") + ";2;" + ";".join(groups)

    def stop_report(self, control, done, now):
        target = self.active
        states = []
        for name in ("B1", "B2"):
            c = self.transaction.cycles.get(name)
            states.append("CONFIRMED" if c and c.confirmed else "UNKNOWN" if c and done else "SENT" if c and c.stop_op else "NOT_SENT")
        unknown = "UNKNOWN" in states
        head = "STOP_UNCONFIRMED,U,UNKNOWN" if unknown else "NONE,F,BOARD" if done else "NONE,N,SW"
        code = target.reply[2] if done and target else "NONE"
        data = (target.reply[3] if done else self.motion_report(None, "NONE", False, now)[1]) if target else "-"
        phase = ("TERMINAL" if done else self.mode) if target else "NONE"
        if control.op == "ABORT":
            slots = data.split(",")
            return fields(head, target.id, self.version, self.mode, target.data.split(",")[0], slots[3],
                          *states, slots[4], slots[6], phase, code) + ";" + data
        return fields(head, target.id if target else 0, self.version, self.mode, *states,
                      target.op if target else "NONE", phase, code) + ";" + data

    def advance(self, now):
        txn = self.transaction
        outcome = txn.step(now)
        if outcome is None:
            return []
        code, reason = outcome
        stop_unconfirmed = reason == "STOP_UNCONFIRMED"
        self.version += 1
        if txn.stop_op == "STOP":
            self.enabled.clear()
            for a in self.axes.values():
                if a.reference in ("MANUAL", "HOME"):
                    a.reference, a.position = "UNKNOWN", None
                    a.version += 1
                    a.updated = now
            self.platform += 1
        events = []
        if self.active:
            code, data = self.motion_report(code, reason, True, now)
            events.append(self.active.finish(code, data))
        if code in ("UNKNOWN", "FAILED"):
            self.revoke()
            self.fault = reason if reason != "NONE" else "BOARD_FAULT"
            self.mode = "FAULT"
        else:
            self.mode = "IDLE" if self.armed else "HOLD"
        for ctrl in (self.upgraded, self.control):
            if ctrl:
                control_unknown = stop_unconfirmed if ctrl.op == "HALT" else code == "UNKNOWN"
                rc = "UNKNOWN" if control_unknown else "FAILED" if ctrl is self.upgraded else "OK"
                events.append(ctrl.finish(rc, self.stop_report(ctrl, True, now)))
        if self.control:
            self.stop_result = self.control
        if self.active:
            self.terminal = self.active
        self.prior_abort, self.upgraded = self.upgraded, None
        self.active = self.control = self.transaction = None
        self.members = []
        return events if self.synced else []

    def tick(self, now):
        events = list(super().tick(now))
        if self.preempted:
            if self.synced:
                events.append(self.preempted)
            self.preempted = None
        if self.transaction:
            events.extend(self.advance(now))
        if self.query is None:
            return events
        rec = self.query_rec
        name = rec.data.split(",")[0]
        try:
            if not self.query.step(now):
                return events
            if rec.op == "ENABLE":
                self.enabled.add(name)
                data = fields("NONE,F,BOARD", self.version, name, "CONFIRMED")
            else:
                states, counts = self.query.results
                if rec.op == "REF":
                    cfg = self.profile["axes"][name]
                    if any(states[i] != 1 for i in cfg["channels"]):
                        raise BoardError("BOARD_FAULT")
                    axis = self.axes[name]
                    axis.position = int(rec.data.split(",")[1])
                    axis.reference, axis.updated = "MANUAL", now
                    axis.version += 1
                    if name in ("X", "Y", "Z"):
                        self.platform += 1
                    self.counts[name] = counts[cfg["channels"][0]] * cfg["directions"][0]
                    self.raw_counts[name] = tuple(counts[i] for i in cfg["channels"])
                    data = fields("NONE,F,OPERATOR", axis.version, axis.reference, axis.position)
                else:
                    self.check_counters(name, counts, now)
                    state = "FAULT" if 4 in states else "RUNNING" if 2 in states or 3 in states else "IDLE"
                    slots = counts if len(counts) == 5 else counts + (None,)
                    data = fields("NONE,N,BOARD", self.version, name, state, "COMMAND", *slots)
            result = rec.finish("OK", data)
        except (OSError, ValueError) as err:
            reason = str(err) if str(err) in ("BOARD_TIMEOUT", "BOARD_FAULT") else "BOARD_PROTOCOL"
            if rec.op == "ENABLE":
                self.mode, self.fault = "FAULT", reason
                result = rec.finish("UNKNOWN", fields(reason, "U,UNKNOWN", self.version, name, "UNKNOWN"))
            elif rec.op == "REF":
                result = rec.finish("FAILED", fields(reason, "N,UNKNOWN", self.axes[name].version, "NONE", None))
            else:
                result = rec.finish("FAILED", fields(reason, "N,UNKNOWN", self.version, name, "UNKNOWN,UNKNOWN,?,?,?,?,?"))
        self.query = None
        if self.synced:
            events.append(result)
        return events
