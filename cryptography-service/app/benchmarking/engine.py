import multiprocessing as mp
import os
import random
import time
from collections.abc import Callable
from ..algorithms.interfaces import Adapter, KEMAdapter, KeyAgreementAdapter, SignatureAdapter
from ..algorithms.registry import describe, get_adapter
from ..config import ENGINE_VERSION, METHODOLOGY_VERSION, Settings
from ..conformance import official_findings
from ..schemas import Configuration, JobInput, Profiling
from ..security import evaluate
from .analysis import aggregate, compare_baseline
from .collectors import affinity, clock_control_ns
from .environment import current_rss_bytes, environment, incremental_peak_rss, peak_memory_bytes, utcnow
from .statistics import summarize
from .profiling import capabilities, collection, execution_environment, load_average


def cases(config: Configuration, adapters: list[dict]) -> list[tuple[str, str, int | None, int]]:
    result = []
    for adapter in adapters:
        for operation in config.operations:
            sizes = config.messageSizes if adapter["category"] == "signature" and operation in ("sign", "verify") else [None]
            for size in sizes:
                for repetition in range(1, config.repetitions + 1):
                    result.append((adapter["id"], operation, size, repetition))
    return result


def validate_configuration(config: Configuration, limits: Settings) -> list[dict]:
    if config.profiling and config.profiling.cpu is not None and config.profiling.cpu not in (affinity() or []):
        raise ValueError("CPU affinity is unsupported or the requested CPU is outside the worker mask")
    if len(set(config.implementationIds)) != len(config.implementationIds) or len(set(config.operations)) != len(config.operations):
        raise ValueError("Duplicate implementations or operations")
    if config.baselineImplementationId and config.baselineImplementationId not in config.implementationIds:
        raise ValueError("Baseline must be selected")
    adapters = [describe(identifier) for identifier in config.implementationIds]
    categories = {adapter["category"] for adapter in adapters}
    if len(categories) != 1:
        raise ValueError("Selected implementations must share a cryptographic category")
    if any(not adapter["available"] or not set(config.operations).issubset(adapter["operations"]) for adapter in adapters):
        raise ValueError("Unsupported operation")
    if config.iterations > limits.max_iterations or config.warmup > limits.max_iterations or config.repetitions > limits.max_repetitions or config.timeoutSeconds > limits.timeout_seconds:
        raise ValueError("Measurement or time limit exceeded")
    if "signature" in categories:
        if not config.messageSizes or len(set(config.messageSizes)) != len(config.messageSizes) or any(isinstance(n, bool) or n < 0 or n > 1048576 for n in config.messageSizes):
            raise ValueError("Signature message sizes must be unique integers from 0 to 1048576 bytes")
    elif config.messageSizes:
        raise ValueError("This primitive has no message-size dimension")
    matrix = cases(config, adapters)
    if len(matrix) > limits.max_cases or len(matrix) * (config.iterations + config.warmup) > limits.max_samples:
        raise ValueError("Experiment exceeds bounded measurement budget")
    return adapters


def prepare(adapter: Adapter, operation: str, message: bytes) -> tuple[Callable[[], object], dict[str, int]]:
    if isinstance(adapter, KEMAdapter):
        pair = adapter.keygen()
        encapsulated = adapter.encapsulate(pair.public)
        sizes = {"publicKey": len(pair.public), "privateKey": len(pair.secret),
            "ciphertext": len(encapsulated.ciphertext), "sharedSecret": len(encapsulated.shared_secret)}
        operations = {"keygen": adapter.keygen, "encapsulate": lambda: adapter.encapsulate(pair.public),
            "decapsulate": lambda: adapter.decapsulate(pair.secret, encapsulated.ciphertext)}
        return operations[operation], sizes
    if isinstance(adapter, SignatureAdapter):
        pair = adapter.keygen()
        signature = adapter.sign(pair.secret, message)
        sizes = {**adapter.key_sizes(pair), "signature": len(signature)}
        def verify():
            if not adapter.verify(pair.public, message, signature):
                raise ValueError("Prepared valid signature rejected")
        operations = {"keygen": adapter.keygen, "sign": lambda: adapter.sign(pair.secret, message), "verify": verify}
        return operations[operation], sizes
    if isinstance(adapter, KeyAgreementAdapter):
        pair, peer = adapter.keygen(), adapter.keygen()
        sizes = {**adapter.key_sizes(pair), "sharedSecret": len(adapter.derive(pair.secret, peer.public))}
        return adapter.keygen if operation == "keygen" else lambda: adapter.derive(pair.secret, peer.public), sizes
    raise ValueError("Primitive execution adapter is unsupported")


def measure_case(pipe, identifier, operation, message_size, repetition, order, config, deadline, approved_digest):
    adapter = None
    collectors = None
    try:
        profile = config.profiling or Profiling()
        context = execution_environment(profile)
        if approved_digest and describe(identifier).get("manifest", {}).get("artifactDigest") != approved_digest:
            raise ValueError("Installed artifact changed before case execution")
        adapter = get_adapter(identifier)
        message = random.Random(config.inputSeed).randbytes(message_size or 0)
        call, sizes = prepare(adapter, operation, message)
        baseline_rss = current_rss_bytes()
        initial_peak = peak_memory_bytes()
        for _ in range(config.warmup):
            if time.monotonic() >= deadline:
                raise TimeoutError()
            call()
        collectors = collection(profile)
        checkpoint = collectors.needs_checkpoint
        timer_control = clock_control_ns()
        load = load_average()
        samples, cpu_samples = [], []
        failures = 0
        collectors.step("start")
        batch_start = time.perf_counter_ns()
        for index in range(config.iterations):
            if time.monotonic() >= deadline:
                raise TimeoutError()
            if checkpoint and index and index % 32 == 0:
                collectors.step("checkpoint")
            cpu_start = time.process_time_ns()
            wall_start = time.perf_counter_ns()
            try:
                output = call()
                wall_end = time.perf_counter_ns()
                cpu_end = time.process_time_ns()
            except (ValueError, TypeError):
                failures += 1
                continue
            del output
            samples.append(wall_end - wall_start)
            cpu_samples.append(cpu_end - cpu_start)
        batch_ns = time.perf_counter_ns() - batch_start
        peak = peak_memory_bytes() if profile.mode == "memory" else None
        collectors.step("stop")
        if profile.mode != "memory":
            peak = peak_memory_bytes()
        if not samples:
            raise ValueError("No successful measurements")
        if approved_digest and describe(identifier).get("manifest", {}).get("artifactDigest") != approved_digest:
            raise ValueError("Installed artifact changed during case execution")
        profiling = {"mode": profile.mode, "batchWallNs": batch_ns, "timerControlNs": timer_control,
            "overhead": collectors.overhead, "caseEnvironment": {**context, "hostLoadAverage": load},
            "collectors": collectors.result(len(samples), batch_ns)}
        pipe.send(("result", {"implementationId": identifier, "operation": operation,
            "messageBytes": message_size, "repetition": repetition, "processId": os.getpid(),
            "executionOrder": order, "warmupCount": config.warmup, "samplesNs": samples,
            "cpuSamplesNs": cpu_samples, "statistics": summarize(samples), "cpuStatistics": summarize(cpu_samples),
            "operationsPerSecond": len(samples) * 1e9 / sum(samples) if sum(samples) else 0,
            "baselineRssBytes": baseline_rss, "peakMemoryBytes": peak,
            "incrementalPeakRssBytes": incremental_peak_rss(baseline_rss, initial_peak, peak),
            "artifactSizes": sizes, "successCount": len(samples), "failureCount": failures, "profiling": profiling}))
    except TimeoutError:
        pipe.send(("timeout", None))
    except Exception:
        pipe.send(("error", None))
    finally:
        if collectors is not None:
            collectors.close()
        if adapter is not None:
            adapter.cleanup()
        pipe.close()


def isolated_case(identifier, operation, size, repetition, order, config, deadline, approved_digest=None):
    context = mp.get_context("spawn")
    receive, send = context.Pipe(duplex=False)
    with receive, send:
        process = context.Process(target=measure_case,
            args=(send, identifier, operation, size, repetition, order, config, deadline, approved_digest))
        process.start()
        send.close()
        try:
            if not receive.poll(max(0, deadline - time.monotonic())):
                raise TimeoutError()
            kind, row = receive.recv()
            if kind == "timeout":
                raise TimeoutError()
            if kind != "result":
                raise ValueError("Benchmark case failed")
            return row
        finally:
            process.join(timeout=.25)
            if process.is_alive():
                process.kill()
                process.join()
            process.close()


def execute(job: JobInput, limits: Settings, progress: Callable[[dict], None]) -> dict:
    started = utcnow()
    deadline = time.monotonic() + job.configuration.timeoutSeconds
    config = job.configuration
    snapshot = validate_configuration(config, limits)
    correctness, findings, results = [], [], []
    matrix = cases(config, snapshot)
    if config.randomizeOrder:
        random.Random(config.inputSeed).shuffle(matrix)
    env = environment()
    env["randomizedOrder"] = config.randomizeOrder
    env["inputSeedScope"] = "Non-secret synthetic message bytes and execution order only; cryptographic RNG remains library-controlled"
    profile = config.profiling or Profiling()
    env["profilingMode"] = profile.model_dump(exclude_none=True)
    env["instrumentationBuild"] = "Packaged wheel; no separate native allocator or stack-instrumented build"
    env["measurementScope"] += ("; standard timings" if profile.mode == "standard" else "; profiled timings are diagnostic only")
    progress({"completed": 0, "total": len(matrix)})
    adapters = []
    try:
        for identifier in config.implementationIds:
            adapter = get_adapter(identifier)
            adapters.append(adapter)
            checks, negatives = evaluate(adapter, job.experimentType == "security")
            official = official_findings(adapter)
            correctness.extend(check for check in checks if not official or check["test"] != "Independent known-answer vectors")
            correctness.extend(official)
            findings.extend(negatives)
        for index, (identifier, operation, message_size, repetition) in enumerate(matrix):
            if time.monotonic() >= deadline:
                raise TimeoutError("Execution timeout")
            results.append(isolated_case(identifier, operation, message_size, repetition,
                index + 1, config, deadline, job.approvedAdapters.get(identifier)))
            progress({"completed": index + 1, "total": len(matrix), "operation": operation})
        groups = aggregate(results)
        failed_checks = {item["implementationId"] for item in correctness + findings if item["status"] == "FAIL"}
        return {"schemaVersion": 3, "engineVersion": ENGINE_VERSION, "methodologyVersion": METHODOLOGY_VERSION,
            "profiling": {"configuration": profile.model_dump(exclude_none=True), "capabilities": capabilities()},
            "configuration": config.model_dump(exclude_none=True), "aggregates": groups,
            "baselineComparisons": compare_baseline(groups, config.baselineImplementationId, failed_checks),
            "environment": env, "implementations": snapshot, "operationResults": results,
            "correctnessResults": correctness, "securityFindings": findings, "startedAt": started, "finishedAt": utcnow()}
    finally:
        for adapter in adapters:
            adapter.cleanup()
