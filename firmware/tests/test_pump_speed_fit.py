from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from pump_speed_fit import fit_speeds, fit_stroke


class PumpSpeedTests(unittest.TestCase):
    def test_bidirectional_strokes_across_tick_wrap(self):
        period = 1 << 30
        rates = []
        for speed in (100, 200, 400):
            for direction in (1, -1):
                start = 0 if direction == 1 else 20000
                target = start + direction * 20000
                samples = []
                for step in range(0, 20001, 2000):
                    mid = period - 400000 + round(step * 1e6 / (speed * 20))
                    samples.append(((mid - 100) % period, (mid + 100) % period, start + direction * step))
                result = fit_stroke(samples, start, target, period)
                self.assertEqual((result["samples"], result["max_query_us"]), (7, 200))
                self.assertAlmostEqual(result["r2"], 1)
                self.assertAlmostEqual(result["slope"], direction * speed * 20)
                self.assertIsNone(fit_stroke(samples[:4], start, target, period))
                rates.append((speed, result["slope"]))
        coefficient, fit = fit_speeds(rates)
        self.assertAlmostEqual(coefficient, 20)
        self.assertAlmostEqual(fit.slope, 20)
        self.assertAlmostEqual(fit.intercept, 0)
        self.assertIsNone(fit_speeds(rates[:2])[1])
