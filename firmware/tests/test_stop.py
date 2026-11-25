import test_at1 as harness
from test_at1 import inspect
import unittest


class StopTests(unittest.TestCase):
    setUp = harness.At1Tests.setUp
    prepare = harness.At1Tests.prepare
    sync = harness.At1Tests.sync
    command = harness.At1Tests.command
    start = harness.At1Tests.start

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

    def test_stop_second_board_even_when_first_times_out(self):
        device = self.session.device
        writes = []
        device.boards["B1"].link.uart.write = lambda packet: len(packet)
        b2 = device.boards["B2"].link.uart
        original = b2.write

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
        self.assertEqual(writes.count(b"#STOP,1,0*4C"), 1)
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
