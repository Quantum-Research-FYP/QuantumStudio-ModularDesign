from collections import defaultdict
from .statistics import summarize


def metrics(row: dict) -> dict[str, tuple[int | float | None, str, str]]:
    result = {
        "latency": (row["statistics"]["median"], "ns", "lower"),
        "cpuTime": (row["cpuStatistics"]["median"], "ns", "lower"),
        "throughput": (row["operationsPerSecond"], "ops/s", "higher"),
        "baselineRss": (row["baselineRssBytes"], "bytes", "lower"),
        "peakRss": (row["peakMemoryBytes"], "bytes", "lower"),
        "incrementalPeakRss": (row["incrementalPeakRssBytes"], "bytes", "lower"),
        **{f"artifact:{key}": (value, "bytes", "lower") for key, value in row["artifactSizes"].items()},
    }
    profile = row.get("profiling")
    if profile:
        if profile["mode"] != "standard":
            for key in ("latency", "cpuTime", "throughput"):
                del result[key]
            batch = profile["batchWallNs"]
            result["batchThroughput"] = (row["successCount"] * 1e9 / batch if batch > 0 else None, "ops/s", "higher")
        for collector in profile["collectors"]:
            for metric in collector["metrics"]:
                value = metric["value"]
                if metric["status"] == "not-selected" or (value is not None and value < 0):
                    continue
                result[metric["id"]] = (value, metric["unit"], metric["direction"])
    return result


def aggregate(rows: list[dict]) -> list[dict]:
    groups = defaultdict(list)
    for row in rows:
        groups[row["implementationId"], row["operation"], row["messageBytes"]].append(row)
    output = []
    for (identifier, operation, size), cases in groups.items():
        measurements = [metrics(row) for row in cases]
        profiles = [row["profiling"] for row in cases if row.get("profiling")]
        masks = {tuple(profile["caseEnvironment"]["cpuAffinity"] or []) for profile in profiles}
        zones = {collector["raw"].get("primaryZone") for profile in profiles for collector in profile["collectors"]
                 if collector["id"] == "linux-powercap" and collector["raw"]}
        summaries = {}
        for key in sorted(set().union(*(row.keys() for row in measurements))):
            _, unit, direction = next(row[key] for row in measurements if key in row)
            values = [row[key][0] for row in measurements if key in row and row[key][0] is not None]
            summaries[key] = {"unit": unit, "direction": direction, "availableRepetitions": len(values),
                "statistics": summarize(values, independent=True) if len(values) == len(cases) else None}
        mask = next(iter(masks)) if len(masks) == 1 else ()
        scope = {"singleCpu": mask[0] if len(mask) == 1 else None,
                 "energyZone": next(iter(zones)) if len(zones) == 1 else None}
        output.append({"implementationId": identifier, "operation": operation, "messageBytes": size, "profileScope": scope,
            "repetitions": len(cases), "successCount": sum(row["successCount"] for row in cases),
            "failureCount": sum(row["failureCount"] for row in cases), "metrics": summaries})
    return output


def compare_baseline(groups: list[dict], baseline_id: str | None, failed_checks: set[str] | None = None) -> list[dict]:
    if baseline_id is None:
        return []
    baselines = {(row["operation"], row["messageBytes"]): row for row in groups
                 if row["implementationId"] == baseline_id}
    comparisons = []
    failed_checks = failed_checks or set()
    for row in groups:
        if row["implementationId"] == baseline_id:
            continue
        baseline = baselines.get((row["operation"], row["messageBytes"]))
        if not baseline:
            continue
        for metric, summary in row["metrics"].items():
            if summary["direction"] == "neutral":
                continue
            reference = baseline["metrics"].get(metric)
            if not reference or (reference["unit"], reference["direction"]) != (summary["unit"], summary["direction"]):
                continue
            if row["implementationId"] in failed_checks or baseline_id in failed_checks:
                reason = "failed-validation"
            elif row["failureCount"] or baseline["failureCount"] or row["repetitions"] != baseline["repetitions"]:
                reason = "incompatible-or-failed-repetitions"
            elif not summary["statistics"] or not reference["statistics"]:
                reason = "missing-measurements"
            elif metric in ("energy", "energyPerOperation", "averagePower", "operationsPerJoule") and (
                not row.get("profileScope", {}).get("energyZone")
                or row["profileScope"]["energyZone"] != baseline.get("profileScope", {}).get("energyZone")
            ):
                reason = "incompatible-power-domain"
            elif metric in ("ipc", "cpi", "cacheMissRate", "branchMissRate", "cyclesPerOperation", "instructionsPerOperation",
                            "cacheMisses", "l1DataReadMisses", "llcReadMisses", "branchMisses") and (
                row.get("profileScope", {}).get("singleCpu") is None
                or row["profileScope"]["singleCpu"] != baseline.get("profileScope", {}).get("singleCpu")
            ):
                reason = "uncontrolled-counter-affinity"
            else:
                reason = None
            candidate = summary["statistics"]["mean"] if not reason else None
            original = reference["statistics"]["mean"] if not reason else None
            ratio = candidate / original if original else None
            comparisons.append({"implementationId": row["implementationId"], "baselineImplementationId": baseline_id,
                "operation": row["operation"], "messageBytes": row["messageBytes"], "metric": metric,
                "unit": summary["unit"], "direction": summary["direction"], "value": candidate, "baseline": original,
                "absoluteDifference": candidate - original if not reason else None,
                "percentDifference": (ratio - 1) * 100 if ratio is not None else None, "ratio": ratio,
                "reason": reason or ("zero-baseline" if original == 0 else None)})
    return comparisons
