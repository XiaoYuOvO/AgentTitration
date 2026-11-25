import ast
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from paths import FIRMWARE
from backup import create, restore
from deploy import install
from image import application_path, build, read
from devices.board import command, counters
from devices.configuration import checked_mode


class Filesystem:
    instance_id = "test-unit"

    def __init__(self):
        self.tree = {"/main.py": b"original", "/notes": b"operator data"}
        self.break_at = None

    def eval(self, code):
        return "Raspberry Pi Pico with RP2040", [1, 24, 1]

    def fs_exists(self, path):
        return path in self.tree

    def fs_listdir(self, parent):
        return [
            SimpleNamespace(name=p.rsplit("/", 1)[-1], st_mode=0x4000 if data is None else 0x8000)
            for p, data in self.tree.items()
            if str(Path(p).parent).replace("\\", "/") == parent
        ]

    def fs_readfile(self, path):
        return self.tree[path]

    def fs_writefile(self, path, data):
        self.tree[path] = data

    def fs_mkdir(self, path):
        self.tree[path] = None

    def fs_rmdir(self, path):
        del self.tree[path]

    fs_rmfile = fs_rmdir

    def exec(self, code):
        temporary, dest = ast.literal_eval(code.split("os.rename", 1)[1])
        if self.break_at == dest:
            self.break_at = None
            raise OSError("power interruption")
        self.tree[dest] = self.tree.pop(temporary)


class ReleaseTests(unittest.TestCase):
    def test_package_resume_upgrade_and_restore(self):
        files = {
            p.relative_to(FIRMWARE).as_posix(): p.read_bytes()
            for p in FIRMWARE.rglob("*")
            if p.is_file() and application_path(p.relative_to(FIRMWARE).as_posix())
        }
        device = Filesystem()
        original = dict(device.tree)
        with tempfile.TemporaryDirectory() as temp, patch("backup.reboot"), patch("deploy.reboot"):
            archive = Path(temp) / "firmware.zip"
            backup = Path(temp) / "backup.zip"
            build(files, "host-test", archive)
            manifest, members = read(archive)
            create(device, backup)
            device.break_at = "/runtime.py"
            with self.assertRaises(OSError):
                install(device, manifest, members)
            self.assertEqual(device.tree["/main.py"], b"")
            install(device, manifest, members)
            device.tree["/config/runtime.json"] = b'{"mode":"field","schema_version":1}'
            install(device, manifest, members)
            self.assertEqual(checked_mode(json.loads(device.tree["/config/runtime.json"])), "field")
            restore(device, backup)
            self.assertEqual(device.tree, original)

    def test_real_b2_fixtures(self):
        records = (FIRMWARE / "tests/fixtures/b2-syringe-rinse.jsonl").read_text().splitlines()
        rows = json.loads(records[1])[1]["log"]
        pump = []
        for _, tx, rx in rows:
            packet, response = bytes.fromhex(tx), bytes.fromhex(rx)
            if packet.startswith(b"#Pulse,"):
                pump.append(counters(packet, response, 1)[0])
            elif packet == bytes.fromhex("0103009600016426"):
                from devices.operations import TravelMode

                check = TravelMode(SimpleNamespace(address=1))
                self.assertEqual(check.packet, packet)
                self.assertEqual(check.decode(response), 0)
            elif packet.startswith(b"#RUN,"):
                _, address, axis, delta, speed = packet[1:-3].decode().split(",")
                self.assertEqual(
                    command("RUN", int(address), int(axis), int(delta), int(speed)), packet
                )
                self.assertEqual(response, packet[:-2] + b"OK\r\n")
        self.assertEqual((min(pump), max(pump)), (222000, 254000))

    def test_speed_calibration_uses_middle_of_stroke_across_wrap(self):
        from pump_speed_fit import fit_stroke

        samples = [((i * 200) % 1024, (i * 200 + 10) % 1024, 100 - 20 * i) for i in range(6)]
        row = fit_stroke(100, 0, 1024, samples)
        self.assertAlmostEqual(row["pulse_rate"], -100000)
        self.assertEqual(row["r_squared"], 1)
        with self.assertRaises(ValueError):
            fit_stroke(100, 0, 1024, samples[:2])

    @unittest.skipUnless(os.name == "nt", "Win32 instance ownership")
    def test_management_and_service_cannot_own_same_interface(self):
        from ownership import mutex

        key = "usb-test-instance-" + str(os.getpid())
        script = "from ownership import mutex; import sys; cm=mutex(sys.argv[1])\ntry: cm.__enter__()\nexcept OSError: sys.exit(0)\nelse: cm.__exit__(None,None,None);sys.exit(1)"
        with mutex(key):
            result = subprocess.run(
                [sys.executable, "-B", "-c", script, key], cwd=FIRMWARE / "tools", check=False
            )
        self.assertEqual(result.returncode, 0)
