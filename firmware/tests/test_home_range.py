import json
import unittest

import test_at1 as harness
from devices.configuration import Profile
from paths import FIRMWARE
from runtime import simulate


class HomeRangeTests(unittest.TestCase):
    sync = harness.At1Tests.sync
    start = harness.At1Tests.start
    command = harness.At1Tests.command

    def configure(self, upper, margin=0):
        config = json.loads((FIRMWARE / "config/hardware.json").read_text())
        params = config["simulation"]
        params["z_home_park_steps"] = 16000
        params["axes"]["Z"] = [0, upper, upper, 1200, {"direction": -1, "margin_steps": margin}]
        self.session = simulate(config, lambda now, then: now - then)
        self.time = self.n = 0
        self.sync()
        self.command("ENABLE", "B1")
        self.command("ARM", "%d,1" % self.session.device.version)
        board = self.session.device.boards["B1"].link.uart
        board.counts[3] = 616200
        return board

    def test_short_search_stops_without_zero_or_contact(self):
        board = self.configure(300200)
        self.assertEqual(self.command("CAPS", "3").split(",")[-3:], ["-316200", "16000", "0"])
        self.start("HOME", "Z,1200,1000")
        original = self.n
        for tick in range(self.time + 1, self.time + 1000):
            self.time = tick
            result = harness.inspect(self.session.poll(tick))
            if result:
                break
        self.assertIn("HOME_LIMIT_NOT_SEEN", result[0][4])
        sample = result[0][4].split(",H1,")[1].split(",")
        self.assertEqual(sample[:3], ["HOME_LIMIT_NOT_SEEN", "Z", "SEARCH"])
        self.assertEqual(sample[4], "4")
        self.assertEqual(sample[-1], "300000")
        self.assertEqual(board.counts[3], 300000)
        self.assertEqual(self.session.device.profile.axes["Z"].reference, "UNKNOWN")
        self.assertIn("HOME_LIMIT_NOT_SEEN", self.command("RESULT", str(original)))

    def test_farthest_start_reaches_switch_and_parks(self):
        for margin in (0, 17):
            with self.subTest(margin=margin):
                board = self.configure(600200, margin)
                self.assertEqual(self.command("CAPS", "3").split(",")[-3:], [str(-(616200 + margin)), "16000", str(margin)])
                self.command("HOME", "Z,1200,1000")
                self.assertEqual(board.counts[3], 16000)
                self.assertIn("HOME,0,16000,COMMAND", self.command("STATE", "Z"))

    def test_old_field_configuration_derives_range_and_preserves_positive_surplus(self):
        config = json.loads((FIRMWARE / "config/hardware.json").read_text())
        config["schema_version"] = 1
        config["field"]["axes"] = {"Z": [0, 600200, 600200, 1200, -316200], "X": [-40000, 0, 40000, 200, 40008]}
        p = Profile(config, "field")
        self.assertEqual(p.home_search(p.axes["Z"]), -616200)
        self.assertEqual((p.home_search(p.axes["X"]), p.axes["X"].home_margin), (40008, 8))
