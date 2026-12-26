import os
import platform
import shutil

from .collectors import Collection, affinity, error_state
from .linux_collectors import LinuxPerf, Powercap
from .process_collectors import ProcessCPU, PythonMemory

COLLECTORS = (ProcessCPU, LinuxPerf, PythonMemory, Powercap)


def target(config):
    return config.hardwareTarget if config.mode == "hardware" else config.mode


def collection(config):
    return Collection(COLLECTORS, target(config))


def capabilities():
    output = []
    for factory in COLLECTORS:
        collector = factory()
        try:
            found = collector.capability()
        except (OSError, RuntimeError, ValueError) as error:
            found = {metric.id: (error_state(error), "Capability probe failed for this collector.") for metric in collector.metrics}
        for metric in collector.metrics:
            status, reason = found[metric.id]
            output.append({**vars(metric), "status": status, "reason": reason,
                           "supported": status == "available", "collector": collector.id, "version": collector.version})
    tools = [tool for tool in ("valgrind", "heaptrack") if shutil.which(tool)]
    for identifier, unit in (("nativeHeapAllocations", "bytes"), ("allocationCount", "count"), ("peakNativeHeap", "bytes"),
                              ("freedNativeMemory", "bytes"), ("stackUsage", "bytes")):
        output.append({"id": identifier, "unit": unit, "group": "memory", "status": "profiler-not-installed",
                       "supported": False, "reason": f"No reviewed native allocator or instrumented stack build is integrated. Detected CLI tools: {', '.join(tools) or 'none'}."})
    return output


def execution_environment(config):
    if config.cpu is not None:
        if not hasattr(os, "sched_setaffinity") or config.cpu not in (affinity() or []):
            raise ValueError("Requested CPU is outside the worker affinity mask")
        os.sched_setaffinity(0, {config.cpu})
    return {"cpuAffinity": affinity(), "affinityRequested": config.cpu, "architecture": platform.machine()}


def load_average():
    try:
        return list(os.getloadavg())
    except (OSError, AttributeError):
        return None
