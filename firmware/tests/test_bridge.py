import unittest
from paths import FIRMWARE
from devices.board import Exchange
from transport.bridge import BoardBridge
from transport.lines import Lines


class Uart:
    def __init__(self):
        self.tx = []
        self.rx = b""

    def read(self, count):
        data, self.rx = self.rx[:count], self.rx[count:]
        return data

    def write(self, data):
        self.tx.append(data)
        return len(data)


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.a, self.b = Uart(), Uart()
        self.bridge = BoardBridge(
            {n: Exchange(u, lambda a, b: a - b) for n, u in (("B1", self.a), ("B2", self.b))}
        )

    def test_routes_original_bytes_and_preserves_raw_reply(self):
        lines = Lines(64)
        lines.feed(b"B2:#ALLP")
        lines.feed(b"ulse,1,0*E8\r\nB1:#ALLPulse,1,0*E8\n")
        for now, (port, name) in enumerate(((self.b, b"B2"), (self.a, b"B1"))):
            self.assertEqual(self.bridge.receive(lines.ready.pop(0), now), b"")
            self.assertEqual(port.tx, [b"#ALLPulse,1,0*E8"])
            self.assertFalse(self.bridge.can_receive())
            port.rx = b"#ALLPulse,1"
            self.assertEqual(self.bridge.poll(now), b"")
            port.rx = b",0*NG\r\n"
            self.assertEqual(self.bridge.poll(now), name + b":#ALLPulse,1,0*NG\r\n")

    def test_timeout_does_not_resend_or_associate_late_response(self):
        line = b"B2:#ALLPulse,1,0*E8"
        self.bridge.receive(line, 0)
        self.assertEqual(self.bridge.poll(1000), b"ERR:BOARD_TIMEOUT\r\n")
        self.assertEqual(self.bridge.receive(line, 1001), b"ERR:BOARD_BUSY\r\n")
        self.b.rx = b"#ALLPulse,1,0*NG\r\n"
        self.assertEqual(self.bridge.poll(1002), b"")
        self.assertEqual(len(self.b.tx), 1)
        self.assertEqual(self.bridge.receive(line, 1003), b"")

    def test_lost_run_allows_explicit_stop_across_disconnect(self):
        from devices.board import command

        run = command("RUN", 1, 0, 50, 60)
        stop = command("STOP", 1, 0)
        self.bridge.receive(b"B2:" + run, 0)
        self.bridge.disconnect(5)
        self.assertEqual(self.bridge.receive(b"B2:" + stop, 6), b"")
        self.b.rx = run[:-2] + b"OK"
        self.assertEqual(self.bridge.poll(7), b"")
        self.b.rx = b"\r\n" + stop[:-2] + b"OK\r\n"
        self.assertEqual(self.bridge.poll(8), b"B2:" + stop[:-2] + b"OK\r\n")
        self.assertEqual(self.b.tx, [run, stop])

    def test_timed_out_run_without_late_reply_allows_stop_and_counter_query(self):
        from devices.board import command

        run = command("RUN", 1, 0, 50, 60)
        stop = command("STOP", 1, 0)
        count = command("ALLPulse", 1, 0)
        self.bridge.receive(b"B2:" + run, 0)
        self.assertEqual(self.bridge.poll(1000), b"ERR:BOARD_TIMEOUT\r\n")
        self.assertEqual(self.bridge.receive(b"B2:" + stop, 1001), b"")
        self.b.rx = stop[:-2] + b"OK\r\n"
        self.assertEqual(self.bridge.poll(1002), b"B2:" + stop[:-2] + b"OK\r\n")
        self.assertEqual(self.bridge.receive(b"B2:" + count, 1003), b"")
        self.assertEqual(self.b.tx, [run, stop, count])

    def test_lost_stop_is_sent_again_only_on_explicit_input_without_false_confirmation(self):
        stop = b"#STOP,1,0*4C"
        self.bridge.receive(b"B2:" + stop, 0)
        self.assertEqual(self.bridge.poll(1000), b"ERR:BOARD_TIMEOUT\r\n")
        self.assertEqual(self.bridge.receive(b"B2:" + stop, 1001), b"ERR:STOP_UNCONFIRMED\r\n")
        self.b.rx = stop[:-2] + b"OK\r\n"
        self.assertEqual(self.bridge.poll(1002), b"")
        self.assertEqual(self.b.tx, [stop, stop])

    def test_overflow_and_invalid_prefix_never_touch_uart(self):
        lines = Lines(4)
        lines.feed(b"12345\nB3:X\n")
        self.assertEqual(
            [self.bridge.receive(s, 0) for s in lines.ready],
            [b"ERR:FRAME_LIMIT\r\n", b"ERR:BOARD_PREFIX\r\n"],
        )
        self.assertFalse(self.a.tx or self.b.tx)


class ReopeningPort:
    generation = 1
    dtr = True
    sent = 0

    def read(self):
        self.generation = 2
        return 2, b"request\n"


class SwitchingSession:
    def __init__(self):
        self.events = []

    def can_receive(self):
        return True

    def poll(self, now):
        return b""

    def disconnect(self, now):
        self.events.append("disconnect")

    def receive(self, line, now):
        self.events.append(line)
        return b"NEED_SYNC"


class UsbEpochTests(unittest.TestCase):
    def test_first_packet_arrives_during_read(self):
        from transport.lines import Server

        app = SwitchingSession()
        server = Server(ReopeningPort(), app)
        server.step(1)
        self.assertEqual(app.events, ["disconnect", b"request"])
        self.assertEqual(server.output, b"NEED_SYNC")
