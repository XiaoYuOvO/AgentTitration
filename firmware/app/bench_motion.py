def fields(*parts):
    return ",".join("?" if p is None else str(p) for p in parts)


class Rejection(ValueError):
    pass


def require(condition, reason="BAD_ARGUMENT"):
    if not condition:
        raise Rejection(reason)


def limits(resource):
    if resource == "SYRINGE":
        return 0, 200000, 200000
    if resource in ("WATER", "UV"):
        return -1000000000, 1000000000, 1000000
    return -1000000, 1000000, 1000000


class Axis:
    def __init__(self):
        self.version = 1
        self.position = None
        self.reference = "NONE"
        self.updated = 0


class Member:
    def __init__(self, context, operation, args):
        self.ctx = context
        self.op = operation
        self.targets = []
        self.timeout = args[-1]
        self.duration = context.delay
        self.pulse = None
        self.baselines = []
        if operation == "MXY":
            dx, dy, sx, sy, version, _ = args
            require(version == context.platform, "VERSION_MISMATCH")
            require(context.z_safe(), "INTERLOCK")
            self.add("X", dx, sx)
            self.add("Y", dy, sy)
        elif operation == "VALVE":
            self.pulse, settle, version = args
            require(version == context.valve_version, "VERSION_MISMATCH")
            require(500 <= self.pulse <= 2500 and 0 <= settle <= 60000, "OUT_OF_RANGE")
            self.timeout = 60000
            self.duration = settle
        elif operation == "HOME":
            group, speed, _ = args
            require(group in ("Z", "XY"), "UNSUPPORTED")
            require(group == "Z" or context.z_safe(), "INTERLOCK")
            for name in (("Z",) if group == "Z" else ("X", "Y")):
                self.add(name, -context.boards.counts(name)[0], speed, True)
        else:
            if operation == "PMOVE":
                name, delta, speed, version, valve_version, _ = args
                require(name in ("SYRINGE", "WATER", "UV"))
                if name == "SYRINGE":
                    require(context.output is not None, "INVALID_STATE")
                    require(valve_version == context.valve_version, "VERSION_MISMATCH")
                else:
                    require(valve_version == 0)
            else:
                name = {"MZ": "Z", "CMOVE": "CAMERA", "RMOVE": "RACK"}[operation]
                delta, speed, version, _ = args
            require(version == context.axes[name].version, "VERSION_MISMATCH")
            self.add(name, delta, speed)
        require(0 < self.timeout <= 60000, "OUT_OF_RANGE")

    def add(self, name, delta, speed, homing=False):
        axis = self.ctx.axes[name]
        require(homing or axis.reference in ("MANUAL", "HOME"), "REFERENCE_REQUIRED")
        lo, hi, maximum = limits(name)
        require(1 <= speed <= 10000 and abs(delta) <= maximum, "OUT_OF_RANGE")
        require(homing or lo <= axis.position + delta <= hi, "OUT_OF_RANGE")
        self.targets.append((name, delta))

    def begin(self, now):
        c = self.ctx
        if self.pulse is not None:
            c.output = self.pulse
            c.valve_version += 1
        for name, delta in self.targets:
            self.baselines.append(c.boards.counts(name))
            c.boards.start(name, delta, now, self.duration)
            c.axes[name].version += 1
            c.axes[name].updated = now
        if self.op in ("MXY", "MZ", "HOME"):
            c.platform += 1

    def result(self, now, age, stopped=None, commit=False):
        c = self.ctx
        actual = []
        full = True
        uncertain = stopped == "UNKNOWN"
        for (name, wanted), before in zip(self.targets, self.baselines):
            measured = tuple(b - a for a, b in zip(before, c.boards.counts(name)))
            full = full and all(value == wanted for value in measured)
            actual.extend((None,) * len(measured) if uncertain else measured)
            if commit:
                axis = c.axes[name]
                axis.version += 1
                axis.updated = now
                if uncertain:
                    axis.reference, axis.position = "UNKNOWN", None
                elif self.op == "HOME" and full and stopped is None:
                    axis.reference, axis.position = "HOME", 0
                elif stopped and self.op == "HOME":
                    axis.reference, axis.position = "UNKNOWN", None
                elif axis.position is not None:
                    axis.position += measured[0]
        if commit and self.op in ("MXY", "MZ", "HOME"):
            c.platform += 1
        if self.pulse is not None:
            full = age >= self.duration
        code = "OK" if full and stopped != "HALTED" else stopped or "OK"
        effect = ("F" if (self.pulse is not None or self.op == "HOME" or any(actual)) else "N") if full else ("P" if any(actual) or self.pulse is not None else "N")
        basis = "OUTPUT" if self.pulse is not None else "BOARD"
        reason = "EXECUTION_TIMEOUT" if stopped == "FAILED" else "NONE"
        if stopped == "FAILED":
            code = stopped
        if uncertain:
            code, reason, effect, basis = "UNKNOWN", "STOP_UNCONFIRMED", "U", "UNKNOWN"
        head = fields(reason, effect, basis)
        if self.op == "VALVE":
            data = fields(c.valve_version, c.output, max(0, age))
        elif self.op == "HOME":
            data = c.platform_fields()
        elif self.op == "MXY":
            dx, dy = self.targets[0][1], self.targets[1][1]
            data = fields(c.platform, dx, dy, dx, dy, *actual)
        else:
            name, delta = self.targets[0]
            data = fields(c.axes[name].version, delta, delta, actual[0])
        return code, head + "," + data
