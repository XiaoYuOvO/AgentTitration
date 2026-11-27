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
        self.partial = b""

    def send(self, number, op, arguments):
        body = ("AT1|Q|%d|%s|%s" % (number, op, arguments)).encode()
        self.port.write(body + ("*%04X\n" % binascii.crc_hqx(body, 65535)).encode())

    def exchange(self, number, op, arguments, timeout=4):
        self.send(number, op, arguments)
        deadline = time.monotonic() + timeout
        next_ping = time.monotonic() + 0.5
        while time.monotonic() < deadline:
            if timeout > 4 and time.monotonic() >= next_ping:
                self.number += 1
                self.send(self.number, "PING", "-")
                next_ping = time.monotonic() + 0.5
            self.partial += self.port.readline()
            if not self.partial.endswith(b"\n"):
                continue
            line, self.partial = self.partial.rstrip(b"\r\n"), b""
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
        self.partial = b""
        challenge = secrets.token_hex(16)
        result = self.exchange(0, "SYNC", challenge)
        if result[3] != challenge:
            raise ValueError("SYNC challenge mismatch")
        self.number = int(result[6])
        return result

    def query(self, op, arguments, timeout=4):
        self.number += 1
        return self.exchange(self.number, op, arguments, timeout)


def check_session(client, snapshot, operator, outlet):
    sync = client.sync()
    if (
        sync[4] != "at-field.1"
        or sync[4] != snapshot["firmware_version"]
        or sync[8] != "UNARMED"
        or int(sync[5]) != snapshot["profile_version"]
        or snapshot["device_mode"] != "pico_field"
        or not snapshot["hardware_verified"]
        or not all(snapshot["acceptance"].get(k) for k in ("SYRINGE", "VALVE"))
        or snapshot["actions"]["standalone_clean"]["dispense_us"] != outlet
        or not 1 <= len(operator.strip()) <= 256
    ):
        raise ValueError("Field snapshot or session mismatch")
    return sync


def stopped_counts(client):
    counts = {}
    for board in ("B1", "B2"):
        row = client.query("PROBE", board + ",1000")
        if row[4:7] != [board, "IDLE", "COMMAND"]:
            raise ValueError("Board is not confirmed idle: " + board)
        counts[board] = row[7:]
    return counts


def supports_xyz_home(snapshot):
    profiles = snapshot.get("resource_profiles", {})
    return all(profiles.get(axis, {}).get("capabilities", {}).get("home") for axis in ("X", "Y", "Z"))


def prepare_empty_syringe(client, snapshot, operator, outlet, xyz=False):
    sync = check_session(client, snapshot, operator, outlet)
    if sync[10] != "0" or sync[14] != "0":
        raise ValueError("Preparation requires an idle field session")
    before = stopped_counts(client)
    try:
        if xyz:
            if not supports_xyz_home(snapshot):
                raise ValueError("Field snapshot has no XYZ home capability")
            client.query("ENABLE", "B1")
        client.query("ENABLE", "B2")
        syringe = client.query("STATE", "SYRINGE")
        client.query("REF", "SYRINGE,0," + syringe[4])
        system = client.query("STATE", "SYSTEM")
        client.query("ARM", system[3] + "," + sync[5])
        if xyz:
            profiles = snapshot["resource_profiles"]
            for group in ("Z", "XY"):
                speed = min(profiles[name]["speed_raw"] for name in group)
                timeout = min(profiles[name]["operation_timeout_ms"] for name in group)
                client.query("HOME", "%s,%d,%d" % (group, speed, timeout), timeout / 1000 + 4)
        valve = client.query("STATE", "VALVE")
        delay = snapshot["actions"]["standalone_clean"]["valve_settle_ms"]
        client.query("VALVE", "%d,%d,%s" % (outlet, delay, valve[4]))
        system = client.query("STATE", "SYSTEM")
        client.query("DISARM", system[3])
        if before["B2"] != stopped_counts(client)["B2"]:
            raise ValueError("Pump counts changed during preparation")
    except BaseException:
        current = client.sync()
        target = current[10]
        client.query("HALT", target + ",0" if target != "0" else "0," + current[9])
        raise


def handover(client, snapshot, operator, outlet):
    sync = check_session(client, snapshot, operator, outlet)
    before = stopped_counts(client)
    pump = client.query("STATE", "SYRINGE")
    valve = client.query("STATE", "VALVE")
    platform = None
    if supports_xyz_home(snapshot):
        state = client.query("STATE", "PLATFORM")
        if state[5:] == ["HOME", "0", "HOME", "0", "HOME", "0", "1"]:
            platform = state
            axes = [client.query("STATE", name) for name in ("X", "Y", "Z")]
    after = stopped_counts(client)
    if before != after or pump[7] != after["B2"][0]:
        raise ValueError("Board counts changed during handover")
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
    declaration = dict(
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
    if platform is not None:
        b1 = after["B1"]
        if (
            b1[:3] != ["0", "0", "0"]
            or any(
                row[5:9] != ["HOME", "0", counter, "COMMAND"]
                or row[10] != "0" or row[12] != "NONE"
                for row, counter in zip(axes, b1[1:4])
            )
            or int(b1[3]) <= 0
        ):
            raise ValueError("XYZ home reference and parked Z counter required")
        declaration["platform"] = dict(
            version=int(platform[4]), x_version=int(axes[0][4]), y_version=int(axes[1][4]),
            z_version=int(axes[2][4]), z_counter=int(b1[3]),
        )
    return declaration


if __name__ == "__main__":
    from ownership import business_port

    parser = argparse.ArgumentParser()
    parser.add_argument("--port", required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--snapshot", type=Path)
    mode.add_argument(
        "--session-only", action="store_true", help="Read the AT1 session and capability pages"
    )
    parser.add_argument("--operator")
    parser.add_argument("--outlet", type=int)
    parser.add_argument(
        "--prepare-empty-syringe",
        action="store_true",
        help="Declare the physically verified empty syringe as zero and set the outlet",
    )
    parser.add_argument("--prepare-xyz", action="store_true", help="Home Z and XY before the empty-syringe handover")
    args = parser.parse_args()
    if args.prepare_empty_syringe and not args.snapshot:
        parser.error("--prepare-empty-syringe requires --snapshot")
    if args.prepare_xyz and not args.prepare_empty_syringe:
        parser.error("--prepare-xyz requires --prepare-empty-syringe")
    if args.snapshot and (not args.operator or args.outlet is None):
        parser.error("Empty-syringe handover requires the operator and verified outlet")
    with business_port(args.port, timeout=0.4, write_timeout=2) as (port, identity):
        client = Client(port)
        if args.session_only:
            print(
                json.dumps(
                    {
                        "sync": client.sync(),
                        "caps": [client.query("CAPS", str(i)) for i in range(12)],
                    }
                )
            )
        elif args.snapshot:
            snapshot = json.loads(args.snapshot.read_text(encoding="utf8"))
            if identity != snapshot["instance_id"].upper():
                raise ValueError("Snapshot belongs to another device")
            if args.prepare_empty_syringe:
                prepare_empty_syringe(client, snapshot, args.operator, args.outlet, args.prepare_xyz)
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
