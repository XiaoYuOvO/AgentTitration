from app.bench_motion import fields, require
from app.execution_session import arguments
from drivers.axis_cycle import AxisCycle
from drivers.four_axis import BoardError


class FieldMember:
    def __init__(self, ctx, op, data):
        self.ctx, self.op, self.targets = ctx, op, {}
        self.pulse = None
        self.settle = 0
        args = arguments(op, data)
        self.timeout = args[-1]
        if op == "VALVE":
            self.pulse, self.settle, version = args
            valve = ctx.profile.get("valve")
            require(valve and ctx.valve and self.pulse in valve["outputs"], "UNSUPPORTED")
            require(valve["settle_ms"] <= self.settle <= 60000, "OUT_OF_RANGE")
            require(version == ctx.valve_version, "VERSION_MISMATCH")
            self.timeout = 60000
        elif op == "HOME":
            group, speed, _ = args
            require(group in ("XY", "Z"))
            require(group == "Z" or ctx.z_safe(), "INTERLOCK")
            for n in (("X", "Y") if group == "XY" else ("Z",)):
                cfg = ctx.profile["axes"].get(n)
                require(cfg and cfg.get("home"), "UNSUPPORTED")
                self.add(n, cfg["home"], speed)
        elif op == "MXY":
            dx, dy, sx, sy, version, _ = args
            require(version == ctx.platform, "VERSION_MISMATCH")
            require(ctx.z_safe(), "INTERLOCK")
            self.add("X", dx, sx)
            self.add("Y", dy, sy)
        else:
            if op == "PMOVE":
                name, delta, speed, version, valve, _ = args
                require(name in ("WATER", "SYRINGE", "UV"))
                require((valve == ctx.valve_version and ctx.output is not None) if name == "SYRINGE" else valve == 0,
                        "VERSION_MISMATCH")
            else:
                name = {"MZ": "Z", "CMOVE": "CAMERA", "RMOVE": "RACK"}[op]
                delta, speed, version, _ = args
            require(name in ctx.axes and name in ctx.profile["axes"], "UNSUPPORTED")
            require(version == ctx.axes[name].version, "VERSION_MISMATCH")
            self.add(name, delta, speed)
        require(1 <= self.timeout <= 60000, "OUT_OF_RANGE")

    def add(self, name, delta, speed):
        ctx = self.ctx
        cfg = ctx.profile["axes"].get(name)
        require(cfg and cfg["board"] in ctx.enabled, "UNSUPPORTED")
        axis = ctx.axes[name]
        require(1 <= speed <= cfg["speed"] and abs(delta) <= cfg["delta"], "OUT_OF_RANGE")
        if self.op != "HOME":
            require(axis.reference in ("HOME", "MANUAL") and axis.position is not None, "REFERENCE_REQUIRED")
            require(cfg["min"] <= axis.position + delta <= cfg["max"], "OUT_OF_RANGE")
        self.targets[name] = (delta, speed)

    def report(self, txn, code, reason, commit, now):
        ctx = self.ctx
        measured = {}
        full = True
        unknown = False
        any_delta = False
        for name, (delta, _) in self.targets.items():
            cfg = ctx.profile["axes"][name]
            cycle = txn.cycles[cfg["board"]]
            values = []
            if self.op == "HOME":
                full &= cycle.homed
                unknown |= cycle.move_written and not cycle.homed
            else:
                for idx, direction in zip(cfg["channels"], cfg["directions"]):
                    if cycle.after is not None and cycle.before is not None:
                        amount = (cycle.after[idx] - cycle.before[idx]) * direction
                    else:
                        amount = None if cycle.move_written else 0
                    values.append(amount)
                    any_delta |= amount not in (0, None)
                unknown |= any(value is None or not min(0, delta) <= value <= max(0, delta) for value in values) or len(set(values)) != 1
                full &= all(value == delta for value in values)
            measured[name] = values
            if commit:
                a = ctx.axes[name]
                a.version += 1
                a.updated = now
                if cycle.after is not None:
                    ctx.counts[name] = cycle.after[cfg["channels"][0]] * cfg["directions"][0]
                    ctx.raw_counts[name] = tuple(cycle.after[i] for i in cfg["channels"])
                if txn.stop_op == "STOP" or code == "UNKNOWN" or unknown or (self.op == "HOME" and not cycle.homed):
                    a.reference, a.position = "UNKNOWN", None
                elif self.op == "HOME":
                    a.reference, a.position = "HOME", 0
                elif a.position is not None:
                    a.position += values[0]
        if commit and self.op in ("MXY", "HOME", "MZ"):
            ctx.platform += 1
        if self.op == "VALVE":
            any_delta = txn.valve_applied_at is not None
            full = any_delta and txn.valve_elapsed(now) >= self.settle
        if self.op == "HOME" and unknown and code == "HALTED" and reason == "NONE":
            reason = "HALT_INTERVENED"
        if not commit and unknown:
            rc, header = "NONE", fields(reason, "U,UNKNOWN")
        elif unknown or code == "UNKNOWN":
            rc, header = "UNKNOWN", fields(reason if reason != "NONE" else "BOARD_PROTOCOL", "U,UNKNOWN")
        else:
            rc = (code or ("OK" if full else "FAILED")) if commit else "NONE"
            if rc == "ABORTED" and full:
                rc = "OK"
            if rc == "FAILED" and reason == "NONE":
                reason = "BOARD_FAULT"
            effect = "F" if full and (any_delta or self.op == "HOME") else "P" if any_delta else "N"
            header = fields(reason, effect, "OUTPUT" if self.op == "VALVE" else "BOARD")
        if self.op == "VALVE":
            tail = fields(ctx.valve_version, ctx.output, txn.valve_elapsed(now))
        elif self.op == "HOME":
            tail = ctx.platform_fields()
        elif self.op == "MXY":
            x, y = self.targets["X"][0], self.targets["Y"][0]
            sent = txn.cycles["B1"].move_written
            tail = fields(ctx.platform, x, y, x if sent else 0, y if sent else 0, *measured["X"], *measured["Y"])
        else:
            name = next(iter(self.targets))
            delta = self.targets[name][0]
            sent = txn.cycles[ctx.profile["axes"][name]["board"]].move_written
            tail = fields(ctx.axes[name].version, delta, delta if sent else 0, measured[name][0])
        return rc, header + "," + tail


class MotionTransaction:
    def __init__(self, ctx, members, now):
        self.ctx, self.members, self.started = ctx, members, now
        self.timeout = min(m.timeout for m in members) if members else 60000
        self.valve_applied_at = None
        self.cycles = {}
        self.stop_time = None
        self.reason = "NONE"
        self.stop_op = None
        assignments, limits = {}, {}
        for m in members:
            for name, (delta, speed) in m.targets.items():
                cfg = ctx.profile["axes"][name]
                board = cfg["board"]
                channels = assignments.setdefault(board, {})
                for i, direction in zip(cfg["channels"], cfg["directions"]):
                    require(i not in channels, "RESOURCE_CONFLICT")
                    channels[i] = (direction * delta, speed)
                    limits.setdefault(board, {})[i] = cfg["trigger"]
        for board, channels in assignments.items():
            self.cycles[board] = AxisCycle(ctx.buses[board], channels, limits[board], home=members[0].op == "HOME")

    def stop(self, op, now, reason="NONE"):
        if self.stop_op == "STOP" or self.stop_op == op:
            return
        self.stop_op, self.stop_time = op, now
        if reason != "NONE":
            self.reason = reason
        for b, cfg in self.ctx.profile["boards"].items():
            if op == "STOP" and cfg.get("stop_all_test"):
                cycle = self.cycles.get(b)
                if cycle is None:
                    cycle = self.cycles[b] = AxisCycle(self.ctx.buses[b], {}, {})
                cycle.stop_all = True
        for c in self.cycles.values():
            c.stop(op)

    def valve_elapsed(self, now):
        return 0 if self.valve_applied_at is None else max(0, self.ctx.elapsed(now, self.valve_applied_at))

    def step(self, now):
        ctx = self.ctx
        if self.valve_applied_at is not None and not self.stop_op:
            settle = self.members[0].settle
            if self.valve_elapsed(now) >= settle and ctx.elapsed(self.valve_applied_at, self.started) + settle <= self.timeout:
                return None, "NONE"
        if self.stop_op is None and ctx.elapsed(now, self.started) >= self.timeout:
            self.stop("STOP", now, "EXECUTION_TIMEOUT")
            ctx.revoke()
            ctx.mode = "HALTING"
        if self.stop_time is not None and ctx.elapsed(now, self.stop_time) >= 1000:
            return "UNKNOWN", "STOP_UNCONFIRMED"
        for cycle in self.cycles.values():
            try:
                cycle.step(now)
            except (ValueError, OSError) as err:
                reason = str(err) if str(err) in ("BOARD_FAULT", "BOARD_TIMEOUT") else "BOARD_PROTOCOL"
                if self.stop_op == "STOP":
                    if cycle.phase == "stop" or cycle.stop_sent == "STOP":
                        cycle.error = reason
                    else:
                        cycle.phase = "stop"
                    continue
                self.stop("STOP", now, reason)
                ctx.mode = "HALTING"
                ctx.revoke()
                return None
        if self.cycles and all(c.phase == "ready" for c in self.cycles.values()) and not self.stop_op:
            for m in self.members:
                for name in m.targets:
                    cfg = ctx.profile["axes"][name]
                    c = self.cycles[cfg["board"]]
                    previous = ctx.raw_counts.get(name)
                    if m.op != "HOME" and previous != tuple(c.before[i] for i in cfg["channels"]):
                        ctx.axes[name].reference, ctx.axes[name].position = "UNKNOWN", None
                        self.stop("STOP", now, "BOARD_FAULT")
                        ctx.mode = "HALTING"
                        ctx.revoke()
                        return None
            for c in self.cycles.values():
                c.phase = "issue" if any(pair[0] for pair in c.channels.values()) else "final"
            return None
        if any(c.phase != "done" or c.error for c in self.cycles.values()):
            return None
        if not self.stop_op:
            for c in self.cycles.values():
                if not c.home and any(c.after[i] - c.before[i] != delta for i, (delta, _) in c.channels.items()):
                    self.stop("STOP", now, "BOARD_FAULT")
                    ctx.revoke()
                    ctx.mode = "HALTING"
                    return None
        if self.stop_op:
            if any(not c.confirmed for c in self.cycles.values()):
                return "UNKNOWN", "STOP_UNCONFIRMED"
            code = "FAILED" if self.reason != "NONE" else "HALTED" if self.stop_op == "STOP" else "ABORTED"
            return code, self.reason
        if self.members and self.members[0].op == "VALVE":
            m = self.members[0]
            if self.valve_applied_at is None:
                try:
                    self.valve_applied_at = ctx.valve(m.pulse)
                except (OSError, ValueError):
                    ctx.output = None
                    return "UNKNOWN", "BOARD_FAULT"
                ctx.output = m.pulse
                ctx.valve_version += 1
            return None
        return None, "NONE"
