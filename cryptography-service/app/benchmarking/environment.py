import os
import platform
import subprocess
import sys
import time
from datetime import datetime, timezone
from cryptography.hazmat.backends.openssl.backend import backend
from ..config import ENGINE_VERSION


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def peak_memory_bytes() -> int | None:
    try:
        import resource
        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return int(peak if sys.platform == "darwin" else peak * 1024)
    except (ImportError, OSError, ValueError):
        return None


def current_rss_bytes() -> int | None:
    try:
        if sys.platform.startswith("linux"):
            with open("/proc/self/statm", encoding="ascii") as statm:
                return int(statm.read().split()[1]) * os.sysconf("SC_PAGE_SIZE")
        if sys.platform == "darwin":
            value = subprocess.check_output(
                ["/bin/ps", "-o", "rss=", "-p", str(os.getpid())], timeout=2, text=True)
            return int(value.strip()) * 1024
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        pass
    return None


def incremental_peak_rss(baseline: int | None, initial_peak: int | None, peak: int | None) -> int | None:
    if baseline is None or initial_peak is None or peak is None or peak < baseline:
        return None
    # An earlier high-water mark can hide the peak of the measured window.
    if peak < initial_peak or (peak == initial_peak and initial_peak > baseline):
        return None
    return peak - baseline


def environment() -> dict:
    cpu_model = platform.processor() or platform.machine()
    try:
        with open("/proc/cpuinfo", encoding="utf-8") as cpu_file:
            for line in cpu_file:
                if line.startswith("model name"):
                    cpu_model = line.split(":", 1)[1].strip()
                    break
    except OSError:
        pass
    memory_limit = None
    try:
        with open("/sys/fs/cgroup/memory.max", encoding="ascii") as limit_file:
            text = limit_file.read().strip()
            if text.isdigit():
                memory_limit = int(text)
    except OSError:
        pass
    return {
        "timestamp": utcnow(), "os": platform.system(), "kernel": platform.release(),
        "cpuModel": cpu_model, "architecture": platform.machine(), "cpuCoreCount": os.cpu_count(),
        "cpuAffinity": sorted(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else None,
        "memoryLimitBytes": memory_limit, "workerId": f"pid-{os.getpid()}",
        "containerImageDigest": os.getenv("CRYPTO_IMAGE_DIGEST") or None,
        "pythonVersion": platform.python_version(), "opensslVersion": backend.openssl_version_text(),
        "compilerVersion": platform.python_compiler(), "compilerFlags": None,
        "engineVersion": ENGINE_VERSION, "measurementScope": "Python binding-level primitive operation; excludes HTTP, input preparation and serialization",
        "timer": "time.perf_counter_ns", "timerResolutionNs": time.get_clock_info("perf_counter").resolution * 1e9,
        "cpuScope": "time.process_time_ns; process CPU time, not machine utilization",
        "memoryScope": "Fresh case process RSS. Baseline after setup; peak includes setup and warmups. Increment only when the high-water mark identifies post-setup growth.",
        "repetitionScope": "Each implementation/operation/input/repetition runs in its own sequential fresh process",
        "percentileMethod": "Linear interpolation at (n-1)*p; all samples retained",
        "confidenceIntervalMethod": "95% percentile bootstrap of the mean of repetition estimates; 5000 resamples, minimum 10 fresh processes with observed variation",
        "executionOrder": "Sequential", "controlledEnvironment": False,
        "limitations": "Host scheduling, thermal state and competing workloads are uncontrolled; run on dedicated hardware for research claims.",
    }
