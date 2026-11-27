from at1.wire import fields


class HomeSample:
    def __init__(self, axes):
        self.group = "".join(axis.name for axis in axes)
        self.frozen = None
        self.values = {}
        self.reset("PRECHECK")

    def reset(self, stage):
        self.stage = stage
        self.values.clear()
        self.channel = None

    def freeze(self, reason, elapsed):
        if self.frozen is not None:
            return
        values = ["H1", reason, self.group, self.stage, elapsed, self.channel]
        for i in range(4):
            for key, index in (
                ("ALLRunStatus", i),
                ("SwitchStatus", 2 * i),
                ("SwitchStatus", 2 * i + 1),
                ("Error_Value", i),
                ("ALLPulse", i),
            ):
                row = self.values.get(key)
                values.append(row[index] if row is not None else None)
        self.frozen = fields(*values)
