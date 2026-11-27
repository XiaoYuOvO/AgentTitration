import binascii
import json
import unittest
from unittest.mock import Mock

from paths import FIRMWARE
from runtime import simulate
from at1.wire import crc16


def query(n, op, args):
    body = ("AT1|Q|%d|%s|%s" % (n, op, args)).encode()
    return body + ("*%04X" % binascii.crc_hqx(body, 65535)).encode()


def inspect(raw):
    result = []
    for line in raw.splitlines():
        body, crc = line.rsplit(b"*", 1)
        assert int(crc, 16) == binascii.crc_hqx(body, 65535)
        result.append(body.decode().split("|"))
    return result


class At1Tests(unittest.TestCase):
    def setUp(self):
        config = json.loads((FIRMWARE / "config/hardware.json").read_text())
        self.session = simulate(config, lambda a, b: a - b)
        self.time = self.n = 0
        self.sync()

    def sync(self):
        self.assertEqual(
            inspect(self.session.receive(query(0, "SYNC", "0" * 32), self.time))[0][3], "OK"
        )

    def start(self, op, args):
        self.n += 1
        result = inspect(self.session.receive(query(self.n, op, args), self.time))
        self.assertEqual(result[0][1:4], ["A", str(self.n), "REGISTERED"])
        return result[1:]

    def command(self, op, args):
        result = self.start(op, args)
        while not result:
            self.time += 1
            self.assertLess(self.time, 10000)
            result = inspect(self.session.poll(self.time))
        self.assertEqual(result[-1][3], "OK", result)
        return result[-1][4]

    def prepare(self):
        self.assertIn("CONFIRMED,CONFIRMED", self.command("HALT", "0,2"))
        self.command("RECOVER", str(self.session.device.version) + ",1")
        for board in ("B1", "B2"):
            self.command("ENABLE", board)
        for axis in ("X", "Y", "Z", "SYRINGE"):
            self.command("REF", axis + ",0,1")
        self.command("ARM", str(self.session.device.version) + ",1")

    def test_quantities_replay_and_reconnect(self):
        self.prepare()
        self.command("VALVE", "499,10,1")
        self.assertEqual(
            self.command("PMOVE", "SYRINGE,32000,360,2,2,1000"), "NONE,F,BOARD,3,32000,32000,32000"
        )
        original = self.n
        self.session.disconnect(self.time)
        self.assertIn(
            "NEED_SYNC",
            inspect(
                self.session.receive(
                    query(original, "PMOVE", "SYRINGE,32000,360,2,2,1000"), self.time
                )
            )[0][4],
        )
        self.sync()
        self.assertIn("TERMINAL,OK", self.command("RESULT", str(original)))
        self.assertIn("32000", self.command("PROBE", "B2,1000"))
        self.assertEqual(self.session.device.boards["B2"].link.uart.counts, [32000, 0, 0, 0, 0])

    def test_home_xy_and_z_feedback(self):
        self.prepare()
        self.command("HOME", "Z,30,1000")
        self.command("HOME", "XY,30,1000")
        self.assertIn("HOME,0,HOME,0,HOME,0,1", self.command("STATE", "PLATFORM"))

    def test_single_axis_home_respects_lateral_height_and_leaves_other_axes(self):
        self.prepare()
        device = self.session.device
        self.command("MXY", "7,8,30,30,%d,1000" % device.platform)
        self.command("MZ", "10,30,%d,1000" % device.profile.axes["Z"].version)
        rejected = self.start("HOME", "X,30,1000,9")
        self.assertIn("UNSAFE_Z", rejected[0][4])
        self.command("HOME", "X,30,1000,10")
        self.assertIn("HOME,0,MANUAL,8,MANUAL,10,", self.command("STATE", "PLATFORM"))
        self.command("HOME", "Y,30,1000,10")
        self.assertIn("HOME,0,HOME,0,MANUAL,10,", self.command("STATE", "PLATFORM"))

    def test_home_parks_z_before_publishing_reference(self):
        self.prepare()
        device = self.session.device
        device.profile.z_home_park_steps = 16000
        board = device.boards["B1"].link.uart
        board.write = Mock(wraps=board.write)
        self.command("HOME", "Z,200,1000")
        self.assertIn("HOME,0,16000,COMMAND", self.command("STATE", "Z"))
        self.assertEqual(board.counts[3], 16000)
        moves = [call.args[0].split(b"*")[0] for call in board.write.call_args_list
                 if call.args[0].startswith((b"#ORGRST", b"#RUN"))]
        expected_search = -(2000000 + 16000)
        self.assertEqual(moves, [b"#ORGRST,1,3,%d,0,200" % expected_search, b"#RUN,1,3,16000,200"])
        self.command("HOME", "XY,150,1000")

    def test_lateral_move_and_home_detect_external_z_drift(self):
        for op in ("MXY", "HOME"):
            with self.subTest(op=op):
                self.setUp()
                self.prepare()
                d = self.session.device
                board = d.boards["B1"].link.uart
                board.write = Mock(wraps=board.write)
                board.counts[3] += 1
                self.start(op, "1,1,30,30,%d,1000" % d.platform if op == "MXY" else "XY,30,1000")
                for tick in range(self.time + 1, self.time + 100):
                    rows = inspect(self.session.poll(tick))
                    if rows:
                        break
                self.assertIn("UNSAFE_Z", rows[0][4])
                self.assertFalse(d.safe_z())
                self.assertFalse(
                    any(
                        c.args[0].startswith((b"#ALLRUN,", b"#ALLORGRST,"))
                        for c in board.write.call_args_list
                    )
                )

    def test_enable_inspects_unused_b2_channel_before_actuation(self):
        board = self.session.device.boards["B2"].link.uart
        board.write = Mock(wraps=board.write)
        for state, fault in ((3, 0), (0, 1)):
            board.states[1], board.faults[1] = state, fault
            self.start("ENABLE", "B2")
            while True:
                self.time += 1
                self.assertLess(self.time, 1000)
                rows = inspect(self.session.poll(self.time))
                if rows:
                    break
            self.assertEqual(rows[0][3:5], ["REJECTED", "BOARD_FAULT,N,SW"])
        self.assertTrue(
            all(
                c.args[0].startswith((b"#ALLRunStatus,", b"#Error_Value,"))
                for c in board.write.call_args_list
            )
        )

    def test_input_integrity(self):
        self.assertEqual(crc16(b"123456789"), 0x29B1)
        self.assertEqual(self.start("BOGUS", "-")[0][3], "REJECTED")
        self.assertIn("ID_CONFLICT", inspect(self.session.receive(query(1, "PING", "-"), 1))[0][4])

    def test_probe_failure_never_writes_stop(self):
        board = self.session.device.boards["B2"]
        writes = []
        board.link.uart.write = lambda data: writes.append(data) or len(data)
        self.start("PROBE", "B2,500")
        self.session.poll(1)
        reply = inspect(self.session.poll(251))
        self.assertEqual(len(writes), 1)
        self.assertTrue(writes[0].startswith(b"#ALLRunStatus"))
        self.assertEqual(reply[-1][3], "REJECTED")
        self.assertIsNone(self.session.device.control)

    def test_field_syringe_moves_only_channel_zero_and_halt_disables_whole_board(self):
        from runtime import at1, buses
        from devices.simulator import MemoryValve, MemoryUart

        config = json.loads((FIRMWARE / "config/hardware.json").read_text())
        b1, b2 = MemoryUart(4), MemoryUart(5)
        b2.counts[1:] = [2222846, 2, 3, 4]
        writes = []
        send = b2.write

        def sent(frame):
            writes.append(frame)
            return send(frame)

        b2.write = sent
        elapsed = lambda now, then: now - then
        from devices.configuration import Profile

        self.session = at1(
            Profile(config, "field"), buses({"B1": b1, "B2": b2}, elapsed), MemoryValve(), elapsed
        )
        self.time = self.n = 0
        self.sync()
        self.command("ENABLE", "B2")
        self.command("REF", "SYRINGE,0,1")
        self.command("ARM", str(self.session.device.version) + ",2")
        self.command("VALVE", "499,1200,1")
        self.command("PMOVE", "SYRINGE,32000,360,2,2,1000")
        self.command("VALVE", "1501,1200,2")
        self.command("PMOVE", "SYRINGE,-32000,360,3,3,1000")
        self.command("HALT", "0," + str(self.session.device.version))
        self.assertEqual(writes.count(bytes.fromhex("0103009600016426")), 2)
        actuator = [
            f.split(b"*")[0] for f in writes if f.startswith((b"#RUN", b"#STOP", b"#ENABLE"))
        ]
        self.assertEqual(
            actuator, [b"#ENABLE,1,0", b"#RUN,1,0,32000,360", b"#RUN,1,0,-32000,360", b"#STOP,1,0,11111"]
        )
        self.assertEqual(b2.counts, [0, 2222846, 2, 3, 4])

    def test_position_mode_never_sends_relative_run(self):
        self.prepare()
        self.command("VALVE", "499,1,1")
        uart = self.session.device.boards["B2"].link.uart
        uart.travel_mode = 1
        self.start("PMOVE", "SYRINGE,40,60,2,2,1000")
        for tick in range(self.time + 1, self.time + 100):
            reply = inspect(self.session.poll(tick))
            if reply:
                break
        self.assertEqual(uart.counts, [0] * 5)
        self.assertEqual(reply[-1][3], "FAILED")
        self.assertIn("BOARD_MODE,N,SW,", reply[-1][4])
