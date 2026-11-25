from devices.board import BoardFault, command, counters, rtu_frame


class Done:
    def __init__(self, data, code="OK"):
        self.code, self.data = code, data


class Wait:
    def __init__(self, duration):
        self.duration = duration


class Transfer:
    reply_bytes = 0

    def __init__(self, board, op, axis, args, width, compact):
        self.board, self.width, self.compact = board, width, compact
        self.packet = command(op, board.address, axis, *args)

    def decode(self, reply):
        if self.width:
            values = counters(self.packet, reply, self.width, self.compact)
            if self.compact:
                maximum = 1 if self.packet.startswith(b"#SwitchStatus,") else 4
                if any(v > maximum for v in values):
                    raise BoardFault("BOARD_PROTOCOL")
            return values
        if reply != self.packet[:-2] + b"OK\r\n":
            raise BoardFault("BOARD_REJECTED" if reply.endswith(b"NG\r\n") else "BOARD_PROTOCOL")


class TravelMode(Transfer):
    reply_bytes = 7

    def __init__(self, board):
        self.board = board
        self.packet = rtu_frame(bytes((board.address, 3, 0, 150, 0, 1)))

    def decode(self, reply):
        if reply[:3] != bytes((self.board.address, 3, 2)) or reply != rtu_frame(reply[:-2]):
            raise BoardFault("BOARD_PROTOCOL")
        return (reply[3] << 8) | reply[4]


class Controller:
    def __init__(self, name, link, address, width):
        self.name, self.link, self.address, self.width = name, link, address, width
        self.stop_channels = (0,) if name == "B2" else tuple(range(width))

    def query(self, op):
        size = self.width * 2 if op == "SwitchStatus" else self.width
        return Transfer(self, op, 0, (), size, op != "ALLPulse")

    def write(self, op, axis, *args):
        return Transfer(self, op, axis, args, 0, False)

    def select(self, op, axes):
        if len(axes) == 1:
            return self.write(op, axes[0])
        mask = "".join("1" if i in axes else "0" for i in range(self.width))
        return self.write(op, 0, mask)


class Job:
    def __init__(self, record, iterator, now, timeout, elapsed):
        self.record, self.iterator, self.elapsed = record, iterator, elapsed
        self.start, self.timeout = now, timeout
        self.step = None
        self.since = now

    def advance(self, now):
        if self.elapsed(now, self.start) >= self.timeout:
            raise BoardFault("EXECUTION_TIMEOUT")
        value = None
        if isinstance(self.step, Transfer):
            raw = self.step.board.link.poll(now)
            if raw is None:
                return None
            value = self.step.decode(raw)
        elif isinstance(self.step, Wait) and self.elapsed(now, self.since) < self.step.duration:
            return None
        self.step = self.iterator.send(value)
        self.since = now
        if isinstance(self.step, Transfer):
            self.step.board.link.begin(
                self.step.packet,
                now,
                min(250, self.timeout - self.elapsed(now, self.start)),
                self.step.reply_bytes,
            )
        elif isinstance(self.step, Done):
            self.iterator.close()
            return self.step
        return None


class BoardStop:
    def __init__(self, board, now, elapsed, pause_axis=None):
        self.board = board
        self.counts = None
        self.confirmation = "UNKNOWN"
        self.error = None
        self.job = Job(None, self.sequence(pause_axis), now, 1200, elapsed)

    def sequence(self, pause_axis):
        board = self.board
        board.link.abandon()
        if pause_axis is None:
            axes = board.stop_channels
            yield board.select("STOP", axes)
        else:
            yield board.write("PAUSE", pause_axis)
        states = yield board.query("ALLRunStatus")
        stopped = (
            not any(states)
            if pause_axis is None
            else states[pause_axis] == 1 and all(v in (0, 1) for v in states)
        )
        if not stopped:
            raise BoardFault("STOP_UNCONFIRMED")
        self.confirmation = "CONFIRMED"
        if pause_axis is not None:
            faults = yield board.query("Error_Value")
            if any(faults):
                raise BoardFault("BOARD_FAULT")
        self.counts = yield board.query("ALLPulse")
        yield Done("")

    def advance(self, now):
        if self.job:
            try:
                if self.job.advance(now):
                    self.job = None
            except (ValueError, OSError) as exc:
                self.error, self.job = str(exc), None
