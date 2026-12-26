# Cryptography Research Lab

This module extends Quantum Studio with private, reproducible classical and post-quantum implementation experiments. It does not depend on the Qiskit simulation engine.

## Documentation

- [Phase 4 Researcher SDK, review workflow, and deployment](./researcher-sdk.md)

- [Phase 3 profiling methodology and Linux deployment checklist](./methodology-v3.md)
- [Phase 2 benchmark methodology and validation](./methodology-v2.md)
- [Architecture and isolation decisions](./architecture.md)
- [Gateway/worker/browser contract](./contract.md)
- [Implementation progress and actual verification results](./progress.md)
- [Security and dependency review](./security-review.md)
- [Execution service installation, dependencies and adapter development](../../cryptography-service/README.md)

## Start with Docker Compose

1. Keep existing application/session configuration. Set a strong, independently generated `CRYPTO_SERVICE_TOKEN` in the untracked root `.env` and set `ENABLE_CRYPTOGRAPHY_LAB=true`. The token must match between gateway and worker. Never put it in a `VITE_` variable.
2. Run `docker compose --profile cryptography up --build`.
3. Sign in using the existing Quantum Studio account system and open **Research → Cryptography Lab**.
4. Check service connectivity and the installed Algorithm Registry. Select the ML-KEM comparison starter or create a benchmark containing ML-KEM-512 and ML-KEM-768, with `keygen`, `encapsulate` and `decapsulate` operations.
5. Run the experiment, inspect correctness, operation timings, raw data and environment, then export JSON and CSV. For meaningful research, increase repetitions and run on a dedicated controlled worker after a small smoke run.

The crypto service intentionally has no public port. Do not add it as a required dependency of the quantum service. Without the profile or feature flag, existing quantum modules continue to operate.

## Local development

Use the dedicated service's pinned requirements and virtual environment as described in its README. Run `uvicorn app.main:app --host 127.0.0.1 --port 8001` from `cryptography-service`. Set matching `CRYPTO_SERVICE_TOKEN` values in the worker environment and the gateway's untracked environment, with `CRYPTO_SERVICE_URL=http://127.0.0.1:8001` and `ENABLE_CRYPTOGRAPHY_LAB=true`. Start the existing gateway and client with `npm run dev`.

No new npm runtime dependencies are required. Python cryptographic dependencies belong to the new service, not the Qiskit environment.

## Primary settings

| Variable | Default / purpose |
| --- | --- |
| `ENABLE_CRYPTOGRAPHY_LAB` | `false`; enable new gateway execution |
| `CRYPTO_SERVICE_URL` | `http://127.0.0.1:8001` locally; `http://cryptography:8001` in Compose |
| `CRYPTO_SERVICE_TOKEN` | Required private gateway/worker bearer secret |
| `CRYPTO_MAX_CONCURRENT_JOBS` | `1`; sequential default to reduce contention |
| `CRYPTO_MAX_ITERATIONS` | `10000`; admission ceiling, not a recommended sample count |
| `CRYPTO_JOB_TIMEOUT_MS` | `120000`; hard execution budget |
| `CRYPTO_MAX_RESULT_BYTES` | `10485760`; bounded result storage |
| `CRYPTO_ALLOW_CUSTOM_EXECUTION` | `false`; arbitrary uploaded code is never enabled by this MVP |

Additional service/gateway limits are documented alongside their configuration. Limits are checked again by the execution service; browser validation is for usability, not enforcement.

## Research limitations

Binding-level timing includes Python/native-call overhead. A laptop or shared cloud worker is not a controlled laboratory. Peak memory is whole-process high-water RSS when supported. CPU time is not measured system utilization. Hardware counters, instrumentation, native-cycle timing and physical side channels are unavailable unless explicitly supported by the worker. Never interpret a missing metric as zero.

“Experimental results provide evidence about the tested implementation under specific conditions. They do not constitute a mathematical security proof, formal verification, certification, or a guarantee of resistance to classical or quantum attacks.”

## Operational review before public deployment

Only reviewed adapters may be installed. Audit dependencies and container images, configure HTTPS/origin policy and private networking, choose retention/backups, constrain account quotas, and validate resource enforcement on the deployment host. Browser registration does not install software. Public sharing of cryptographic results/security findings is not enabled.

No push, merge or deployment is performed by this implementation task.
