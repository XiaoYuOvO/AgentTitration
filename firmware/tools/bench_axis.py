import secrets
import time

import serial

from boot_check import receive, request
from windows_device import verify_binding


class AxisSession:
    def __init__(self, link):
        self.link = link
        self.number = 0
        self.trace = []

    def send(self, op, data):
        if op != "SYNC":
            self.number += 1
        self.trace.append(request(self.link, self.number, op, data))
        return self.number

    def read(self):
        frame, raw = receive(self.link, time.monotonic() + 2)
        self.trace.append(raw)
        return frame[1:]

    def expect(self, kind, number, code):
        reply = self.read()
        if reply[:3] != [kind, str(number), code]:
            raise ValueError("联调回复不符: %r" % (reply,))
        return reply[3]

    def begin(self, op, data):
        number = self.send(op, data)
        self.expect("A", number, "REGISTERED")
        return number

    def query(self, op, data):
        return self.expect("R", self.begin(op, data), "OK").split(",")


def run_axis(port, instance, resource, steps, stop):
    if resource not in ("X", "Y", "Z", "CAMERA", "RACK", "SYRINGE", "WATER", "UV") or not 1 <= abs(steps) <= 1000:
        raise ValueError("单轴需要有效资源及 1 至 1000 个有限脉冲。")
    with serial.Serial(port, 115200, timeout=0.1, write_timeout=1, exclusive=True) as link:
        verify_binding(port, instance)
        session = AxisSession(link)
        challenge = secrets.token_hex(16)
        session.send("SYNC", challenge)
        snapshot = session.expect("R", 0, "OK").split(",")
        if snapshot[:9] != ["NONE", "N", "SW", challenge, "at-bench.1", "1", "0", "SYNCED", "UNARMED"]:
            raise ValueError("单轴调试需要新启动的 RAM 模拟双板。")
        query = session.query
        for board in ("B1", "B2"):
            query("ENABLE", board)
        for name in (("X", "Y", "Z") if resource in ("X", "Y") else (resource,)):
            version = query("STATE", name)[4]
            query("REF", "%s,%d,%s" % (name, 1000 if name == "SYRINGE" else 0, version))
        query("ARM", query("STATE", "SYSTEM")[3] + ",1")
        before = query("STATE", resource)
        version = before[4]
        if resource in ("X", "Y"):
            group = query("STATE", "PLATFORM")[4]
            op, data = "MXY", "%d,%d,100,100,%s,2000" % (steps if resource == "X" else 0, steps if resource == "Y" else 0, group)
        elif resource in ("WATER", "UV", "SYRINGE"):
            valve = query("VALVE", "1500,10," + query("STATE", "VALVE")[4])[3] if resource == "SYRINGE" else "0"
            op, data = "PMOVE", "%s,%d,100,%s,%s,2000" % (resource, steps, version, valve)
        else:
            op = {"Z": "MZ", "CAMERA": "CMOVE", "RACK": "RMOVE"}[resource]
            data = "%d,100,%s,2000" % (steps, version)
        number = session.begin(op, data)
        if stop:
            time.sleep(0.02)
            control = session.begin("HALT", "%d,0" % number)
            terminal = session.expect("R", number, "HALTED")
            halted = session.expect("R", control, "OK")
            if "HOLD,CONFIRMED,CONFIRMED," not in halted or not halted.endswith(";" + terminal):
                raise ValueError("双板停止或原目标结果不符。")
        else:
            terminal = session.expect("R", number, "OK")
        result = ",".join(query("RESULT", str(number)))
        if result != "NONE,N,SW;%d,%s,TERMINAL,%s;%s" % (number, op, "HALTED" if stop else "OK", terminal):
            raise ValueError("结果复核与原运动不符。")
        after = query("STATE", resource)
        delta = int(after[7]) - int(before[7])
        expected = 0 <= delta / steps < 1 if stop else delta == steps
        if int(after[6]) - int(before[6]) != delta or not expected:
            raise ValueError("参考位置与模拟板计数不符。")
        state = query("STATE", "SYSTEM")
        if not stop:
            query("DISARM", state[3])
        elif state[4:6] != ["HOLD", "0"]:
            raise ValueError("停止后许可未撤销。")
        return {"instance_id": instance, "resource": resource, "requested_steps": steps, "executed_steps": delta,
                "stopped": stop, "hardware_verified": False, "transcript": session.trace}
