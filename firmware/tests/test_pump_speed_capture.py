import json
import unittest

from paths import FIRMWARE
from devices.board import Exchange
from devices.configuration import Profile
from devices.operations import Controller
from devices.simulator import MemoryUart, MemoryValve
from pump_speed_capture import capture_stroke
from pump_speed_fit import fit_series


class Clock:
    period = 1 << 30

    def __init__(self):
        self.ms = 0

    def ticks_ms(self):
        return self.ms

    def ticks_us(self):
        return self.ms * 1000 % self.period

    def ticks_add(self, tick, offset):
        return (tick + offset) % self.period

    @staticmethod
    def ticks_diff(later, earlier):
        return later - earlier

    def sleep_ms(self, duration):
        self.ms += duration


class SampleUart(MemoryUart):
    def __init__(self, start, midway_fault=False):
        super().__init__(5)
        self.counts[0] = start
        self.midway_fault = midway_fault
        self.commands = []

    def write(self, packet):
        self.commands.append(packet)
        return super().write(packet)

    def status(self, axis, args):
        if 0 in self.moving:
            delta, remaining, home = self.moving[0]
            if remaining:
                self.moving[0] = (delta, remaining - 1, home)
                self.counts[0] += delta // 8
                if self.midway_fault and remaining == 6:
                    self.counts[1] += 1
            else:
                self.states[0] = 1
                del self.moving[0]
        return self.values(self.states)

    def move(self, axis, args, home):
        super().move(axis, args, home)
        delta, _, homing = self.moving[axis]
        self.moving[axis] = (delta, 8, homing)


class PumpSpeedCaptureTests(unittest.TestCase):
    def run_stroke(self, start, delta, midway_fault=False):
        config = json.loads((FIRMWARE / "config/hardware.json").read_text())
        profile = Profile(config, "field")
        clock, valve = Clock(), MemoryValve()
        uart = SampleUart(start, midway_fault)
        board = Controller("B2", Exchange(uart, clock.ticks_diff), 1, 5)
        result = capture_stroke(profile, board, valve, clock, start, -32000, 0, delta,
                                200, 5000, 499 if delta > 0 else 1501)
        return result, uart

    def test_samples_both_directions_and_confirms_stop(self):
        results = []
        for start, delta in ((-32000, 12000), (-20000, -12000)):
            result, uart = self.run_stroke(start, delta)
            self.assertIsNone(result["error"])
            self.assertEqual(result["stop"], {"confirmation": "CONFIRMED", "counts": (start + delta, 0, 0, 0, 0), "error": None})
            self.assertEqual(uart.states, [0] * 5)
            self.assertEqual(sum(packet.startswith(b"#RUN,") for packet in uart.commands), 1)
            self.assertTrue(all(left < right for left, right, _ in result["samples"]))
            results.append(result)
        forward, reverse = fit_series(results)["strokes"]
        self.assertAlmostEqual(forward["pulse_rate"], -reverse["pulse_rate"])
        self.assertGreater(forward["pulse_rate"], 0)

    def test_count_mismatch_stops_and_keeps_partial_samples(self):
        result, uart = self.run_stroke(-32000, 12000, midway_fault=True)
        self.assertEqual(result["error"], "COUNT_MISMATCH")
        self.assertGreater(len(result["samples"]), 0)
        self.assertEqual(result["stop"]["confirmation"], "CONFIRMED")
        self.assertEqual(uart.states, [0] * 5)
        with self.assertRaisesRegex(ValueError, "Incomplete stroke"):
            fit_series([result])

    def test_start_mismatch_sends_only_read_queries(self):
        profile = Profile(json.loads((FIRMWARE / "config/hardware.json").read_text()), "field")
        clock, valve, uart = Clock(), MemoryValve(), SampleUart(-32000)
        board = Controller("B2", Exchange(uart, clock.ticks_diff), 1, 5)
        with self.assertRaisesRegex(ValueError, "REFERENCE_CHANGED"):
            capture_stroke(profile, board, valve, clock, -31000, -32000, 0, 12000, 200, 5000, 499)
        self.assertEqual([packet.split(b",", 1)[0] for packet in uart.commands],
                         [b"#ALLRunStatus", b"#Error_Value", b"#ALLPulse"])
