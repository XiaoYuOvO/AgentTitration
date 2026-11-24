import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.bench_session import BenchSession


class BenchTests(unittest.TestCase):
    def setUp(self):
        self.s = BenchSession(lambda now, then: now - then)
        self.now = 0
        self.sync()
        for board in ("B1", "B2"):
            self.ok("ENABLE", board)
        for axis in self.s.axes:
            self.ok("REF", axis + ",0,1")
        self.ok("ARM", "%d,1" % self.s.version)

    def sync(self):
        return self.s.handle(("Q", 0, "SYNC", "ab" * 16), self.now)[0][3]

    def send(self, op, data):
        return self.s.handle(("Q", self.s.last_id + 1, op, data), self.now)

    def ok(self, op, data):
        replies = self.send(op, data)
        self.assertEqual(replies[-1][2], "OK", replies)
        return replies[-1][3]

    def advance(self, delay):
        self.now += delay
        return self.s.tick(self.now)

    def motion(self, op, data):
        replies = self.send(op, data)
        self.assertEqual([r[0] for r in replies], ["A"], replies)
        return replies[0][1]

    def test_single_axis_stop_and_reply_loss(self):
        number = self.motion("PMOVE", "WATER,120,500,2,0,5000")
        self.advance(30)
        self.assertIn("RUNNING,NONE;", self.ok("RESULT", str(number)))
        control = self.motion("ABORT", str(number))
        replies = self.advance(10)
        self.assertEqual([r[2] for r in replies], ["ABORTED", "OK"])
        self.assertEqual(self.s.axes["WATER"].position, 37)
        self.assertEqual(self.s.handle(("Q", number, "PMOVE", "WATER,0120,500,2,0,5000"), self.now)[1], replies[0])
        self.assertIn(replies[1][3], self.ok("RESULT", str(control)))
        self.assertEqual(self.s.boards.boards["B2"].starts, 1)

    def test_parallel_and_disconnect_preserve_deadline(self):
        number = self.motion("PAR", "2;MXY,20,10,400,400,%d,500;PMOVE,WATER,25,500,2,0,500" % self.s.platform)
        self.s.disconnect()
        self.assertEqual(self.advance(130), [])
        self.assertIn("SYNCED,HOLD", self.sync())
        self.assertIn("TERMINAL,OK;NONE,F,BOARD;2;", self.ok("RESULT", str(number)))
        self.assertEqual(self.s.boards.counts("X"), (20, 20))
        self.assertEqual(self.s.boards.counts("WATER"), (25,))

    def test_limits_and_parallel_validate_before_start(self):
        response = self.send("RMOVE", "1000001,10,2,500")
        self.assertEqual(response[-1][2], "REJECTED")
        response = self.send("PAR", "2;MXY,2,3,100,100,%d,500;PMOVE,WATER,1,10,1,0,500" % self.s.platform)
        self.assertEqual(response[-1][2], "REJECTED")
        self.assertEqual(self.s.boards.boards["B1"].starts, 0)

    def test_stop_upgrade_and_timeout(self):
        number = self.motion("PMOVE", "WATER,120,500,2,0,500")
        self.motion("ABORT", str(number))
        self.motion("HALT", "%d,0" % number)
        self.assertFalse(self.advance(4))
        self.assertEqual([r[2] for r in self.advance(4)], ["HALTED", "FAILED", "OK"])
        self.assertEqual(self.s.mode, "HOLD")

    def test_timeout_waits_for_board_stop(self):
        self.motion("CMOVE", "120,500,2,10")
        self.assertFalse(self.advance(10))
        replies = self.advance(7)
        self.assertEqual(replies[0][2], "FAILED")
        self.assertEqual(self.s.mode, "FAULT")
        self.assertTrue(self.s.boards.boards["B2"].stopped())

    def test_missing_stop_feedback_locks_unknown_effect(self):
        number = self.motion("PMOVE", "WATER,-120,500,2,0,500")
        self.motion("HALT", "%d,0" % number)
        self.s.boards.boards["B2"].stopped = lambda: False
        self.assertFalse(self.advance(249))
        target, halt = self.advance(1)
        self.assertEqual((target[2], halt[2]), ("UNKNOWN", "UNKNOWN"))
        self.assertIn(",FAULT,CONFIRMED,UNKNOWN,PMOVE,TERMINAL,UNKNOWN;", halt[3])
        self.assertIsNone(self.s.axes["WATER"].position)
        self.assertIn(target[3], self.ok("RESULT", str(number)))

    def test_simulated_resources_and_same_board_pair(self):
        for op, data in (("RMOVE", "8,10,2,500"), ("CMOVE", "-9,10,2,500"), ("MZ", "4,10,2,500"),
                         ("HOME", "Z,10,500"), ("VALVE", "1200,10,1")):
            self.motion(op, data)
            self.assertEqual(self.advance(120)[0][2], "OK")
        self.assertEqual(self.s.axes["Z"].reference, "HOME")
        self.motion("PAR", "2;PMOVE,SYRINGE,20,100,2,2,500;PMOVE,WATER,-30,100,2,0,500")
        self.assertEqual(self.advance(120)[0][2], "OK")
        self.assertEqual(self.s.boards.counts("SYRINGE"), (20,))
        self.assertEqual(self.s.boards.counts("WATER"), (-30,))
