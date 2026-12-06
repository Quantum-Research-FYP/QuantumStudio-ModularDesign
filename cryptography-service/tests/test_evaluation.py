import math
import random
import statistics
import time

import pytest
from hypothesis import given, settings, strategies as st

from app.algorithms.registry import get_adapter
from app.config import Settings
from app.conformance import official_findings
from app.evaluation import capabilities, execute, timing, validate
from app.schemas import Configuration, JobInput
from app.workers import WorkerManager


def config(**changes):
    values = dict(implementationIds=["pqcrypto-ml-kem-512"], operations=["keygen"], iterations=1,
                  warmup=8, repetitions=2, messageSizes=[], randomizeOrder=True,
                  timeoutSeconds=30, inputSeed=42, evaluation=dict(
                      tests=["conformance", "robustness", "secret-handling", "memory-safety", "hardware-security"],
                      samplesPerClass=64, robustnessCases=16, environment="local-reviewed-worker"))
    return Configuration(**{**values, **changes})


def test_contract_rejects_unbounded_or_misrouted_work():
    bounds = Settings(token="")
    with pytest.raises(ValueError):
        validate(config(repetitions=6), bounds)
    with pytest.raises(ValueError):
        validate(config(randomizeOrder=False), bounds)
    with pytest.raises(ValueError):
        validate(config(operations=["decapsulate"]), bounds)
    with pytest.raises(ValueError):
        JobInput(id="misroute", experimentType="benchmark", configuration=config())
    assert [row["id"] for row in capabilities() if not row["supported"]] == ["memory-safety", "hardware-security"]


def test_welch_effect_and_interval():
    fixed, other = list(range(128)), list(range(8, 136))
    result = timing.welch(fixed, other)
    variance = statistics.variance(fixed)
    assert result["differenceNs"] == 8
    assert result["degreesOfFreedom"] == pytest.approx(254)
    assert result["t"] == pytest.approx(8 / math.sqrt(2 * variance / 128))
    assert result["cohenD"] == pytest.approx(8 / math.sqrt(variance))
    assert result["confidenceInterval95Ns"] == pytest.approx([-1.13149, 17.13149], abs=.0001)
    assert timing.welch([1]*128, [2]*128)["t"] is None


def statistical_trial(t, control_negative=0, control_positive=8):
    return {"statistics": {"t": t}, "controls": {
        "negative": {"statistics": {"t": control_negative}}, "positive": {"statistics": {"t": control_positive}}}}


def test_screen_requires_reproduced_direction_and_qualified_controls():
    assert timing.classify([statistical_trial(6), statistical_trial(5)])[0] == "POTENTIAL ISSUE"
    assert timing.classify([statistical_trial(6), statistical_trial(-8)])[0] == "INCONCLUSIVE"
    assert timing.classify([statistical_trial(1), statistical_trial(2, control_negative=5)])[0] == "INCONCLUSIVE"
    assert timing.classify([statistical_trial(1), statistical_trial(2)])[0] == "NO SIGNIFICANT EVIDENCE DETECTED"


def test_real_timing_control_and_balanced_seeded_order():
    deadline = time.monotonic() + 10
    negative = lambda _: sum(range(32))
    positive = lambda label: sum(range(8000 if label else 32))
    a = timing.collect(512, 64, random.Random(123), negative, 1, deadline)
    b = timing.collect(512, 64, random.Random(123), positive, 1, deadline)
    assert a["statistics"]["t"] is not None
    assert b["statistics"]["t"] >= timing.THRESHOLD
    labels = [label for label, _ in a["raw"]]
    assert set(labels) == {0, 1} and labels.count(0) == labels.count(1) == 512
    assert labels == [label for label, _ in b["raw"]]
    assert labels != sorted(labels)


@pytest.mark.parametrize("ident", ["pqcrypto-ml-kem-512", "pqcrypto-ml-kem-768", "pqcrypto-ml-kem-1024",
                                  "pqcrypto-ml-dsa-44", "pqcrypto-ml-dsa-65", "pqcrypto-ml-dsa-87"])
def test_extended_acvp_vectors(ident):
    results = official_findings(get_adapter(ident), extended=True)
    assert not any(row["status"] == "FAIL" for row in results)
    assert sum(row["status"] == "PASS" for row in results) == (8 if "-kem-" in ident else 4)


@given(st.binary(max_size=192).filter(lambda data: len(data) != 64))
@settings(max_examples=32, derandomize=True, deadline=None, database=None)
def test_hypothesis_real_ed25519_rejects_invalid_signature_length(data):
    adapter = get_adapter("cryptography-ed25519")
    try:
        key = adapter.keygen()
        assert adapter.verify(key.public, b"synthetic input", data) is False
    finally:
        adapter.cleanup()


def test_local_evaluator_reports_unsupported_and_cleanup_separately():
    progress = []
    result = execute(JobInput(id="local", experimentType="security", configuration=config()), Settings(token=""), progress.append)
    assert result["schemaVersion"] == 4 and not result["operationResults"]
    assert progress[-1]["completed"] == progress[-1]["total"] == 6
    findings = result["securityEvaluation"]["findings"]
    states = {row.get("check", row["evaluator"]): row["status"] for row in findings}
    assert states == {"conformance": "PASS", "robustness": "PASS", "secret-handling": "PASS",
                      "native-zeroization": "NOT SUPPORTED", "memory-safety": "NOT SUPPORTED",
                      "hardware-security": "NOT SUPPORTED"}
    robustness = next(f for f in findings if f["evaluator"] == "robustness")
    assert len(robustness["trials"]) == 2
    for trial in robustness["trials"]:
        assert len(trial["cases"]) == 16
        assert all(case["syntheticInputHex"] is None for case in trial["cases"])


def test_closed_supervisor_refuses_admission():
    manager = WorkerManager(Settings(token=""))
    manager.close()
    assert not manager.healthy()
    assert manager.workers()["available"] == 0
    with pytest.raises(RuntimeError):
        manager.submit(JobInput(id="closed", experimentType="security", configuration=config()))


def test_dedicated_security_job_can_be_cancelled():
    manager = WorkerManager(Settings(token=""))
    try:
        plan = config(repetitions=5, evaluation=dict(tests=["timing"], samplesPerClass=1000,
                      robustnessCases=8, environment="local-reviewed-worker"))
        manager.submit(JobInput(id="security-cancel", experimentType="security", configuration=plan))
        deadline = time.monotonic() + 3
        while manager.get("security-cancel")["status"] == "queued" and time.monotonic() < deadline:
            time.sleep(.02)
        assert manager.get("security-cancel")["status"] == "running"
        cancelled = manager.cancel("security-cancel")
        assert cancelled["status"] == "cancelled" and "result" not in cancelled
        assert manager.workers()["active"] == 0
    finally:
        manager.close()
