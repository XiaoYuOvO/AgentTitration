from statistics import linear_regression, mean


def fit_stroke(samples, start, target, period_us):
    if start == target:
        return None
    stable = []
    previous_end = None
    elapsed = longest = 0
    for begin, end, position in samples:
        duration = (end - begin) % period_us
        gap = 0 if previous_end is None else (begin - previous_end) % period_us
        if max(gap, duration) >= period_us // 2:
            raise ValueError("采样时差超出时钟半周期。")
        elapsed += gap
        if 0.2 <= (position - start) / (target - start) <= 0.8:
            stable.append(((elapsed + duration / 2) / 1e6, position))
        elapsed += duration
        longest = max(longest, duration)
        previous_end = end
    if len({t for t, _ in stable}) < 3:
        return None
    times, positions = zip(*stable)
    center = mean(positions)
    variance = sum((p - center) ** 2 for p in positions)
    if not variance:
        return None
    slope, offset = linear_regression(times, positions)
    residual = sum((p - (slope * t + offset)) ** 2 for t, p in stable)
    return dict(samples=len(stable), slope=slope, r2=1 - residual / variance, max_query_us=longest)


def fit_speeds(speed_slopes):
    speeds, slopes = zip(*speed_slopes)
    if min(speeds) <= 0:
        raise ValueError("原始速度必须为正。")
    rates = [abs(slope) for slope in slopes]
    coefficient = sum(s * rate for s, rate in zip(speeds, rates)) / sum(s * s for s in speeds)
    return coefficient, linear_regression(speeds, rates) if len(set(speeds)) > 1 else None
