from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import b1_repl
from board_query import capture, capture_loopback, query_frame, verify_loopback, UART_CONTROL


class Clock:
    def __init__(self):
        self.tick = (1 << 24) - 10000

    def ticks_us(self):
        return self.tick % (1 << 24)

    def ticks_diff(self, left, right):
        return ((left - right + (1 << 23)) % (1 << 24)) - (1 << 23)

    def sleep_ms(self, ms):
        self.tick += ms * 1000

    def ticks_ms(self):
        return self.tick // 1000


class Uart:
    def __init__(self, incoming, short=False):
        self.incoming = list(incoming)
        self.sent = []
        self.short = short

    def read(self, size):
        data = self.incoming.pop(0) if self.incoming else None
        assert data is None or len(data) <= size
        return data

    def write(self, frame):
        self.sent.append(frame)
        return len(frame) - int(self.short)


class BoardQueryTests(unittest.TestCase):
    def test_repl_accepts_body_or_checked_frame(self):
        for text in ("INNum,1,3", "#INNum,1,3*", "#INNum,1,3*D0\r\n"):
            self.assertEqual(b1_repl._b1_frame(text), b"#INNum,1,3*D0")
        for text in ("#INNum,1,3*00", "ALLPulse,1,0\n#STOP,1,0", "#*"):
            with self.assertRaises(ValueError):
                b1_repl.send(text)

    def test_repl_controls_check_ack_and_status_without_resending(self):
        stopped = b"#ALLRunStatus,1,0*0000*82\r\n"
        enabled = b"#ALLRunStatus,1,0*1111*86\r\n"
        query = b"#ALLRunStatus,1,0*98"
        for fn, frame, state, expected in (
            (b1_repl.stop_all, b"#STOP,1,0,1111*3C", stopped, "0000"),
            (b1_repl.enable_all, b"#ENABLE,1,0,1111*9D", enabled, "1111"),
            (b1_repl.enable_all, b"#ENABLE,1,0,1111*9D", stopped, None),
        ):
            prior = b"late reply" if fn is b1_repl.stop_all else None
            uart = Uart([prior, frame[:-2], b"OK\r\n", None, state])
            with patch.object(b1_repl, "_b1_uart", uart), patch.object(b1_repl, "time", Clock()):
                if expected is None:
                    with self.assertRaises(OSError):
                        fn()
                else:
                    self.assertEqual(fn(), expected)
                self.assertEqual(uart.sent, [frame, query])
        uart = Uart([None, b"#STOP,1,0,1111*O"])
        with patch.object(b1_repl, "_b1_uart", uart), patch.object(b1_repl, "time", Clock()):
            with self.assertRaises(OSError):
                b1_repl.stop_all()
            self.assertEqual(uart.sent, [b"#STOP,1,0,1111*3C"])

    def test_four_axis_manual_queries(self):
        for query, axis, expected in (("status", None, b"#ALLRunStatus,1,0*98"),
                                      ("counter", None, b"#ALLPulse,1,0*E8"),
                                      ("fault", None, b"#Error_Value,1,0*6C"),
                                      ("limits", None, b"#SwitchStatus,1,0*FC"),
                                      ("axis-counter", 2, b"#Pulse,1,2*11")):
            self.assertEqual(query_frame(query, 1, axis), expected)
        self.assertEqual(query_frame("axis-counter", 2, 3), b"#Pulse,2,3*13")
        self.assertEqual(query_frame("axis-counter", 1, 4, "B2"), b"#Pulse,1,4*13")
        with self.assertRaises(ValueError):
            query_frame("axis-counter", 1, 5, "B2")
        for query, address, axis in (("axis-counter", 1, None), ("axis-counter", 1, 4),
                                     ("status", 1, 0), ("status", 65535, None), ("status", -1, None)):
            with self.assertRaises(ValueError):
                query_frame(query, address, axis)

    def test_loopback_verifies_received_content_and_restores_control(self):
        frame = query_frame("counter")
        address = UART_CONTROL[1]
        registers = {address: 0x301}
        uart = Uart([None, frame[:2], frame[2:]])
        original_write = uart.write

        def write(data):
            self.assertEqual(registers[address], 0x381)
            return original_write(data)

        with patch.object(uart, "write", write):
            sample = capture_loopback(uart, frame, Clock(), registers, address)
        self.assertEqual(registers[address], 0x301)
        sample.update(controller="B2", uart=1, query="counter")
        verify_loopback("B2", "counter", sample)
        sample["chunks"][0]["rx_hex"] = "0000"
        with self.assertRaises(ValueError):
            verify_loopback("B2", "counter", sample)
        with patch.object(uart, "write", side_effect=OSError("UART")):
            with self.assertRaises(OSError):
                capture_loopback(uart, frame, Clock(), registers, address)
        self.assertEqual(registers[address], 0x301)

    def test_timed_fragments_and_disconnected_queries(self):
        for frame in (query_frame("status"), query_frame("counter")):
            body, crc = frame[:-2], frame[-2:]
            self.assertEqual(int(crc, 16), sum(body) & 255)
            uart = Uart([b"old", None, b"*1", None, b"1*"])
            result = capture(uart, frame, Clock())
            self.assertEqual(uart.sent, [frame])
            self.assertEqual(result["prior_hex"], b"old".hex())
            self.assertEqual(result["chunks"], [{"elapsed_us": 1000, "rx_hex": "2a31"}, {"elapsed_us": 2000, "rx_hex": "312a"}])
            self.assertEqual(result["elapsed_us"], 2000000)
            silent = capture(Uart([], short=True), frame, Clock())
            self.assertEqual(silent["received_bytes"], 0)
            self.assertTrue(silent["short_write"])

    def test_both_capture_limits(self):
        for packets in ([b"x"] * 32, [bytes(64)] * 8):
            result = capture(Uart([None, *packets]), query_frame("status"), Clock())
            self.assertTrue(result["capture_limited"])
            self.assertEqual(result["received_bytes"], sum(map(len, packets)))
