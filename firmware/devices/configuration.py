import json


def read_json(name):
    with open("/config/" + name + ".json") as stream:
        return json.load(stream)


def read_mode():
    return checked_mode(read_json("runtime"))


def checked_mode(config):
    if (
        not isinstance(config, dict)
        or set(config) != {"mode", "schema_version"}
        or type(config["schema_version"]) is not int
        or config["schema_version"] != 1
        or config["mode"] not in ("field", "simulation", "passthrough")
    ):
        raise ValueError("invalid /config/runtime.json")
    return config["mode"]


class Axis:
    def __init__(self, name, board, channels, limits):
        self.name, self.board, self.channels = name, board, channels
        self.lower, self.upper, self.max_delta, self.speed, self.home = limits
        self.version = 1
        self.reference = "NONE"
        self.position = self.counts = None
        self.updated = 0

    def reset_reference(self, now):
        self.reference = "UNKNOWN"
        self.position = self.counts = None
        self.touch(now)

    def touch(self, now):
        self.updated = now
        self.version += 1


ROUTES = {
    "X": ("B1", (0, 1)),
    "Y": ("B1", (2,)),
    "Z": ("B1", (3,)),
    "SYRINGE": ("B2", (0,)),
    "WATER": ("B2", (1,)),
    "CAMERA": ("B2", (2,)),
    "RACK": ("B2", (3,)),
}


class Profile:
    def __init__(self, config, mode):
        values = config[mode]
        version = values.get("profile_version", config["profile_version"])
        if (
            type(config["schema_version"]) is not int
            or config["schema_version"] != 1
            or type(version) is not int
            or version < 1
        ):
            raise ValueError("invalid hardware configuration version")
        self.mode = mode
        self.identity = {"field": "at-field.1", "simulation": "at-replay.1"}[mode]
        self.version = version
        self.boards = config["boards"]
        if set(self.boards) != {"B1", "B2"} or any(
            not (type(b["address"]) is int and 1 <= b["address"] <= 247 and b["baud"] == 115200)
            for b in self.boards.values()
        ):
            raise ValueError("invalid motor board configuration")
        self.axes = {}
        self.valves = tuple(values["valves"])
        self.settle = values["settle_ms"]
        if (
            not all(type(p) is int and 400 <= p <= 2500 for p in self.valves)
            or type(self.settle) is not int
            or not 0 < self.settle < 60000
        ):
            raise ValueError("invalid valve configuration")
        for name, limits in values["axes"].items():
            board, channels = ROUTES[name]
            if (
                len(limits) != 5
                or not all(type(v) is int for v in limits)
                or not limits[0] < limits[1]
                or not 0 < limits[2] <= limits[1] - limits[0]
                or limits[3] <= 0
                or abs(limits[4]) > 2147483647
                or (mode == "field" and board == "B2" and name != "SYRINGE")
            ):
                raise ValueError("invalid hardware profile: " + name)
            self.axes[name] = Axis(name, board, channels, limits)
        park = values.get("z_home_park_steps", 0)
        z = self.axes.get("Z")
        if type(park) is not int or (
            park != 0 and not (z and z.home < 0 and 0 < park <= z.max_delta and z.lower <= 0 <= z.upper)
        ):
            raise ValueError("invalid Z home parking offset")
        self.z_home_park_steps = park
        self.syringe_abort = values.get("syringe_abort", False)
        if type(self.syringe_abort) is not bool or (self.syringe_abort and "SYRINGE" not in self.axes):
            raise ValueError("invalid syringe abort capability")

    def can_abort(self, name):
        return (
            self.mode == "simulation" and name in ("SYRINGE", "WATER")
        ) or (name == "SYRINGE" and self.syringe_abort)
