import math
import random
import statistics


MIN_INDEPENDENT_REPETITIONS = 10
BOOTSTRAP_RESAMPLES = 5000


def quantile(ordered: list, p: float) -> float:
    position = (len(ordered) - 1) * p
    lower = math.floor(position)
    upper = math.ceil(position)
    return ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower)


def summarize(values: list[int | float], *, independent: bool = False) -> dict:
    if not values:
        raise ValueError("Statistics require at least one sample")
    ordered = sorted(values)
    if any(type(value) not in (int, float) or not math.isfinite(value) or value < 0 for value in ordered):
        raise ValueError("Measurements must be finite nonnegative numbers")

    variance = statistics.variance(ordered) if len(ordered) > 1 else 0.0
    count = len(ordered)
    mean, median, stddev = statistics.mean(ordered), statistics.median(ordered), math.sqrt(variance)
    q1, q3 = quantile(ordered, .25), quantile(ordered, .75)
    cv = stddev / mean if count > 1 and mean > 0 else None
    interval = None
    if not independent:
        inference_status = "correlated-operation-samples"
    elif count < MIN_INDEPENDENT_REPETITIONS:
        inference_status = "insufficient-repetitions"
    elif not variance:
        inference_status = "no-observed-variation"
    else:
        rng = random.Random(230204)
        means = sorted(statistics.mean(rng.choices(ordered, k=count)) for _ in range(BOOTSTRAP_RESAMPLES))
        interval = [quantile(means, .025), quantile(means, .975)]
        inference_status = "estimated"
    return {"count": len(ordered), "min": ordered[0], "max": ordered[-1],
        "mean": mean, "median": median, "stddev": stddev, "variance": variance, "q1": q1, "q3": q3,
        "iqr": q3 - q1, "p90": quantile(ordered, .9), "p95": quantile(ordered, .95), "p99": quantile(ordered, .99),
        "confidenceInterval95": interval, "inferenceStatus": inference_status,
        "standardError": stddev / math.sqrt(count) if independent and count > 1 else None,
        "coefficientOfVariation": cv, "medianAbsoluteDeviation": statistics.median(abs(v - median) for v in ordered),
        "stability": ("descriptive-only" if not independent else
                      "insufficient-repetitions" if count < MIN_INDEPENDENT_REPETITIONS or cv is None else
                      "higher-variation" if cv > .10 else "lower-variation")}
