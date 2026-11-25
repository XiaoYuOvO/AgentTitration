import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3] / "firmware"
sys.path[:0] = [str(ROOT), str(ROOT / "tools")]
from sampling import Client, handover
from stdio_peer import run
from runtime import simulate


class LocalLink:
    def __init__(self, session):
        self.session = session
        self.pending = b""

    @staticmethod
    def now():
        return time.monotonic_ns() // 1000000

    def write(self, data):
        self.pending += self.session.receive(data.rstrip(), self.now())

    def readline(self):
        while not self.pending:
            self.pending = self.session.poll(self.now())
            time.sleep(0.001)
        first, _, self.pending = self.pending.partition(b"\n")
        return first + b"\n"


def main():
    snapshot = json.loads(sys.stdin.buffer.readline())
    config = json.loads((ROOT / "config/hardware.json").read_text())
    config["simulation"]["axes"]["RACK"] = [-1000000, 1000000, 1000000, 10000, 0]
    session = simulate(config, lambda now, start: now - start)
    session.device.profile.identity = "at-field.1"
    client = Client(LocalLink(session))
    client.sync()
    for board in ("B1", "B2"):
        client.query("ENABLE", board)
    for axis in session.device.profile.axes:
        client.query("REF", axis + ",0,1")
    client.query("ARM", str(session.device.version) + ",1")
    client.query("VALVE", "1500,1,1")
    client.query("DISARM", str(session.device.version))
    print(json.dumps(handover(client, snapshot, "host-fixture", 1500)), flush=True)
    session.disconnect(LocalLink.now())
    run(session)


if __name__ == "__main__":
    main()
