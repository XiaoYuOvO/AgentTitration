import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "firmware"))
from app.field_profile import ROUTES, checked_profile, read_only_profile
from app.field_session import FieldSession
from drivers.four_axis import FourAxisBus
from drivers.replay_uart import ReplayUart, SyringeReplayBus
from protocol.framing import FrameDecoder, encode_frame
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "firmware" / "tools"))
from field_handover import declare_field, prepare_field


def main():
    profile = read_only_profile("stdio-fixture", "at-field.1")
    for board in profile["boards"].values():
        board.update(sample="fixture", dialect="echo-csv-crlf-v1", stop_all_test="fixture")
    for name in ("X", "Y", "Z", "SYRINGE", "RACK"):
        board, axes = ROUTES[name]
        profile["axes"][name] = dict(board=board, channels=axes, directions=[1]*len(axes),
            min=-1000000, max=1000000, delta=1000000, speed=10000, trigger=0,
            wiring="fixture", direction="fixture", limit_test="fixture", stop_test="fixture",
            counter_test="fixture", calibration="fixture")
    profile.update(safe_z=0, valve=dict(evidence="fixture", outputs=[500, 1500], settle_ms=1))
    checked_profile(profile, "stdio-fixture", False)
    elapsed = lambda now, then: now - then
    buses = {name: FourAxisBus(ReplayUart(), 1, elapsed) for name in profile["boards"]}
    replay = len(sys.argv) == 2
    if replay:
        profile = json.loads(Path(sys.argv[1]).read_text())
        checked_profile(profile, "replay", True)
        buses["B2"] = SyringeReplayBus(1, elapsed)
    clock = 0
    session = FieldSession(elapsed, buses, profile, lambda pulse: clock)

    def execute(frame):
        nonlocal clock
        replies = list(session.handle(frame, clock))
        while session.query or session.transaction:
            clock += 1
            replies.extend(session.tick(clock))
        return replies

    class Maintenance:
        number = 0
        def send(self, op, data):
            self.number = 0 if op == "SYNC" else self.number + 1
            self.reply = execute(("Q", self.number, op, data))[-1]
        def expect(self, kind, number, code):
            assert self.reply[:3] == (kind, number, code), self.reply
            return self.reply[3]
        def query(self, op, data):
            self.send(op, data)
            return self.expect("R", self.number, "OK").split(",")
        def set_valve(self, outlet, settle, version):
            self.query("VALVE", "%d,%d,%s" % (outlet, settle, version))

    if not replay:
        snapshot = json.loads(sys.stdin.buffer.readline())
        prepare_field(Maintenance(), "stdio-fixture", profile, {name: 0 for name in profile["axes"]}, 1500)
        session.disconnect()
        declaration = declare_field(Maintenance(), "stdio-fixture", snapshot, "host-fixture", 1500)
        session.disconnect()
        print(json.dumps(declaration), flush=True)
    decoder = FrameDecoder(session.frame_limit)
    for line in sys.stdin.buffer:
        if replay and line.strip() == b"DISCONNECT":
            session.disconnect()
            continue
        for frame in decoder.push(line):
            for reply in execute(frame):
                sys.stdout.buffer.write(encode_frame(reply, session.frame_limit))
            sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
