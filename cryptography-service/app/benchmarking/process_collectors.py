import os
import platform
import resource
import subprocess
import time
import tracemalloc
from pathlib import Path

from .collectors import Collector, Metric, affinity


class ProcessCPU(Collector):
    id = "process-rusage"
    scope = "Case process on all its threads; CPU percentage uses one logical CPU as 100%, not system utilization."
    metrics = tuple(Metric(*fields) for fields in (
        ("userCpuTime", "ns", "performance", "lower"), ("systemCpuTime", "ns", "performance", "lower"),
        ("cpuUtilization", "%", "performance"), ("contextSwitches", "count", "performance", "lower"),
        ("minorPageFaults", "count", "performance", "lower"), ("majorPageFaults", "count", "performance", "lower"),
        ("threadsBefore", "count", "performance"), ("threadsAfter", "count", "performance"),
        ("cpuFrequency", "Hz", "performance"), ("logicalCoreUtilization", "%", "performance"),
    ))

    @staticmethod
    def threads():
        try:
            if platform.system() == "Linux":
                return len(os.listdir("/proc/self/task"))
            if platform.system() == "Darwin":
                lines = subprocess.check_output(["/bin/ps", "-M", "-p", str(os.getpid()), "-o", "pid="],
                                                text=True, timeout=2).splitlines()
                return sum(bool(line.strip()) for line in lines) or None
        except (OSError, subprocess.SubprocessError):
            return None

    @staticmethod
    def frequency(allowed):
        if not allowed:
            return None
        try:
            return int(Path(f"/sys/devices/system/cpu/cpu{allowed[0]}/cpufreq/scaling_cur_freq").read_text()) * 1000
        except (OSError, ValueError):
            return None

    def initialize(self):
        self.allowed = affinity()
        self.thread_start = self.threads()
        self.frequency_start = self.frequency(self.allowed)
        self.core_before = self.core_ticks()

    def core_ticks(self):
        if not self.allowed or platform.system() != "Linux":
            return None
        key = f"cpu{self.allowed[0]}"
        try:
            with open("/proc/stat", encoding="ascii") as handle:
                for line in handle:
                    columns = line.split()
                    if columns and columns[0] == key:
                        times = [int(value) for value in columns[1:9]]
                        return (sum(times), times[3] + times[4])
        except (OSError, ValueError, IndexError):
            return None

    def start(self):
        self.start_wall = time.perf_counter_ns()
        self.before = resource.getrusage(resource.RUSAGE_SELF)

    def stop(self):
        self.after = resource.getrusage(resource.RUSAGE_SELF)
        self.stop_wall = time.perf_counter_ns()

    def collect(self, operations, elapsed_ns):
        a, b = self.before, self.after
        user = round((b.ru_utime - a.ru_utime) * 1e9)
        system = round((b.ru_stime - a.ru_stime) * 1e9)
        unknown = ("unsupported-platform" if platform.system() != "Linux" else "unsupported-hardware",
                   "The worker could not read cpufreq for the first allowed logical CPU.")
        core_after = self.core_ticks()
        core = ("unsupported-platform", "No host logical-core tick source is available.")
        if self.core_before and core_after:
            total = core_after[0] - self.core_before[0]
            idle = core_after[1] - self.core_before[1]
            core = (total - idle) / total * 100 if total > 0 and 0 <= idle <= total else (
                "insufficient-resolution", "No reliable logical-core tick change during the profiling window.")
        cpu_interval = self.stop_wall - self.start_wall
        utilization = (user + system) / cpu_interval * 100 if cpu_interval > 0 else (
            "insufficient-resolution", "No measurable rusage bracket wall interval.")
        return {
            "userCpuTime": user, "systemCpuTime": system, "cpuUtilization": utilization,
            "contextSwitches": (b.ru_nvcsw - a.ru_nvcsw) + (b.ru_nivcsw - a.ru_nivcsw),
            "minorPageFaults": b.ru_minflt - a.ru_minflt, "majorPageFaults": b.ru_majflt - a.ru_majflt,
            "threadsBefore": self.thread_start, "threadsAfter": self.threads(),
            "cpuFrequency": self.frequency_start if self.frequency_start is not None else unknown,
            "logicalCoreUtilization": core,
        }, {"cpuIntervalNs": cpu_interval, "logicalCpuAffinity": self.allowed, "frequencyLogicalCpu": self.allowed[0] if self.allowed else None,
            "frequencyAfterHz": self.frequency(self.allowed), "voluntaryContextSwitches": b.ru_nvcsw - a.ru_nvcsw,
            "involuntaryContextSwitches": b.ru_nivcsw - a.ru_nivcsw, "coreTicksBefore": self.core_before,
            "coreTicksAfter": core_after, "coreScope": "First allowed Linux logical CPU, host-wide ticks including other workloads and read overhead."}

    def capability(self):
        statuses = super().capability()
        self.allowed = affinity()
        statuses["logicalCoreUtilization"] = ("available", "First allowed Linux logical CPU; host-wide, not attributable to this process.") if self.core_ticks() else (
            "unsupported-platform", "No host logical-core tick source is available.")
        if self.threads() is None:
            for key in ("threadsBefore", "threadsAfter"):
                statuses[key] = ("unsupported-platform", "No thread count source is available to this worker.")
        if self.frequency(affinity()) is None:
            statuses["cpuFrequency"] = ("unsupported-platform" if platform.system() != "Linux" else "unsupported-hardware",
                                        "The worker could not read Linux cpufreq.")
        return statuses


def virtual_memory_bytes():
    if platform.system() == "Linux":
        return int(Path("/proc/self/statm").read_text().split()[0]) * os.sysconf("SC_PAGE_SIZE")
    if platform.system() == "Darwin":
        return int(subprocess.check_output(["/bin/ps", "-o", "vsz=", "-p", str(os.getpid())], text=True, timeout=2)) * 1024
    return None


class PythonMemory(Collector):
    id = "python-tracemalloc"
    mode = "memory"
    scope = "Python-managed traced blocks only. Peak is live traced bytes; snapshots show net live change, not allocation/free totals."
    metrics = tuple(Metric(*fields) for fields in (
        ("virtualMemoryBefore", "bytes", "memory"), ("virtualMemoryAfter", "bytes", "memory"),
        ("pythonPeakLiveBytes", "bytes", "memory", "lower"), ("pythonLiveBytes", "bytes", "memory"),
        ("pythonLiveBlocks", "count", "memory"), ("pythonNetLiveBytes", "bytes", "memory"),
    ))

    def __init__(self):
        self.owns_tracing = False

    @staticmethod
    def virtual():
        try:
            return virtual_memory_bytes()
        except (OSError, ValueError, IndexError, subprocess.SubprocessError):
            return None

    def initialize(self):
        self.virtual_start = self.virtual()

    def start(self):
        if tracemalloc.is_tracing():
            raise RuntimeError("Case process already has allocation tracing enabled")
        tracemalloc.start(1)
        self.owns_tracing = True
        self.live_start = tracemalloc.get_traced_memory()[0]
        tracemalloc.reset_peak()

    def stop(self):
        self.live, self.peak = tracemalloc.get_traced_memory()
        self.trace_overhead = tracemalloc.get_tracemalloc_memory()
        self.snapshot = tracemalloc.take_snapshot()
        tracemalloc.stop()
        self.owns_tracing = False

    def collect(self, operations, elapsed_ns):
        by_file = self.snapshot.statistics("filename")
        return {"virtualMemoryBefore": self.virtual_start, "virtualMemoryAfter": self.virtual(),
                "pythonPeakLiveBytes": self.peak, "pythonLiveBytes": self.live,
                "pythonLiveBlocks": sum(item.count for item in by_file),
                "pythonNetLiveBytes": self.live - self.live_start}, {
                    "tracebackLimit": 1, "baselineTracedBytes": self.live_start, "tracerStorageBytes": self.trace_overhead,
                    "topLiveFiles": [{"file": Path(item.traceback[0].filename).name[-160:],
                                      "bytes": item.size, "blocks": item.count} for item in by_file[:8]]}

    def close(self):
        if self.owns_tracing:
            tracemalloc.stop()
            self.owns_tracing = False

    def capability(self):
        statuses = super().capability()
        if self.virtual() is None:
            for key in ("virtualMemoryBefore", "virtualMemoryAfter"):
                statuses[key] = ("unsupported-platform", "No virtual memory source is available to this worker.")
        return statuses
