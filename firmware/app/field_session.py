from app.session import RESOURCES
from app.bench_motion import Axis, fields, require
from app.execution_session import ExecutionSession, MOTION, arguments
from app.field_profile import ROUTES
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
        self.counts = {}
        self.enabled = set()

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

    def caps(self, page):
        require(0 <= page < len(RESOURCES))
        name = RESOURCES[page]
        start = fields("NONE,N,SW", page, page + 1 if page + 1 < len(RESOURCES) else -1, name)
        a = self.profile["axes"].get(name)
        if a:
            return fields(start, "STEP", 1, int(bool(a.get("home"))), int(bool(a.get("abort_test"))), 1, 1, 1,
                          a["min"], a["max"], a["delta"], 1, a["speed"], 1)
        if name == "PLATFORM" and all(n in self.profile["axes"] for n in ("X", "Y", "Z")):
            return fields(start, "STEP,1", int(all(self.profile["axes"][n].get("home") for n in ("X","Y","Z"))), "0,1,1,1,?,?,?,?,?,1")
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
        require(False, "UNSUPPORTED")

    def tick(self, now):
        events = list(super().tick(now))
        if self.query is None:
            return events
        rec = self.query_rec
        name = rec.data.split(",")[0]
        try:
            if not self.query.step(now):
                return events
            states, counts = self.query.results
            state = "FAULT" if 4 in states else "RUNNING" if 2 in states or 3 in states else "IDLE"
            result = rec.finish("OK", fields("NONE,N,BOARD", self.version, name, state, "COMMAND", *counts, None))
        except (OSError, ValueError) as err:
            reason = "BOARD_TIMEOUT" if str(err) == "BOARD_TIMEOUT" else "BOARD_PROTOCOL"
            result = rec.finish("FAILED", fields(reason, "N,UNKNOWN", self.version, name, "UNKNOWN,UNKNOWN,?,?,?,?,?"))
        self.query = None
        if self.synced:
            events.append(result)
        return events
