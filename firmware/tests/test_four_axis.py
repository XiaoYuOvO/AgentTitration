import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from drivers.four_axis import FourAxisBus, BoardError, command_frame, parse_reply
from drivers.axis_cycle import AxisCycle, HomeFeedback
from drivers.replay_uart import ReplayUart, SyringeReplayBus
from app.field_profile import checked_profile, read_only_profile
from app.field_session import FieldSession
from app.maintenance_axis import maintenance_axis


def elapsed(now, start):
    return now - start


class FourAxisTests(unittest.TestCase):
    def test_b2_waste_rinse_capture(self):
        capture = Path(__file__).parent / "fixtures" / "b2-syringe-rinse.jsonl"
        baseline, trial = (json.loads(line)[1] for line in capture.read_text().splitlines())
        self.assertEqual(baseline[0][2], [-1500, -1500, -36000, 192000])
        self.assertEqual(baseline[1][2], trial["after"])
        commands, counts = [], []
        for _, tx, rx in trial["log"]:
            sent, reply = bytes.fromhex(tx), bytes.fromhex(rx)
            if not sent.startswith(b"#"):
                continue
            op, address, axis, *args = sent[1:-3].decode().split(",")
            self.assertEqual(sent, command_frame(op, int(address), int(axis), *args))
            self.assertTrue(reply.endswith(b"\r\n"))
            value = parse_reply(op, sent, reply[:-2], "B2")
            if op == "Pulse":
                counts.append(value[0])
            if op in ("ENABLE", "RUN", "STOP"):
                commands.append((op, int(axis), args))
        self.assertEqual(commands, [("ENABLE", 0, []), ("RUN", 0, ["32000", "360"]),
                                    ("RUN", 0, ["-32000", "360"]), ("STOP", 0, [])])
        self.assertEqual(counts, [222000, 222000, 254000, 254000, 222000, 222000, 222000])
        self.assertEqual([segment[:3] for segment in trial["segments"]],
                         [[499, 222000, 254000], [1501, 254000, 222000]])

    def test_z_home_requires_uninterrupted_stable_feedback_after_release(self):
        feedback = HomeFeedback({3: (-10500, 200)}, {3: 0}, elapsed)

        def sample(ms, switch, status, count):
            feedback.observe((0, 0, 0, status), ms)
            feedback.observe((1, 1, 1, 1, 1, 1, switch, 1), ms)
            feedback.observe((0, 0, 0, count), ms)
            return feedback.observe((0, 0, 0, 0), ms)

        self.assertFalse(sample(35, 1, 2, -1642))
        self.assertFalse(sample(1530, 0, 2, -6195))
        self.assertFalse(sample(6637, 0, 1, -356))
        self.assertFalse(sample(6705, 1, 1, 0))
        self.assertFalse(sample(7054, 1, 1, 1))
        self.assertFalse(sample(7090, 1, 1, 0))
        self.assertFalse(sample(7439, 1, 1, 0))
        self.assertTrue(sample(7440, 1, 1, 0))

    def test_positive_extension_only_for_physical_y(self):
        for name, axis, steps in (("B1", 2, 2001), ("B1", 2, -1001), ("B1", 1, 1001), ("B2", 2, 1001), (None, 2, 1001)):
            bus = FourAxisBus(ReplayUart(), 1, elapsed, name)
            with self.assertRaisesRegex(ValueError, "axis commissioning limits"):
                maintenance_axis(bus, axis, steps, 360, 2000, 0, None)
            self.assertEqual(bus.uart.writes, 0)

    def test_z_upper_limit_trial_is_specific_to_b1_and_negative_travel(self):
        from unittest.mock import Mock

        for board, axis, steps, ms in (("B1", 3, -20001, 10000), ("B1", 3, -20000, 10001),
                                       ("B1", 3, 1001, 5000), ("B1", 3, 1000, 5001),
                                       ("B1", 2, -20000, 10000), (None, 3, -20000, 10000)):
            bus = FourAxisBus(ReplayUart(), 1, elapsed, board)
            with self.assertRaisesRegex(ValueError, "axis commissioning limits"):
                maintenance_axis(bus, axis, steps, 200, ms, 0, None)
            self.assertEqual(bus.uart.writes, 0)
        clock = Mock()
        clock.ticks_ms.return_value = 0
        bus = FourAxisBus(ReplayUart(), 1, elapsed, "B1")
        result = maintenance_axis(bus, 3, -20000, 200, 10000, 0, clock, cancelled=lambda: True)
        self.assertEqual(result["reason"], "CANCEL_OR_TIMEOUT")
        self.assertFalse(result["move_written"])

    def test_z_descent_permit_checks_start_distance_and_speed(self):
        from unittest.mock import Mock

        clock = Mock(ticks_ms=lambda: 0, ticks_diff=elapsed)
        for start, steps, speed, valid in (
                (0, 32000, 1800, True), (1, 32000, 1800, True),
                (0, 128001, 1800, False), (100000, 32000, 1800, False),
                (128000, 32000, 360, True), (128000, 32000, 361, False),
                (128001, 32000, 360, False)):
            transport = FourAxisBus(ReplayUart(), 1, elapsed)

            class PhysicalTestBus:
                board = "B1"

                def __getattr__(self, name):
                    return getattr(transport, name)

            def run():
                return maintenance_axis(PhysicalTestBus(), 3, steps, speed, 15000, 0, clock,
                                        z_descent=[start, 128000, 160000])

            if not valid:
                with self.assertRaises(ValueError):
                    run()
                self.assertEqual(transport.uart.writes, 0)
                continue
            transport.uart.counts[3] = 0 if start == 1 else start
            result = run()
            if start == 1:
                self.assertEqual(result["reason"], "Z_START_CHANGED")
                self.assertFalse(result["move_written"])
                self.assertTrue(result["stop_confirmed"])
            else:
                self.assertTrue(result["complete"])
                self.assertEqual(result["measured"], steps)

    def test_physical_query_frames_and_widths(self):
        for board, op, line, expected in (
                ("B1", "ALLRunStatus", b"#ALLRunStatus,1,0*0000*82", (0,) * 4),
                ("B2", "Error_Value", b"#Error_Value,1,0*00000*86", (0,) * 5),
                ("B2", "SwitchStatus", b"#SwitchStatus,1,0*1111111111*10", (1,) * 10),
                ("B2", "ALLPulse", b"#ALLPulse,1,0*+0,+2222846,+0,+0,+0*C3", (0, 2222846, 0, 0, 0))):
            sent = command_frame(op, 1, 0)
            self.assertEqual(parse_reply(op, sent, line, board), expected)
            with self.assertRaisesRegex(BoardError, "BAD_COUNT"):
                parse_reply(op, sent, line, "B2" if board == "B1" else "B1")
        uart = ReplayUart()
        with self.assertRaisesRegex(BoardError, "UNSUPPORTED"):
            FourAxisBus(uart, 1, elapsed, "B2").begin(("ENABLE", 0, "1111"), 0)
        self.assertEqual(uart.writes, 0)

    def test_syringe_write_gate_and_unassigned_slots(self):
        physical_uart = ReplayUart(True)
        physical = FourAxisBus(physical_uart, 1, elapsed, "B2")
        replay = SyringeReplayBus(1, elapsed)
        for cmd in (("ENABLE", 0), ("STOP", 0), ("RUN", 0, 32000, 360)):
            with self.assertRaisesRegex(BoardError, "UNSUPPORTED"):
                physical.begin(cmd, 0)
        for cmd in (("RUN", 1, 32000, 360), ("STOP", 0, "1111"), ("ALLRUN", 0)):
            with self.assertRaisesRegex(BoardError, "UNSUPPORTED"):
                replay.begin(cmd, 0)
        self.assertEqual((physical_uart.writes, replay.uart.writes), (0, 0))
        cycle = AxisCycle(replay, {0: (32000, 360)}, {0: 0})
        with self.assertRaisesRegex(BoardError, "BOARD_FAULT"):
            cycle.accept((1, 0, 3, 0, 0), 0)
        cycle.phase = "final"
        cycle.before = (0, 2222846, 0, 0, 0)
        with self.assertRaisesRegex(BoardError, "BOARD_FAULT"):
            cycle.accept((32000, 2222847, 0, 0, 0), 10)

    def test_b2_probe_reports_all_five_counters(self):
        class SampleUart(ReplayUart):
            def write(self, data):
                replies = {b"#ALLRunStatus,1,0*98": b"#ALLRunStatus,1,0*00000*B2\r\n",
                           b"#ALLPulse,1,0*E8": b"#ALLPulse,1,0*+0,+2222846,+0,+0,+0*C3\r\n"}
                self.rx = replies[data]
                return len(data)

        profile = read_only_profile("test", "at-field.1")
        session = FieldSession(elapsed, {"B2": FourAxisBus(SampleUart(), 1, elapsed, "B2")}, profile)
        session.handle(("Q", 0, "SYNC", "a" * 32), 0)
        session.handle(("Q", 1, "PROBE", "B2,1000"), 1)
        for now in range(2, 30):
            replies = session.tick(now)
            if replies:
                break
        self.assertEqual(replies[-1][2:], ("OK", "NONE,N,BOARD,2,B2,IDLE,COMMAND,0,2222846,0,0,0"))

    def test_b1_command_ack_matches_request_through_star(self):
        for op, sent, ack in (("ENABLE", b"#ENABLE,1,2*AF", b"#ENABLE,1,2*OK"),
                              ("STOP", b"#STOP,1,2*4E", b"#STOP,1,2*OK")):
            self.assertEqual(parse_reply(op, sent, ack, "B1"), ())
            with self.assertRaisesRegex(BoardError, "BAD_ACK"):
                parse_reply(op, sent, ack.replace(b",2*", b",1*"), "B1")
        sent = command_frame("RUN", 1, 2, 100, 360)
        with self.assertRaisesRegex(BoardError, "BAD_ACK"):
            parse_reply("RUN", sent, b"#RUN,1,2,10,360*OK", "B1")

    def test_maintenance_timeout_before_enable_only_reads(self):
        class Clock:
            now = 0
            ticks_diff = staticmethod(elapsed)

            def ticks_ms(self):
                return self.now

            def sleep_ms(self, ms):
                self.now += ms

        uart = ReplayUart()
        uart.drop = "ALLRunStatus"
        bus = FourAxisBus(uart, 1, elapsed)
        result = maintenance_axis(bus, 1, 40, 60, 10, 0, Clock())
        self.assertEqual(uart.writes, 1)
        self.assertEqual(bus.op, "ALLRunStatus")
        self.assertFalse(result["move_written"])
        self.assertFalse(result["stop_confirmed"])
        self.assertIsNone(result["measured"])

    def test_manual_frames_and_mismatched_reply(self):
        self.assertEqual(command_frame("ALLRunStatus", 1, 0), b"#ALLRunStatus,1,0*98")
        self.assertEqual(command_frame("RUN", 1, 0, 2560000, 360), b"#RUN,1,0,2560000,360*49")
        sent = command_frame("Pulse", 1, 2)
        self.assertEqual(parse_reply("Pulse", sent, b"#Pulse,1,2*+14639*6D"), (14639,))
        for bad in (b"#Pulse,1,2*+14639*6C", b"#Pulse,1,1*+14639*6C", sent + b"OK"):
            with self.assertRaises(BoardError):
                parse_reply("Pulse", sent, bad)
        with self.assertRaises(BoardError):
            parse_reply("RUN", b"sent", b"sent fault NG")

    def test_bounded_motion_and_partial_stop(self):
        for stop in (False, True):
            uart = ReplayUart()
            bus = FourAxisBus(uart, 1, elapsed)
            cycle = AxisCycle(bus, {1: (-100, 60)}, {1: 0}, True)
            for now in range(150):
                cycle.step(now)
                if cycle.phase == "ready":
                    cycle.phase = "issue"
                if stop and cycle.phase == "moving":
                    cycle.stop("PAUSE")
                if cycle.phase == "done":
                    break
            self.assertEqual(cycle.phase, "done")
            self.assertEqual(cycle.before, (0, 0, 0, 0))
            self.assertEqual(cycle.after, (0, -50 if stop else -100, 0, 0))
            self.assertEqual(cycle.confirmed, stop)

    def test_at1_probe_and_closed_profile(self):
        uart = ReplayUart()
        buses = {b: FourAxisBus(uart, 1, elapsed) for b in ("B1", "B2")}
        profile = checked_profile(read_only_profile("test", "at-replay.1"), "test", True)
        s = FieldSession(elapsed, buses, profile)
        self.assertIn("at-replay.1", s.handle(("Q", 0, "SYNC", "a"*32), 0)[0][3])
        self.assertEqual(s.handle(("Q", 1, "PMOVE", "WATER,2,1,1,0,500"), 1)[-1][2], "REJECTED")
        self.assertEqual(uart.writes, 0)
        self.assertEqual(len(s.handle(("Q", 2, "PROBE", "B1,1000"), 2)), 1)
        for now in range(3, 30):
            events = s.tick(now)
            if events:
                break
        self.assertEqual(events[0][3], "NONE,N,BOARD,2,B1,IDLE,COMMAND,0,0,0,0,?")
        uart.drop = "ALLPulse"
        s.handle(("Q", 3, "PROBE", "B1,30"), 30)
        for now in range(30, 61):
            events = s.tick(now)
        self.assertEqual(events[0][2], "FAILED")
        self.assertEqual(uart.writes, 4)
