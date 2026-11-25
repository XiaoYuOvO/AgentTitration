import argparse
import json
from pathlib import Path
from statistics import mean


def regression(x, y):
    mx, my = mean(x), mean(y)
    variance = sum((v - mx) ** 2 for v in x)
    if variance == 0:
        raise ValueError("Distinct sample times or speeds required")
    rate = sum((a - mx) * (b - my) for a, b in zip(x, y)) / variance
    offset = my - rate * mx
    residual = sum((b - a * rate - offset) ** 2 for a, b in zip(x, y))
    spread = sum((v - my) ** 2 for v in y)
    return rate, offset, 1 - residual / spread if spread else None


def fit_stroke(start, target, period, samples):
    if start == target or period <= 0:
        raise ValueError("Invalid stroke or clock")
    times, positions = [], []
    before = None
    absolute = longest = 0
    for left, right, value in samples:
        duration = (right - left) % period
        between = 0 if before is None else (left - before) % period
        if max(between, duration) * 2 >= period:
            raise ValueError("Ambiguous clock wrap or out-of-order sample")
        absolute += between
        longest = max(longest, duration)
        if 0.2 <= (value - start) / (target - start) <= 0.8:
            times.append((absolute + duration / 2) / 1000000)
            positions.append(value)
        absolute += duration
        before = right
    if len(set(times)) < 3 or len(set(positions)) < 3:
        raise ValueError("At least three independent samples in the middle 60% required")
    rate, _, r2 = regression(times, positions)
    return dict(pulse_rate=rate, r_squared=r2, max_query_us=longest, samples=len(times))


def fit_series(strokes):
    details = []
    for item in strokes:
        if item.get("error") is not None:
            raise ValueError("Incomplete stroke: " + str(item["error"]))
        speed = item["speed"]
        if speed <= 0:
            raise ValueError("Positive raw speed required")
        row = fit_stroke(item["start"], item["target"], item["period"], item["samples"])
        details.append(dict(row, speed=speed, k=abs(row["pulse_rate"]) / speed))
    if not details:
        raise ValueError("No strokes supplied")
    x = [r["speed"] for r in details]
    y = [abs(r["pulse_rate"]) for r in details]
    result = dict(strokes=details, k=sum(a * b for a, b in zip(x, y)) / sum(a * a for a in x))
    if len(set(x)) > 1:
        slope, intercept, r2 = regression(x, y)
        result["linear"] = dict(slope=slope, intercept=intercept, r_squared=r2)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("measurements", nargs="+", type=Path)
    strokes = [stroke for path in parser.parse_args().measurements for stroke in json.loads(path.read_text(encoding="utf-8"))]
    print(json.dumps(fit_series(strokes), indent=2))
