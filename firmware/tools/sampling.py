import argparse
import binascii
import json
import secrets
import time
import uuid
from pathlib import Path
from datetime import datetime, timezone


class Client:
    def __init__(self, port):
        self.port = port
        self.number = 0

    def exchange(self, number, op, arguments):
        body = ("AT1|Q|%d|%s|%s" % (number, op, arguments)).encode()
        self.port.write(body + ("*%04X\n" % binascii.crc_hqx(body, 65535)).encode())
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            line = self.port.readline().rstrip(b"\r\n")
            if not line:
                continue
            payload, trailer = line.rsplit(b"*", 1)
            if trailer != ("%04X" % binascii.crc_hqx(payload, 65535)).encode():
                raise ValueError("Invalid AT1 checksum")
            version, kind, index, code, data = payload.decode().split("|")
            if version != "AT1" or kind == "E":
                raise ValueError(data)
            if kind == "R" and index == str(number):
                if code != "OK":
                    raise ValueError((op, code, data))
                return data.split(",")
        raise TimeoutError(op)

    def sync(self):
        challenge = secrets.token_hex(16)
        result = self.exchange(0, "SYNC", challenge)
        if result[3] != challenge:
            raise ValueError("SYNC challenge mismatch")
        self.number = int(result[6])
        return result

    def query(self, op, arguments):
        self.number += 1
        return self.exchange(self.number, op, arguments)


def handover(client, snapshot, operator, outlet):
    sync = client.sync()
    if (
        sync[4] != "at-field.1"
        or sync[8] != "UNARMED"
        or int(sync[5]) != snapshot["profile_version"]
        or snapshot["device_mode"] != "pico_field"
        or not snapshot["hardware_verified"]
        or not all(snapshot["acceptance"].get(k) for k in ("SYRINGE", "VALVE"))
        or not 1 <= len(operator.strip()) <= 256
    ):
        raise ValueError("Field snapshot or session mismatch")
    pump = client.query("STATE", "SYRINGE")
    valve = client.query("STATE", "VALVE")
    if (
        pump[5] not in ("MANUAL", "HOME")
        or pump[6] != "0"
        or pump[8] not in ("COMMAND", "ENCODER")
        or pump[10] != "0"
        or pump[12] != "NONE"
        or valve[9:11] != [str(outlet), "0"]
        or valve[12] != "NONE"
    ):
        raise ValueError("Empty syringe reference and outlet evidence required")
    return dict(
        declaration_id=str(uuid.uuid4()),
        observed_at=datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
        operator=operator,
        instance_id=snapshot["instance_id"],
        snapshot_hash=snapshot["content_hash"],
        profile_version=int(sync[5]),
        last_received_id=client.number,
        syringe_empty=True,
        syringe_version=int(pump[4]),
        syringe_counter=int(pump[7]),
        valve_version=int(valve[4]),
        outlet_us=outlet,
    )


if __name__ == "__main__":
    from ownership import business_port

    parser = argparse.ArgumentParser()
    parser.add_argument("--port", required=True)
    parser.add_argument("--snapshot", type=Path)
    parser.add_argument("--operator")
    parser.add_argument("--outlet", type=int)
    args = parser.parse_args()
    if args.snapshot and (not args.operator or args.outlet is None):
        parser.error("Empty-syringe handover requires the operator and verified outlet")
    with business_port(args.port, timeout=0.4, write_timeout=2) as (port, identity):
        client = Client(port)
        if args.snapshot:
            snapshot = json.loads(args.snapshot.read_text(encoding="utf8"))
            if identity != snapshot["instance_id"].upper():
                raise ValueError("Snapshot belongs to another device")
            print(json.dumps(handover(client, snapshot, args.operator, args.outlet)))
        else:
            print(
                json.dumps(
                    {
                        "sync": client.sync(),
                        "B1": client.query("PROBE", "B1,1000"),
                        "B2": client.query("PROBE", "B2,1000"),
                    }
                )
            )
