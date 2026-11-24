import binascii
import hashlib
from pathlib import Path
import secrets
import time

from device_files import fingerprint

ROOT = Path(__file__).resolve().parents[1]
FILES = ("protocol/framing.py", "app/session.py", "tools/repl_probe_link.py")
RUN = """
session = DiagnosticSession(512, 3000, time.ticks_diff)
link = ReplProbeLink(FrameDecoder(512), session, encode_frame)
print("AT-BENCH-READY")
start = time.ticks_ms()
count = 0
while count < 14 and time.ticks_diff(time.ticks_ms(), start) < 15000:
    count += link.step()
"""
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
            exchange(packet, ["AT1|R|0|OK|NONE,N,SW,%s,at-diag.1,1,%d,SYNCED,UNARMED,%d,"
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
        checks = [(3, "CAPS|00", "0,1,PLATFORM,NONE,0,0,0,0,0,0,?,?,?,?,?,0"),
                  (4, "CAPS|11", "11,-1,PAR_SYRINGE_WATER,NONE,0,0,0,0,0,0,?,?,?,?,?,0"),
                  (5, "STATE|PLATFORM", "6,1,NONE,?,NONE,?,NONE,?,0"),
                  (6, "STATE|VALVE", "6,1,NONE,?,?,UNKNOWN,?,0,0,NONE")]
        for number, query, data in checks:
            exchange(wire("AT1|Q|%d|%s" % (number, query)),
                     ["AT1|A|%d|REGISTERED|-" % number, "AT1|R|%d|OK|NONE,N,SW,%s" % (number, data)])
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
