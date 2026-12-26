# Cryptography Lab v1 contract

Internal service and browser/gateway JSON use camelCase. Version: `1`.

Managed implementations extend the schema v3 implementation provenance with an optional `manifest` and worker target. The private worker job input accepts an optional gateway-only `approvedAdapters` map keyed by versioned implementation ID, whose value is the exact approved SHA-256 digest. See [Phase 4 API and manifest workflow](./researcher-sdk.md).

The adapter contract remains v1. Results support schemas 1, 2 and 3. See [methodology v2](./methodology-v2.md) for experimental units and inference, and [methodology v3](./methodology-v3.md) for profiling.

## Result schema 3 additions

- Configuration optionally includes `profiling: {mode, hardwareTarget?, cpu?}`. Hardware mode requires exactly one of `counters` and `energy`.
- Top-level `profiling` carries the effective configuration and worker capability snapshot. Each case holds batch duration, timer control and collector overhead, raw evidence, and typed measurement state. Unavailable values are null.
- `profiling.csv` exports normalized case readings, collector scope, units, and status. The complete JSON contains raw provider records. The existing CSVs identify the mode on new results.

## Result schema 2 additions

- `methodologyVersion`: `case-process-v2`.
- Cases also report `processId`, `executionOrder`, `warmupCount`, `baselineRssBytes`, and `incrementalPeakRssBytes`. Memory can be null.
- `aggregates` contain per-implementation operation/input groups and metric summaries across fresh processes. Statistics add `standardError`, `coefficientOfVariation`, `medianAbsoluteDeviation`, `inferenceStatus`, and `stability`. Confidence intervals apply to aggregate estimates where supported.
- `baselineComparisons` retain exact metric, matching dimensions, units, direction, baseline and candidate values, absolute and percentage differences, ratio, and an availability reason.
- `aggregates.csv` and `baseline.csv` supplement the original export formats. A result without the requested data returns 409. Existing schema 1 result documents require no migration.

## Registry

`GET /health`: `{status: 'ok', engineVersion, workers: {total, active, available}}`.
`GET /capabilities`: `{engineVersion, metrics: [{id, supported, reason?, unit?}], limits: {maxIterations, maxRepetitions, maxCases, timeoutSeconds}, workers: {total, active, available}}`.
`GET /algorithms` and `/implementations`: `{items: Implementation[]}` (one catalog entry per implementation).
`Implementation`: `{id, algorithmId, name, category, family, parameterSet, standardization, securityClaim, library, libraryVersion, language, operations: string[], available: boolean, unavailableReason?, custom: boolean, sourceReference, sourceRevision, optimization, artifactSizes: Record<string, number|null>, contractVersion: 1}`.
Categories MVP: `kem`, `signature`, `key-agreement`, `aead`, `hash`, `password-hash`.

## Experiments

`Configuration`: `{implementationIds: string[], baselineImplementationId?: string, operations: string[], warmup: number, iterations: number, repetitions: number, messageSizes: number[], randomizeOrder: boolean, inputSeed: number, timeoutSeconds: number}`. Default sequential, binding-level scope. Inputs synthetic; seed NEVER controls cryptographic randomness. All selected implementations must support selected operations and share a category. Input sizes apply to signature/sign and verify; KEM has no message dimension.

Create input: `{name, description?, experimentType: 'benchmark'|'security', configuration}`.
`Experiment`: `{id, ownerId, name, description, experimentType, configuration, status: 'draft'|'queued'|'running'|'completed'|'failed'|'cancelled', rowVersion, createdAt, updatedAt, latestJobId?: string, module: 'cryptography'}`.
`GET /experiments`: `{items, total}`; `GET /experiments/:id`: Experiment.
`POST /experiments/:id/run`: Job. `PATCH /experiments/:id`: `{name, rowVersion}`. `DELETE /experiments/:id`: 204.

## Worker execution

`POST /jobs`: `{id: string, experimentType, configuration}` returns Job. Idempotent job ID.
`GET /jobs/:id`: Job; `POST /jobs/:id/cancel`: Job.
`Job`: `{id, experimentId?, status, progress: {completed, total, operation?}, createdAt, startedAt?, finishedAt?, error?: string, logs: string[], result?: Result}`.
Worker statuses: `queued`, `running`, `completed`, `failed`, `cancelled`.
`Result`: `{schemaVersion: 1, engineVersion, configuration, environment: Record<string, unknown>, implementations: Implementation[], operationResults: OperationResult[], correctnessResults: Finding[], securityFindings: Finding[], startedAt, finishedAt}`.
`OperationResult`: `{implementationId, operation, messageBytes: number|null, repetition: number, samplesNs: number[], cpuSamplesNs: number[], statistics: Statistics, cpuStatistics: Statistics, operationsPerSecond: number, peakMemoryBytes: number|null, artifactSizes: Record<string, number>, successCount: number, failureCount: number}`.
`Statistics`: `{count, min, max, mean, median, stddev, variance, q1, q3, iqr, p90, p95, p99, confidenceInterval95: [number, number]|null}`. Units ns unless named otherwise. Percentiles linear interpolation; no outlier removal; CI null below 30 independent samples, explicitly qualified for within-process samples.
`Finding`: `{test, implementationId, status: 'PASS'|'FAIL'|'POTENTIAL ISSUE'|'INCONCLUSIVE'|'NOT SUPPORTED'|'NOT RUN', methodology, expected, observed, evidence, limitations, reference}`.

## Gateway

All routes under `/api/cryptography`; existing cookie auth required. Writes require `X-Crypto-Request: 1` plus JSON content type (CSRF defense with existing origin allowlist).

Benchmark, Security Evaluation, and Protocol Lab share one run slot per account. `GET /jobs/active` returns `{job: null}` when the slot is free or `{job: {id, experimentId, name, status}}` with status `queued`, `running`, or `cancelling`. Starting another run while the slot is held returns `409 CRYPTO_ACTIVE_JOB`.
`GET /health` returns `{enabled, connected, ...service health}`; unavailable service gives disconnected response, never a fake success.
`GET /overview`: `{registeredImplementations, completedExperiments, activeJobs, availableWorkers: number|null, recentExperiments: Experiment[], service: {enabled, connected}}`.
`GET /jobs/:id`: Job. `GET /experiments/:id/results`: Result (latest successful immutable run); `GET /experiments/:id/export?format=json|summary.csv|raw.csv|environment.json|report.html`.
`POST /compare`: `{experimentIds: string[], baselineExperimentId?: string}` → `{items: [{experiment, result}], comparable: boolean, warnings: string[]}`.
Registration: `POST /implementations` takes `{implementationId, name, version, description, researcher, sourceReference, license, language, contractVersion, operations, sourceRevision}`; records owner metadata, never executes uploads/imports. `POST /implementations/:id/validate` uses installed allowlisted catalog; returns `{valid, executable, checks: [{name, passed, message}]}`. Internal validation `POST /implementations/:id/validate` returns same.
Structured errors: `{error: string, errorCode: string}`. Secrets and internal exceptions never serialized.

## Dedicated security results (schema v4)

Use `experimentType: "security"` and add `configuration.evaluation` with `tests`, `samplesPerClass`, `robustnessCases` and `environment: "local-reviewed-worker"`. The existing configuration envelope also carries implementation IDs, warmup, repetitions, seed and deadline. For these jobs use `operations: ["keygen"]` as the shared adapter capability marker, empty `messageSizes`, `iterations: 1`, randomized order, and no baseline or performance profiling. The evaluators choose their own named operations. `GET /capabilities` includes `securityEvaluators`.

Schema v4 has a `securityEvaluation.findings` array and empty legacy performance and findings arrays. The schema binds each finding to an implementation and evaluator version, a status, expected and observed behavior, limitations, reference and bounded trial evidence. Completed trials record a process ID. Trial payloads can contain labelled timing series, control series and statistics, operation-level conformance evidence or sanitized robustness case outcomes. Unsupported evaluators carry an empty trial array. Configuration, environment and approved manifest provenance live in the result envelope. Ownership and existing write protections apply to creation, comparison and export.

## Protocol experiments (schema v5)

Use `experimentType: "protocol"` with `configuration.protocol`. This block contains `kind`, `scenario`, `groups`, `baseline`, `authentication`, `network`, `payloadBytes`, `connections`, `concurrency` and `resources`. TLS uses empty `implementationIds` and `operations` and declares the reviewed groups in `protocol.groups`. Standalone jobs declare implementation IDs and the `["keygen"]` capability and keep `protocol.groups` empty. Both use one outer iteration, empty message sizes and randomized execution order. The gateway and worker independently validate the selected scenario and workload bounds.

`GET /capabilities` supplies the protocol provider version, supported configurations and unavailable network profiles. Progress can include completed and failed connection counts and the last verified target. The result contains `protocolResult.trials`, summaries and matched baseline comparisons. Each completed TLS row records actual negotiated group, cipher suite, version and session reuse. Traffic counters must match the corresponding peer before retention. Legacy measurement arrays remain empty in schema v5.
