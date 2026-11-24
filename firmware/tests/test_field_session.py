import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.field_profile import ROUTES, checked_profile, read_only_profile
from app.field_session import FieldSession
from drivers.four_axis import FourAxisBus
from drivers.replay_uart import ReplayUart


def replay_profile(instance="replay"):
    p = read_only_profile(instance, "at-replay.1")
    for cfg in p["boards"].values():
        cfg.update(sample="fixture", dialect="echo-csv-crlf-v1", stop_all_test="fixture")
    for name, (board, channels) in ROUTES.items():
        p["axes"][name] = dict(board=board, channels=list(channels), directions=[1]*len(channels),
            min=-200000, max=200000, delta=200000, speed=10000, trigger=0, home=-500 if name in ("X", "Y", "Z") else 0,
            wiring="fixture", direction="fixture", limit_test="fixture", stop_test="fixture", counter_test="fixture",
            calibration="fixture", abort_test="fixture" if name in ("WATER", "SYRINGE") else None)
    p.update(safe_z=0, valve={"outputs": [1000, 2000], "settle_ms": 1, "evidence": "fixture"},
             groups={"PAR_MOVE_WATER": "fixture", "PAR_SYRINGE_WATER": "fixture"})
    return checked_profile(p, instance, True)


class FieldTests(unittest.TestCase):
    def test_real_profile_excludes_peristaltic_pump_and_its_groups(self):
        profile = replay_profile()
        profile["identity"] = "at-field.1"
        with self.assertRaisesRegex(ValueError, "UNSUPPORTED"):
            checked_profile(profile, "replay", False)
        del profile["axes"]["WATER"]
        for group in ("PAR_SYRINGE_WATER", "PAR_MOVE_WATER"):
            profile["groups"] = {group: "fixture"}
            with self.assertRaises(ValueError):
                checked_profile(profile, "replay", False)
        profile["groups"] = {}
        checked_profile(profile, "replay", False)

    def setUp(self):
        self.time = 0
        self.p = replay_profile()
        elapsed = lambda a, b: a-b
        self.buses = {b: FourAxisBus(ReplayUart(), 1, elapsed) for b in self.p["boards"]}
        self.s = FieldSession(elapsed, self.buses, self.p, lambda n: self.time)
        self.sync()
        for b in self.buses:
            self.ok("ENABLE", b)
        for name in ROUTES:
            self.ok("REF", name + ",0,1")
        self.ok("ARM", "%d,1" % self.s.version)

    def sync(self):
        return self.s.handle(("Q", 0, "SYNC", "e"*32), self.time)[0]

    def send(self, op, data):
        return self.s.handle(("Q", self.s.last_id + 1, op, data), self.time)

    def tick(self):
        self.time += 1
        return self.s.tick(self.time)

    def end(self, replies):
        if replies[-1][0] == "R":
            return replies[-1]
        for _ in range(1800):
            events = self.tick()
            if events:
                return events[0]
        self.fail("operation timeout")

    def ok(self, op, data):
        r = self.end(self.send(op, data))
        self.assertEqual(r[2], "OK", r)
        return r[3]

    def test_members_and_two_parallel_routes(self):
        self.ok("VALVE", "1000,5,1")
        self.assertTrue(self.ok("PMOVE", "SYRINGE,20,80,2,2,500").endswith(",20,20,20"))
        for name, op in (("Z", "MZ"), ("CAMERA", "CMOVE"), ("RACK", "RMOVE")):
            self.ok(op, "2,8,2,500")
        self.ok("MZ", "-2,8,3,500")
        self.ok("PAR", "2;MXY,5,9,30,40,%d,600;PMOVE,WATER,20,40,2,0,500" % self.s.platform)
        self.ok("PAR", "2;PMOVE,SYRINGE,-10,40,3,2,500;PMOVE,WATER,9,40,3,0,500")
        self.ok("HOME", "Z,30,600")
        self.assertEqual(self.s.axes["Z"].position, 0)
        self.assertEqual(self.s.raw_counts["X"], (5, 5))
        self.assertEqual(self.s.axes["WATER"].position, 29)

    def test_probe_detects_drift_on_second_x_motor(self):
        self.buses["B1"].uart.counts[1] += 1
        self.ok("PROBE", "B1,1000")
        self.assertIsNone(self.s.axes["X"].position)
        self.assertEqual(self.s.axes["X"].reference, "UNKNOWN")
        self.assertEqual(self.s.axes["Y"].reference, "MANUAL")

    def test_home_stable_released_zero_replaces_unrelated_starting_counts(self):
        self.buses["B1"].uart.counts[:] = [44617, 44616, -87146, -634292]
        for group in ("Z", "XY"):
            start = self.time
            result = self.ok("HOME", group + ",30,600")
            self.assertTrue(result.startswith("NONE,F,BOARD,"), result)
            self.assertGreaterEqual(self.time - start, 350)
        self.assertEqual(self.s.raw_counts["X"], (0, 0))
        for name in ("X", "Y", "Z"):
            self.assertEqual((self.s.axes[name].reference, self.s.axes[name].position), ("HOME", 0))

    def test_home_missing_second_x_trigger_never_commits_group_reference(self):
        bus = self.buses["B1"]
        poll = bus.poll

        def missed_input(now):
            value = poll(now)
            if value is not None and bus.op == "SwitchStatus":
                return value[:2] + (1,) + value[3:]
            return value

        bus.poll = missed_input
        reply = self.end(self.send("HOME", "XY,30,600"))
        self.assertEqual(reply[2], "UNKNOWN")
        self.assertIn("EXECUTION_TIMEOUT,U,UNKNOWN", reply[3])
        self.assertEqual(self.s.axes["X"].reference, "UNKNOWN")
        self.assertEqual(self.s.axes["Y"].reference, "UNKNOWN")

    def test_halt_during_home_settling_confirms_stop_without_home_reference(self):
        self.send("HOME", "Z,30,600")
        cycle = self.s.transaction.cycles["B1"]
        for _ in range(200):
            self.tick()
            if cycle.home.stable_since is not None:
                break
        self.assertIsNotNone(cycle.home.stable_since)
        self.send("HALT", "%d,0" % self.s.active.id)
        self.assertIsNotNone(self.s.control)
        while self.s.control:
            self.tick()
        self.assertEqual(self.s.terminal.reply[2], "UNKNOWN")
        self.assertIn("HALT_INTERVENED,U,UNKNOWN", self.s.terminal.reply[3])
        self.assertEqual(self.s.stop_result.reply[2], "OK")
        self.assertIn("CONFIRMED,CONFIRMED", self.s.stop_result.reply[3])
        self.assertIsNone(self.s.axes["Z"].position)

    def test_valve_reports_time_since_output_including_delayed_first_tick(self):
        request = self.send("VALVE", "1000,12,1")[0][1]
        self.time += 20
        self.assertEqual(self.ok("RESULT", str(request)), "NONE,N,SW;%d,VALVE,RUNNING,NONE;NONE,N,OUTPUT,1,?,0" % request)
        self.assertEqual(self.tick(), [])
        self.time += 10
        self.assertTrue(self.ok("RESULT", str(request)).endswith(",1000,10"))
        self.assertEqual(self.tick(), [])
        self.assertEqual(self.tick()[0][3], "NONE,F,OUTPUT,2,1000,12")

    def test_abort_stop_reopen_and_lost_run_ack(self):
        start = self.send("PMOVE", "WATER,80,40,2,0,1200")[0][1]
        while self.s.transaction.cycles["B2"].phase != "moving":
            self.tick()
        self.send("ABORT", str(start))
        while self.s.control:
            self.tick()
        self.assertEqual(self.s.terminal.reply[2], "ABORTED")
        self.assertEqual(self.s.axes["WATER"].position, 40)
        self.assertEqual(self.s.stop_result.reply[2], "OK")
        self.buses["B2"].uart.drop = "RUN"
        start = self.send("PMOVE", "WATER,50,40,3,0,1200")[0][1]
        self.s.disconnect()
        for _ in range(1400):
            self.tick()
        self.sync()
        self.assertIn("TERMINAL,FAILED;BOARD_TIMEOUT", self.ok("RESULT", str(start)))
        self.assertEqual(self.s.mode, "FAULT")
        self.assertEqual(self.s.raw_counts["WATER"], (65,))
        self.assertIsNone(self.s.axes["WATER"].position)
        self.assertEqual(self.s.terminal.reply, self.s.handle(("Q", start, "PMOVE", "WATER,50,40,3,0,1200"), self.time)[-1])

    def test_lost_stop_and_wrong_profile_fail_closed(self):
        with self.assertRaises(ValueError):
            checked_profile(self.p, "replay", False)
        self.buses["B1"].uart.drop = "STOP"
        reply = self.end(self.send("HALT", "0,%d" % self.s.version))
        self.assertEqual(reply[2], "UNKNOWN")
        self.assertIn("FAULT,UNKNOWN,CONFIRMED", reply[3])
        self.assertFalse(self.s.armed)

    def test_halt_preempts_pending_board_read(self):
        self.buses["B1"].uart.drop = "ALLRunStatus"
        self.send("PROBE", "B1,1000")
        self.tick()
        halt = self.send("HALT", "0,%d" % self.s.version)
        self.assertEqual(len(halt), 1)
        events = list(self.tick())
        while self.s.control:
            events.extend(self.tick())
        self.assertEqual([r[2] for r in events], ["FAILED", "OK"])
        self.assertIn("CONFIRMED,CONFIRMED", events[-1][3])

    def test_abort_after_pump_completion_reads_retained_counts(self):
        self.ok("PMOVE", "WATER,80,40,2,0,1200")
        result = self.ok("ABORT", str(self.s.terminal.id))
        self.assertIn("NOT_SENT,CONFIRMED,80,80,TERMINAL,OK", result)
