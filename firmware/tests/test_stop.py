import test_at1 as harness
from test_at1 import inspect
import unittest
import json

from devices.configuration import Profile
from devices.simulator import MemoryUart, MemoryValve
from paths import FIRMWARE
from runtime import at1, buses


class StopTests(unittest.TestCase):
    setUp = harness.At1Tests.setUp
    prepare = harness.At1Tests.prepare
    sync = harness.At1Tests.sync
    command = harness.At1Tests.command
    start = harness.At1Tests.start

    def prepare_relative(self):
        self.command("ENABLE", "B2")
        self.command("ARM", str(self.session.device.version) + ",1")
        self.command("VALVE", "499,1,1")
        return self.session.device.profile.axes["SYRINGE"]

    def test_relative_motion_without_reference(self):
        axis = self.prepare_relative()
        limit = min(axis.max_delta, axis.upper - axis.lower)
        rejected = self.start("PMOVE", "SYRINGE,%d,60,1,2,1000,1" % (limit + 1))
        self.assertEqual(rejected[0][3], "REJECTED")
        result = self.command("PMOVE", "SYRINGE,40,60,1,2,1000,1")
        self.assertTrue(result.endswith(",40,40,40"))
        self.assertIsNone(axis.position)

    def test_relative_stop_before_and_after_run(self):
        for started in (False, True):
            with self.subTest(started=started):
                self.setUp()
                axis = self.prepare_relative()
                self.start("PMOVE", "SYRINGE,40,60,1,2,1000,1")
                if started:
                    uart = self.session.device.boards["B2"].link.uart
                    self.wait_running(uart)
                    uart.counts[0] += 100
                self.start("HALT", str(self.n) + ",0")
                motion, control = self.await_results()
                self.assertEqual(control[3], "OK")
                self.assertIn("CONFIRMED,CONFIRMED", control[4])
                if started:
                    self.assertEqual(motion[3], "UNKNOWN")
                    self.assertTrue(motion[4].endswith(",?"))
                else:
                    self.assertEqual(motion[3:], ["HALTED", "NONE,N,SW,1,40,0,0"])
                self.assertIsNone(axis.position)

    def test_halt_during_pump_motion_reads_executed_count(self):
        self.prepare()
        self.command("VALVE", "499,1,1")
        self.start("PMOVE", "SYRINGE,40,60,2,2,1000")
        target = self.n
        d = self.session.device
        while not d.boards["B2"].link.uart.moving:
            self.time += 1
            self.session.poll(self.time)
        replies = self.start("HALT", str(target) + ",0")
        while not replies:
            self.time += 1
            replies = inspect(self.session.poll(self.time))
        self.assertEqual([r[3] for r in replies], ["HALTED", "OK"])
        self.assertEqual(replies[0][4].split(",")[-1], "20")
        self.assertIn("CONFIRMED,CONFIRMED", replies[1][4])
        self.assertEqual(d.mode, "HOLD")
        self.sync()
        self.assertIn("TERMINAL,HALTED", self.command("RESULT", str(target)))

    def test_halt_during_z_home_parking_invalidates_reference(self):
        self.prepare()
        device = self.session.device
        device.profile.z_home_park_steps = 16000
        board = device.boards["B1"].link.uart
        self.start("HOME", "Z,200,1000")
        target = self.n
        while not board.moving or board.moving[3][2]:
            self.time += 1
            self.assertLess(self.time, 900)
            self.session.poll(self.time)
        self.start("HALT", str(target) + ",0")
        motion, control = self.await_results()
        self.assertEqual([motion[3], control[3]], ["HALTED", "OK"])
        self.assertIn("UNKNOWN,?", motion[4])
        self.assertFalse(device.safe_z())
        self.sync()
        self.assertIn("TERMINAL,HALTED", self.command("RESULT", str(target)))

    def test_home_fault_result_and_explicit_recovery(self):
        self.prepare()
        device = self.session.device
        board = device.boards["B1"].link.uart
        self.start("HOME", "Z,200,1000")
        target = self.n
        self.wait_running(board)
        board.faults[3] = 3
        result, = self.await_results()
        self.assertEqual(result[3], "FAILED")
        self.assertTrue(result[4].startswith("BOARD_FAULT,P,BOARD,"))
        body, sample = result[4].split(",H1,")
        self.assertTrue(body.endswith(",UNKNOWN,?"))
        reason, group, stage, elapsed, channel, *readings = sample.split(",")
        self.assertEqual((reason, group, stage, channel), ("BOARD_FAULT", "Z", "SEARCH", "4"))
        self.assertGreater(int(elapsed), 0)
        self.assertEqual(readings[18], "3")
        self.assertEqual(device.mode, "FAULT")
        self.assertIn("HOME,TERMINAL,FAILED;" + result[4], self.command("RESULT", str(target)))
        self.assertTrue(self.command("PROBE", "B1,1000").endswith(",0,0,0,3"))
        self.start("RECOVER", str(device.version) + ",1")
        refused, = self.await_results()
        self.assertEqual(refused[3:], ["REJECTED", "BOARD_FAULT,N,SW"])
        self.assertEqual(device.mode, "FAULT")
        board.faults[3] = 0
        self.assertIn("HOME,TERMINAL,FAILED;" + result[4], self.command("RESULT", str(target)))
        self.assertIn(",UNARMED", self.command("RECOVER", str(device.version) + ",1"))
        self.assertFalse(device.armed)

    def test_stop_second_board_even_when_first_times_out(self):
        device = self.session.device
        writes = []
        device.boards["B1"].link.uart.write = lambda packet: len(packet)
        b2 = device.boards["B2"].link.uart
        original = b2.write
        b2.states[1:] = [1, 3, 1, 3]

        def record(packet):
            writes.append(packet)
            return original(packet)

        b2.write = record
        self.start("HALT", "0,2")
        for tick in range(1, 400):
            reply = inspect(self.session.poll(tick))
            if reply:
                break
        self.assertEqual(reply[-1][3], "UNKNOWN")
        self.assertIn("UNKNOWN,CONFIRMED", reply[-1][4])
        self.assertEqual(sum(packet.startswith(b"#STOP,1,0,11111*") for packet in writes), 1)
        self.assertEqual(b2.states, [0] * 5)
        self.assertEqual(device.mode, "FAULT")

    def test_abort_during_signed_stroke(self):
        self.prepare()
        self.command("VALVE", "499,1,1")
        self.start("PMOVE", "SYRINGE,-40,60,2,2,1000")
        target = self.n
        device = self.session.device
        while not device.boards["B2"].link.uart.moving:
            self.time += 1
            self.session.poll(self.time)
        self.start("ABORT", str(target))
        for tick in range(self.time + 1, self.time + 100):
            rows = inspect(self.session.poll(tick))
            if rows:
                break
        self.assertEqual([row[3] for row in rows], ["ABORTED", "OK"])
        self.assertTrue(rows[0][4].endswith(",-20"))
        self.assertEqual(device.mode, "IDLE")

    def await_results(self):
        for _ in range(500):
            self.time += 1
            reply = inspect(self.session.poll(self.time))
            if reply:
                return reply
        self.fail("missing stop result")

    def start_pump(self):
        self.prepare()
        self.command("VALVE", "499,1,1")
        self.start("PMOVE", "SYRINGE,40,60,2,2,1000")
        return self.session.device.boards["B2"].link.uart

    def wait_running(self, uart):
        deadline = self.time + 1000
        while not uart.moving:
            self.assertLess(self.time, deadline)
            self.time += 1
            self.session.poll(self.time)

    def test_halt_confirmed_when_pump_count_invalid(self):
        uart = self.start_pump()
        self.wait_running(uart)
        uart.counts[0] += 100
        self.start("HALT", str(self.n) + ",0")
        motion, control = self.await_results()
        self.assertEqual(motion[3], "UNKNOWN")
        self.assertTrue(motion[4].endswith(",?"))
        self.assertEqual(control[3], "OK")
        self.assertIn("FAULT,CONFIRMED,CONFIRMED", control[4])
        self.assertFalse(self.session.device.armed)

    def test_halt_confirms_stopped_boards_when_final_counter_read_fails(self):
        uart = self.start_pump()
        self.wait_running(uart)
        uart.handlers["ALLPulse"] = lambda axis, args: b"invalid"
        self.start("HALT", str(self.n) + ",0")
        motion, control = self.await_results()
        self.assertTrue(motion[4].startswith("BOARD_PROTOCOL,U,UNKNOWN,"))
        self.assertEqual((motion[3], control[3]), ("UNKNOWN", "OK"))
        self.assertIn("FAULT,CONFIRMED,CONFIRMED", control[4])

    def test_abort_with_other_channel_drift_stops_both_boards(self):
        uart = self.start_pump()
        self.wait_running(uart)
        uart.counts[1] += 1
        self.start("ABORT", str(self.n))
        motion, control = self.await_results()
        self.assertEqual((motion[3], control[3]), ("UNKNOWN", "UNKNOWN"))
        self.assertIn("FAULT,SYRINGE", control[4])
        self.assertIn("CONFIRMED,CONFIRMED", control[4])
        self.assertFalse(self.session.device.armed)

    def test_field_syringe_abort_requires_profile_capability(self):
        config = json.loads((FIRMWARE / "config/hardware.json").read_text())
        self.assertFalse(Profile(config, "field").can_abort("SYRINGE"))
        config["field"]["syringe_abort"] = True
        candidate = Profile(config, "field")
        self.assertTrue(candidate.can_abort("SYRINGE"))
        self.assertFalse(candidate.can_abort("WATER"))

    def test_field_abort_lost_results_replay_signed_count(self):
        config = json.loads((FIRMWARE / "config/hardware.json").read_text())
        config["field"]["syringe_abort"] = True
        profile = Profile(config, "field")
        b1, b2 = MemoryUart(4), MemoryUart(5)
        elapsed = lambda now, start: now - start
        self.session = at1(profile, buses({"B1": b1, "B2": b2}, elapsed), MemoryValve(), elapsed)
        self.sync()
        b1.counts[:] = [-1500, -1500, -36000, 16000]
        b2.counts[:] = [10000, 2222846, 0, 0, 0]
        self.command("ENABLE", "B2")
        self.command("REF", "SYRINGE,12000,1")
        self.command("ARM", f"{self.session.device.version},{profile.version}")
        self.command("VALVE", "1501,1200,1")
        payload = "SYRINGE,-12000,200,2,2,1000"
        self.start("PMOVE", payload)
        move_id = self.n
        self.wait_running(b2)
        self.start("ABORT", str(move_id))
        abort_id = self.n
        self.session.disconnect(self.time)
        while self.session.device.control:
            self.time += 1
            self.assertLess(self.time, 3000)
            self.assertEqual(self.session.poll(self.time), b"")
        self.sync()
        original = self.command("RESULT", str(move_id))
        self.assertIn(f"{move_id},PMOVE,TERMINAL,ABORTED;", original)
        self.assertTrue(original.endswith(",-6000"))
        control = self.command("RESULT", str(abort_id))
        self.assertIn(f"{abort_id},ABORT,TERMINAL,OK;", control)
        self.assertIn("NOT_SENT,CONFIRMED,-12000,-6000,TERMINAL,ABORTED", control)
        repeated = inspect(self.session.receive(harness.query(move_id, "PMOVE", payload), self.time))
        self.assertEqual(repeated[-1][3], "ABORTED")
        self.assertEqual(repeated[-1][4], original.split(";", 2)[2])
        self.assertFalse(self.session.device.armed)
        self.assertEqual(self.session.device.mode, "HOLD")
        self.assertEqual(b1.counts, [-1500, -1500, -36000, 16000])
        self.assertEqual(b2.counts, [4000, 2222846, 0, 0, 0])

    def test_abort_with_board_fault_stops_both_boards(self):
        uart = self.start_pump()
        self.wait_running(uart)
        uart.faults[1] = 3
        self.start("ABORT", str(self.n))
        motion, control = self.await_results()
        self.assertEqual((motion[3], control[3]), ("UNKNOWN", "UNKNOWN"))
        self.assertIn("BOARD_FAULT", motion[4])
        self.assertIn("CONFIRMED,CONFIRMED", control[4])
        self.assertFalse(self.session.device.armed)

    def test_abort_before_baseline_detects_stale_reference(self):
        uart = self.start_pump()
        uart.counts[0] += 1
        self.start("ABORT", str(self.n))
        motion, control = self.await_results()
        self.assertEqual((motion[3], control[3]), ("UNKNOWN", "UNKNOWN"))
        self.assertEqual(self.session.device.mode, "FAULT")
        self.assertFalse(self.session.device.armed)

    def test_abort_after_natural_end_only_reports_prior_result(self):
        uart = self.start_pump()
        target = self.n
        self.assertEqual(self.await_results()[0][3], "OK")

        def unexpected(packet):
            self.fail("unexpected UART write: %r" % packet)

        uart.write = unexpected
        data = self.command("ABORT", str(target))
        self.assertTrue(data.startswith("ALREADY_TERMINAL,N,SW,"))
        self.assertIn("NOT_SENT,NOT_SENT,40,40,TERMINAL,OK", data)

    def test_halt_intervenes_in_abort(self):
        uart = self.start_pump()
        self.wait_running(uart)
        target = self.n
        self.start("ABORT", str(target))
        self.start("HALT", str(target) + ",0")
        motion, abort, halt = self.await_results()
        self.assertEqual([r[3] for r in (motion, abort, halt)], ["HALTED", "FAILED", "OK"])
        self.assertTrue(abort[4].startswith("HALT_INTERVENED,P,BOARD,"))
        self.assertFalse(self.session.device.armed)
