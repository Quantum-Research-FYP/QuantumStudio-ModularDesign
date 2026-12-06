"""Bounded child-process scheduler. Reviewed code only; not an untrusted-code sandbox."""
import json
import multiprocessing as mp
import os
import signal
import subprocess
import sys
import threading
import time
from copy import deepcopy
from dataclasses import asdict
from multiprocessing.connection import Connection
from pathlib import Path
from .benchmarking.engine import execute, validate_configuration
from .benchmarking.environment import utcnow
from .config import Settings
from . import evaluation, protocols
from .schemas import JobInput
from .algorithms.sdk import authorize


def stop_coordinator(_signum, _frame):
    raise SystemExit(0)


def child(job_data: dict, limits: Settings, pipe: Connection) -> None:
    try:
        # All case processes inherit this group and can be cancelled with the coordinator.
        signal.signal(signal.SIGTERM, stop_coordinator)
        try:
            import resource
            resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
            cpu_limit = limits.timeout_seconds + 2
            resource.setrlimit(resource.RLIMIT_CPU, (cpu_limit, cpu_limit))
            if sys.platform.startswith("linux"):
                resource.setrlimit(resource.RLIMIT_AS, (768 * 1024 * 1024, 768 * 1024 * 1024))
        except (ImportError, ValueError, OSError):
            # Platform support is explicitly recorded; parent wall timeout still applies.
            pass
        job = JobInput.model_validate(job_data)
        authorize(job.configuration, job.approvedAdapters)
        workload = protocols.execute if job.configuration.protocol else evaluation.execute if job.configuration.evaluation else execute
        result = workload(job, limits, lambda value: pipe.send(("progress", value)))
        if len(json.dumps(result, allow_nan=False).encode()) > limits.max_result_bytes:
            pipe.send(("error", "RESOURCE_LIMIT_EXCEEDED"))
        else:
            pipe.send(("result", result))
    except TimeoutError:
        pipe.send(("error", "EXPERIMENT_TIMEOUT"))
    except Exception:
        # Never send exception strings: native exceptions can include sensitive arguments.
        try:
            pipe.send(("error", "CRYPTO_EXECUTION_FAILED"))
        except (BrokenPipeError, EOFError, OSError):
            pass
    finally:
        pipe.close()


class Coordinator:
    def __init__(self, job, limits, pipe):
        allowed = {"PATH", "LANG", "LC_ALL", "TZ", "TMPDIR", "TMP", "TEMP", "CRYPTO_IMAGE_DIGEST", "CRYPTO_TLS_OPENSSL_VERSION"}
        environment = {key: value for key, value in os.environ.items() if key in allowed}
        fd = pipe.fileno()
        self.process = subprocess.Popen([sys.executable, "-m", "app.coordinator", str(fd)],
            cwd=Path(__file__).resolve().parents[1], env=environment, pass_fds=(fd,), stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        self.pid = self.process.pid
        payload = json.dumps({"job": job, "limits": {**asdict(limits), "token": ""}}).encode()
        try:
            with self.process.stdin as handle:
                handle.write(payload)
        except OSError:
            self.process.kill()
            self.process.wait()
            raise

    def is_alive(self):
        return self.process.poll() is None

    def terminate(self):
        self.process.terminate()

    def kill(self):
        self.process.kill()

    def join(self, timeout=None):
        try:
            self.process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            pass

    def close(self):
        self.process.poll()


class WorkerManager:
    def __init__(self, limits: Settings, coordinator_factory=Coordinator):
        self.limits = limits
        self.coordinator_factory = coordinator_factory
        self.jobs: dict[str, dict] = {}
        self.requests: dict[str, dict] = {}
        self.processes: dict[str, tuple[Coordinator, Connection, float]] = {}
        self.lock = threading.RLock()
        self.stopped = threading.Event()
        self.thread = threading.Thread(target=self.monitor, name="crypto-supervisor", daemon=True)
        self.thread.start()

    def workers(self) -> dict:
        with self.lock:
            active = len(self.processes)
            available = max(0, self.limits.max_workers - active) if self.healthy() else 0
            return {"total": self.limits.max_workers, "active": active, "available": available}

    def healthy(self) -> bool:
        return self.thread.is_alive() and not self.stopped.is_set()

    def submit(self, request: JobInput) -> dict:
        authorize(request.configuration, request.approvedAdapters)
        raw = request.model_dump(exclude_none=True)
        with self.lock:
            if not self.healthy():
                raise RuntimeError("Worker supervisor unavailable")
            if request.id in self.jobs:
                if self.requests[request.id] != raw:
                    raise ValueError("Job ID already belongs to a different request")
                return deepcopy(self.jobs[request.id])
            validate = protocols.validate if request.configuration.protocol else evaluation.validate if request.configuration.evaluation else validate_configuration
            validate(request.configuration, self.limits)
            active = sum(job["status"] in ("queued", "running") for job in self.jobs.values())
            if active >= self.limits.max_workers + 8:
                raise OverflowError("Worker queue is full")
            # Keep IDs as tombstones for the service lifetime; never silently re-run an evicted job.
            if len(self.jobs) >= 4096:
                raise OverflowError("Worker session job-ID budget exhausted; rotate service after draining")
            terminal = [job for job in self.jobs.values() if job["status"] in ("completed", "failed", "cancelled") and "result" in job]
            for old in terminal[:max(0, len(terminal) - self.limits.max_jobs + 1)]:
                old.pop("result", None)
                old.update(status="failed", error="RESULT_EXPIRED", logs=["Worker cache expired; use gateway-persisted results."])
            job = {"id": request.id, "status": "queued", "progress": {"completed": 0, "total": 0},
                "createdAt": utcnow(), "logs": ["Queued for sequential binding-level execution."]}
            self.jobs[request.id], self.requests[request.id] = job, raw
            return deepcopy(job)

    def get(self, identifier: str) -> dict:
        with self.lock:
            if identifier not in self.jobs:
                raise KeyError(identifier)
            return deepcopy(self.jobs[identifier])

    def stop_process(self, identifier: str) -> None:
        entry = self.processes.get(identifier)
        if entry:
            process, pipe, _ = entry
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                if process.is_alive():
                    process.terminate()
            process.join(timeout=1)
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                if process.is_alive():
                    process.kill()
            process.join(timeout=1)
            pipe.close()
            process.close()
            self.processes.pop(identifier)

    def cancel(self, identifier: str) -> dict:
        with self.lock:
            if identifier not in self.jobs:
                raise KeyError(identifier)
            job = self.jobs[identifier]
            if job["status"] in ("queued", "running"):
                self.stop_process(identifier)
                job.update(status="cancelled", finishedAt=utcnow(), logs=job["logs"] + ["Worker terminated; cancellation completed."])
            return deepcopy(job)

    def monitor(self) -> None:
        while not self.stopped.wait(.03):
            with self.lock:
                for identifier, (process, pipe, deadline) in list(self.processes.items()):
                    job = self.jobs[identifier]
                    try:
                        while pipe.poll():
                            kind, value = pipe.recv()
                            if kind == "progress":
                                job["progress"] = value
                            elif kind == "result":
                                job.update(status="completed", result=value, finishedAt=utcnow())
                                job["logs"].append("Measurements and correctness checks completed; no secret artifacts retained.")
                            else:
                                job.update(status="failed", error=value, finishedAt=utcnow())
                    except (EOFError, OSError):
                        pass
                    if time.monotonic() >= deadline and job["status"] == "running":
                        job.update(status="failed", error="EXPERIMENT_TIMEOUT", finishedAt=utcnow())
                    if not process.is_alive() and job["status"] == "running":
                        job.update(status="failed", error="WORKER_EXITED", finishedAt=utcnow())
                    if job["status"] != "running":
                        try:
                            self.stop_process(identifier)
                        except OSError:
                            job.pop("result", None)
                            job.update(status="failed", error="WORKER_CLEANUP_FAILED", finishedAt=utcnow())
                            job["logs"].append("Supervisor stopped accepting new jobs after process cleanup failed.")
                            self.stopped.set()
                            return
                for identifier, job in self.jobs.items():
                    if len(self.processes) >= self.limits.max_workers:
                        break
                    if job["status"] != "queued":
                        continue
                    context = mp.get_context("spawn")
                    receive, send = context.Pipe(duplex=False)
                    try:
                        process = self.coordinator_factory(self.requests[identifier], self.limits, send)
                    except (OSError, RuntimeError):
                        receive.close()
                        send.close()
                        job.update(status="failed", error="WORKER_UNAVAILABLE", finishedAt=utcnow())
                        continue
                    send.close()
                    timeout = self.requests[identifier]["configuration"]["timeoutSeconds"]
                    self.processes[identifier] = (process, receive, time.monotonic() + timeout)
                    job.update(status="running", startedAt=utcnow())
                    job["logs"].append("Job coordinator started; each measured case runs in a fresh process.")

    def close(self) -> None:
        self.stopped.set()
        self.thread.join(timeout=3)
        with self.lock:
            for identifier in list(self.processes):
                try:
                    self.stop_process(identifier)
                except OSError:
                    # The stop is fail-closed even when the platform denies signaling.
                    pass
