"""Host simulation for the one-off MicroPython script; no real hardware."""

import contextlib
import importlib.util
import io
from pathlib import Path
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "tools" / "pump_speed_calibration.py"
SPEC = importlib.util.spec_from_file_location("pump_calibration", SCRIPT)
cal = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(cal)


class Clock:
    PERIOD = 1 << 30

    def __init__(self, start=0):
        self.now = start

    def ticks_us(self):
        return self.now % self.PERIOD

    def ticks_diff(self, a, b):
        half = self.PERIOD // 2
        return (a - b + half) % self.PERIOD - half

    def sleep_ms(self, value):
        self.now += value * 1000


class Controller:
    def __init__(self, clock, position=-70000, fault=None):
        self.clock = clock
        self.position = position
        self.fault = fault
        self.commands = []
        self.motion = None
        self.reply = b""
        self.uart_2 = self

    def check_sum(self, body):
        return "%02X" % (sum(body.encode()) & 255)

    def update(self):
        if self.motion:
            start_time, start, delta, speed = self.motion
            distance = (self.clock.now - start_time) / 1e6 * speed * 18
            if self.fault == "stall":
                distance = 0
            self.position = start + (1 if delta > 0 else -1) * int(min(abs(delta), distance))
            if distance >= abs(delta):
                self.motion = None

    def write(self, data):
        self.update()
        body = data[:-2].decode()
        assert data[-2:].decode() == self.check_sum(body)
        self.commands.append(body)
        if body.startswith("#RUN,"):
            parts = body[:-1].split(",")
            self.motion = (self.clock.now, self.position, int(parts[3]), int(parts[4]))
            self.reply = (body + "OK\r\n").encode()
        elif body.startswith("#STOP,"):
            self.motion = None
            self.reply = (body + "OK\r\n").encode()
        elif body.startswith("#ALLPulse,"):
            self.reply = (body + "%d,5242857,-5462,20400,571428*00\r\n" % self.position).encode()
        elif body.startswith("#ALLRunStatus,"):
            self.reply = (body + ("01111" if self.motion else "11111") + "*00\r\n").encode()
        else:
            raise AssertionError(body)
        return len(data)

    def read_command(self, uart):
        self.clock.sleep_ms(100)
        if self.fault == "interrupt" and self.motion:
            raise KeyboardInterrupt()
        return self.reply

    def runs(self):
        return [c for c in self.commands if c.startswith("#RUN,")]

    def stops(self):
        return [c for c in self.commands if c.startswith("#STOP,")]


class CalibrationTests(unittest.TestCase):
    def invoke(self, clock, ctr, **kwargs):
        with patch.object(cal, "time", clock), contextlib.redirect_stdout(io.StringIO()):
            return cal.run(ctr, **kwargs)

    def test_known_rate_forward_and_reverse(self):
        clock = Clock()
        ctr = Controller(clock)
        results = self.invoke(clock, ctr)
        self.assertEqual(len(results), 6)
        self.assertEqual(len(ctr.runs()), 6)
        self.assertEqual(ctr.position, -70000)
        self.assertEqual([r["direction"] for r in results], [1, -1] * 3)
        for result in results:
            self.assertAlmostEqual(result["k"], 18, delta=0.01)
            self.assertGreater(result["r2"], 0.999)
            self.assertGreaterEqual(result["fit_n"], 3)
            self.assertEqual(result["max_query_ms"], 100)
        with contextlib.redirect_stdout(io.StringIO()) as output:
            cal.print_samples(results)
        self.assertIn("leg,speed,direction,time_us,pulse,query_us", output.getvalue())

    def test_clock_wrap(self):
        clock = Clock(Clock.PERIOD - 500000)
        results = self.invoke(clock, Controller(clock), speeds=(100,))
        self.assertAlmostEqual(results[0]["k"], 18, delta=0.01)
        self.assertTrue(all(t >= 0 for t, p, q in results[0]["samples"]))

    def test_reverse_first_near_upper_limit(self):
        clock = Clock()
        ctr = Controller(clock, position=180000)
        results = self.invoke(clock, ctr, speeds=(100,))
        self.assertEqual([r["direction"] for r in results], [-1, 1])
        self.assertEqual(ctr.position, 180000)

    def test_outside_limits_never_sends_run(self):
        clock = Clock()
        ctr = Controller(clock, position=-195000)
        with self.assertRaises(ValueError):
            self.invoke(clock, ctr)
        self.assertEqual(ctr.runs(), [])

    def test_timeout_sends_stop_without_return_stroke(self):
        clock = Clock()
        ctr = Controller(clock, fault="stall")
        with self.assertRaisesRegex(ValueError, "Motion timeout"):
            self.invoke(clock, ctr, timeout_s=1)
        self.assertEqual(len(ctr.runs()), 1)
        self.assertEqual(len(ctr.stops()), 1)
        self.assertIsNone(ctr.motion)
        self.assertTrue(cal.last_samples)

    def test_interrupt_after_run_stops_without_reading_an_ack(self):
        clock = Clock()
        ctr = Controller(clock, fault="interrupt")
        with self.assertRaises(KeyboardInterrupt):
            self.invoke(clock, ctr)
        self.assertEqual(len(ctr.runs()), 1)
        self.assertEqual(len(ctr.stops()), 1)
        self.assertIsNone(ctr.motion)

    def test_missing_limits_or_bad_speed_never_moves(self):
        for kwargs in (dict(speeds=(0,)), dict(stroke=0), dict(timeout_s=121)):
            clock = Clock()
            ctr = Controller(clock)
            with self.assertRaises(ValueError):
                self.invoke(clock, ctr, **kwargs)
            self.assertEqual(ctr.commands, [])


if __name__ == "__main__":
    unittest.main()
