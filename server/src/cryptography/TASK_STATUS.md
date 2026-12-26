# Cryptography Lab completion status

## Scope

The initial gateway task is complete. The follow-up whole-lab task also completed the frontend integration fixes and final local acceptance checks. See the whole-lab [progress record](../../../docs/cryptography-lab/progress.md) for the complete verification record. No deploy or push was performed.

## Completed

- Cookie-authenticated, owner-scoped experiment CRUD, registration of reviewed installed adapters, validation, discovery, overview, jobs, results, comparison, and five export formats.
- JSON plus `X-Crypto-Request: 1` write protection using the application's existing CORS origin checks; structured safe errors and no-store responses.
- Runtime configuration limits, per-owner Mongo-backed rate limits, experiment/run/job quotas, and a hard maximum 10 MiB persisted result.
- Durable Mongo jobs, atomic leases and duplicate-active-job indexes; dispatch intent is persisted before HTTP dispatch. Recovery polls existing worker jobs and fails honestly if the worker lost an ID, without redispatching.
- Authenticated bounded HTTP responses, local execution deadlines, cancellation propagation and retries, bounded gateway-generated lifecycle logs, immutable per-run results, and prior successful results retained across failed later runs and service outages.
- Deleted experiments and jobs get a 30-day TTL only after jobs are terminal and pending cancellation has been acknowledged. Active work never expires. Undeleted data is bounded by configured experiment and run quotas. Deleted data remains for the documented retention window.
- CSV formula neutralization, escaped standalone HTML with restrictive CSP, attachment downloads, and scientific comparison of workload/environment/provenance. Volatile timestamps and process/worker identifiers are excluded from environment equivalence.
- Primary worker settings match Python: `CRYPTO_SERVICE_URL`, `CRYPTO_SERVICE_TOKEN`, `CRYPTO_JOB_TIMEOUT_MS`, `CRYPTO_MAX_ITERATIONS`, `CRYPTO_MAX_REPETITIONS`, `CRYPTO_MAX_CASES`, `CRYPTO_MAX_SAMPLES`, `CRYPTO_MAX_RESULT_BYTES`, `CRYPTO_MAX_CONCURRENT_JOBS`.
- Parent integration hooks: `ensureCryptoIndexes(db)` in `repository.ts`; `createCryptoJobRunner(db)` in `runner.ts` exposing `start()`, `stop()`, `nudge()`, and testable `tick()`. `createApp` optionally accepts a third callback to nudge cryptography jobs.

## Verification

- Cryptography gateway/repository/runner/export suite: **10 tests passed** in the final full server run.
- Server TypeScript build: **passed** after correcting test mock typing.
- Editor diagnostics for this directory: **none**.
- Focused ESLint for this directory and `../index.ts`: **passed**.
- Full server suite, serial workers: **111 tests passed across 7 files**. An earlier parallel run had a transient socket hang-up in an unrelated existing experiment test; the serial rerun passed that test too.
- Final real Python + Mongo + cookie-auth integration smoke: **passed with exit code 0**, including benchmark/security execution, all exports, ownership, comparable/incompatible comparisons, cancellation, worker outage, offline result retention and core-platform independence.
- Complete client suite: **80 passed**. Python service suite: **30 passed**, with one upstream test-client deprecation warning.
- Full client/server production build and focused frontend/gateway lint: **passed**.
- Browser benchmark: **18/18 cases, 1,800 successful operations, zero failures**, chart and shared-secret correctness evidence displayed.

## Remaining operational steps

1. No known implementation step remains for the agreed contract-v1 MVP.
2. Validate Docker isolation on a host with Docker installed; this host reports `docker: command not found`.
3. Restart existing development gateway processes normally to load the latest source when needed. No session-owned long-running server was restarted by this task.
4. Deployment, production dependency upgrades, and deployment-host security checks remain outside this no-deploy task.

## Operational caveats

- An interrupted initial dispatch is resolved by polling. A worker 404 ends that run as failed; a manual new run is required. This prevents automatic duplicate scientific execution.
- Cancellation while the worker is unavailable remains active until acknowledgment or the configured deadline; cleanup retains unresolved remote cancellation records.
- Scientific equivalence is deliberately conservative when implementation provenance, parameter sets, workloads, or durable environment characteristics differ.
