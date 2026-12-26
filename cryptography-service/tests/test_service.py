import json
import os
import subprocess
import sys
from types import SimpleNamespace
import time
from dataclasses import replace
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from app.algorithms.registry import FACTORIES, catalog, get_adapter
from app.algorithms.sdk import EXAMPLE_ID, digest, example_artifact, example_manifest
from app.benchmarking.engine import execute, validate_configuration
from app.benchmarking.analysis import compare_baseline
from app.benchmarking.environment import incremental_peak_rss
from app.benchmarking.statistics import summarize
from app.config import Settings
from app.conformance import official_findings
from app.main import app
from app.schemas import Configuration, JobInput
from app.security import evaluate
from app.workers import Coordinator, WorkerManager

LIMITS = Settings(token="test-only-internal-token-at-least-24-chars")


def configuration(**changes):
    values = dict(implementationIds=["pqcrypto-ml-kem-512", "pqcrypto-ml-kem-768"],
        operations=["keygen", "encapsulate", "decapsulate"], warmup=1, iterations=4,
        repetitions=2, messageSizes=[], randomizeOrder=True, inputSeed=42, timeoutSeconds=20)
    values.update(changes)
    return Configuration(**values)


@pytest.mark.parametrize("identifier", list(FACTORIES))
def test_real_adapter_correctness_and_negative_inputs(identifier):
    adapter = get_adapter(identifier)
    correctness, findings = evaluate(adapter, negative=True)
    assert any(item["status"] == "PASS" for item in correctness)
    assert not any(item["status"] == "FAIL" for item in correctness + findings)
    assert any(item["test"] == "Timing leakage screening" and item["status"] == "NOT SUPPORTED" for item in findings)
    assert all(item["implementationId"] == identifier for item in correctness + findings)


def test_registry_exposes_actual_versions_and_custom_adapter():
    items = catalog()
    assert len(items) == 15
    assert {item["name"] for item in items if item["standardization"] == "FIPS 205"} == {
        "SLH-DSA-SHA2-128s", "SLH-DSA-SHA2-128f",
    }
    assert any(item["id"] == "cryptography-ecdh-p256" and item["protocolWireVersion"] == 1 for item in items)
    assert all(item["available"] and item["libraryVersion"] and item["contractVersion"] == 1 for item in items)
    assert next(item for item in items if item["id"] == "example-reviewed-ed25519")["custom"]
    with pytest.raises(ValueError):
        get_adapter("os.system")


def test_managed_sdk_requires_matching_grant_and_runs_only_in_child():
    manager = WorkerManager(LIMITS)
    try:
        manifest = example_manifest()
        assert digest(example_artifact()) == manifest["artifactDigest"]
        before = "app.algorithms.sdk_example" in sys.modules
        assert any(item["id"] == EXAMPLE_ID and item["managed"] for item in catalog())
        cfg = configuration(implementationIds=[EXAMPLE_ID], operations=["keygen", "sign", "verify"],
                            messageSizes=[32], repetitions=1)
        request = JobInput(id="managed-adapter-validation", experimentType="security", configuration=cfg)
        with pytest.raises(ValueError):
            manager.submit(request)
        with pytest.raises(ValueError):
            manager.submit(request.model_copy(update={"approvedAdapters": {EXAMPLE_ID: "sha256:" + "0" * 64}}))
        manager.submit(request.model_copy(update={"approvedAdapters": {EXAMPLE_ID: manifest["artifactDigest"]}}))
        outcome = wait_for(manager, request.id, {"completed", "failed"})
        assert outcome["status"] == "completed", outcome
        assert outcome["result"]["implementations"][0]["manifest"] == manifest
        assert any(row["test"] == "Reviewed known-answer vector: RFC 8032 verification" and row["status"] == "PASS"
                   for row in outcome["result"]["correctnessResults"])
        assert len(outcome["result"]["operationResults"]) == 3
        assert ("app.algorithms.sdk_example" in sys.modules) == before
    finally:
        manager.close()


def test_coordinator_transport_excludes_secrets(monkeypatch):
    captured = {}
    monkeypatch.setenv("CRYPTO_SERVICE_TOKEN", "fixture-token")
    monkeypatch.setenv("MONGODB_URI", "fixture-database-secret")
    monkeypatch.setenv("CRYPTO_IMAGE_DIGEST", "sha256:published-image-id")

    class Stdin:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def write(self, value):
            captured["payload"] = value

    def launch(args, **kwargs):
        captured.update(kwargs)
        assert args[-2:] == ["app.coordinator", "5"]
        return SimpleNamespace(pid=123, stdin=Stdin())

    monkeypatch.setattr("app.workers.subprocess.Popen", launch)
    Coordinator({"id": "fixture"}, LIMITS, SimpleNamespace(fileno=lambda: 5))
    assert "CRYPTO_SERVICE_TOKEN" not in captured["env"]
    assert "MONGODB_URI" not in captured["env"]
    assert captured["env"]["CRYPTO_IMAGE_DIGEST"] == "sha256:published-image-id"
    assert captured["start_new_session"] and captured["pass_fds"] == (5,)
    assert json.loads(captured["payload"])["limits"]["token"] == ""


def test_independent_known_answer_ed25519():
    checks, _ = evaluate(get_adapter("cryptography-ed25519"), False)
    assert any(item["test"] == "RFC 8032 known-answer test" and item["status"] == "PASS" for item in checks)


@pytest.mark.parametrize("parameter", [512, 768, 1024, 44, 65, 87])
def test_official_acvp_samples(parameter):
    family = "kem" if parameter >= 512 else "dsa"
    findings = official_findings(get_adapter(f"pqcrypto-ml-{family}-{parameter}"))
    assert all("SHA-256" in row["evidence"] for row in findings if row["status"] == "PASS")
    expected = ["keygen", "encapsulate", "decapsulate", "implicit-rejection"] if family == "kem" else ["verify", "reject"]
    assert [row["test"] for row in findings if row["status"] == "PASS"] == [f"NIST ACVP {operation}" for operation in expected], findings
    assert not any(row["status"] == "FAIL" for row in findings)
    if family == "dsa":
        assert findings[-1]["status"] == "NOT SUPPORTED"


def test_statistics_linear_percentiles_sample_variance_no_false_ci():
    values = [1, 2, 3, 4]
    result = summarize(values)
    assert result["median"] == 2.5
    assert result["mean"] == 2.5
    assert result["q1"] == 1.75
    assert result["q3"] == 3.25
    assert result["iqr"] == 1.5
    assert result["p95"] == pytest.approx(3.85)
    assert result["variance"] == pytest.approx(5 / 3)
    assert result["confidenceInterval95"] is None
    assert values == [1, 2, 3, 4]
    assert summarize([8])["stddev"] == 0
    with pytest.raises(ValueError):
        summarize([])
    with pytest.raises(ValueError):
        summarize([-1])


def test_independent_statistics_and_bootstrap():
    values = list(range(1, 11))
    stats = summarize(values, independent=True)
    assert stats["mean"] == stats["median"] == 5.5
    assert stats["medianAbsoluteDeviation"] == 2.5
    assert stats["standardError"] == pytest.approx(.9574271078)
    assert stats["coefficientOfVariation"] == pytest.approx(.5504818826)
    # An exact convolution of ten uniform integer draws gives the same tail points
    # as the seeded percentile bootstrap for this symmetric input.
    assert stats["confidenceInterval95"] == pytest.approx([3.7, 7.3])
    assert stats["stability"] == "higher-variation"
    assert summarize(values[:-1], independent=True)["inferenceStatus"] == "insufficient-repetitions"
    assert summarize([4] * 10, independent=True)["inferenceStatus"] == "no-observed-variation"
    assert summarize(values)["standardError"] is None


def test_baseline_matching_directions_and_unavailable_values():
    def row(identifier, value, *, size=8, unit="ns", failed=0):
        return {"implementationId": identifier, "operation": "sign", "messageBytes": size,
            "repetitions": 10, "failureCount": failed, "metrics": {"latency": {
                "unit": unit, "direction": "lower", "statistics": None if value is None else {"mean": value}}}}
    baseline = row("baseline", 20)
    result = compare_baseline([baseline, row("candidate", 15), row("size-mismatch", 15, size=16),
        row("unit-mismatch", 15, unit="bytes"), row("missing", None), row("failed", 15, failed=1)], "baseline")
    assert [item["implementationId"] for item in result] == ["candidate", "missing", "failed"]
    assert (result[0]["absoluteDifference"], result[0]["percentDifference"], result[0]["ratio"], result[0]["direction"]) == (-5, -25, .75, "lower")
    assert [item["reason"] for item in result[1:]] == ["missing-measurements", "incompatible-or-failed-repetitions"]
    assert compare_baseline([baseline, row("candidate", 15)], "baseline", {"baseline"})[0]["reason"] == "failed-validation"
    zero = compare_baseline([row("baseline", 0), row("candidate", 15)], "baseline")[0]
    assert zero["absoluteDifference"] == 15 and zero["ratio"] is None and zero["reason"] == "zero-baseline"


def test_incremental_rss_reports_only_identifiable_growth():
    assert incremental_peak_rss(100, 120, 120) is None
    assert incremental_peak_rss(100, 120, 140) == 40
    assert incremental_peak_rss(100, 100, 100) == 0
    assert incremental_peak_rss(100, 90, 95) is None
    assert incremental_peak_rss(None, 100, 120) is None


@pytest.mark.skipif(sys.platform not in ("darwin", "linux"), reason="Platform does not report case RSS")
def test_resident_memory_growth_is_observable_in_fresh_process():
    command = """
import json
from app.benchmarking.environment import current_rss_bytes, incremental_peak_rss, peak_memory_bytes
baseline, setup_peak = current_rss_bytes(), peak_memory_bytes()
allocation = bytearray(48 * 1024 * 1024)
allocation[::4096] = b'x' * (len(allocation) // 4096)
peak = peak_memory_bytes()
print(json.dumps([baseline, peak, incremental_peak_rss(baseline, setup_peak, peak)]))
"""
    baseline, peak, incremental = json.loads(subprocess.check_output([sys.executable, "-c", command], text=True, timeout=10))
    assert baseline > 0 and peak > baseline
    assert incremental == peak - baseline
    assert incremental >= 32 * 1024 * 1024


@pytest.mark.parametrize("changes", [
    {"operations": ["sign"]}, {"implementationIds": ["not-installed"]},
    {"implementationIds": ["pqcrypto-ml-kem-512", "cryptography-ed25519"]},
    {"baselineImplementationId": "not-selected"}, {"messageSizes": [32]},
    {"implementationIds": ["pqcrypto-ml-kem-512", "pqcrypto-ml-kem-512"]},
    {"iterations": 10001}, {"iterations": 10000, "repetitions": 10},
])
def test_configuration_rejects_invalid_or_excessive_cases(changes):
    with pytest.raises(ValueError):
        validate_configuration(configuration(**changes), LIMITS)


def test_strict_schema_and_secret_seed_scope():
    with pytest.raises(ValidationError):
        Configuration(implementationIds=["pqcrypto-ml-kem-512"], operations=["keygen"], iterations=True)
    with pytest.raises(ValidationError):
        Configuration(implementationIds=["pqcrypto-ml-kem-512"], operations=["keygen"], importPath="os")
    a = get_adapter("pqcrypto-ml-kem-512").keygen()
    b = get_adapter("pqcrypto-ml-kem-512").keygen()
    assert a.public != b.public


def test_real_measurement_matrix_and_no_secret_outputs():
    updates = []
    job = JobInput(id="measured", experimentType="benchmark", configuration=configuration())
    result = execute(job, LIMITS, updates.append)
    assert len(result["operationResults"]) == 12
    assert updates[-1]["completed"] == updates[-1]["total"] == 12
    for row in result["operationResults"]:
        assert len(row["samplesNs"]) == len(row["cpuSamplesNs"]) == row["successCount"] == 4
        assert row["failureCount"] == 0
        assert all(value > 0 for value in row["samplesNs"])
        assert row["statistics"] == summarize(row["samplesNs"])
        assert row["artifactSizes"]["sharedSecret"] == 32
        assert row["messageBytes"] is None
        assert row["peakMemoryBytes"] is None or row["peakMemoryBytes"] > 0
    serialized = json.dumps(result)
    assert '"secret"' not in serialized and '"ciphertext": "' not in serialized
    assert "binding-level" in result["environment"]["measurementScope"]
    assert result["schemaVersion"] == 3
    assert "fresh process" in result["environment"]["repetitionScope"]
    assert len({row["processId"] for row in result["operationResults"]}) == 12
    assert [row["executionOrder"] for row in result["operationResults"]] == list(range(1, 13))
    assert all(row["warmupCount"] == 1 for row in result["operationResults"])
    assert len(result["aggregates"]) == 6
    for row in result["operationResults"]:
        assert row["baselineRssBytes"] is None or row["baselineRssBytes"] > 0
        if row["incrementalPeakRssBytes"] is not None:
            assert row["incrementalPeakRssBytes"] == row["peakMemoryBytes"] - row["baselineRssBytes"]


def test_signature_input_dimension_does_not_repeat_keygen_per_size():
    config = configuration(implementationIds=["pqcrypto-ml-dsa-44"], operations=["keygen", "sign", "verify"],
        repetitions=1, iterations=2, messageSizes=[0, 64])
    result = execute(JobInput(id="sign", experimentType="security", configuration=config), LIMITS, lambda _: None)
    assert len(result["operationResults"]) == 5
    assert sum(row["operation"] == "keygen" for row in result["operationResults"]) == 1
    assert not any(f["status"] == "FAIL" for f in result["securityFindings"])


def test_x25519_has_no_message_dimension():
    config = configuration(implementationIds=["cryptography-x25519"], operations=["keygen", "derive"], repetitions=1)
    result = execute(JobInput(id="agreement", experimentType="benchmark", configuration=config), LIMITS, lambda _: None)
    assert len(result["operationResults"]) == 2


def wait_for(manager, identifier, statuses, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = manager.get(identifier)
        if job["status"] in statuses:
            return job
        time.sleep(.03)
    raise AssertionError(f"Job did not reach {statuses}")


def test_worker_completion_idempotency_and_cleanup():
    manager = WorkerManager(LIMITS)
    try:
        request = JobInput(id="child-run", experimentType="benchmark", configuration=configuration(iterations=2, repetitions=1))
        manager.submit(request)
        result = wait_for(manager, request.id, {"completed", "failed"})
        assert result["status"] == "completed", result
        assert len(result["result"]["operationResults"]) == 6
        assert manager.submit(request)["startedAt"] == result["startedAt"]
        with pytest.raises(ValueError):
            manager.submit(request.model_copy(update={"configuration": configuration(iterations=3)}))
        assert manager.workers()["active"] == 0
    finally:
        manager.close()


def test_cancel_terminates_running_native_process():
    manager = WorkerManager(LIMITS)
    try:
        config = configuration(implementationIds=["cryptography-rsa-pss-2048"], operations=["keygen"],
            iterations=10000, warmup=0, repetitions=1, messageSizes=[32])
        manager.submit(JobInput(id="cancel-run", experimentType="benchmark", configuration=config))
        wait_for(manager, "cancel-run", {"running"})
        with manager.lock:
            pid = manager.processes["cancel-run"][0].pid
        until = time.monotonic() + 5
        cases = []
        while not cases and time.monotonic() < until:
            listing = subprocess.check_output(["ps", "-axo", "pid=,ppid=,pgid="], text=True)
            cases = [p for p, parent, group in (map(int, line.split()) for line in listing.splitlines())
                     if parent == pid and group == pid]
            time.sleep(.02)
        assert cases, "The case subprocess should be active before cancellation"
        result = manager.cancel("cancel-run")
        assert result["status"] == "cancelled"
        assert manager.workers()["active"] == 0
        with pytest.raises(ProcessLookupError):
            os.kill(pid, 0)
        for case in cases:
            with pytest.raises(ProcessLookupError):
                os.kill(case, 0)
        assert "result" not in result
    finally:
        manager.close()


def test_parent_timeout_enforced():
    manager = WorkerManager(replace(LIMITS, timeout_seconds=1))
    try:
        config = configuration(implementationIds=["cryptography-rsa-pss-2048"], operations=["keygen"],
            iterations=10000, warmup=0, repetitions=1, messageSizes=[32], timeoutSeconds=1)
        manager.submit(JobInput(id="timeout-run", experimentType="benchmark", configuration=config))
        result = wait_for(manager, "timeout-run", {"failed"}, timeout=6)
        assert result["error"] == "EXPERIMENT_TIMEOUT"
        assert manager.workers()["active"] == 0
    finally:
        manager.close()


def test_http_auth_capabilities_validation_and_body_limits(monkeypatch):
    monkeypatch.setenv("CRYPTO_SERVICE_TOKEN", LIMITS.token)
    with TestClient(app) as client:
        assert client.get("/health").status_code == 401
        client.headers.update({"Authorization": f"Bearer {LIMITS.token}"})
        assert client.get("/health").json()["status"] == "ok"
        caps = client.get("/capabilities").json()
        assert any(m["id"] == "cpuCycles" and not m["supported"] for m in caps["metrics"])
        assert len(client.get("/implementations").json()["items"]) == 15
        assert any(p["id"] == "loopback" and p["supported"] for p in caps["protocols"]["network"])
        assert client.post("/implementations/example-reviewed-ed25519/validate", json={}).json()["executable"]
        assert not client.post("/implementations/arbitrary-import/validate", json={}).json()["executable"]
        assert client.post("/jobs", json={"id": "x", "configuration": {}, "secret": "never echo"}).status_code == 422
        error = client.post("/jobs", json={"id": "x", "configuration": {}, "secret": "never echo"}).text
        assert "never echo" not in error
        assert client.post("/jobs", content=b"x" * 65537).status_code == 413
        assert client.get("/jobs/absent").status_code == 404
