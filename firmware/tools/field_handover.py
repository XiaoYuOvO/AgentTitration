import json
import secrets
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

PAGES = ("PLATFORM", "X", "Y", "Z", "SYRINGE", "WATER", "UV", "CAMERA", "RACK", "VALVE")


def require(value, message):
    if not value:
        raise ValueError(message)


def valid_count(text):
    digits = text[1:] if text.startswith(("-", "+")) else text
    return digits.isascii() and digits.isdigit() and -2147483648 <= int(text) <= 2147483647


def sync_field(session, version):
    nonce = secrets.token_hex(16)
    session.send("SYNC", nonce)
    s = session.expect("R", 0, "OK").split(",")
    require(len(s) == 20 and s[:6] == ["NONE", "N", "SW", nonce, "at-field.1", str(version)]
            and s[7:9] == ["SYNCED", "UNARMED"] and s[10:13] == ["0", "NONE", "0"]
            and s[14:16] == ["0", "NONE"], "设备身份、配置版本或活动槽不符。")
    session.number = int(s[6])
    for board in ("B1", "B2"):
        p = session.query("PROBE", board + ",1000")
        require(p[:3] == ["NONE", "N", "BOARD"] and p[4:7] == [board, "IDLE", "COMMAND"]
                and len(p) == 12 and all(valid_count(v) for v in p[7:11])
                and (p[11] == "?" or board == "B2" and valid_count(p[11])), "控制板静止或计数依据缺失。")


def prepare_field(session, instance, profile, positions, outlet):
    from app.field_profile import checked_profile
    checked_profile(profile, instance, False)
    axes = profile["axes"]
    require(positions and all(n in axes and type(v) is int and axes[n]["min"] <= v <= axes[n]["max"]
                              for n, v in positions.items()), "参考位置超出已验收配置。")
    boards = sorted({axes[n]["board"] for n in positions})
    require(all(n in positions for n in axes if axes[n]["board"] in boards), "需列齐本次使能板上的已验收轴。")
    valve = profile.get("valve")
    require(outlet is None or valve and outlet in valve["outputs"], "阀脉宽缺少验收依据。")
    sync_field(session, profile["version"])
    for page, name in enumerate(PAGES[1:9], 1):
        cap = session.query("CAPS", str(page))
        require(cap[5] == name and (cap[-1] == "1") == (name in axes), "设备与维护配置的轴许可不一致。")
        if name in positions:
            require(cap[7] == "1" and cap[10:13] == ["1", "1", "1"] and int(cap[13]) <= positions[name] <= int(cap[14]),
                    "设备能力与参考范围不匹配。")
    for board in boards:
        enabled = session.query("ENABLE", board)
        require(enabled[2] == "BOARD" and enabled[4:] == [board, "CONFIRMED"], "控制板使能未确认。")
    for name, position in positions.items():
        state = session.query("STATE", name)
        result = session.query("REF", "%s,%d,%s" % (name, position, state[4]))
        require(result[4:] == ["MANUAL", str(position)], "参考建立未确认。")
    if outlet is not None:
        version = session.query("STATE", "VALVE")[4]
        session.query("ARM", session.query("STATE", "SYSTEM")[3] + "," + str(profile["version"]))
        try:
            session.set_valve(outlet, valve["settle_ms"], version)
        finally:
            session.query("DISARM", session.query("STATE", "SYSTEM")[3])
    return dict(instance_id=instance, positions=positions, outlet_us=outlet)


def declare_field(session, instance, snapshot, operator, outlet):
    require(snapshot["instance_id"] == instance and snapshot["device_mode"] == "pico_field"
            and snapshot["firmware_version"] == "at-field.1" and snapshot["hardware_verified"] is True
            and snapshot["acceptance"].get("VALVE") and snapshot["acceptance"].get("SYRINGE"),
            "液路交接需要已验收的现场快照。")
    require(operator.strip() and len(operator) <= 256, "需要操作者姓名。")
    sync_field(session, snapshot["profile_version"])
    syringe = session.query("STATE", "SYRINGE")
    valve = session.query("STATE", "VALVE")
    require(syringe[5] in ("HOME", "MANUAL") and syringe[6] == "0" and syringe[8] in ("COMMAND", "ENCODER")
            and syringe[10] == "0" and syringe[12] == "NONE", "针筒空位参考或计数未确认。")
    require(500 <= outlet <= 2500 and valve[9:11] == [str(outlet), "0"] and valve[12] == "NONE", "实际阀输出与声明不符。")
    return dict(declaration_id=str(uuid.uuid4()), observed_at=datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                operator=operator, instance_id=instance, snapshot_hash=snapshot["content_hash"], profile_version=snapshot["profile_version"],
                last_received_id=session.number, syringe_empty=True, syringe_version=int(syringe[4]), syringe_counter=int(syringe[7]),
                valve_version=int(valve[4]), outlet_us=outlet)


def operate_field(args, instance):
    import sys
    import serial
    from bench_axis import AxisSession
    from windows_device import verify_binding
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

    class MaintenanceSession(AxisSession):
        def query(self, op, data):
            super().query("PING", "-")
            return super().query(op, data)

        def set_valve(self, outlet, settle, version):
            target = self.begin("VALVE", "%d,%d,%s" % (outlet, settle, version))
            until = time.monotonic() + settle / 1000 + 2
            pulse, renewed, result = None, time.monotonic(), None
            while time.monotonic() < until:
                if self.link.in_waiting:
                    kind, number, code, data = self.read()
                    if number == str(target) and kind == "R":
                        require(code == "OK" and data.split(",")[4] == str(outlet), "阀输出未确认。")
                        result = data
                    elif number == str(pulse) and kind == "R" and code == "OK":
                        pulse = None
                    else:
                        require(number == str(pulse) and kind == "A" and code == "REGISTERED", "阀等待期间收到意外回复。")
                    if result and pulse is None:
                        return
                elif pulse is None and time.monotonic() - renewed >= 0.5:
                    pulse, renewed = self.send("PING", "-"), time.monotonic()
                else:
                    time.sleep(0.005)
            raise TimeoutError("阀稳定或保活回复超时。")

    def load(path):
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))

    with serial.Serial(args.port, 115200, timeout=0.1, write_timeout=1, exclusive=True) as link:
        verify_binding(args.port, instance)
        session = MaintenanceSession(link)
        if args.action == "field-prepare":
            return prepare_field(session, instance, load(args.profile), load(args.positions), args.outlet_us)
        declaration = declare_field(session, instance, load(args.snapshot), args.operator, args.outlet_us)
        with Path(args.output).open("x", encoding="utf8") as target:
            json.dump(declaration, target, ensure_ascii=False, indent=2)
        return declaration
