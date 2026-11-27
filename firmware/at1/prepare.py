from at1.wire import fields, require
from devices.operations import Done


def arm(s, r, now, version, profile):
    d = s.device
    d.available()
    require(version == d.version and profile == d.profile.version, "VERSION_MISMATCH")
    require(d.mode == "UNARMED" and d.enabled and d.fault == "NONE", "INVALID_STATE")
    d.armed, d.mode = True, "IDLE"
    return d.changed()


def disarm(s, r, now, version):
    d = s.device
    d.available()
    require(version == d.version, "VERSION_MISMATCH")
    d.revoke()
    return d.changed()


def recover(s, r, now, version, profile):
    d = s.device
    d.available()
    require(version == d.version and profile == d.profile.version, "VERSION_MISMATCH")
    require(d.mode in ("HOLD", "FAULT"), "INVALID_STATE")
    if d.mode == "FAULT":
        d.schedule(r, recover_boards(d), now, 2000)
        return
    d.mode = "UNARMED"
    return d.changed()


def recover_boards(d):
    for board in d.boards.values():
        states = yield board.query("ALLRunStatus")
        faults = yield board.query("Error_Value")
        require(not any(states) and not any(faults), "BOARD_FAULT")
    d.fault, d.mode = "NONE", "UNARMED"
    yield Done(d.changed())


def probe_steps(d, board, now):
    states = yield board.query("ALLRunStatus")
    counts = yield board.query("ALLPulse")
    for axis in d.profile.axes.values():
        if axis.board == board.name and axis.counts is not None:
            actual = tuple(counts[i] for i in axis.channels)
            if axis.counts != actual:
                axis.reset_reference(now)
                d.version += 1
                if axis.name in ("X", "Y", "Z"):
                    d.platform += 1
    require(all(v in (0, 1, 2, 3, 4) for v in states), "BOARD_PROTOCOL")
    active = any(v in (2, 3) for v in states)
    status = "FAULT" if 4 in states else "RUNNING" if active else "IDLE"
    errors = (yield board.query("Error_Value")) if d.mode == "FAULT" else ()
    yield Done(
        fields(
            "NONE,N,BOARD",
            d.version,
            board.name,
            status,
            "COMMAND",
            *((counts if len(counts) == 5 else counts + (None,)) + tuple(errors)),
        )
    )


def probe(s, r, now, name, timeout):
    d = s.device
    require(name in d.boards and 0 < timeout <= 60000)
    d.schedule(r, probe_steps(d, d.boards[name], now), now, timeout)


def enable_steps(d, board, channels):
    states = yield board.query("ALLRunStatus")
    faults = yield board.query("Error_Value")
    if any(faults) or any(
        state not in ((0, 1) if i in channels else (0,)) for i, state in enumerate(states)
    ):
        yield Done(fields("BOARD_FAULT", "N,SW"), "REJECTED")
        return
    yield board.select("ENABLE", channels)
    states = yield board.query("ALLRunStatus")
    require(all(states[i] == 1 for i in channels), "BOARD_FAULT")
    require(all(state == 0 for i, state in enumerate(states) if i not in channels), "BOARD_FAULT")
    d.enabled.add(board.name)
    d.version += 1
    yield Done(fields("NONE,F,BOARD", d.version, board.name, "CONFIRMED"))


def enable(s, r, now, name):
    d = s.device
    require(name in d.boards and d.mode == "UNARMED", "INVALID_STATE")
    channels = tuple(i for a in d.profile.axes.values() if a.board == name for i in a.channels)
    require(channels, "UNSUPPORTED")
    d.schedule(r, enable_steps(d, d.boards[name], channels), now, 1500)


def reference_steps(d, axis, position, now):
    board = d.boards[axis.board]
    states = yield board.query("ALLRunStatus")
    counts = yield board.query("ALLPulse")
    require(all(states[i] == 1 for i in axis.channels), "BOARD_FAULT")
    axis.reference, axis.position = "MANUAL", position
    axis.counts = tuple(counts[i] for i in axis.channels)
    axis.touch(now)
    if axis.name in ("X", "Y", "Z"):
        d.platform += 1
    d.version += 1
    yield Done(fields("NONE,F,OPERATOR", axis.version, "MANUAL", position))


def reference(s, r, now, name, position, version):
    d = s.device
    axis = d.profile.axes.get(name)
    require(axis and d.mode == "UNARMED", "INVALID_STATE")
    require(axis.version == version, "VERSION_MISMATCH")
    require(axis.lower <= position <= axis.upper, "OUT_OF_RANGE")
    d.schedule(r, reference_steps(d, axis, position, now), now, 1000)


COMMANDS = (
    ("ARM", "uu", arm),
    ("DISARM", "u", disarm),
    ("RECOVER", "uu", recover),
    ("PROBE", "tu", probe),
    ("ENABLE", "t", enable),
    ("REF", "tsu", reference),
)
