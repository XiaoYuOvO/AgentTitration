import binascii
import hashlib
import json
from pathlib import Path
import secrets
import time

ROOT = Path(__file__).resolve().parents[1]
FILES = ("protocol/framing.py", "app/session.py")
RUN = """
import select, sys, time
decoder = FrameDecoder(512)
session = DiagnosticSession(512, 3000)
poll = select.poll()
poll.register(sys.stdin, select.POLLIN)
def send(frames):
    for frame in frames:
        sys.stdout.buffer.write(encode_frame(frame, 512))
print("AT-BENCH-READY")
start = time.ticks_ms()
count = 0
while count < 10 and time.ticks_diff(time.ticks_ms(), start) < 15000:
    send(session.tick(time.ticks_ms(), time.ticks_diff))
    if poll.poll(10):
        for frame in decoder.push(sys.stdin.read(1).encode()):
            if isinstance(frame, FrameError):
                send(session.lose_sync(frame.reason, frame.received))
            else:
                send(session.handle(frame, time.ticks_ms()))
            count += 1
"""
FINGERPRINT = """
import os, hashlib, binascii, json
def fingerprint(path, rows):
    for name, kind, *rest in os.ilistdir(path):
        full = path.rstrip('/') + '/' + name
        if kind == 0x4000:
            rows[full] = None
            fingerprint(full, rows)
        elif kind == 0x8000:
            h = hashlib.sha256()
            with open(full, 'rb') as f:
                while True:
                    chunk = f.read(512)
                    if not chunk:
                        break
                    h.update(chunk)
            rows[full] = binascii.hexlify(h.digest()).decode()
        else:
            raise ValueError(full)
rows = {}
fingerprint('/', rows)
print(json.dumps(rows))
"""


def fingerprint(board):
    output, errors = board.exec_raw("exec(%r, {})" % FINGERPRINT, timeout=5)
    if errors:
        raise RuntimeError(errors.decode())
    return json.loads(output)


def wire(body):
    value = body.encode("ascii")
    return value + ("*%04X\n" % binascii.crc_hqx(value, 0xffff)).encode()


def run_probe(board):
    before = fingerprint(board)
    sources = {name: (ROOT / name).read_bytes() for name in FILES}
    program = "\n".join(source.decode("utf-8") for source in sources.values()) + "\n" + RUN
    transcript = []
    board.exec_raw_no_follow("exec(%r, {})" % program)
    stream = board.serial
    old_timeout = stream.timeout
    stream.timeout = 2
    try:
        ready = stream.read_until(b"\n", 128)
        if ready.rstrip(b"\r\n") != b"AT-BENCH-READY":
            raise RuntimeError("RAM 测试未启动: %r" % ready)

        def exchange(packet, expected, split=False):
            if split:
                stream.write(packet[:9])
                time.sleep(0.02)
                stream.write(packet[9:])
            else:
                stream.write(packet)
            received = []
            for body in expected:
                raw = stream.read_until(b"\n", 512)
                if raw != wire(body):
                    raise RuntimeError("AT1 响应不符: %r，期望 %r" % (raw, wire(body)))
                received.append(raw.decode("ascii"))
            transcript.append({"sent": packet.decode("ascii"), "received": received})

        def error(reason, received, expected, version):
            return ["AT1|E|0|ERROR|%s,%s,%d,%d" % (reason, received, expected, version)]

        def sync(last_id, version):
            challenge = secrets.token_hex(16)
            packet = wire("AT1|Q|0|SYNC|" + challenge)
            exchange(packet, ["AT1|R|0|OK|NONE,N,SW,%s,at-bench.1,1,%d,SYNCED,UNARMED,%d,"
                              "0,NONE,0,0,0,NONE,512,2,3000,60000" % (challenge, last_id, version)], split=True)

        ping = wire("AT1|Q|1|PING|-")
        exchange(ping, error("NEED_SYNC", 1, 1, 1))
        sync(0, 2)
        reply = ["AT1|A|1|REGISTERED|-", "AT1|R|1|OK|NONE,N,SW,2,3000"]
        exchange(ping + ping, reply + reply)
        exchange(ping[:-5] + b"0000\n", error("BAD_CRC", "?", 2, 3))
        exchange(wire("AT1|Q|2|PING|-"), error("NEED_SYNC", 2, 2, 3))
        sync(1, 4)
        exchange(wire("AT1|Q|2|PING|-"), ["AT1|A|2|REGISTERED|-", "AT1|R|2|OK|NONE,N,SW,4,3000"])
        exchange(wire("AT1|Q|4|PING|-"), error("SEQUENCE_GAP", 4, 3, 5))
        sync(2, 6)
        out, errors = board.follow(timeout=3)
        if out or errors:
            raise RuntimeError("RAM 测试退出异常: %r" % (out + errors))
    except BaseException:
        stream.write(b"\x03")
        raise
    finally:
        stream.timeout = old_timeout
    after = fingerprint(board)
    if before != after:
        raise RuntimeError("RAM 测试前后板上文件清单或摘要变化。")
    return {"firmware_sources": {name: hashlib.sha256(data).hexdigest() for name, data in sources.items()},
            "board_files_sha256": after, "transcript": transcript,
            "tx_sha256": hashlib.sha256("".join(row["sent"] for row in transcript).encode("ascii")).hexdigest(),
            "rx_sha256": hashlib.sha256("".join(line for row in transcript for line in row["received"]).encode("ascii")).hexdigest()}
