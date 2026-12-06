from concurrent.futures import ThreadPoolExecutor
import socket
import time

import pytest

from app.config import Settings
from app.protocols import aggregates, capabilities, execute, tls, validate
from app.protocols.transport import FramedSocket
from app.schemas import Configuration, JobInput
from app.workers import WorkerManager

LIMITS = Settings(token="")
KEM = ["pqcrypto-ml-kem-512", "pqcrypto-ml-kem-768", "pqcrypto-ml-kem-1024"]
TARGETS = tls.capabilities()


def plan(*, groups=None, implementations=None, **changes):
    kind = "key-establishment" if implementations else "tls"
    target = implementations or groups or ["X25519"]
    p = {"kind": kind, "scenario": "repeated", "groups": [] if implementations else target, "baseline": target[0],
         "authentication": "none" if implementations else "ecdsa", "network": "loopback", "connections": 2,
         "payloadBytes": 1, "concurrency": 1, "resources": True, **changes}
    return Configuration(implementationIds=implementations or [], operations=["keygen"] if implementations else [],
                         protocol=p, repetitions=1, warmup=1, randomizeOrder=True, iterations=1, timeoutSeconds=15)


def run(config):
    progress = []
    report = execute(JobInput(id="protocol", experimentType="protocol", configuration=config), LIMITS, progress.append)
    assert progress[-1]["completed"] == progress[-1]["total"]
    assert progress[-1]["connectionsFailed"] == 0
    assert report["schemaVersion"] == 5 and not report["operationResults"]
    return report["protocolResult"]


def test_network_contract_rejects_external_host_and_excess_capacity():
    baseline = plan(implementations=KEM)
    data = baseline.model_dump()
    assert validate(baseline, LIMITS)[0] == KEM
    with pytest.raises(ValueError):
        Configuration.model_validate({**data, "protocol": {**data["protocol"], "host": "192.0.2.1"}})
    with pytest.raises(ValueError):
        Configuration.model_validate({**data, "protocol": {**data["protocol"], "network": "netem"}})
    with pytest.raises(ValueError):
        JobInput(id="wrong-domain", experimentType="benchmark", configuration=baseline)
    with pytest.raises(ValueError):
        validate(baseline.model_copy(update={"repetitions": 10, "warmup": 4, "protocol": baseline.protocol.model_copy(update={"connections": 32})}), LIMITS)
    assert [p["id"] for p in capabilities()["network"] if p["supported"]] == ["loopback"]


def test_frame_counts_transport_and_rejects_oversize_payload():
    left, right = socket.socketpair()
    with left, right:
        a = FramedSocket(left, time.monotonic() + 2)
        b = FramedSocket(right, a.deadline)
        a.send(b"synthetic")
        assert b.receive() == b"synthetic"
        assert a.sent == b.received == 13
        assert b.sent == a.received == 0
        with pytest.raises(ValueError):
            a.send(bytes(65537))


def test_real_standalone_workflow():
    data = run(plan(implementations=[*KEM, "cryptography-x25519", "cryptography-ecdh-p256"]))
    sent = [772, 1092, 1572, 36, 69]
    received = [809, 1193, 1577, 41, 74]
    assert [(row["metrics"]["clientSentBytes"]["mean"], row["metrics"]["serverSentBytes"]["mean"])
            for row in data["summaries"]] == list(zip(sent, received))
    rows = [s for trial in data["trials"] for s in trial["samples"]]
    assert all(s["status"] == "completed" and s["establishmentNs"] >= s["tcpNs"] for s in rows)
    assert all(row["client"]["processId"] != row["server"]["processId"] for row in data["trials"])
    assert all(compare["percentDifference"] is not None for compare in data["comparisons"])


@pytest.mark.parametrize("auth", ["rsa", "ecdsa", "ed25519"])
def test_observed_tls_signature_scheme_and_record_traffic(auth):
    if auth not in TARGETS["authentication"] or "X25519" not in TARGETS["groups"]:
        pytest.skip("Compatible OpenSSL provider/authentication unavailable")
    data = run(plan(authentication=auth))
    sample = data["trials"][0]["samples"][0]
    assert sample["negotiated"]["signatureScheme"] == tls.AUTH[auth][1]
    assert sample["negotiated"]["version"] == "TLSv1.3"
    assert sample["negotiated"]["group"] == "X25519"
    assert sample["certificateDerBytes"] < sample["negotiated"]["certificateMessageBytes"]
    assert sample["clientSentBytes"] == sample["serverReceivedBytes"]
    assert sample["serverSentBytes"] == sample["clientReceivedBytes"]
    assert sample["clientSentBytes"] > sample["clientHandshakeBytes"] > 1
    assert sample["firstResponseNs"] > sample["establishmentNs"] >= sample["handshakeNs"]


def test_real_full_vs_hybrid_and_resumption():
    if "X25519MLKEM768" not in TARGETS["groups"] or "ecdsa" not in TARGETS["authentication"]:
        pytest.skip("Compatible hybrid provider unavailable")
    data = run(plan(groups=["X25519", "X25519MLKEM768"]))
    a, b = data["summaries"]
    assert b["metrics"]["clientHandshakeBytes"]["mean"] > a["metrics"]["clientHandshakeBytes"]["mean"]
    assert b["metrics"]["serverHandshakeBytes"]["mean"] > a["metrics"]["serverHandshakeBytes"]["mean"]
    resumed = run(plan(scenario="resumed"))
    assert all(s["negotiated"]["resumed"] and s["certificateDerBytes"] is None for s in resumed["trials"][0]["samples"])


@pytest.mark.parametrize("group", ["P-256", "SecP256r1MLKEM768", "SecP384r1MLKEM1024"])
def test_other_discovered_groups_negotiate(group):
    if group not in TARGETS["groups"] or "ecdsa" not in TARGETS["authentication"]:
        pytest.skip("Provider group/authentication unavailable")
    data = run(plan(groups=[group], scenario="single", connections=1))
    sample = data["trials"][0]["samples"][0]
    assert sample["negotiated"]["group"] == group


def test_tls_refuses_untrusted_certificate():
    if "X25519" not in TARGETS["groups"] or "ecdsa" not in TARGETS["authentication"]:
        pytest.skip("Compatible OpenSSL provider unavailable")
    cert, secret, _ = tls.credentials("ecdsa")
    unrelated, _, _ = tls.credentials("ecdsa")
    deadline = time.monotonic() + 3
    left, right = socket.socketpair()
    with left, right, tls.context("X25519", "ecdsa", cert, secret) as host, tls.context("X25519", "ecdsa", unrelated) as peer:
        with ThreadPoolExecutor(max_workers=1) as pool:
            with tls.Connection(host, right, deadline, server=True) as server, tls.Connection(peer, left, deadline) as client:
                pending = pool.submit(server.handshake, "X25519", "ecdsa", False)
                with pytest.raises(ValueError):
                    client.handshake("X25519", "ecdsa", False)
                with pytest.raises(ValueError):
                    pending.result(timeout=3)


def test_aggregation_uses_independent_repetition_medians():
    config = plan(implementations=KEM[:2])
    data = []
    for target_index, name in enumerate(KEM[:2]):
        for repetition in range(10):
            data.append({"target": name, "samples": [{"establishmentNs": (1 + target_index) * (repetition + 1)}] * 2,
                         "connectionsPerSecond": 1, "completed": 2, "client": {"peakRssBytes": 100},
                         "server": {"peakRssBytes": 100}})
    summary, compare = aggregates(data, KEM[:2], KEM[0], config.protocol)
    assert summary[0]["metrics"]["establishmentNs"]["count"] == 10
    assert summary[0]["metrics"]["establishmentNs"]["confidenceInterval95"] is not None
    assert next(row for row in compare if row["metric"] == "establishmentNs")["percentDifference"] == 100


def test_protocol_cancellation_and_timeout_release_worker():
    config = plan(implementations=KEM).model_copy(update={"repetitions": 10})
    manager = WorkerManager(LIMITS)
    try:
        manager.submit(JobInput(id="protocol-cancel", experimentType="protocol", configuration=config))
        until = time.monotonic() + 3
        while manager.get("protocol-cancel")["progress"]["total"] == 0 and time.monotonic() < until:
            time.sleep(.02)
        cancelled = manager.cancel("protocol-cancel")
        assert cancelled["status"] == "cancelled" and "result" not in cancelled
        assert manager.workers()["active"] == 0
        manager.submit(JobInput(id="protocol-timeout", experimentType="protocol",
                                configuration=config.model_copy(update={"timeoutSeconds": 1})))
        until = time.monotonic() + 5
        while manager.get("protocol-timeout")["status"] in ("queued", "running") and time.monotonic() < until:
            time.sleep(.05)
        job = manager.get("protocol-timeout")
        assert job["status"] == "failed" and job["error"] == "EXPERIMENT_TIMEOUT"
        assert manager.workers()["active"] == 0
    finally:
        manager.close()
