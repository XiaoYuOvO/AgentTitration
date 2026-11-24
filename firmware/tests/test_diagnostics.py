import binascii
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.session import DiagnosticSession
from protocol.framing import FrameDecoder, FrameError, crc16, encode_frame


def packet(body):
    return body + ("*%04X\n" % binascii.crc_hqx(body, 0xffff)).encode()


class FramingTests(unittest.TestCase):
    def test_crc_and_frame_boundary(self):
        self.assertEqual(crc16(b"123456789"), 0x29b1)
        encoded = packet(b"AT1|Q|1|PING|-")
        message = ("Q", 1, "PING", "-")
        self.assertEqual(encode_frame(message, len(encoded)), encoded)
        decoder = FrameDecoder(len(encoded))
        self.assertEqual(list(decoder.push(encoded[:-1])), [])
        self.assertEqual(list(decoder.push(b"\n" + encoded)), [message, message])
        overflow, decoded = list(decoder.push(b"x" * len(encoded) + b"\n" + encoded))
        self.assertEqual(overflow.reason, "FRAME_TOO_LONG")
        self.assertEqual(decoded, message)

    def test_damaged_frame_does_not_consume_following_frame(self):
        decoder = FrameDecoder(64)
        for body in (b"AT1|Q|0|PING|-", b"AT1|Q|2147483648|PING|-", b"AT1|Q|-1|PING|-"):
            result, = decoder.push(packet(body))
            self.assertIsInstance(result, FrameError)
        first, second = decoder.push(b"AT1|Q|2|PING|-*0000\n" + packet(b"AT1|Q|0002|PING|-").replace(b"\n", b"\r\n"))
        self.assertEqual(first.reason, "BAD_CRC")
        self.assertEqual(second, ("Q", 2, "PING", "-"))


class SessionTests(unittest.TestCase):
    def test_heartbeat_and_duplicate_boundary(self):
        session = DiagnosticSession(512, 3000)
        sync = ("Q", 0, "SYNC", "1" * 32)
        session.handle(sync, 0)
        ping = ("Q", 1, "PING", "-")
        receipt = session.handle(ping, 50)
        self.assertEqual(receipt, session.handle(ping, 250))
        self.assertEqual(session.tick(3049), ())
        self.assertIn("HEARTBEAT_TIMEOUT", session.tick(3050)[0][3])
        self.assertIn("NEED_SYNC", session.handle(ping, 3051)[0][3])
        session.handle(sync, 3052)
        self.assertEqual(session.handle(ping, 3053), receipt)
        self.assertIn("ID_CONFLICT", session.handle(("Q", 1, "PING", "x"), 3054)[0][3])

    def test_query_pages_and_unverified_states(self):
        session = DiagnosticSession(512, 3000)
        session.handle(("Q", 0, "SYNC", "0" * 32), 0)
        reply = session.handle(("Q", 1, "CAPS", "00"), 45)
        self.assertEqual(session.handle(("Q", 1, "CAPS", "0"), 50), reply)
        self.assertEqual(reply[1][3], "NONE,N,SW,0,1,PLATFORM,NONE,0,0,0,0,0,0,?,?,?,?,?,0")
        for page in range(1, 12):
            result = session.handle(("Q", page + 1, "CAPS", str(page)), 55)[1]
            self.assertEqual(result[3].split(",")[4], str(page + 1 if page < 11 else -1))
            self.assertTrue(result[3].endswith(",0"))
        self.assertEqual(session.handle(("Q", 13, "STATE", "SYSTEM"), 100)[1][3],
                         "NONE,N,SW,2,UNARMED,0,SYNCED,13,0,NONE,0,0,0,NONE,2900,NONE")
        self.assertEqual(session.handle(("Q", 14, "CAPS", "12"), 110)[1][2], "REJECTED")

    def test_unsupported_operation_keeps_motion_closed(self):
        session = DiagnosticSession(512, 3000)
        session.handle(("Q", 0, "SYNC", "a" * 32), 0)
        ack, result = session.handle(("Q", 1, "ARM", "2,1"), 10)
        self.assertEqual(ack, ("A", 1, "REGISTERED", "-"))
        self.assertEqual(result, ("R", 1, "REJECTED", "UNSUPPORTED,N,SW"))
        self.assertEqual(session.handle(("Q", 1, "ARM", "02,01"), 11), (ack, result))
        self.assertIn(",1,SYNCED,UNARMED,", session.handle(("Q", 0, "SYNC", "b" * 32), 11)[0][3])

    def test_numeric_slots_and_parallel_replay(self):
        pairs = [
            ("REF", "X,0,1", "X,-000,01"),
            ("PAR", "2;MXY,0,-1,1,1,1,1;PMOVE,WATER,0,1,1,0,1",
             "02;MXY,-0,-01,01,1,1,1;PMOVE,WATER,000,1,01,0,01"),
        ]
        for code, first, repeat in pairs:
            session = DiagnosticSession(512, 3000)
            session.handle(("Q", 0, "SYNC", "a" * 32), 0)
            expected = session.handle(("Q", 1, code, first), 1)
            self.assertEqual(session.handle(("Q", 1, code, repeat), 2), expected)
        for code, first, changed in (("ARM", "2,0", "2,-0"), ("HOME", "00,1,1", "0,1,1")):
            session = DiagnosticSession(512, 3000)
            session.handle(("Q", 0, "SYNC", "a" * 32), 0)
            session.handle(("Q", 1, code, first), 1)
            self.assertIn("ID_CONFLICT", session.handle(("Q", 1, code, changed), 2)[0][3])


if __name__ == "__main__":
    unittest.main()
