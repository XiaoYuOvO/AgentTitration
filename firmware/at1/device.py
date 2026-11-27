from at1.wire import fields, require
from devices.operations import Done, Job
from at1.stopping import Stopping


class Device:
    def __init__(self, profile, boards, valve, elapsed):
        self.profile, self.boards, self.valve, self.elapsed = profile, boards, valve, elapsed
        self.version = self.platform = self.valve_version = 1
        self.mode, self.fault, self.armed = "UNARMED", "NONE", False
        self.enabled = set()
        self.output = self.job = self.motion = self.control = None
        self.terminal = self.stopped = self.prior_control = None
        self.now = 0

    def revoke(self):
        if self.armed:
            self.version += 1
        self.armed = False
        if self.mode == "IDLE":
            self.mode = "UNARMED"

    def changed(self):
        self.version += 1
        return fields("NONE,F,SW", self.version, self.mode)

    def available(self):
        require(self.job is None and self.control is None, "BUSY")

    def safe_z(self, maximum=0):
        z = self.profile.axes.get("Z")
        return (z is not None and z.position is not None and z.lower <= z.position <= maximum <= z.upper
                and z.reference in ("MANUAL", "HOME"))

    def coordinates(self):
        result = []
        for name in ("X", "Y", "Z"):
            a = self.profile.axes.get(name)
            result.extend((a.reference, a.position) if a else ("NONE", None))
        return result

    def permit(self, timeout):
        self.available()
        require(self.mode == "IDLE" and self.armed, "NOT_ARMED")
        require(0 < timeout <= 60000, "OUT_OF_RANGE")

    def busy(self, resource):
        if not self.motion:
            return False
        return any(a.name == resource for a in self.motion.axes) or (
            resource == "VALVE" and not self.motion.axes
        )

    def slots(self):
        active = self.job.record if self.job and self.motion else None
        stop = self.control.record if self.control else None
        return (
            active.number if active else 0,
            active.op if active else "NONE",
            int(bool(active)),
            self.terminal.number if self.terminal else 0,
            stop.number if stop else 0,
            stop.op if stop else "NONE",
        )

    def find(self, number):
        for r in (
            self.job.record if self.job else None,
            self.control.record if self.control else None,
            self.control.upgraded if self.control else None,
            self.terminal,
            self.stopped,
            self.prior_control,
        ):
            if r and r.number == number:
                return r

    def progress(self, record):
        if self.motion and self.job.record is record:
            return self.motion.snapshot()
        if self.control:
            return self.control.snapshot(record)
        return "NONE,U,UNKNOWN"

    def schedule(self, record, iterator, now, timeout, motion=None):
        self.available()
        self.job = Job(record, iterator, now, timeout, self.elapsed)
        self.motion = motion
        if motion:
            self.mode = "RUNNING"
            self.version += 1

    def finish(self, job, result):
        self.job = None
        if self.motion:
            self.terminal = job.record
            self.motion = None
            self.version += 1
            self.mode = "IDLE" if self.armed else "HOLD"
        return job.record.finish(result)

    def poll(self, now):
        self.now = now
        for board in self.boards.values():
            link = board.link
            if link.expired and link.request:
                try:
                    link.poll(now)
                except (OSError, ValueError):
                    pass
        if self.control:
            return self.control.advance(now)
        job = self.job
        if not job:
            return b""
        try:
            result = job.advance(now)
            return self.finish(job, result) if result else b""
        except (ValueError, OSError) as exc:
            if job.record.op in ("PROBE", "REF", "RECOVER"):
                if job.step and hasattr(job.step, "board"):
                    link = job.step.board.link
                    if link.request is not None:
                        link.expired = True
                job.iterator.close()
                return self.finish(job, Done(fields(str(exc), "N,SW"), "REJECTED"))
            self.fault = str(exc)
            if job.record.op == "HOME" and self.motion:
                self.motion.home_sample.freeze(self.fault, self.elapsed(now, job.start))
            self.revoke()
            self.begin_stop(None, now, self.fault)
            return b""

    def begin_stop(self, record, now, reason):
        self.control = Stopping(self, record, reason, now)
