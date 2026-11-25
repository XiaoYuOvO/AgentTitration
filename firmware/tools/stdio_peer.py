import json
import queue
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from runtime import simulate
from transport.lines import Lines


def run(session):
    messages = queue.Queue()

    def read():
        for line in sys.stdin.buffer:
            messages.put(line)
        messages.put(None)

    threading.Thread(target=read, daemon=True).start()
    lines = Lines(1024)
    while True:
        try:
            block = messages.get(timeout=0.001)
        except queue.Empty:
            block = b""
        if block is None:
            return
        now = time.monotonic_ns() // 1000000
        if block == b"DISCONNECT\n":
            session.disconnect(now)
            lines.clear()
            continue
        lines.feed(block)
        output = session.poll(now)
        while lines.ready and session.can_receive():
            output += session.receive(lines.ready.pop(0), now)
        if output:
            sys.stdout.buffer.write(output)
            sys.stdout.buffer.flush()


if __name__ == "__main__":
    run(
        simulate(
            json.loads((ROOT / "config/hardware.json").read_text()), lambda now, then: now - then
        )
    )
