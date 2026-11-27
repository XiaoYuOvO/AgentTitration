from at1.wire import fields, require
from devices.operations import BoardStop, Done


class Stopping:
    def __init__(self, device, record, reason, now, abort=False):
        self.record, self.reason, self.abort = record, reason, abort
        self.upgraded = None
        self.device = device
        self.start(now)

    def start(self, now):
        d = self.device
        if self.abort:
            axis = d.motion.axes[0]
            self.brakes = [BoardStop(d.boards[axis.board], now, d.elapsed, axis.channels[0])]
            d.mode = "ABORTING"
        else:
            d.revoke()
            self.brakes = [BoardStop(board, now, d.elapsed) for board in d.boards.values()]
            d.mode = "HALTING"
        d.version += 1

    def upgrade(self, record, now):
        self.upgraded, self.record = self.record, record
        self.abort = False
        self.start(now)

    def snapshot(self, record):
        d = self.device
        target = d.job.record if d.motion else None
        data = d.motion.snapshot() if target else "-"
        n = target.number if target else 0
        states = {b.board.name: b.confirmation for b in self.brakes}
        stops = fields(states.get("B1", "NOT_SENT"), states.get("B2", "NOT_SENT"))
        prefix = fields("NONE,U,UNKNOWN", n, d.version, d.mode)
        if record.op == "ABORT" and target:
            axis = d.motion.axes[0]
            return (
                fields(
                    prefix,
                    axis.name,
                    axis.version,
                    stops,
                    d.motion.deltas[0],
                    None,
                    "HALTING",
                    "NONE",
                )
                + ";"
                + data
            )
        return (
            fields(
                prefix,
                stops,
                target.op if target else "NONE",
                "HALTING" if target else "NONE",
                "NONE",
            )
            + ";"
            + data
        )

    def feedback(self, motion):
        error = None
        counts = None
        for brake in self.brakes:
            error = error or brake.error
            if motion and motion.axes and brake.board is motion.board:
                counts = brake.counts
        if motion and motion.axes and not motion.consistent_stop(counts):
            return error or "COUNT_MISMATCH", None
        return error, counts

    def finish_target(self, job, motion, counts, reason):
        if not job:
            return b"", "NONE", "-"
        job.iterator.close()
        if not motion:
            result = Done(fields(reason, "U,UNKNOWN"), "UNKNOWN")
        else:
            self.device.terminal = job.record
            partial = "ABORTED" if self.abort else "HALTED"
            data = motion.report(counts, reason, True)
            effect = data.split(",", 2)[1]
            code = "UNKNOWN" if effect == "U" else partial if reason == "NONE" else "FAILED"
            if code == "ABORTED":
                executed = data.split(",")[-1]
                if executed == str(motion.deltas[0]):
                    code = "OK"
                    data = data.replace(",P,BOARD,", ",F,BOARD,", 1)
                elif executed == "0":
                    data = data.replace(",P,BOARD,", ",N,BOARD,", 1)
            result = Done(data, code)
        return job.record.finish(result), result.code, result.data

    def control_result(self, record, header, stops, motion, target, code, data):
        if record.op == "ABORT":
            axis = motion.axes[0]
            body = fields(
                header,
                axis.name,
                axis.version,
                stops,
                motion.deltas[0],
                data.split(",")[-1],
                "TERMINAL",
                code,
            )
        else:
            body = fields(
                header,
                stops,
                target.op if target else "NONE",
                "TERMINAL" if target else "NONE",
                code if target else "NONE",
            )
        return body + ";" + (data if target else "-")

    def advance(self, now):
        for brake in self.brakes:
            brake.advance(now)
        if any(brake.job for brake in self.brakes):
            return b""
        d = self.device
        job, motion = d.job, d.motion
        measurement_error, counts = self.feedback(motion)
        reason = self.reason if self.reason != "NONE" else measurement_error or "NONE"
        if measurement_error and self.abort:
            self.reason = reason
            self.upgrade(None, now)
            return b""
        if not self.abort:
            d.enabled.clear()
        d.job = d.motion = d.control = None
        if reason != "NONE":
            d.fault = reason
        d.mode = "FAULT" if d.fault != "NONE" else ("IDLE" if self.abort and d.armed else "HOLD")
        d.version += 1
        if self.upgraded is not None and self.reason != "NONE":
            counts = None
        output, code, data = self.finish_target(job, motion, counts, reason)
        target = job.record if motion else None
        n = target.number if target else 0
        stops = {b.board.name: b.confirmation for b in self.brakes}
        feedback = fields(stops.get("B1", "NOT_SENT"), stops.get("B2", "NOT_SENT"))
        stop_error = None
        for brake in self.brakes:
            if brake.confirmation != "CONFIRMED":
                stop_error = brake.error or "STOP_UNCONFIRMED"
                break
        for record in (self.upgraded, self.record):
            if record is None:
                continue
            if record is self.upgraded:
                known = code != "UNKNOWN" and stop_error is None
                effect = ("N" if data.split(",")[-1] == "0" else "P") if known else "U"
                control_code = "FAILED" if known else "UNKNOWN"
                fault = self.reason if self.record is None else "HALT_INTERVENED"
                evidence = fields(effect, "BOARD" if known else "UNKNOWN")
                d.prior_control = record
            else:
                control_code = "UNKNOWN" if stop_error else "OK"
                fault = stop_error or "NONE"
                evidence = "U,UNKNOWN" if stop_error else "F,BOARD"
                d.stopped = record
            header = fields(fault, evidence, n, d.version, d.mode)
            body = self.control_result(record, header, feedback, motion, target, code, data)
            output += record.finish(Done(body, control_code))
        return output


def halt(s, r, now, target, version):
    d = s.device
    require(
        (target, version) == ((d.job.record.number, 0) if d.motion else (0, d.version)),
        "TARGET_MISMATCH",
    )
    if d.control:
        require(d.control.abort, "BUSY")
        d.control.upgrade(r, now)
    else:
        d.begin_stop(r, now, "NONE")


def abort(s, r, now, target):
    d = s.device
    require(not d.control, "BUSY")
    item = d.find(target)
    require(item and item.op == "PMOVE", "TARGET_MISMATCH")
    axis = d.profile.axes.get(item.args[0])
    require(axis and d.profile.can_abort(axis.name), "UNSUPPORTED")
    if item.result:
        require(item.result.code in ("OK", "ABORTED"), "INVALID_STATE")
        d.stopped = r
        return (
            fields(
                "ALREADY_TERMINAL,N,SW",
                target,
                d.version,
                d.mode,
                axis.name,
                axis.version,
                "NOT_SENT,NOT_SENT",
                item.args[1],
                item.result.data.split(",")[-1],
                "TERMINAL",
                item.result.code,
            )
            + ";"
            + item.result.data
        )
    require(d.motion and d.job.record is item, "TARGET_MISMATCH")
    d.control = Stopping(d, r, "NONE", now, True)


COMMANDS = (("HALT", "uu", halt), ("ABORT", "u", abort))
