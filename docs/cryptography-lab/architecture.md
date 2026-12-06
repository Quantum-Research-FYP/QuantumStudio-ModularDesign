# ADR: independent cryptographic research execution

## Context and decision

Quantum Studio already has React 18/Vite, an authenticated Express gateway, MongoDB repositories, a Qiskit/FastAPI service, and Recharts. Cryptography is a **separate research domain**. No quantum circuit schema, QML computation, public-sharing policy, authentication mechanism, or existing route is replaced.

The native `/cryptography/*` workspace uses existing account state, navigation, theme variables, icons and charts. All `/api/cryptography/*` requests go through the authenticated gateway. The independent FastAPI service runs trusted library operations in child processes. MongoDB is accessed **only by the gateway**.

```text
React research workspace → authenticated Express router → MongoDB
                                      ↓
                          private FastAPI crypto service
                                      ↓
                          bounded benchmark subprocess
                                      ↓
                      reviewed native-library adapters
```

The service is optional and is not a dependency of server or quantum-service startup. Historical results remain accessible when cryptographic workers are offline. New execution requires a live service and compatible discovered implementation.

## Boundaries

Phase 4 adds a private manifest/version registry, artifact store, and administrator review state machine to the gateway. Static worker descriptors exist separately from lazy managed factories. Only a separately approved, installed and validated version receives a digest-bound worker grant. See [Researcher SDK](./researcher-sdk.md).

| Layer | Responsibility |
| --- | --- |
| Client feature | Configuration, monitoring, scientific visualization, accessible tables, export requests |
| Gateway domain | Authentication, authorization, validation, quotas, job coordination, immutable run persistence, comparison and export |
| FastAPI service | Capability/registry discovery, execution admission, subprocess lifecycle and cancellation |
| Adapter | Primitive-specific operations, metadata, correctness hooks; never HTTP or MongoDB |
| Benchmark engine | Prepared inputs, warmups, measured samples, per-case statistics, reproducibility snapshot |

The [versioned contract](./contract.md) documents exchanged data. Categories have separate interfaces; a KEM is not forced to implement signing. User-provided source names never become import paths or shell arguments. Browser registration associates researcher metadata with an already installed, reviewed adapter, not permission to execute arbitrary code.

## Research semantics

- Phase 3 resource instrumentation is registered separately from cryptographic adapters. Standard timing, PMU profiling, RAPL profiling and Python allocation tracing have distinct measurement scopes. See [methodology v3 and Linux deployment](./methodology-v3.md).

- Only actual successful executions produce measurements. Unavailable metrics are nullable with capability explanations; zero is never a substitute for missing measurement.
- Timing is **Python binding-level operation latency**, not pure native CPU cycles or HTTP latency. Input preparation, keys for non-keygen cases, warmup and response serialization are outside the measured region.
- CPU samples use process CPU time. This is not whole-machine CPU utilization. Operation throughput is derived from measured durations, not a parallel system-load benchmark.
- Peak resident memory, where available, is a process high-water mark including runtime/library overhead, not allocation size attributable to an individual primitive.
- Each v2 benchmark case and repetition uses a fresh process. Raw samples remain intact; no outliers are filtered. Older runs retain their original measurement scope. See [methodology v2](./methodology-v2.md).
- Randomized case order and seeded **non-secret synthetic inputs** may be reproducible. Key generation, signing randomness and encapsulation continue to use the library's cryptographic RNG.
- Percentiles use linear interpolation. Small datasets should not be interpreted as robust tail-latency evidence. Confidence intervals require explicit assumptions; no unsupported confidence claim is shown.
- Compare only matching operations, input sizes, measurement scope and execution conditions. A shared category does not establish identical security targets. No universal winner or security score is computed.

## Durability and privacy

Experiments are owner-scoped and private. Runs retain immutable configuration, implementation and environment snapshots. Raw arrays and result documents are bounded below MongoDB's document limit. The gateway prevents duplicate active runs, atomically claims jobs and recovers expired leases. Worker loss must fail an interrupted run honestly rather than inventing continuation samples. Cancellation terminates the child operation before a terminal outcome is reported.

Private/secret keys, shared secrets, passwords and internal bearer credentials are never result fields. Exports are owner-checked and CSV cells are escaped against formula injection. Security findings use per-test classifications and record limitations, not certification claims.

## Deployment isolation

The optional Compose `cryptography` profile runs the service without published ports or host mounts on an internal-only network shared with the gateway. Its container is non-root, read-only, has a 64 MiB temporary filesystem, 1 GiB memory ceiling, one CPU allocation, 64-process limit, dropped capabilities and no-new-privileges. The worker has no Docker socket. A private service bearer token is distinct from user sessions.

This is isolation for **reviewed adapters**, not a sandbox for hostile code. Processes in the same container share its kernel and network namespace. The internal network prevents direct public-internet routing but is not a per-process network boundary. Native code may still crash or compromise its container. Arbitrary uploaded code, external package installation and remote imports are not supported.

## Deliberately separate future work

Native hardware counters, instrumented sanitizer builds, constant-time screening, guaranteed zeroization, hardware power/EM traces, distributed scheduling and standardized protocol/TLS experiments require additional environments and validation. They are not simulated. Additional primitive implementations can use the versioned adapter contracts without changing the benchmark scheduler.

## Authoritative references

- [NIST FIPS 203: ML-KEM](https://csrc.nist.gov/pubs/fips/203/final), including published errata.
- [NIST FIPS 204: ML-DSA](https://csrc.nist.gov/pubs/fips/204/final), including published errata.
- [NIST FIPS 205: SLH-DSA](https://csrc.nist.gov/pubs/fips/205/final).
- [Open Quantum Safe Python bindings](https://github.com/open-quantum-safe/liboqs-python).

Standardized specifications and installed implementations are different objects. The registry reports the actual package and version; it does not imply a FIPS-validated cryptographic module.

## Phase 5 security evaluation

The coordinator routes dedicated security configurations to the evaluator registry in `cryptography-service/app/evaluation/`. Evaluator descriptors advertise compatible categories, requirements and limits. The registry runs reviewed adapter operations in fresh trial processes and interprets evidence separately from the performance engine. The authenticated gateway validates and persists schema v4 results through the existing job repository. Performance and historical results preserve their v1–v3 contracts. See the [security evaluation methodology](security-methodology.md).

## Phase 6 protocols

The protocol domain in `cryptography-service/app/protocols/` separates the reviewed OpenSSL adapter, standalone participant workloads, actual TCP measurement and experiment aggregation. The job coordinator routes protocol jobs to this domain in the normal restricted process group. Each repetition has fresh client and server processes. The Express gateway validates schema v5, negotiated settings and paired traffic before persisting owner-scoped evidence. The domain has no dependency on the simulator. See the [protocol methodology](protocol-methodology.md).
