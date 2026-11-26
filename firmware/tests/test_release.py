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
            del device.tree["/config/runtime.json"]
            custom = json.loads(device.tree["/config/hardware.json"])
            custom["profile_version"] = 71
            hardware = json.dumps(custom).encode()
            device.tree["/config/hardware.json"] = hardware
            install(device, manifest, members)
            self.assertEqual(device.tree["/config/hardware.json"], hardware)
            self.assertEqual(
                checked_mode(json.loads(device.tree["/config/runtime.json"])), "simulation"
            )
            restore(device, backup)
            self.assertEqual(device.tree, original)

    def test_passthrough_validates_config_before_initializing_uart(self):
        from main import main

        config = json.loads((FIRMWARE / "config/hardware.json").read_text())
        config["boards"]["B2"]["baud"] = 9600
        with patch.dict(sys.modules, machine=SimpleNamespace()), patch(
            "devices.configuration.read_mode", return_value="passthrough"
        ), patch("devices.configuration.read_json", return_value=config), patch(
            "devices.physical.open_uarts"
        ) as open_uarts:
            with self.assertRaisesRegex(ValueError, "board configuration"):
                main()
            open_uarts.assert_not_called()

    def test_upgrade_and_restore_keep_retired_files_offline(self):
        files = {
            p.relative_to(FIRMWARE).as_posix(): p.read_bytes()
            for p in FIRMWARE.rglob("*")
            if p.is_file() and application_path(p.relative_to(FIRMWARE).as_posix())
        }
        device = Filesystem()
        device.tree.update({"/adda.py": b"old", "/app": None, "/app/runtime.py": b"old",
            "/app/notes": b"operator", "/drivers": None, "/drivers/business_cdc.py": b"old"})
        with tempfile.TemporaryDirectory() as temp, patch("backup.reboot"), patch("deploy.reboot"):
            root = Path(temp)
            create(device, root / "legacy.zip")
            with self.assertRaisesRegex(ValueError, "offline inspection"):
                restore(device, root / "legacy.zip")
            self.assertEqual(device.tree["/adda.py"], b"old")
            build(files, "host-test", root / "firmware.zip")
            manifest, members = read(root / "firmware.zip")
            install(device, manifest, members)
            self.assertEqual(device.tree["/app/notes"], b"operator")
            self.assertTrue({"/adda.py", "/app/runtime.py", "/drivers"}.isdisjoint(device.tree))
            expected = dict(device.tree)
            device.tree.update({"/adda.py": b"old", "/drivers": None, "/drivers/business_cdc.py": b"old"})
            create(device, root / "mixed.zip")
            restore(device, root / "mixed.zip")
            self.assertEqual(device.tree, expected)

    def test_handover_refuses_drift_during_observation(self):
        from sampling import handover
        from unittest.mock import Mock

        client = Mock()
        client.sync.return_value = [
            "NONE",
            "N",
            "SW",
            "challenge",
            "at-field.1",
            "1",
            "0",
            "SYNCED",
            "UNARMED",
        ]

        def probe(board, counts):
            return ["NONE", "N", "BOARD", "1", board, "IDLE", "COMMAND", *counts]

        b1 = probe("B1", ["0", "0", "0", "0", "?"])
        b2 = probe("B2", ["0"] * 5)
        client.query.side_effect = [
            b1,
            b2,
            ["NONE", "N", "SW", "1", "2", "MANUAL", "0", "0", "COMMAND", "?", "0", "0", "NONE"],
            ["NONE", "N", "SW", "1", "2", "NONE", "?", "?", "UNKNOWN", "1501", "0", "0", "NONE"],
            b1,
            probe("B2", ["0", "1", "0", "0", "0"]),
        ]
        snapshot = dict(
            profile_version=1,
            device_mode="pico_field",
            firmware_version="at-field.1",
            hardware_verified=True,
            acceptance={"SYRINGE": "s", "VALVE": "v"},
            actions={"standalone_clean": {"dispense_us": 1501}},
        )
        with self.assertRaisesRegex(ValueError, "counts changed"):
            handover(client, snapshot, "operator", 1501)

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
