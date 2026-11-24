import binascii
import secrets
import time

import serial

from windows_device import canonical_id, connected_ports, verify_binding


def request(link, number, operation, data):
    body = ("AT1|Q|%d|%s|%s" % (number, operation, data)).encode("ascii")
    packet = body + ("*%04X\n" % binascii.crc_hqx(body, 0xffff)).encode()
    if link.write(packet) != len(packet):
        raise IOError("启动核对请求短写。")
    return packet.decode("ascii")


def receive(link, deadline):
    line = bytearray()
    while time.monotonic() < deadline:
        byte = link.read(1)
        if not byte:
            continue
        line.extend(byte)
        if len(line) > 512:
            raise ValueError("板端返回超长行。")
        if byte == b"\n":
            body, crc = bytes(line[:-1]).removesuffix(b"\r").rsplit(b"*", 1)
            if crc != ("%04X" % binascii.crc_hqx(body, 0xffff)).encode():
                raise ValueError("板端返回 CRC 无效。")
            fields = body.decode("ascii").split("|")
            if len(fields) != 5 or fields[0] != "AT1":
                raise ValueError("板端信封无效。")
            return fields, line.decode("ascii")
    raise TimeoutError("等待板端 AT1 回复超时。")


def inspect_protocol(link, firmware, fresh):
    challenge = secrets.token_hex(16)
    transcript = []
    sent = request(link, 0, "SYNC", challenge)
    deadline = time.monotonic() + 1.5
    while True:
        fields, raw = receive(link, deadline)
        values = fields[4].split(",")
        if fields[1:4] == ["R", "0", "OK"] and values[:4] == ["NONE", "N", "SW", challenge]:
            break
    if (len(values) != 20 or values[4:6] != [firmware, "1"] or values[7:9] != ["SYNCED", "UNARMED"] or
            values[10:16] != ["0", "NONE", "0", "0", "0", "NONE"] or
            [value.lstrip("0") for value in values[16:20]] != ["512", "2", "3000", "60000"]):
        raise ValueError("握手版本或启动状态不符。")
    last_id = int(values[6])
    if fresh and last_id != 0:
        raise ValueError("复位后请求编号未回到零。")
    transcript.append({"sent": sent, "received": [raw]})

    def query(operation, data):
        nonlocal last_id
        last_id += 1
        number = str(last_id)
        sent = request(link, last_id, operation, data)
        deadline = time.monotonic() + 1.5
        ack, ack_raw = receive(link, deadline)
        result, reply_raw = receive(link, deadline)
        if ack[1:] != ["A", number, "REGISTERED", "-"] or result[1:4] != ["R", number, "OK"]:
            raise ValueError("登记或终态与查询不符。")
        payload = result[4].split(",")
        if payload[:3] != ["NONE", "N", "SW"]:
            raise ValueError("查询结果头无效。")
        transcript.append({"sent": sent, "received": [ack_raw, reply_raw]})
        return payload[3:]

    ping = query("PING", "-")
    if len(ping) != 2 or int(ping[1]) <= 0:
        raise ValueError("启动保活无效。")
    state = query("STATE", "SYSTEM")
    if (len(state) != 13 or state[:5] != [ping[0], "UNARMED", "0", "SYNCED", str(last_id)] or
            state[5:11] != ["0", "NONE", "0", "0", "0", "NONE"] or state[-1] != "NONE"):
        raise ValueError("系统报告的活动槽或运动许可无效。")
    resources = ("PLATFORM", "X", "Y", "Z", "SYRINGE", "WATER", "UV", "CAMERA", "RACK", "VALVE",
                 "PAR_MOVE_WATER", "PAR_SYRINGE_WATER")
    for page, resource in enumerate(resources):
        caps = query("CAPS", str(page))
        next_page = page + 1 if page + 1 < len(resources) else -1
        if caps != [str(page), str(next_page), resource, "NONE", *(["0"] * 6), *(["?"] * 5), "0"]:
            raise ValueError("能力页未按诊断配置关闭: " + resource)
    return {"firmware_version": firmware, "last_id_at_sync": int(values[6]), "mode": state[1],
            "capability_pages": len(resources), "transcript": transcript}


def verify_running(instance, firmware, fresh=False):
    deadline = time.monotonic() + 18
    last_error = None
    while time.monotonic() < deadline:
        ports = [row["port"] for row in connected_ports() if row["instance_id"] == canonical_id(instance)]
        if len(ports) == 1:
            try:
                with serial.Serial(ports[0], 115200, timeout=0.1, write_timeout=1, exclusive=True) as link:
                    verify_binding(ports[0], instance)
                    return {"port": ports[0], **inspect_protocol(link, firmware, fresh)}
            except (serial.SerialException, TimeoutError) as error:
                last_error = error
        time.sleep(0.15)
    raise TimeoutError("该设备未在期限内恢复 AT1 连接。") from last_error
