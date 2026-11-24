from app.bench_motion import require


ROUTES = {"X": ("B1", (0, 1)), "Y": ("B1", (2,)), "Z": ("B1", (3,)),
          "SYRINGE": ("B2", (0,)), "WATER": ("B2", (1,)), "CAMERA": ("B2", (2,)), "RACK": ("B2", (3,))}


def integer(value, low, high):
    return type(value) is int and low <= value <= high


def checked_profile(profile, instance, replay):
    require(profile["instance"] == instance and profile["identity"] == ("at-replay.1" if replay else "at-field.1"))
    require(integer(profile["version"], 1, 2147483647))
    boards = profile["boards"]
    require(set(boards) == {"B1", "B2"})
    for item in boards.values():
        require(integer(item["address"], 0, 65534) and item["baud"] in (4800, 9600, 19200, 38400, 57600, 115200))
    axes = profile["axes"]
    if not replay:
        require("WATER" not in axes, "UNSUPPORTED")
    if axes:
        require(all(b.get("stop_all_test") and b.get("sample") and b.get("dialect") == "echo-csv-crlf-v1" for b in boards.values()))
    for name, a in axes.items():
        require(name in ROUTES)
        board, channels = ROUTES[name]
        require(a["board"] == board and tuple(a["channels"]) == channels)
        require(len(a["directions"]) == len(channels) and all(v in (-1, 1) for v in a["directions"]))
        require(integer(a["min"], -2147483647, 2147483647) and integer(a["max"], a["min"] + 1, 2147483647))
        require(integer(a["delta"], 1, a["max"] - a["min"]) and integer(a["speed"], 1, 2147483647))
        require(a["trigger"] in (0, 1) and integer(a.get("home", 0), -a["delta"], a["delta"]))
        require(all(a.get(k) for k in ("wiring", "direction", "limit_test", "stop_test", "counter_test", "calibration")))
        require(boards[board].get("dialect") == "echo-csv-crlf-v1" and boards[board].get("sample"))
    valve = profile.get("valve")
    if valve:
        require(valve.get("evidence") and len(valve["outputs"]) >= 2 and all(integer(v, 1, 19999) for v in valve["outputs"]))
        require(integer(valve["settle_ms"], 1, 60000))
    groups = {"PAR_MOVE_WATER": ("X", "Y", "Z", "WATER"), "PAR_SYRINGE_WATER": ("SYRINGE", "WATER")}
    for name, evidence in profile["groups"].items():
        require(name in groups and evidence and all(r in axes for r in groups[name]))
    if "X" in axes or "Y" in axes:
        require("Z" in axes and integer(profile["safe_z"], axes["Z"]["min"], axes["Z"]["max"]))
    return profile


def read_only_profile(instance, identity):
    return {"identity": identity, "instance": instance, "version": 1,
            "boards": {b: {"address": 1, "baud": 115200} for b in ("B1", "B2")}, "axes": {}, "groups": {}}
