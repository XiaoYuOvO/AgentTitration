from at1.wire import fields, require


PAGES = (
    "PLATFORM",
    "X",
    "Y",
    "Z",
    "SYRINGE",
    "WATER",
    "UV",
    "CAMERA",
    "RACK",
    "VALVE",
    "PAR_MOVE_WATER",
    "PAR_SYRINGE_WATER",
)


def ping(s, record, now, marker):
    require(marker == "-")
    s.last_live = now
    return fields("NONE,N,SW", s.device.version, 3000)


def caps(s, record, now, page):
    require(0 <= page < len(PAGES))
    name = PAGES[page]
    profile = s.device.profile
    base = fields("NONE,N,SW", page, page + 1 if page + 1 < len(PAGES) else -1, name)
    axes = (
        [profile.axes.get(n) for n in ("X", "Y", "Z")]
        if name == "PLATFORM"
        else [profile.axes.get(name)]
    )
    if all(axes):
        axis = axes[0]
        home = (
            (profile.home_search(axis), profile.z_home_park_steps if name == "Z" else 0, axis.home_margin)
            if len(axes) == 1 and axis.home_direction else ()
        )
        return fields(
            base,
            "STEP",
            1,
            int(all(a.home_direction for a in axes)),
            int(profile.can_abort(name)),
            1,
            1,
            1,
            min(a.lower for a in axes),
            max(a.upper for a in axes),
            min(a.max_delta for a in axes),
            1,
            min(a.speed for a in axes),
            1,
            *home,
        )
    if name == "VALVE" and profile.valves:
        return fields(
            base,
            "US",
            1,
            0,
            0,
            1,
            0,
            0,
            min(profile.valves),
            max(profile.valves),
            None,
            None,
            None,
            1,
        )
    return fields(base, "NONE", 0, 0, 0, 0, 0, 0, None, None, None, None, None, 0)


def state(s, record, now, resource):
    d = s.device
    base = fields("NONE,N,SW", d.version)
    if resource == "SYSTEM":
        return fields(
            base,
            d.mode,
            int(d.armed),
            "SYNCED",
            s.number,
            *d.slots(),
            max(0, 3000 - s.elapsed(now, s.last_live)),
            d.fault,
        )
    if resource == "PLATFORM":
        return fields(base, d.platform, *d.coordinates(), int(d.safe_z()))
    if resource == "VALVE":
        return fields(
            base,
            d.valve_version,
            "NONE",
            None,
            None,
            "UNKNOWN",
            d.output,
            int(d.busy(resource)),
            0,
            d.fault,
        )
    axis = d.profile.axes.get(resource)
    require(axis, "UNSUPPORTED")
    count = axis.counts[0] if axis.counts is not None else None
    return fields(
        base,
        axis.version,
        axis.reference,
        axis.position,
        count,
        "COMMAND" if count is not None else "UNKNOWN",
        None,
        int(d.busy(resource)),
        max(0, s.elapsed(now, axis.updated)),
        d.fault,
    )


def result(s, record, now, target):
    item = s.device.find(target)
    require(item is not None, "RESULT_EXPIRED")
    if item.result:
        return (
            "NONE,N,SW;"
            + fields(target, item.op, "TERMINAL", item.result.code)
            + ";"
            + item.result.data
        )
    return (
        "NONE,N,SW;"
        + fields(target, item.op, "HALTING" if s.device.control else "RUNNING", "NONE")
        + ";"
        + s.device.progress(item)
    )


COMMANDS = (
    ("PING", "t", ping),
    ("CAPS", "u", caps),
    ("STATE", "t", state),
    ("RESULT", "u", result),
)
