import secrets
import time

import serial

from bench_axis import AxisSession
from windows_device import verify_binding


def verify_home(session):
    challenge = secrets.token_hex(16)
    session.send("SYNC", challenge)
    state = session.expect("R", 0, "OK").split(",")
    if (len(state) != 20 or state[:9] != ["NONE", "N", "SW", challenge, "at-replay.1", "1", "0", "SYNCED", "UNARMED"]
            or state[10:13] != ["0", "NONE", "0"] or state[14:16] != ["0", "NONE"]):
        raise ValueError("归零回放需要新启动的裸板回放会话。")
    for board in ("B1", "B2"):
        session.query("ENABLE", board)
    session.query("ARM", session.query("STATE", "SYSTEM")[3] + ",1")
    elapsed = {}
    for group in ("Z", "XY"):
        start = time.monotonic()
        number = session.begin("HOME", group + ",30,1800")
        terminal = session.expect("R", number, "OK")
        duration = time.monotonic() - start
        if duration < 0.350:
            raise ValueError(group + " 归零终态早于 350 ms 稳定窗口。")
        elapsed[group] = round(duration * 1000)
        saved = ",".join(session.query("RESULT", str(number)))
        if not terminal.startswith("NONE,F,BOARD,") or saved != "NONE,N,SW;%d,HOME,TERMINAL,OK;%s" % (number, terminal):
            raise ValueError("归零终态与结果槽不一致。")
    for axis in ("X", "Y", "Z"):
        if session.query("STATE", axis)[5:9] != ["HOME", "0", "0", "COMMAND"]:
            raise ValueError("缺少归零参考：" + axis)
    number = session.begin("HOME", "XY,30,1800")
    time.sleep(0.16)
    halt = session.begin("HALT", "%d,0" % number)
    interrupted = session.expect("R", number, "UNKNOWN")
    stopped = session.expect("R", halt, "OK")
    header, _, target = stopped.partition(";")
    fields = header.split(",")
    if (not interrupted.startswith("HALT_INTERVENED,U,UNKNOWN,") or target != interrupted
            or fields[:4] != ["NONE", "F", "BOARD", str(number)]
            or fields[5:] != ["FAULT", "CONFIRMED", "CONFIRMED", "HOME", "TERMINAL", "UNKNOWN"]
            or any(session.query("STATE", axis)[5] != "UNKNOWN" for axis in ("X", "Y"))):
        raise ValueError("归零中断或双板停止依据不完整。")
    return {"elapsed_ms": elapsed, "home_interrupted": interrupted, "halt": stopped, "frames": session.trace}


def run_home(port, instance):
    with serial.Serial(port, 115200, timeout=0.1, write_timeout=1.5, exclusive=True) as link:
        verify_binding(port, instance)
        return verify_home(AxisSession(link))
