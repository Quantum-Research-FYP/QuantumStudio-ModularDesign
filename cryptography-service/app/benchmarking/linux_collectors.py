import ctypes
import fcntl
import os
import platform
import struct
import time
from pathlib import Path

from .collectors import Collector, Metric, error_state, platform_state

EVENTS = {
    "cpuCycles": (0, 0), "instructions": (0, 1), "cacheReferences": (0, 2), "cacheMisses": (0, 3),
    "branchInstructions": (0, 4), "branchMisses": (0, 5), "referenceCycles": (0, 9),
    "l1DataRead": (3, 0), "l1DataReadMisses": (3, 1 << 16),
    "llcRead": (3, 2), "llcReadMisses": (3, 2 | (1 << 16)),
    "perfContextSwitches": (1, 3), "cpuMigrations": (1, 4), "pageFaults": (1, 2),
}
DERIVED = {
    "ipc": ("instructions", "cpuCycles", "ratio", "higher"),
    "cpi": ("cpuCycles", "instructions", "ratio", "lower"),
    "cacheMissRate": ("cacheMisses", "cacheReferences", "%", "lower"),
    "branchMissRate": ("branchMisses", "branchInstructions", "%", "lower"),
    "cyclesPerOperation": ("cpuCycles", None, "count/op", "lower"),
    "instructionsPerOperation": ("instructions", None, "count/op", "lower"),
}
SYSCALLS = {"x86_64": 298, "aarch64": 241, "arm64": 241}


def open_event(event):
    number = SYSCALLS[platform.machine()]
    event_type, config = event
    # PERF_ATTR_SIZE_VER0, disabled, exclude_kernel, exclude_hv, no inherit.
    attr = ctypes.create_string_buffer(64)
    struct.pack_into("=IIQQQQQ", attr, 0, event_type, 64, config, 0, 0, 3, 1 | (1 << 5) | (1 << 6))
    syscall = ctypes.CDLL(None, use_errno=True).syscall
    syscall.restype = ctypes.c_long
    fd = syscall(ctypes.c_long(number), ctypes.byref(attr), ctypes.c_int(0),
                 ctypes.c_int(-1), ctypes.c_int(-1), ctypes.c_ulong(8))
    if fd < 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))
    return fd


def scale_count(raw, enabled, running):
    if not 0 < running <= enabled or running / enabled < .90:
        return None
    return raw if running == enabled else raw * enabled / running


def derive_counters(values, raw, operations):
    derived = {}
    for key, (numerator, denominator, unit, _) in DERIVED.items():
        a = values.get(numerator)
        b = values.get(denominator) if denominator else operations
        if not isinstance(a, (int, float)) or not isinstance(b, (int, float)):
            derived[key] = next((v for v in (a, b) if isinstance(v, tuple)), ("measurement-failed", "Required counter missing."))
        elif not b:
            derived[key] = ("insufficient-resolution", "The measured denominator was zero.")
        elif denominator and any(raw[name]["timeRunningNs"] != raw[name]["timeEnabledNs"] for name in (numerator, denominator)):
            derived[key] = ("insufficient-resolution", "Counter ratios require both events to run without multiplexing.")
        elif not denominator and raw[numerator]["timeRunningNs"] != raw[numerator]["timeEnabledNs"]:
            derived[key] = ("insufficient-resolution", "Per-operation estimates require an unmultiplexed event.")
        else:
            derived[key] = a / b * (100 if unit == "%" else 1)
    return derived


class LinuxPerf(Collector):
    id = "linux-perf-event"
    mode = "counters"
    scope = "Calling thread, user-space filter, no inheritance. Generic event mappings depend on the kernel and CPU PMU."
    metrics = (*(Metric(key, "count", "cpu-architecture", "lower" if "Miss" in key else "neutral") for key in EVENTS),
               *(Metric(key, fields[2], "cpu-architecture", fields[3]) for key, fields in DERIVED.items()))

    def __init__(self):
        self.fds = {}
        self.unavailable = {}
        self.raw = {}

    def initialize(self):
        if platform.system() != "Linux":
            self.unavailable = dict.fromkeys(EVENTS, platform_state())
            return
        if platform.machine() not in SYSCALLS:
            self.unavailable = dict.fromkeys(EVENTS, ("unsupported-platform", "No supported perf ABI on this architecture."))
            return
        for key, event in EVENTS.items():
            try:
                self.fds[key] = open_event(event)
            except OSError as error:
                self.unavailable[key] = (error_state(error), f"Kernel rejected this event (errno {error.errno}).")

    def capability(self):
        self.initialize()
        try:
            statuses = {key: self.unavailable.get(key, ("available", self.scope)) for key in EVENTS}
            for key, (a, b, _, _) in DERIVED.items():
                failures = [statuses[x] for x in (a, b) if x and statuses[x][0] != "available"]
                statuses[key] = failures[0] if failures else ("available", "Requires valid counter readings and nonzero denominators.")
            return statuses
        finally:
            self.close()

    def start(self):
        for key, fd in self.fds.items():
            try:
                fcntl.ioctl(fd, 0x2403, 0)
                fcntl.ioctl(fd, 0x2400, 0)
            except OSError as error:
                self.unavailable[key] = (error_state(error), "Could not enable this perf event.")

    def stop(self):
        for key, fd in self.fds.items():
            if key in self.unavailable:
                continue
            try:
                fcntl.ioctl(fd, 0x2401, 0)
            except OSError:
                self.unavailable[key] = ("measurement-failed", "Could not disable the perf event.")
        for key, fd in self.fds.items():
            if key in self.unavailable:
                continue
            try:
                raw, enabled, running = struct.unpack("=QQQ", os.read(fd, 24))
                self.raw[key] = {"rawCount": raw, "timeEnabledNs": enabled, "timeRunningNs": running,
                                 "type": EVENTS[key][0], "config": EVENTS[key][1]}
            except (OSError, struct.error):
                self.unavailable[key] = ("measurement-failed", "Could not read the perf event.")

    def collect(self, operations, elapsed_ns):
        values = dict(self.unavailable)
        for key, sample in self.raw.items():
            value = scale_count(sample["rawCount"], sample["timeEnabledNs"], sample["timeRunningNs"])
            if elapsed_ns < 1_000_000:
                values[key] = ("insufficient-resolution", "A counter batch must last at least 1 ms.")
                continue
            values[key] = value if value is not None else ("insufficient-resolution", "Event ran for less than 90% of its enabled time.")
        values.update(derive_counters(values, self.raw, operations))
        return values, {"events": self.raw, "definitions": {key: {"type": t, "config": c} for key, (t, c) in EVENTS.items()},
                        "architecture": platform.machine(),
                        "multiplexing": "Counts scale by enabled/running at >=90%. Ratios require no multiplexing."}

    def close(self):
        for fd in self.fds.values():
            os.close(fd)
        self.fds.clear()


def energy_delta(start, end, max_range):
    if not max_range or not 0 <= start < max_range or not 0 <= end < max_range:
        raise ValueError("Energy counter reading outside its declared range")
    return (end - start) % max_range


class Powercap(Collector):
    id = "linux-powercap"
    mode = "energy"
    scope = "Whole powercap zone; includes unrelated work and idle power. Primary metrics use the first discovered package zone."
    metrics = (Metric("energy", "J", "energy", "lower"), Metric("energyPerOperation", "J/op", "energy", "lower"),
               Metric("averagePower", "W", "energy", "lower"), Metric("operationsPerJoule", "ops/J", "energy", "higher"))
    root = Path("/sys/class/powercap")
    min_interval_ns = 50_000_000
    poll_ns = 20_000_000

    def __init__(self):
        self.zones = []
        self.state = ("unsupported-hardware", "No readable RAPL package zone was found.")

    def initialize(self):
        if platform.system() != "Linux":
            self.state = platform_state()
            return
        try:
            list(self.root.iterdir())
        except PermissionError:
            self.state = ("permission-denied", "The worker cannot list powercap zones.")
            return
        except OSError:
            return
        seen = set()
        for path in sorted([*self.root.glob("*rapl:*"), *self.root.glob("*rapl:*/*rapl:*")]):
            if len(self.zones) >= 12:
                break
            if path.resolve() in seen:
                continue
            seen.add(path.resolve())
            try:
                name = (path / "name").read_text().strip()[:80]
            except OSError as error:
                if isinstance(error, PermissionError):
                    self.state = (error_state(error), "Powercap zone metadata is not readable.")
                continue
            try:
                maximum = int((path / "max_energy_range_uj").read_text())
                first = int((path / "energy_uj").read_text())
                energy_delta(first, first, maximum)
                kind = "package" if name.startswith("package-") else "dram" if name == "dram" else "core" if name in ("core", "cores", "pp0") else "system" if name == "psys" else "other"
                self.zones.append({"path": path, "name": name, "kind": kind, "maxRangeMicrojoules": maximum})
            except PermissionError as error:
                if name.startswith("package-"):
                    self.state = (error_state(error), "The worker cannot read the package energy counter.")
            except (OSError, ValueError):
                continue
        self.primary = next((zone for zone in self.zones if zone["kind"] == "package"), None)
        if self.primary:
            self.state = ("available", self.scope)

    def capability(self):
        self.initialize()
        return dict.fromkeys((metric.id for metric in self.metrics), self.state)

    def observe(self, zone, initial=False):
        try:
            value = int((zone["path"] / "energy_uj").read_text())
            now = time.perf_counter_ns()
            maximum = zone["maxRangeMicrojoules"]
            if initial:
                energy_delta(value, value, maximum)
                zone.update(first=value, last=value, firstNs=now, lastNs=now, total=0, reads=1, wraps=0, gapNs=0)
            elif "last" in zone and "failure" not in zone:
                gap = now - zone["lastNs"]
                # Conservative policy envelope of 2 kW; reject periods that could hide a full wrap.
                if gap * 2 >= maximum:
                    zone["failure"] = ("insufficient-resolution", "Too much time elapsed between counter reads to bound wraparound.")
                    return
                zone["total"] += energy_delta(zone["last"], value, maximum)
                zone["wraps"] += int(value < zone["last"])
                zone["gapNs"] = max(zone["gapNs"], gap)
                zone.update(last=value, lastNs=now, reads=zone["reads"] + 1)
        except (OSError, ValueError) as error:
            zone["failure"] = (error_state(error), "Counter read failed.")

    def start(self):
        for zone in self.zones:
            self.observe(zone, True)
        self.check_after = time.perf_counter_ns() + self.poll_ns

    def checkpoint(self):
        if self.zones and time.perf_counter_ns() >= self.check_after:
            self.stop()
            self.check_after = time.perf_counter_ns() + self.poll_ns

    def stop(self):
        for zone in self.zones:
            self.observe(zone)

    def collect(self, operations, elapsed_ns):
        primary = getattr(self, "primary", None)
        zones = []
        for zone in self.zones:
            interval = zone.get("lastNs", 0) - zone.get("firstNs", 0)
            status = zone.get("failure")
            if not status and (interval < self.min_interval_ns or zone.get("total", 0) < 10):
                status = ("insufficient-resolution", "Need at least 50 ms and 10 reported microjoules; use a larger batch.")
            zones.append({"id": zone["path"].name, "name": zone["name"], "kind": zone["kind"], "intervalNs": interval,
                "status": status[0] if status else "available", "reason": status[1] if status else self.scope,
                "energyJoules": zone["total"] / 1e6 if not status else None,
                **{key: zone.get(key) for key in ("first", "last", "reads", "wraps", "gapNs", "maxRangeMicrojoules")}})
        raw = {"zones": zones, "primaryZone": primary["path"].name if primary else None,
               "minimumIntervalNs": self.min_interval_ns, "maximumAssumedPowerW": 2000}
        if not primary:
            return dict.fromkeys((m.id for m in self.metrics), self.state), raw
        sample = next(zone for zone in zones if zone["id"] == raw["primaryZone"])
        joules = sample["energyJoules"]
        if joules is None:
            return dict.fromkeys((m.id for m in self.metrics), (sample["status"], sample["reason"])), raw
        return {"energy": joules, "energyPerOperation": joules / operations,
                "averagePower": joules / (sample["intervalNs"] / 1e9), "operationsPerJoule": operations / joules}, raw
