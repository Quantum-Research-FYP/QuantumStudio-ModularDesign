"""Explicit collector lifecycle shared by the isolated benchmark cases."""
import errno
import os
import platform
import statistics
import time
from dataclasses import dataclass


def error_state(error):
    if isinstance(error, PermissionError) or getattr(error, "errno", None) in (errno.EACCES, errno.EPERM):
        return "permission-denied"
    if getattr(error, "errno", None) == errno.ENOSYS:
        return "profiler-not-installed"
    if getattr(error, "errno", None) in (errno.ENODEV, errno.ENOENT, errno.EOPNOTSUPP, errno.EINVAL):
        return "unsupported-hardware"
    return "measurement-failed"


@dataclass(frozen=True)
class Metric:
    id: str
    unit: str
    group: str
    direction: str = "neutral"


class Collector:
    version = "1"
    metrics: tuple[Metric, ...] = ()
    id = ""
    scope = ""
    mode = "all"

    def initialize(self):
        pass

    def start(self):
        pass

    def checkpoint(self):
        pass

    def stop(self):
        pass

    def collect(self, operations, elapsed_ns):
        return {}, {}

    def close(self):
        pass

    def capability(self):
        return {metric.id: ("available", self.scope) for metric in self.metrics}

    def describe(self, values, *, missing="measurement-failed", reasons=None):
        output = []
        for metric in self.metrics:
            value = values.get(metric.id)
            if isinstance(value, tuple):
                status, detail = value
                value = None
            else:
                status, detail = ("available", self.scope) if value is not None else (missing, self.scope)
            if reasons and metric.id in reasons:
                status, detail = reasons[metric.id]
            output.append({**vars(metric), "value": value, "status": status, "reason": detail})
        return output


class Collection:
    def __init__(self, factories, target):
        self.entries = []
        self.active = []
        self.failures = {}
        self.overhead = {step: 0 for step in ("startNs", "stopNs", "checkpointNs")}
        for make in factories:
            collector = make()
            try:
                selected = collector.mode in ("all", target)
                self.entries.append((collector, selected))
                if selected:
                    collector.initialize()
                    self.active.append(collector)
            except (OSError, RuntimeError, ValueError) as error:
                self.failures[collector.id] = error_state(error)

    @property
    def needs_checkpoint(self):
        return any(type(c).checkpoint is not Collector.checkpoint for c in self.active)

    def step(self, method):
        before = time.perf_counter_ns()
        # The first registered collector is the innermost bracket.
        active = reversed(self.active) if method == "start" else self.active
        for collector in active:
            if collector.id in self.failures or (method == "checkpoint" and type(collector).checkpoint is Collector.checkpoint):
                continue
            try:
                getattr(collector, method)()
            except (OSError, RuntimeError, ValueError) as error:
                self.failures[collector.id] = error_state(error)
        self.overhead[method + "Ns"] += time.perf_counter_ns() - before

    def result(self, operations, elapsed_ns):
        reports = []
        for collector, selected in self.entries:
            values, raw = {}, {}
            missing = self.failures.get(collector.id, "measurement-failed" if selected else "not-selected")
            if selected and collector.id not in self.failures and operations:
                try:
                    values, raw = collector.collect(operations, elapsed_ns)
                except (OSError, RuntimeError, ValueError) as error:
                    missing = error_state(error)
            reports.append({"id": collector.id, "version": collector.version, "scope": collector.scope,
                            "metrics": collector.describe(values, missing=missing), "raw": raw})
        return reports

    def close(self):
        for collector, _ in reversed(self.entries):
            collector.close()


def clock_control_ns():
    samples = []
    for _ in range(31):
        start = time.perf_counter_ns()
        samples.append(time.perf_counter_ns() - start)
    return statistics.median(samples)


def platform_state():
    return ("unsupported-platform", f"Linux-only collector; this worker runs {platform.system()}.")


def affinity():
    try:
        return sorted(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else None
    except OSError:
        return None
