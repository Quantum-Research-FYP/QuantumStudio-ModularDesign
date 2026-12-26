"""Security evaluation orchestration. Independent from performance measurement."""
import multiprocessing as mp
import os
import time
from dataclasses import dataclass
from typing import Callable

from ..algorithms.registry import describe, get_adapter
from ..benchmarking.environment import environment, utcnow
from ..config import ENGINE_VERSION
from ..conformance import official_findings
from ..security import evaluate
from . import robustness, timing

METHODOLOGY = "implementation-security-v1"
CATEGORIES = ("kem", "signature", "key-agreement")


@dataclass(frozen=True)
class Evaluator:
    title: str
    version: str
    requirement: str
    limitations: str
    reference: str
    run: Callable | None = None
    categories: tuple[str, ...] = CATEGORIES
    implementation_types: tuple[str, ...] = ("built-in", "reviewed")
    expected: str = "Apply the evaluator's documented interpretation to the observed evidence."


def conformance(adapter, _config, _repetition, _deadline):
    checks, negatives = evaluate(adapter, True, include_capability_placeholders=False)
    official = official_findings(adapter, extended=True)
    return {"checks": [check for check in checks if not official or check["test"] != "Independent known-answer vectors"] + official + negatives}


def cleanup_lifecycle(adapter, _config, _repetition, _deadline):
    adapter.keygen()
    return {}


EVALUATORS = {
    "conformance": Evaluator("Correctness & Conformance", "1.0.0", "Compatible reviewed primitive adapter",
        "Published samples and round trips cover specific cases only. Sample results do not confer conformance certification.",
        "https://github.com/usnistgov/ACVP-Server", conformance, expected="Match the published vector or the documented primitive behavior."),
    "timing": Evaluator("Timing Leakage Screening", "1.0.0", "High-resolution clock and compatible fixed-size public inputs",
        "Public input and reuse effects, runtime jitter, autocorrelation, and cache state can affect Welch's t statistic. "
        "Intervals are approximate, unadjusted and per repetition. A null finding does not prove constant-time execution.",
        timing.REFERENCE, timing.trial, expected="No consistently reproduced threshold crossing with qualifying controls."),
    "memory-safety": Evaluator("Memory Safety", "1.0.0", "Reviewed native build with ASan, UBSan, LSan or Valgrind instrumentation",
        "The installed wheels have no verified instrumented build or reviewed harness. RSS and Python allocations cannot diagnose native memory safety defects.",
        "https://clang.llvm.org/docs/AddressSanitizer.html"),
    "robustness": Evaluator("Robustness & Fuzz Testing", "1.0.0", "Compatible local negative-input contract",
        "Seed reproduces synthetic mutation selection; key generation and encapsulation use the library RNG. Crash evidence identifies the isolated trial, not its last input.",
        "urn:quantum-studio:bounded-robustness-v1", robustness.trial, expected="Reject malformed input or apply documented implicit rejection."),
    "secret-handling": Evaluator("Secret Handling", "1.0.0", "Cleanup callback; native buffer evidence requires a dedicated reviewed probe",
        "Managed or opaque native memory cannot establish erasure. Cleanup callback completion does not establish zeroization.",
        "urn:quantum-studio:adapter-cleanup-v1", cleanup_lifecycle, expected="The adapter cleanup callback completes after a synthetic key lifecycle."),
    "hardware-security": Evaluator("Hardware-Assisted Analysis", "1.0.0", "Reviewed trace collector, appropriate hardware and experimental procedure",
        "Aggregate event counts and RAPL readings provide performance context. Physical traces and electromagnetic measurements have no installed reviewed collector.",
        "urn:quantum-studio:hardware-security-v1"),
}


def capabilities():
    return [{"id": key, "title": ev.title, "version": ev.version, "supported": ev.run is not None,
             "requirement": ev.requirement, "limitations": ev.limitations, "categories": ev.categories,
             "implementationTypes": ev.implementation_types} for key, ev in EVALUATORS.items()]


def repetitions(config, identifier):
    return config.repetitions if identifier in ("timing", "robustness") else 1


def validate(config, limits):
    if (config.profiling is not None or config.baselineImplementationId is not None or not config.randomizeOrder
            or config.operations != ["keygen"] or config.iterations != 1 or config.warmup > 1000):
        raise ValueError("Use a dedicated security evaluation configuration")
    ids = config.implementationIds
    if len(ids) != len(set(ids)) or len(ids) > 8 or config.timeoutSeconds > limits.timeout_seconds:
        raise ValueError("Security evaluation exceeds its implementation or time budget")
    snapshot = [describe(identifier) for identifier in ids]
    if any(not item["available"] or item["category"] not in CATEGORIES or
           config.timeoutSeconds > item.get("manifest", {}).get("resources", {}).get("timeoutSeconds", limits.timeout_seconds)
           for item in snapshot):
        raise ValueError("Security implementation unavailable or deadline exceeds its declaration")
    if config.messageSizes != []:
        raise ValueError("Security evaluators define input sizes")
    tests = config.evaluation.tests
    cases = sum(repetitions(config, key) for key in tests) * len(ids)
    samples = ((6 * config.evaluation.samplesPerClass + 3 * config.warmup) * ("timing" in tests)
               + config.evaluation.robustnessCases * ("robustness" in tests)) * config.repetitions * len(ids)
    if config.repetitions > min(limits.max_repetitions, 5) or cases > limits.max_cases or samples > min(limits.max_samples, 60000):
        raise ValueError("Security evaluation exceeds case or sample budget")
    if "timing" in tests and config.repetitions < 2:
        raise ValueError("Timing screening needs at least two independent repetitions")
    return snapshot


def child(send, key, identifier, config, repetition, deadline, digest):
    adapter = None
    try:
        if digest and describe(identifier)["manifest"]["artifactDigest"] != digest:
            raise ValueError("Installed digest changed")
        adapter = get_adapter(identifier)
        try:
            result = EVALUATORS[key].run(adapter, config, repetition, deadline)
        finally:
            adapter.cleanup()
        if digest and describe(identifier)["manifest"]["artifactDigest"] != digest:
            raise ValueError("Installed digest changed")
        send.send({"outcome": "completed", "processId": os.getpid(), **result})
    except TimeoutError:
        send.send({"outcome": "timeout"})
    except Exception:
        send.send({"outcome": "unexpected-exception"})
    finally:
        send.close()


def isolated(key, identifier, config, repetition, deadline, digest):
    context = mp.get_context("spawn")
    trial_deadline = min(deadline, time.monotonic() + 15)
    receive, send = context.Pipe(duplex=False)
    with receive, send:
        process = context.Process(target=child, args=(send, key, identifier, config, repetition, trial_deadline, digest))
        process.start()
        send.close()
        try:
            if not receive.poll(max(0, trial_deadline - time.monotonic())):
                return {"outcome": "timeout"}
            try:
                return receive.recv()
            except EOFError:
                return {"outcome": "process-exit"}
        finally:
            process.join(.1)
            if process.is_alive():
                process.kill()
                process.join()
            process.close()


def summary(key, trials, ev):
    if ev.run is None:
        return "NOT SUPPORTED", ev.limitations
    outcomes = [trial["outcome"] for trial in trials]
    if any(outcome != "completed" for outcome in outcomes):
        status = "INCONCLUSIVE" if "timeout" in outcomes else "POTENTIAL ISSUE"
        return status, "An isolated trial did not complete. Inspect the sanitized trial outcomes."
    if key == "timing":
        return timing.classify(trials)
    if key == "robustness":
        rows = [row for trial in trials for row in trial["cases"]]
        failed = sum(row["outcome"] != "expected-rejection" for row in rows)
        return ("POTENTIAL ISSUE" if failed else "PASS"), f"{len(rows) - failed} of {len(rows)} bounded properties behaved as expected."
    if key == "conformance":
        checks = trials[0]["checks"]
        if any(check["status"] == "FAIL" for check in checks):
            return "FAIL", "One or more supported checks failed."
        passed = sum(check["status"] == "PASS" for check in checks)
        return ("PASS" if passed else "INCONCLUSIVE"), f"{passed} of {len(checks)} checks passed. See operation-level coverage."
    return "PASS", "The adapter cleanup callback completed after synthetic key generation."


def execute(job, limits, progress):
    config = job.configuration
    snapshot = validate(config, limits)
    started = utcnow()
    deadline = time.monotonic() + config.timeoutSeconds
    env = environment()
    env["measurementScope"] = "Dedicated isolated security evaluation; timings are synthetic public-input screens."
    total = sum(repetitions(config, key) for key in config.evaluation.tests) * len(snapshot)
    done = 0
    progress({"completed": done, "total": total})
    findings = []
    for item in snapshot:
        for key in config.evaluation.tests:
            ev = EVALUATORS[key]
            trials = []
            for repeat in range(1, repetitions(config, key) + 1):
                if time.monotonic() >= deadline:
                    raise TimeoutError()
                if ev.run:
                    trial = isolated(key, item["id"], config, repeat, deadline, job.approvedAdapters.get(item["id"]))
                    trials.append({**trial, "repetition": repeat})
                done += 1
                progress({"completed": done, "total": total, "operation": key})
            status, observed = summary(key, trials, ev)
            findings.append({
                "evaluator": key, "version": ev.version, "category": item["category"],
                "implementationId": item["id"], "implementationVersion": item.get("manifest", {}).get("version", item["libraryVersion"]),
                "status": status, "expected": ev.expected, "observed": observed, "reference": ev.reference,
                "methodology": ev.title, "limitations": ev.limitations, "trials": trials,
            })
            if key == "secret-handling":
                findings.append({**findings[-1], "check": "native-zeroization", "status": "NOT SUPPORTED",
                                 "expected": "Observe verified zeroization of the owned native buffer.",
                                 "observed": "No reviewed native buffer probe is installed.", "trials": []})
    return {"schemaVersion": 4, "engineVersion": ENGINE_VERSION, "methodologyVersion": METHODOLOGY,
            "environment": env, "configuration": config.model_dump(exclude_none=True), "implementations": snapshot,
            "startedAt": started, "finishedAt": utcnow(), "operationResults": [], "correctnessResults": [], "securityFindings": [],
            "securityEvaluation": {"findings": findings}}
