from at1.wire import fields, require
from at1.home_sample import HomeSample
from devices.operations import Done, Wait, TravelMode


class Travel:
    def __init__(self, device, op, axes, deltas, speeds, relative=False):
        self.device, self.op, self.axes = device, op, axes
        self.deltas, self.speeds = deltas, speeds
        self.board = device.boards[axes[0].board]
        self.started = False
        self.before = None
        self.relative = relative
        self.home_sample = HomeSample(axes) if op == "HOME" else None
        self.channels = {
            i: (delta, speed) for a, delta, speed in zip(axes, deltas, speeds) for i in a.channels
        }

    def packet(self, home):
        if len(self.channels) == 1:
            i, (delta, speed) = next(iter(self.channels.items()))
            return (
                self.board.write("ORGRST", i, delta, 0, speed)
                if home
                else self.board.write("RUN", i, delta, speed)
            )
        args = []
        for i in range(self.board.width):
            delta, speed = self.channels.get(i, (0, 0))
            args.extend((delta, 0, speed) if home else (delta, speed))
        return self.board.write("ALLORGRST" if home else "ALLRUN", 0, *args)

    def read(self, name):
        values = yield self.board.query(name)
        if self.home_sample:
            self.home_sample.values[name] = values
        return values

    def check_channel(self, valid, i, reason):
        if not valid:
            if self.home_sample:
                self.home_sample.channel = i + 1
            raise ValueError(reason)

    def wait_for_run(self, channels):
        while True:
            if self.home_sample:
                self.home_sample.reset("PARK")
            states = yield from self.read("ALLRunStatus")
            for i in channels:
                self.check_channel(states[i] in (1, 3), i, "BOARD_FAULT")
            if all(states[i] == 1 for i in channels):
                return

    def park_z(self, steps):
        board = self.board
        channel = self.axes[0].channels[0]
        self.home_sample.reset("PARK")
        limits = yield from self.read("SwitchStatus")
        self.check_channel(all(limits[2 * channel : 2 * channel + 2]), channel, "LIMIT_ACTIVE")
        yield board.write("RUN", channel, steps, self.speeds[0])
        yield from self.wait_for_run((channel,))
        limits = yield from self.read("SwitchStatus")
        self.check_channel(all(limits[2 * channel : 2 * channel + 2]), channel, "LIMIT_ACTIVE")

    def snapshot(self):
        d = self.device
        prefix = "NONE,U,UNKNOWN" if self.started else "NONE,N,SW"
        sent = self.deltas if self.started else (0,) * len(self.axes)
        if self.op == "HOME":
            return fields(prefix, d.platform, *d.coordinates())
        if self.op == "MXY":
            return fields(prefix, d.platform, *self.deltas, *sent, None, None, None)
        return fields(prefix, self.axes[0].version, self.deltas[0], sent[0], None)

    def matches_reference(self, counts):
        return all(axis.counts == tuple(counts[i] for i in axis.channels) for axis in self.axes)

    def consistent_stop(self, after):
        if after is None:
            return False
        if self.op == "HOME":
            return True
        if self.relative and not self.started:
            return True
        if self.relative and self.before is None:
            return False
        if not self.relative and not all(a.counts is not None and a.position is not None for a in self.axes):
            return False
        if not self.relative and self.before is not None and not self.matches_reference(self.before):
            return False
        if not self.started and not self.matches_reference(after):
            return False
        if self.before is None:
            return not self.started
        if self.axes[0].name == "SYRINGE" and after[1:] != self.before[1:]:
            return False
        for axis, delta in zip(self.axes, self.deltas):
            changes = tuple(after[i] - self.before[i] for i in axis.channels)
            if len(set(changes)) != 1 or not min(0, delta) <= changes[0] <= max(0, delta):
                return False
        return True

    def report(self, after, reason="NONE", halted=False):
        d = self.device
        if halted and self.relative and not self.started:
            return fields(reason, "N,SW", self.axes[0].version, self.deltas[0], 0, 0)
        if halted and not self.started and after is not None and self.op != "HOME":
            if self.matches_reference(after):
                self.before = after
        full = after is not None and self.before is not None
        changes = {}
        for axis, delta in zip(self.axes, self.deltas):
            actual = tuple(after[i] for i in axis.channels) if after is not None else None
            observed = (
                tuple(after[i] - self.before[i] for i in axis.channels)
                if full
                else (None,) * len(axis.channels)
            )
            changes[axis.name] = observed
            if self.op == "HOME":
                if halted or not full:
                    axis.reset_reference(d.now)
                else:
                    axis.reference, axis.position, axis.counts = "HOME", 0, actual
                    axis.touch(d.now)
            elif actual is None or not full or len(set(observed)) != 1:
                axis.reset_reference(d.now)
            else:
                if axis.position is not None:
                    axis.position += observed[0]
                axis.counts = actual
                axis.touch(d.now)
        if self.op in ("MXY", "MZ", "HOME"):
            d.platform += 1
        prefix = fields(
            reason, ("P" if halted else "F") if full else "U", "BOARD" if full else "UNKNOWN"
        )
        if halted and not self.started and (self.op == "HOME" or full):
            prefix = fields(reason, "N,SW")
        if self.op == "HOME":
            data = fields(prefix, d.platform, *d.coordinates())
            return fields(data, self.home_sample.frozen) if self.home_sample.frozen else data
        sent = self.deltas if self.started else (0,) * len(self.axes)
        if self.op == "MXY":
            return fields(prefix, d.platform, *self.deltas, *sent, *changes["X"], *changes["Y"])
        axis = self.axes[0]
        return fields(prefix, axis.version, self.deltas[0], sent[0], changes[axis.name][0])

    def run(self):
        board = self.board
        home = self.op == "HOME"
        states = yield from self.read("ALLRunStatus")
        faults = yield from self.read("Error_Value")
        limits = yield from self.read("SwitchStatus")
        self.before = yield from self.read("ALLPulse")
        for i in self.channels:
            self.check_channel(states[i] == 1 and faults[i] == 0, i, "BOARD_FAULT")
        for i, (delta, _) in self.channels.items():
            self.check_channel(not delta or limits[i * 2 + int(delta > 0)], i, "LIMIT_ACTIVE")
        if self.op == "MXY" or (home and self.axes[0].name in ("X", "Y")):
            z = self.device.profile.axes["Z"]
            i = z.channels[0]
            if z.counts != (self.before[i],) or states[i] != 1 or faults[i] != 0:
                z.reset_reference(self.device.now)
                self.device.platform += 1
                self.check_channel(False, i, "UNSAFE_Z")
        for axis in self.axes:
            if not home and not self.relative and axis.counts != tuple(self.before[i] for i in axis.channels):
                axis.reset_reference(self.device.now)
                raise ValueError("REFERENCE_CHANGED")
        syringe = self.axes[0].name == "SYRINGE"
        if syringe:
            require(all(state in (0, 1) for state in states[1:]), "BOARD_FAULT")
            mode = yield TravelMode(board)
            require(mode == 0, "BOARD_MODE")
        if any(self.deltas):
            if home:
                self.home_sample.reset("SEARCH")
            self.started = True
            yield self.packet(home)
        park = 0
        if home:
            yield from self.confirm_home()
            if self.axes[0].name == "Z":
                park = self.device.profile.z_home_park_steps
                if park:
                    yield from self.park_z(park)
        else:
            yield from self.wait_for_run(self.channels)
        if home:
            self.home_sample.reset("VERIFY")
        after = yield from self.read("ALLPulse")
        faults = yield from self.read("Error_Value")
        for i in self.channels:
            self.check_channel(faults[i] == 0, i, "BOARD_FAULT")
        for i, (delta, _) in self.channels.items():
            self.check_channel(after[i] == (park if home else self.before[i] + delta), i, "COUNT_MISMATCH")
        if syringe:
            require(after[1:] == self.before[1:], "COUNT_MISMATCH")
        yield Done(self.report(after))

    def confirm_home(self):
        running, triggered = set(), set()
        stable = None
        while True:
            self.home_sample.reset("SEARCH")
            states = yield from self.read("ALLRunStatus")
            switches = yield from self.read("SwitchStatus")
            counts = yield from self.read("ALLPulse")
            faults = yield from self.read("Error_Value")
            settled = True
            for i, (delta, _) in self.channels.items():
                self.check_channel(states[i] in (1, 2) and faults[i] == 0, i, "BOARD_FAULT")
                if states[i] == 2:
                    running.add(i)
                active = switches[2 * i + int(delta > 0)] == 0
                if i in running and active:
                    triggered.add(i)
                if states[i] == 1 and i in running and i not in triggered:
                    self.check_channel(False, i, "HOME_LIMIT_NOT_SEEN")
                settled &= states[i] == 1 and counts[i] == 0 and not active
            if not settled or len(triggered) != len(self.channels):
                stable = None
            elif stable is None:
                stable = self.device.now
            elif self.device.elapsed(self.device.now, stable) >= 350:
                return


def travel(s, r, now, names, deltas, speeds, version, timeout, relative=False):
    d = s.device
    d.permit(timeout)
    axes = tuple(d.profile.axes.get(name) for name in names)
    require(all(axes), "UNSUPPORTED")
    require(all(axis.board in d.enabled for axis in axes), "INVALID_STATE")
    expected = d.platform if r.op == "MXY" else axes[0].version
    require(version is None or version == expected, "VERSION_MISMATCH")
    for axis, delta, speed in zip(axes, deltas, speeds):
        require(0 < speed <= axis.speed, "OUT_OF_RANGE")
        if r.op != "HOME":
            require(abs(delta) <= axis.max_delta, "OUT_OF_RANGE")
            if relative and axis.position is None:
                require(abs(delta) <= axis.upper - axis.lower, "OUT_OF_RANGE")
                continue
            require(axis.position is not None and axis.counts is not None, "REFERENCE_REQUIRED")
            require(axis.lower <= axis.position + delta <= axis.upper, "OUT_OF_RANGE")
    move = Travel(d, r.op, axes, deltas, speeds, relative and axes[0].position is None)
    d.schedule(r, move.run(), now, timeout, move)


def xy(s, r, now, dx, dy, sx, sy, version, timeout, z_max_steps=0):
    require(s.device.safe_z(z_max_steps), "UNSAFE_Z")
    travel(s, r, now, ("X", "Y"), (dx, dy), (sx, sy), version, timeout)


def z(s, r, now, dz, speed, version, timeout):
    travel(s, r, now, ("Z",), (dz,), (speed,), version, timeout)


def camera(s, r, now, delta, speed, version, timeout):
    travel(s, r, now, ("CAMERA",), (delta,), (speed,), version, timeout)


def rack(s, r, now, delta, speed, version, timeout):
    travel(s, r, now, ("RACK",), (delta,), (speed,), version, timeout)


def pump(s, r, now, name, delta, speed, version, valve, timeout, relative=None):
    require(name in ("SYRINGE", "WATER", "UV"))
    require(relative is None or (relative == 1 and name == "SYRINGE"))
    if name == "SYRINGE":
        require(s.device.output is not None and valve == s.device.valve_version, "VERSION_MISMATCH")
    travel(s, r, now, (name,), (delta,), (speed,), version, timeout, relative)


def home(s, r, now, group, speed, timeout, z_max_steps=0):
    require(group in ("XY", "X", "Y", "Z"))
    names = ("X", "Y") if group == "XY" else (group,)
    require(group == "Z" or s.device.safe_z(z_max_steps), "UNSAFE_Z")
    axes = [s.device.profile.axes.get(name) for name in names]
    require(all(a and a.home_direction for a in axes), "UNSUPPORTED")
    travel(s, r, now, names, tuple(s.device.profile.home_search(a) for a in axes), (speed,) * len(axes), None, timeout)


class ValveTravel:
    axes = ()

    def __init__(self, d, pulse, delay):
        self.device, self.pulse, self.delay = d, pulse, delay
        self.applied = None

    def run(self):
        d = self.device
        d.valve.write(self.pulse)
        self.applied = d.now
        d.output = self.pulse
        d.valve_version += 1
        yield Wait(self.delay)
        yield Done(self.report(None))

    def snapshot(self):
        d = self.device
        if self.applied is None:
            return fields("NONE,N,SW", d.valve_version, None, 0)
        return fields("NONE,P,OUTPUT", d.valve_version, d.output, d.elapsed(d.now, self.applied))

    def report(self, after, reason="NONE", halted=False):
        d = self.device
        return fields(
            reason,
            "P" if halted else "F",
            "OUTPUT",
            d.valve_version,
            d.output,
            d.elapsed(d.now, self.applied) if self.applied is not None else 0,
        )


def valve(s, r, now, pulse, delay, version):
    d = s.device
    d.permit(60000)
    require(pulse in d.profile.valves and d.profile.settle <= delay < 60000, "OUT_OF_RANGE")
    require(version == d.valve_version, "VERSION_MISMATCH")
    action = ValveTravel(d, pulse, delay)
    d.schedule(r, action.run(), now, 60000, action)


COMMANDS = (
    ("MXY", "ssuuuuu?", xy),
    ("MZ", "suuu", z),
    ("PMOVE", "tsuuuuu?", pump),
    ("CMOVE", "suuu", camera),
    ("RMOVE", "suuu", rack),
    ("HOME", "tuuu?", home),
    ("VALVE", "uuu", valve),
)
