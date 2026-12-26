"""Fixed-budget, balanced, public-input timing screen."""
import hashlib
import math
import random
import statistics
import time

from ..algorithms.interfaces import KEMAdapter, KeyAgreementAdapter, SignatureAdapter

REFERENCE = "https://eprint.iacr.org/2016/1123"
THRESHOLD = 4.5


def welch(fixed, random_inputs):
    n, m = len(fixed), len(random_inputs)
    a, b = statistics.variance(fixed), statistics.variance(random_inputs)
    delta = statistics.mean(random_inputs) - statistics.mean(fixed)
    x, y = a / n, b / m
    if not x + y:
        return {"t": None, "degreesOfFreedom": None, "differenceNs": delta,
                "cohenD": None, "confidenceInterval95Ns": None}
    error = math.sqrt(x + y)
    degrees = (x + y) ** 2 / (x * x / (n - 1) + y * y / (m - 1))
    # Cornish-Fisher approximation for the two-sided 95% t critical value.
    # Admission requires >=64 samples per class, so Welch df is at least 63.
    z = 1.959963984540054
    critical = z + (z**3 + z) / (4 * degrees) + (5*z**5 + 16*z**3 + 3*z) / (96 * degrees**2)
    pooled = math.sqrt(((n - 1) * a + (m - 1) * b) / (n + m - 2))
    return {"t": delta / error, "degreesOfFreedom": degrees, "differenceNs": delta,
            "cohenD": delta / pooled, "confidenceInterval95Ns": [delta - critical * error, delta + critical * error]}


def inputs(adapter, rng):
    pair = adapter.keygen()
    if isinstance(adapter, SignatureAdapter):
        messages = [rng.randbytes(32) for _ in range(33)]
        vectors = [(m, adapter.sign(pair.secret, m)) for m in messages]

        def operation(index):
            message, signature = vectors[index]
            if adapter.verify(pair.public, message, signature) is not True:
                raise ValueError("Valid timing fixture rejected")

        return "Signature verification", "One valid 32-byte message/signature vs a corpus of 32 valid equal-length pairs under the same key.", operation
    if isinstance(adapter, KEMAdapter):
        ciphertexts = [adapter.encapsulate(pair.public).ciphertext for _ in range(33)]
        return "KEM decapsulation", "One valid ciphertext vs a corpus of 32 valid ciphertexts under the same key.", lambda i: adapter.decapsulate(pair.secret, ciphertexts[i])
    if isinstance(adapter, KeyAgreementAdapter):
        peers = [adapter.keygen().public for _ in range(33)]
        return "Key derivation", "One peer public key vs a corpus of 32 independently generated peer public keys under the same local key.", lambda i: adapter.derive(pair.secret, peers[i])
    raise ValueError("Unsupported timing adapter")


def collect(count, warmup, rng, operation, corpus_size, deadline):
    labels = [0] * count + [1] * count
    rng.shuffle(labels)
    values = [[], []]
    # Generate selection before the measurement and warm both classes.
    order = [(label, rng.randint(1, corpus_size) if label else 0) for label in labels]
    for index in range(warmup):
        if time.monotonic() >= deadline:
            raise TimeoutError()
        operation(1 if index % 2 else 0)
    raw = []
    for label, index in order:
        if time.monotonic() >= deadline:
            raise TimeoutError()
        start = time.perf_counter_ns()
        operation(index)
        elapsed = time.perf_counter_ns() - start
        values[label].append(elapsed)
        raw.append((label, elapsed))
    return {"raw": raw, "statistics": welch(*values)}


def trial(adapter, config, repetition, deadline):
    seed = config.inputSeed + repetition * 65537
    name, classes, operation = inputs(adapter, random.Random(seed))
    payload = bytes(512)

    def negative(_):
        hashlib.sha256(payload).digest()

    def positive(label):
        for _ in range(64 if label else 1):
            hashlib.sha256(payload).digest()

    count, warmup = config.evaluation.samplesPerClass, config.warmup
    controls = {
        name: collect(count, warmup, random.Random(seed + offset), workload, 1, deadline)
        for name, offset, workload in (("negative", 1, negative), ("positive", 2, positive))
    }
    return {"operation": name, "classes": classes, "seed": seed, "repetition": repetition, **collect(
        count, warmup, random.Random(seed + 3), operation, 32, deadline), "controls": controls}


def classify(trials):
    def statistic(item):
        return item["statistics"]["t"]
    if not all(statistic(t) is not None and statistic(t["controls"]["positive"]) is not None
               and statistic(t["controls"]["positive"]) >= THRESHOLD and statistic(t["controls"]["negative"]) is not None
               and abs(statistic(t["controls"]["negative"])) < THRESHOLD for t in trials):
        return "INCONCLUSIVE", "At least one trial or methodological control did not meet the screening criteria."
    values = [statistic(t) for t in trials]
    if all(v >= THRESHOLD for v in values) or all(v <= -THRESHOLD for v in values):
        return "POTENTIAL ISSUE", "All repetitions crossed the threshold in the same direction."
    if any(abs(v) >= THRESHOLD for v in values):
        return "INCONCLUSIVE", "A threshold crossing did not reproduce consistently across repetitions."
    return "NO SIGNIFICANT EVIDENCE DETECTED", "No repetition crossed the screening threshold."
