import errno
import os
import time

import pytest

from app.benchmarking.collectors import Collection, Collector, Metric
from app.benchmarking.linux_collectors import LinuxPerf, Powercap, derive_counters, energy_delta, scale_count
from app.benchmarking.process_collectors import ProcessCPU, PythonMemory
from app.schemas import Profiling


def test_collector_failure_cleanup_and_mode_exclusion():
    log = []

    class Example(Collector):
        id, scope = "example", "test"
        metrics = (Metric("reading", "count", "test"),)

        def initialize(self):
            log.append("init")

        def start(self):
            log.append("start")
            raise PermissionError(errno.EACCES, "denied")

        def close(self):
            log.append("close")

    class Excluded(Example):
        id, mode = "excluded", "other"

    col = Collection((Example, Excluded), "test")
    try:
        col.step("start")
        col.step("stop")
        a, b = col.result(1, 100)
        assert [a["metrics"][0]["status"], b["metrics"][0]["status"]] == ["permission-denied", "not-selected"]
        assert a["metrics"][0]["value"] is None and b["metrics"][0]["value"] is None
    finally:
        col.close()
    assert log == ["init", "start", "close", "close"]


def test_linux_capability_distinguishes_platform_and_permissions(monkeypatch):
    monkeypatch.setattr("app.benchmarking.linux_collectors.platform.system", lambda: "Darwin")
    assert LinuxPerf().capability()["cpuCycles"][0] == "unsupported-platform"
    assert Powercap().capability()["energy"][0] == "unsupported-platform"
    monkeypatch.setattr("app.benchmarking.linux_collectors.platform.system", lambda: "Linux")
    monkeypatch.setattr("app.benchmarking.linux_collectors.platform.machine", lambda: "aarch64")

    def deny(event):
        raise PermissionError(errno.EPERM, "denied")

    monkeypatch.setattr("app.benchmarking.linux_collectors.open_event", deny)
    assert LinuxPerf().capability()["ipc"][0] == "permission-denied"


def test_counter_scaling_and_derived_metrics():
    assert scale_count(900, 100, 90) == 1000
    assert scale_count(900, 100, 50) is None
    assert scale_count(0, 100, 100) == 0
    assert scale_count(1, 0, 0) is None
    values = {"cpuCycles": 400, "instructions": 800, "branchMisses": 2, "branchInstructions": 40,
              "cacheMisses": 4, "cacheReferences": 20}
    raw = {k: {"timeEnabledNs": 100, "timeRunningNs": 100} for k in values}
    derived = derive_counters(values, raw, 4)
    assert derived == {"ipc": 2, "cpi": .5, "cacheMissRate": 20, "branchMissRate": 5,
                       "cyclesPerOperation": 100, "instructionsPerOperation": 200}
    raw["instructions"]["timeRunningNs"] = 98
    assert derive_counters(values, raw, 4)["ipc"][0] == "insufficient-resolution"
    values["cacheReferences"] = 0
    assert derive_counters(values, raw, 4)["cacheMissRate"][0] == "insufficient-resolution"


def test_energy_wrap_and_resolution(tmp_path, monkeypatch):
    assert energy_delta(98, 12, 100) == 14
    assert energy_delta(12, 98, 100) == 86
    with pytest.raises(ValueError):
        energy_delta(100, 1, 100)
    zone = tmp_path / "intel-rapl:0"
    zone.mkdir()
    (zone / "name").write_text("package-0")
    (zone / "max_energy_range_uj").write_text("1000000000")
    count = zone / "energy_uj"
    count.write_text("999999990")
    monkeypatch.setattr("app.benchmarking.linux_collectors.platform.system", lambda: "Linux")
    inst = Powercap()
    inst.root = tmp_path
    inst.initialize()
    inst.start()
    count.write_text("10")
    inst.stop()
    assert inst.collect(2, 10)[0]["energy"][0] == "insufficient-resolution"
    # Controlled fixture timestamps and counts validate the math, not physical energy.
    inst.zones[0]["lastNs"] = inst.zones[0]["firstNs"] + 100_000_000
    metrics, raw = inst.collect(2, 100_000_000)
    assert raw["zones"][0]["wraps"] == 1
    assert metrics["energy"] == pytest.approx(20e-6)
    assert metrics["averagePower"] == pytest.approx(200e-6)
    assert metrics["energyPerOperation"] == pytest.approx(10e-6)


def test_real_python_memory_and_process_cpu_workloads():
    tracer = PythonMemory()
    try:
        tracer.initialize()
        tracer.start()
        live = bytearray(512 * 1024)
        tracer.stop()
        metrics, raw = tracer.collect(1, 1)
        assert metrics["pythonPeakLiveBytes"] >= len(live)
        assert metrics["pythonLiveBlocks"] > 0 and raw["topLiveFiles"]
    finally:
        tracer.close()
    cpu = ProcessCPU()
    cpu.initialize()
    cpu.start()
    start = time.perf_counter_ns()
    check = sum(i * i for i in range(700_000))
    elapsed = time.perf_counter_ns() - start
    cpu.stop()
    metrics, raw = cpu.collect(700_000, elapsed)
    assert check == 699999 * 700000 * 1399999 // 6
    assert metrics["userCpuTime"] > 0
    assert metrics["cpuUtilization"] > 10
    assert raw["logicalCpuAffinity"] is None or len(raw["logicalCpuAffinity"]) <= (os.cpu_count() or 4096)


def test_profile_configuration_excludes_simultaneous_intrusive_collectors():
    with pytest.raises(ValueError):
        Profiling(mode="memory", hardwareTarget="energy")
    with pytest.raises(ValueError):
        Profiling(mode="hardware")
