from drivers.four_axis import BoardError


def mask(channels):
    return "".join("1" if n in channels else "0" for n in range(4))


class AxisCycle:
    def __init__(self, bus, channels, limits, enable=False, home=False):
        self.bus = bus
        self.channels = channels
        self.limits = limits
        self.enable = enable
        self.home = home
        self.before = self.after = self.status = None
        self.phase = "prepare_status"
        self.stop_op = None
        self.issued = self.confirmed = self.stop_sent = False
        self.error = None
        self.move_written = self.homed = self.stop_all = False

    def select(self, op):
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
        if self.phase in ("prepare_status", "check_enabled", "moving", "check_stop"):
            return ("ALLRunStatus", 0)
        if self.phase in ("baseline", "final"):
            return ("ALLPulse", 0)
        if self.phase in ("prepare_fault", "final_fault"):
            return ("Error_Value", 0)
        if self.phase in ("prepare_limits", "home_limits"):
            return ("SwitchStatus", 0)
        if self.phase == "enable":
            return self.select("ENABLE")
        if self.phase == "issue":
            return self.movement()
        if self.phase == "stop":
            return self.select(self.stop_op)
        raise ValueError(self.phase)

    def accept(self, result):
        phase = self.phase
        if phase == "stop":
            self.stop_sent = self.pending_op
            self.phase = "check_stop"
        elif phase in ("prepare_status", "moving", "check_stop", "check_enabled"):
            self.status = result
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
            if any(result[i] for i in self.channels):
                raise BoardError("BOARD_FAULT")
            self.phase = "prepare_limits" if phase == "prepare_fault" else ("home_limits" if self.home else "final")
        elif phase in ("prepare_limits", "home_limits"):
            for axis, (delta, _) in self.channels.items():
                trigger = self.limits[axis]
                side = axis * 2 + (1 if delta > 0 else 0)
                if delta and (result[side] == trigger) != (phase == "home_limits"):
                    raise BoardError("BOARD_FAULT")
            self.homed = phase == "home_limits"
            self.phase = "baseline" if phase == "prepare_limits" else "final"
        elif phase == "baseline":
            self.before = result
            self.phase = "enable" if self.enable else "ready"
        elif phase == "enable":
            self.phase = "check_enabled"
        elif phase == "issue":
            self.phase = "moving"
        elif phase == "final":
            self.after = result
            self.phase = "done"

    def step(self, now):
        if self.error:
            return
        if self.bus.sent is not None:
            value = self.bus.poll(now)
            if value is None:
                return
            self.accept(value)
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
