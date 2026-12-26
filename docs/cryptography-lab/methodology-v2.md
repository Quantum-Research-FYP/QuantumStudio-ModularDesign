# Benchmark methodology v2

Result schema 2 uses engine 2.0.0 and methodology `case-process-v2`. The gateway continues to serve stored schema 1 documents and their original CSV formats. Missing v2 measurements in historical runs remain unavailable. The adapter contract stays at version 1.

## Experimental unit

The worker schedules one fresh spawned process for each implementation, operation, input-size and repetition combination. It runs one case at a time within a job. Setup, input preparation, representative artifact sizing and per-case warmups precede the timed operations. Every successful iteration retains its wall time from `perf_counter_ns()` and process CPU time from `process_time_ns()`; failures are counted and no outliers are filtered. Derived throughput divides each case's success count by the sum of its wall times. It does not measure system-load or network throughput.

Optional seed-controlled shuffling makes case order reproducible. The seed also determines public synthetic message bytes. Keys, signatures and encapsulations use library-controlled cryptographic randomness. Results retain case PID, execution order, repetition number, warmup count, versions, configuration, runtime and hardware metadata. Fresh processes reduce state carryover but still share the same host, scheduler and thermal conditions.

## Statistics and baselines

Per-case statistics describe the correlated operation samples: sample variance, standard deviation, linearly interpolated percentiles, median absolute deviation (unscaled MAD), and coefficient of variation (sample standard deviation divided by mean when defined). The case box plot spans Q1–Q3 with min/max whiskers and a median marker.

Across cases, each equally weighted repetition contributes its median wall/CPU time, its derived throughput, and its reported RSS or artifact measurement. The aggregate reports descriptive statistics and the standard error of the mean (sample standard deviation divided by the square root of the repetition count). A two-sided 95% percentile bootstrap interval for the **mean of repetition estimates** uses 5,000 resamples with replacement, a fixed analysis seed, and at least 10 fresh processes with observed variation. This is a practical minimum, not a guarantee of nominal coverage. Exact or constant observations have no bootstrap interval. Stability labels report whether between-repetition CV is above 10%, a descriptive heuristic. The lab does not calculate intervals across same-process operation samples or confidence intervals for baseline ratios.

Within the same run, baseline rows match operation, input size and metric definitions. They report candidate minus baseline, percentage difference relative to baseline, and candidate divided by baseline. Throughput favors higher values. Latency, CPU time, and resource costs favor lower values. A zero baseline still admits an absolute difference. Missing values, failed operations, or failed correctness/security checks prevent calculation of misleading ratios. Different parameter sets may target different security levels. Cross-experiment comparison checks workload, environment, methodology and provenance, and keeps each run's implementation baseline separate.

## Memory

Current RSS is sampled **after setup** via Linux `/proc/self/statm` or macOS `ps`. The fresh process reports its OS high-water mark via `ru_maxrss`, normalized from KiB on Linux and bytes on macOS. The peak can include setup and warmup. Incremental peak RSS is reported only if a new post-setup high-water mark was observed or the initial high-water mark and baseline agree. An earlier high-water mark can mask a smaller subsequent excursion. Missing or inconsistent observations remain unavailable. An across-process memory estimate requires coverage in every repetition.

RSS includes Python, shared libraries and resident pages. Incremental RSS is a process-level change and cannot attribute exact heap, stack, or per-operation allocations to the algorithm.

## Official validation

The offline fixture includes 18 selected public samples from [NIST ACVP Server v1.1.0.38](https://github.com/usnistgov/ACVP-Server/releases/tag/v1.1.0.38) at commit `85f8742965b2691862079172982683757d8d91db`. It retains group/case IDs, source paths, FIPS revisions and upstream SHA-256 values. Runtime findings add the fixture hash and adapter library version. No downloads occur when jobs execute.

- FIPS 203: one deterministic keygen, one deterministic encapsulation, one valid decapsulation, and one implicit-rejection sample for each of ML-KEM-512, ML-KEM-768 and ML-KEM-1024. The pinned PQClean wheel's fixed native entry points exercise deterministic keygen and encapsulation only in the test harness. Decapsulation uses the existing Python binding.
- FIPS 204: one acceptance and one rejection sample for each of ML-DSA-44, ML-DSA-65 and ML-DSA-87. Empty-context verification uses the public binding; the fixed native context-aware verifier covers nonempty contexts. Deterministic ML-DSA keygen and controlled-randomness signing are unavailable in this wheel and are identified separately. Ordinary signing and keygen retain their existing round-trip tests.

These are selected sample checks, not complete ACVP suites, production algorithm validation, or NIST certification. Native harness entry points are pinned to the reviewed wheel version and can be unavailable on other builds. To reimport the fixture, run `python cryptography-service/tools/import_acvp_samples.py` from the repository root.

## Limits, deployment, and exports

The coordinator and its case processes share a dedicated POSIX process group on macOS and Linux. The supervisor applies the job wall deadline across setup, validation and measurement; it terminates and, if necessary, kills the group on cancellation. Processes inherit POSIX limits, and the optional Linux container adds CPU, memory and PID ceilings. These controls are for reviewed adapters. Arbitrary user code, advanced side channels, hardware counters, energy and network/TLS remain outside Phase 2.

Full result JSON preserves all fields. Per-case summary CSV and raw CSV retain measurement and case identity. Repetition aggregates and baseline comparisons have separate CSVs. Environment JSON holds provenance and methodology, and the HTML report includes all measurement scopes and findings.
