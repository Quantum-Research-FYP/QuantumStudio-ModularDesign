"""Independent protocol orchestration and experiment aggregation."""
from concurrent.futures import ThreadPoolExecutor
import multiprocessing as mp
import os
import random
from secrets import compare_digest
import socket
import time

from ..algorithms.registry import describe
from ..benchmarking.environment import current_rss_bytes, environment, peak_memory_bytes, utcnow
from ..benchmarking.statistics import summarize
from ..config import ENGINE_VERSION
from . import tls
from .adapters import ADAPTERS
from .transport import LOOPBACK, remaining

METHODOLOGY = "loopback-protocol-v1"
def capabilities():
    return {"adapters": [adapter.descriptor() for adapter in ADAPTERS.values()], "tls": tls.capabilities(),
            "network": [{"id": "loopback", "supported": True, "reason": "Dedicated TCP sockets bound to IPv4 loopback"},
                        {"id": "controlled-lan", "supported": False, "reason": "No reviewed dedicated local-network environment"},
                        {"id": "netem", "supported": False, "reason": "No dedicated, provisioned network namespace with traffic emulation"}],
            "unavailable": ["Packet headers and retransmission capture", "Per-participant hardware counters and energy",
                            "ML-DSA certificate authentication", "Standalone standardized hybrid adapter"]}


def validate(config, limits):
    plan = config.protocol
    if (config.evaluation or config.profiling or config.baselineImplementationId or not config.randomizeOrder or config.iterations != 1
            or config.messageSizes or config.warmup > 8 or config.timeoutSeconds > limits.timeout_seconds
            or config.repetitions > limits.max_repetitions or plan.scenario not in ADAPTERS[plan.kind].scenarios):
        raise ValueError("Invalid protocol workload envelope")
    if ((plan.scenario == "single" and plan.connections != 1) or plan.concurrency > plan.connections
            or (plan.scenario == "concurrent") != (plan.concurrency > 1)
            or (plan.scenario != "transfer" and plan.payloadBytes != 1)):
        raise ValueError("Invalid scenario settings")
    if plan.kind == "tls":
        supported = tls.capabilities()
        targets = plan.groups
        snapshot = []
        if (config.operations or config.implementationIds or plan.authentication not in supported["authentication"]
                or not set(targets).issubset(supported["groups"])):
            raise ValueError("Unsupported TLS provider configuration")
    else:
        targets = config.implementationIds
        snapshot = [describe(identifier) for identifier in targets]
        if plan.groups or plan.authentication != "none" or config.operations != ["keygen"]:
            raise ValueError("Invalid standalone settings")
        for item in snapshot:
            compatible = item["category"] == "kem" or (item["category"] == "key-agreement" and item.get("protocolWireVersion") == 1)
            if not item["available"] or not compatible or config.timeoutSeconds > item.get("manifest", {}).get("resources", {}).get("timeoutSeconds", limits.timeout_seconds):
                raise ValueError("Adapter is unavailable for standalone exchange")
    if not targets or len(targets) != len(set(targets)) or len(targets) > 5 or plan.baseline not in targets:
        raise ValueError("Select a compatible baseline and unique targets")
    trials = len(targets) * config.repetitions
    connections = trials * (plan.connections + config.warmup) * (2 if plan.scenario == "resumed" else 1)
    if trials > min(50, limits.max_cases) or connections > 600 or connections * plan.payloadBytes * 2 > 64 * 1024**2:
        raise ValueError("Protocol workload exceeds budget")
    return targets, snapshot


def process_memory(enabled):
    return {"processId": os.getpid(), "baselineRssBytes": current_rss_bytes() if enabled else None}


def server(send, plan, target, digest, deadline, count, warmup, cert, payload):
    adapter = ADAPTERS[plan.kind]
    resumed = plan.scenario == "resumed"
    context = adapter.context(plan, target, cert, server=True)
    try:
        with context as ctx, socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener, ThreadPoolExecutor(max_workers=plan.concurrency) as pool:
            listener.bind((LOOPBACK, 0))
            listener.listen(2 * plan.concurrency + 1)
            memory = process_memory(plan.resources)
            send.send(("ready", listener.getsockname()[1]))

            def handle(sock, index):
                try:
                    with sock:
                        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                        return adapter.server(ctx, sock, deadline, plan, target, digest, payload, index)
                except (OSError, ValueError, TimeoutError):
                    return None, None

            pending = []
            for index in range(count * (2 if resumed else 1)):
                listener.settimeout(remaining(deadline))
                connection, peer = listener.accept()
                if peer[0] != LOOPBACK:
                    connection.close()
                    raise ValueError("Endpoint is outside authorized loopback")
                pending.append(pool.submit(handle, connection, index))
            results = [entry.result(timeout=remaining(deadline)) for entry in pending]
            results = results[2 * warmup + 1::2] if resumed else results[warmup:]
            send.send(("result", (results, {**memory, "peakRssBytes": peak_memory_bytes() if plan.resources else None})))
    except (OSError, RuntimeError, ValueError) as error:
        try:
            send.send(("timeout" if isinstance(error, TimeoutError) else "error", None))
        except OSError:
            pass
    finally:
        send.close()


def receive(pipe, deadline, expected):
    if not pipe.poll(remaining(deadline)):
        raise TimeoutError()
    kind, result = pipe.recv()
    if kind == "timeout":
        raise TimeoutError()
    if kind != expected:
        raise ValueError("Local protocol participant failed")
    return result


def sample_pair(c, s, plan, cert_der):
    client, client_proof = c
    server_data, server_proof = s
    if not client or not server_data:
        return {"status": "failed"}
    tls_mode = plan.kind == "tls"
    if tls_mode:
        verified = client["negotiated"] == server_data["negotiated"]
    else:
        verified = compare_digest(client_proof, server_proof)
    traffic_matches = client["sentBytes"] == server_data["receivedBytes"] and server_data["sentBytes"] == client["receivedBytes"]
    if not verified or not traffic_matches:
        return {"status": "failed"}
    output = {"status": "completed", "tcpNs": client["tcpNs"], "establishmentNs": client["tcpNs"] + client["elapsedNs"],
        "clientSentBytes": client["sentBytes"], "serverSentBytes": server_data["sentBytes"],
        "clientReceivedBytes": client["receivedBytes"], "serverReceivedBytes": server_data["receivedBytes"],
        "clientCpuNs": client["cpuNs"] if plan.resources else None, "serverCpuNs": server_data["cpuNs"] if plan.resources else None}
    if tls_mode:
        output.update(handshakeNs=client["handshakeNs"], serverHandshakeNs=server_data["handshakeNs"],
            establishmentNs=client["tcpNs"] + client["handshakeNs"],
            clientHandshakeBytes=client["handshakeSentBytes"], serverHandshakeBytes=server_data["handshakeSentBytes"],
            firstResponseNs=client["tcpNs"] + client["firstResponseNs"], applicationNs=client["applicationNs"],
            applicationBytes=plan.payloadBytes * 2, negotiated=client["negotiated"],
            certificateDerBytes=cert_der if not client["negotiated"]["resumed"] else None)
    else:
        output.update(clientStages=client["stages"], serverStages=server_data["stages"])
    return output


def trial(config, target, digest, repetition, deadline, cert):
    plan = config.protocol
    adapter = ADAPTERS[plan.kind]
    payload = bytes([42]) * plan.payloadBytes
    context = adapter.context(plan, target, cert, server=False)
    child_context = mp.get_context("spawn")
    receive_pipe, send = child_context.Pipe(duplex=False)
    count = plan.connections + config.warmup
    with receive_pipe, send, context as ctx:
        child = child_context.Process(target=server, args=(send, plan, target, digest, deadline, count, config.warmup, cert, payload))
        child.start()
        send.close()
        try:
            port = receive(receive_pipe, deadline, "ready")
            memory = process_memory(plan.resources)

            def client():
                try:
                    return adapter.client(ctx, port, deadline, plan, target, digest, payload)
                except (OSError, ValueError, TimeoutError):
                    return None, None

            for _ in range(config.warmup):
                client()
            start = time.perf_counter_ns()
            if plan.concurrency > 1:
                with ThreadPoolExecutor(max_workers=plan.concurrency) as pool:
                    futures = [pool.submit(client) for _ in range(plan.connections)]
                    clients = [entry.result(timeout=remaining(deadline)) for entry in futures]
            else:
                clients = [client() for _ in range(plan.connections)]
            elapsed = time.perf_counter_ns() - start
            servers, server_memory = receive(receive_pipe, deadline, "result")
            # Concurrent accept order can differ from client submission. Align by ephemeral ports.
            rows = [sample_pair(client_side, server_side, plan, cert[2] if cert else None)
                    for client_side, server_side in pair_connections(clients, servers, plan.concurrency)]
            completed = sum(row["status"] == "completed" for row in rows)
            return {"target": target, "repetition": repetition, "samples": rows, "batchNs": elapsed,
                    "completed": completed, "failed": plan.connections - completed,
                    "connectionsPerSecond": completed * 1e9 / elapsed if elapsed else 0,
                    "client": {**memory, "peakRssBytes": peak_memory_bytes() if plan.resources else None},
                    "server": server_memory}
        finally:
            child.join(.2)
            if child.is_alive():
                child.kill()
                child.join()
            child.close()


def pair_connections(clients, servers, concurrency):
    if concurrency == 1:
        return zip(clients, servers)
    by_port = {data["port"]: (data, proof) for data, proof in servers if data is not None}
    return ((client, by_port.get(client[0]["port"], (None, None)) if client[0] is not None else (None, None)) for client in clients)


def start_trial(pipe, config, target, digest, repetition, deadline, cert):
    try:
        pipe.send(("result", trial(config, target, digest, repetition, deadline, cert)))
    except (OSError, ValueError, RuntimeError, EOFError) as error:
        pipe.send(("timeout" if isinstance(error, TimeoutError) else "error", None))
    finally:
        pipe.close()


def isolated_run(config, target, digest, repetition, deadline, cert):
    ctx = mp.get_context("spawn")
    recv, send = ctx.Pipe(duplex=False)
    with recv, send:
        child = ctx.Process(target=start_trial, args=(send, config, target, digest, repetition, deadline, cert))
        child.start()
        send.close()
        try:
            return receive(recv, deadline, "result")
        finally:
            child.join(.3)
            if child.is_alive():
                child.kill()
                child.join()
            child.close()


def aggregates(trials, targets, baseline, plan):
    metrics = ("establishmentNs", "handshakeNs", "tcpNs", "firstResponseNs", "applicationNs", "clientSentBytes",
               "serverSentBytes", "clientHandshakeBytes", "serverHandshakeBytes", "clientCpuNs", "serverCpuNs")
    summaries = []
    for target in targets:
        rows = [row for row in trials if row["target"] == target]
        values = {"connectionsPerSecond": [row["connectionsPerSecond"] for row in rows],
            "completionRate": [row["completed"] / len(row["samples"]) for row in rows]}
        if plan.scenario == "transfer":
            values["applicationBytesPerSecond"] = [row["completed"] * plan.payloadBytes * 2e9 / span for row in rows
                if (span := sum(sample.get("applicationNs", 0) for sample in row["samples"]))]
        if plan.resources:
            for side in ("client", "server"):
                values[f"{side}PeakRssBytes"] = [row[side]["peakRssBytes"] for row in rows if row[side]["peakRssBytes"] is not None]
        for metric in metrics:
            values[metric] = [summarize(data)["median"] for row in rows if
                (data := [sample[metric] for sample in row["samples"] if sample.get(metric) is not None])]
        summaries.append({"target": target, "metrics": {key: summarize(series, independent=True)
            for key, series in values.items() if series}})
    reference = next(row["metrics"] for row in summaries if row["target"] == baseline)
    comparisons = []
    for row in summaries:
        if row["target"] == baseline:
            continue
        for metric, stats in row["metrics"].items():
            if metric in reference:
                value, base = stats["mean"], reference[metric]["mean"]
                comparisons.append({"target": row["target"], "baseline": baseline, "metric": metric,
                    "value": value, "baselineValue": base, "percentDifference": (value / base - 1) * 100 if base else None})
    return summaries, comparisons


def execute(job, limits, progress):
    config = job.configuration
    plan = config.protocol
    targets, snapshot = validate(config, limits)
    deadline = time.monotonic() + config.timeoutSeconds
    started = utcnow()
    env = environment()
    env["measurementScope"] = "Dedicated local TCP client/server processes"
    adapter = ADAPTERS[plan.kind]
    cert = adapter.credentials(plan)
    matrix = [(target, repetition) for target in targets for repetition in range(1, config.repetitions + 1)]
    random.Random(config.inputSeed).shuffle(matrix)
    progress({"completed": 0, "total": len(matrix)})
    trials = []
    completed_connections = failed_connections = 0
    for index, (target, repetition) in enumerate(matrix, 1):
        result = isolated_run(config, target, job.approvedAdapters.get(target), repetition, deadline, cert)
        trials.append(result)
        completed_connections += result["completed"]
        failed_connections += result["failed"]
        progress({"completed": index, "total": len(matrix), "operation": "protocol", "connectionsCompleted": completed_connections,
                  "connectionsFailed": failed_connections, **({"lastVerifiedTarget": target} if result["completed"] else {})})
    summaries, comparisons = aggregates(trials, targets, plan.baseline, plan)
    return {"schemaVersion": 5, "engineVersion": ENGINE_VERSION, "methodologyVersion": METHODOLOGY,
            "startedAt": started, "finishedAt": utcnow(), "configuration": config.model_dump(exclude_none=True),
            "environment": env, "implementations": snapshot, "operationResults": [], "securityFindings": [],
            "correctnessResults": [], "protocolResult": {"adapterVersion": adapter.version, "provider": tls.capabilities()["version"] if cert else None,
                "participantMemoryScope": "Process baseline after setup and high-water RSS including setup and warmups",
                "trafficScope": "Observed TLS records or framed data over TCP. Sender counters at each handshake return. No TCP/IP headers or close_notify.",
                "limitations": ["IPv4 loopback only", "No packet capture, per-participant counters or energy", "CertificateVerify duration unavailable as a separate native event"],
                "trials": trials, "summaries": summaries, "comparisons": comparisons}}
