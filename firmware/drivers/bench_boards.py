CHANNELS = {"X": ("XL", "XR"), "Y": ("Y",), "Z": ("Z",), "SYRINGE": ("SYRINGE",),
            "WATER": ("WATER",), "CAMERA": ("CAMERA",), "RACK": ("RACK",), "UV": ("UV",)}
BOARD_AXES = {"B1": ("XL", "XR", "Y", "Z"), "B2": ("SYRINGE", "WATER", "CAMERA", "RACK", "UV")}


class BenchBoard:
    def __init__(self, axes, elapsed, stop_ms):
        self.counts = dict.fromkeys(axes, 0)
        self.axes = axes
        self.elapsed = elapsed
        self.stop_ms = stop_ms
        self.stopping = None
        self.enabled = False
        self.moves = {}
        self.starts = 0

    def start(self, axis, delta, now, duration):
        self.moves[axis] = (self.counts[axis], delta, now, duration)
        self.starts += 1

    def request_stop(self, now):
        if self.stopping is None:
            self.stopping = now

    def tick(self, now):
        stopping = self.stopping is not None and self.elapsed(now, self.stopping) >= self.stop_ms
        for axis in self.axes:
            move = self.moves.get(axis)
            if move is None:
                continue
            origin, delta, start, duration = move
            age = self.elapsed(now, start)
            if stopping:
                age = min(age, self.elapsed(self.stopping, start) + self.stop_ms)
            done = min(max(age, 0), duration)
            self.counts[axis] = origin + (1 if delta >= 0 else -1) * (abs(delta) * done // duration)
            if done == duration or stopping:
                del self.moves[axis]
        if stopping:
            self.stopping = None

    def stopped(self):
        return self.stopping is None and not self.moves


class BenchBoards:
    def __init__(self, elapsed):
        self.boards = {name: BenchBoard(axes, elapsed, 4 + 3 * index)
                       for index, (name, axes) in enumerate(BOARD_AXES.items())}
        self.axis_board = {axis: board for board in self.boards.values() for axis in board.axes}

    def tick(self, now):
        for board in self.boards.values():
            board.tick(now)

    def counts(self, resource):
        return tuple(self.axis_board[axis].counts[axis] for axis in CHANNELS[resource])

    def start(self, resource, delta, now, duration):
        for axis in CHANNELS[resource]:
            self.axis_board[axis].start(axis, delta, now, duration)
