import argparse
import json
import sys
import time
from pathlib import Path

import serial

from windows_device import verify_binding
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.bench_session import BenchSession
from protocol.framing import FrameDecoder, encode_frame


def serve(port, instance, trace):
    if not instance.upper().startswith("COM0COM\\PORT\\"):
        raise ValueError("主机双板测试需要 com0com 虚拟串口。")
    verify_binding(port, instance)
    session = BenchSession(lambda now, then: now - then)
    decode = FrameDecoder(session.frame_limit)
    with serial.Serial(port, 115200, timeout=0.005, write_timeout=1) as link, trace.open("x", encoding="utf8") as log:
        verify_binding(port, instance)
        while True:
            now = time.monotonic_ns() // 1000000
            replies = list(session.tick(now))
            for frame in decode.push(link.read(link.in_waiting or 1)):
                if isinstance(frame, ValueError):
                    replies.extend(session.lose_sync(frame.reason, frame.received))
                else:
                    print(json.dumps(frame), file=log)
                    replies.extend(session.handle(frame, now))
            for reply in replies:
                print(json.dumps(reply), file=log)
                link.write(encode_frame(reply, session.frame_limit))
            if replies:
                log.flush()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", required=True)
    parser.add_argument("--instance-id", required=True)
    parser.add_argument("--trace", type=Path, required=True)
    args = parser.parse_args()
    serve(args.port, args.instance_id, args.trace)
