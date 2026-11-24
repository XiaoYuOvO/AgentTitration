from drivers.four_axis import BoardError


def mask(channels):
    return "".join("1" if n in channels else "0" for n in range(4))


class HomeFeedback:
    queries = ("ALLRunStatus", "SwitchStatus", "ALLPulse", "Error_Value")

    def __init__(self, channels, limits, elapsed):
        self.inputs = [(axis, axis * 2 + int(delta > 0), limits[axis])
                       for axis, (delta, _) in channels.items() if delta]
        self.elapsed = elapsed
        self.running = set()
        self.triggered = set()
        self.stable_since = None
        self.index = 0
        self.counts = None

    def observe(self, values, now):
        op = self.queries[self.index]
        self.index = (self.index + 1) % len(self.queries)
        if op == "ALLRunStatus":
            self.settled = True
            for axis, _, _ in self.inputs:
                if values[axis] not in (1, 2):
                    raise BoardError("BOARD_FAULT")
                if values[axis] == 2:
                    self.running.add(axis)
                    self.settled = False
        elif op == "SwitchStatus":
            for axis, side, trigger in self.inputs:
                if values[side] == trigger:
                    if axis in self.running:
                        self.triggered.add(axis)
                    self.settled = False
        elif op == "ALLPulse":
            self.counts = values
            self.settled &= all(values[axis] == 0 for axis, _, _ in self.inputs)
        else:
            if any(values[axis] for axis, _, _ in self.inputs):
                raise BoardError("BOARD_FAULT")
            if not self.settled or len(self.running) != len(self.inputs) or len(self.triggered) != len(self.inputs):
                self.stable_since = None
            elif self.stable_since is None:
                self.stable_since = now
            else:
                return self.elapsed(now, self.stable_since) >= 350
        return False


class AxisCycle:
    def __init__(self, bus, channels, limits, enable=False, home=False):
        self.bus = bus
        self.channels = channels
        self.limits = limits
        self.enable = enable
        self.home = HomeFeedback(channels, limits, bus.elapsed) if home else None
        self.before = self.after = self.status = None
        self.phase = "prepare_status"
        self.stop_op = None
        self.issued = self.confirmed = self.stop_sent = False
        self.error = None
        self.move_written = self.homed = self.stop_all = False

    def select(self, op):
        if op == "STOP" and self.bus.board == "B2":
            return ("STOP", 0)
        if op == "STOP" and self.stop_all:
            return (op, 0, "1111")
        axes = list(self.channels)
        return (op, axes[0]) if len(axes) == 1 else (op, 0, mask(axes))

    def movement(self):
        if len(self.channels) == 1:
            axis, (steps, speed) = next(iter(self.channels.items()))
            return ("ORGRST", axis, steps, 0, speed) if self.home else ("RUN", axis, steps, speed)
        args = ["ALLORGRST" if self.home else "ALLRUN", 0]
        for axis in range(4):
            steps, speed = self.channels.get(axis, (0, 0))
            args.extend((steps, 0, speed) if self.home else (steps, speed))
        return tuple(args)

    def stop(self, op):
        if self.stop_op != "STOP":
            self.stop_op = op

    def request(self):
        if self.phase == "home_feedback":
            return (self.home.queries[self.home.index], 0)
        if self.phase in ("prepare_status", "check_enabled", "moving", "check_stop"):
            return ("ALLRunStatus", 0)
        if self.phase in ("baseline", "final"):
            return ("ALLPulse", 0)
        if self.phase in ("prepare_fault", "final_fault"):
            return ("Error_Value", 0)
        if self.phase == "prepare_limits":
            return ("SwitchStatus", 0)
        if self.phase == "enable":
            return self.select("ENABLE")
        if self.phase == "issue":
            return self.movement()
        if self.phase == "stop":
            return self.select(self.stop_op)
        raise ValueError(self.phase)

    def accept(self, result, now):
        phase = self.phase
        if phase == "home_feedback":
            if not self.stop_op and self.home.observe(result, now):
                self.homed = True
                self.after = self.home.counts
                self.phase = "done"
        elif phase == "stop":
            self.stop_sent = self.pending_op
            self.phase = "check_stop"
        elif phase in ("prepare_status", "moving", "check_stop", "check_enabled"):
            self.status = result
            if self.bus.board == "B2" and any(result[1:]):
                raise BoardError("BOARD_FAULT")
            states = result if phase == "check_stop" and self.stop_all else [result[i] for i in self.channels]
            if 4 in states:
                raise BoardError("BOARD_FAULT")
            if phase == "check_stop":
                expected = 0 if self.stop_sent == "STOP" else 1
                if all(s == expected for s in states):
                    self.confirmed = True
                    self.phase = "final"
            elif phase == "moving":
                if 0 in states:
                    raise BoardError("BOARD_FAULT")
                if all(s == 1 for s in states):
                    self.phase = "final_fault"
            elif any(s not in ((0, 1) if self.enable and phase == "prepare_status" else (1,)) for s in states):
                raise BoardError("BOARD_FAULT")
            else:
                self.phase = "prepare_fault" if phase == "prepare_status" else "ready"
        elif phase in ("prepare_fault", "final_fault"):
            faults = result if self.bus.board == "B2" else (result[i] for i in self.channels)
            if any(faults):
                raise BoardError("BOARD_FAULT")
            self.phase = "prepare_limits" if phase == "prepare_fault" else "final"
        elif phase == "prepare_limits":
            for axis, (delta, _) in self.channels.items():
                trigger = self.limits[axis]
                side = axis * 2 + (1 if delta > 0 else 0)
                if delta and result[side] == trigger:
                    raise BoardError("BOARD_FAULT")
            self.phase = "baseline"
        elif phase == "baseline":
            self.before = result
            self.phase = "enable" if self.enable else "ready"
        elif phase == "enable":
            self.phase = "check_enabled"
        elif phase == "issue":
            self.phase = "home_feedback" if self.home else "moving"
        elif phase == "final":
            if self.bus.board == "B2" and self.before is not None and result[1:] != self.before[1:]:
                raise BoardError("BOARD_FAULT")
            self.after = result
            self.phase = "done"

    def step(self, now):
        if self.error:
            return
        if self.bus.sent is not None:
            value = self.bus.poll(now)
            if value is None:
                return
            self.accept(value, now)
        if self.stop_op and self.stop_sent != self.stop_op and self.phase != "stop":
            self.confirmed = False
            self.phase = "stop"
        if self.phase in ("done", "ready"):
            return
        request = self.request()
        self.pending_op = request[0]
        if self.phase in ("issue", "enable"):
            self.issued = True
        if self.phase == "issue":
            self.move_written = True
        self.bus.begin(request, now)
