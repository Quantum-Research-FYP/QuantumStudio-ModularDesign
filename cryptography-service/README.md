# Independent cryptography execution service

FastAPI on port 8001 with spawn-isolated, bounded benchmark processes. It neither imports Qiskit nor connects to MongoDB. The Express gateway authenticates users, owns persistence and sends internal bearer-authenticated jobs.

## Installation

```sh
cd cryptography-service
python3.13 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
# Set a random CRYPTO_SERVICE_TOKEN of at least 24 characters in the process environment.
# Use the same token in the gateway, never in frontend configuration.
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8001 --workers 1
```

Local verification uses Python 3.13. The Docker image targets the existing platform's Python 3.12. Do not install these packages into the Qiskit virtual environment. Use one Uvicorn process: this MVP's supervisor registry is process-local; durable orchestration lives in MongoDB at the gateway.

The [Compose configuration](../docker-compose.yml) provides non-root execution, a read-only filesystem, bounded temporary storage, CPU/memory/process limits, dropped capabilities and an internal-only network. Local development does not enforce the container's network/memory policy. No Docker socket or host volume is mounted.

## Available implementations

Discovery actually imports the static adapter factories. Installed PQCrypto 0.3.4 provides ML-KEM-512/768/1024 and ML-DSA-44/65/87. Cryptography 50.0.2 provides Ed25519, ECDSA P-256, RSA-PSS-2048 and X25519. A reviewed Ed25519 adapter illustrates the extension contract. It is not a novel cryptographic algorithm.

PQC uses the maintained precompiled PQClean/CFFI binding release, not hand-written primitives. This MVP does **not** install liboqs-python or allow its runtime auto-download behavior. A separately reviewed liboqs adapter can implement the same contracts. SLH-DSA is not advertised as available: older SPHINCS+ names are not silently relabeled as FIPS 205. AES/AEAD, hashing and password-hashing contracts are defined but additional implementations are a later phase.

### Dependency provenance and licenses

| Dependency | Pinned version | Upstream license / provenance |
| --- | --- | --- |
| pqcrypto | 0.3.4 | Apache-2.0 binding; bundled PQClean implementation notices must be retained, [release](https://pypi.org/project/pqcrypto/0.3.4/) |
| cryptography | 50.0.2 | Apache-2.0 OR BSD-3-Clause, [PyCA](https://github.com/pyca/cryptography) |
| FastAPI | 0.141.1 | MIT |
| Starlette | 1.10.0 | BSD-3-Clause |
| Uvicorn | 0.55.0 | BSD-3-Clause |
| Pydantic | 2.14.4 | MIT |
| CFFI | 2.1.1 | MIT |

Runtime transitive dependencies are pinned in [requirements.txt](./requirements.txt). Exact native compiler flags are not exposed by these wheels and are reported unknown. Package versions are source-release identifiers, not claims that the service knows every bundled native source commit. Container image digest can be recorded using `CRYPTO_IMAGE_DIGEST`.

## Measurement methodology

See [Phase 3 profiling and native Linux deployment](../docs/cryptography-lab/methodology-v3.md) for collector selection, PMU and powercap permissions, memory scope, and the deployment verification checklist.

- The job coordinator runs cases sequentially. Each implementation/operation/input/repetition gets a fresh spawned process and separate warmup. Optional randomized ordering uses a local non-secret seed.
- `perf_counter_ns()` measures binding-level operation duration. `process_time_ns()` captures process CPU time, including timing instrumentation. Neither is a network measurement or CPU-utilization percentage.
- Key setup, message generation, representative artifact sizing and warmup are outside measured samples. Key generation is timed only when explicitly selected.
- Every successful operation retains its raw wall/CPU nanoseconds. Failure counts remain explicit. No outliers are removed. Signature artifact sizes describe the prepared valid artifact; variable-length ECDSA encodings can differ across outputs.
- Intervals use a percentile bootstrap across fresh process estimates with at least 10 repetitions and observed variation. Within-process operation samples remain descriptive.
- The worker records RSS after initialization and the case process high-water mark. Incremental peak is nullable when OS peak tracking cannot resolve post-setup growth. See the [benchmark methodology](../docs/cryptography-lab/methodology-v2.md) for sampling and inference limits.
- Timer resolution, OS/kernel, CPU architecture/model, affinity where available, cgroup memory ceiling, Python/OpenSSL, package versions and configuration are recorded. Controlled-environment claims default to false.

## Worker lifecycle and limits

`CRYPTO_SERVICE_TOKEN` is mandatory, minimum 24 characters. The service does not accept public anonymous jobs. Request bodies are limited to 64 KiB and Pydantic rejects unknown/coerced fields. Configuration is revalidated against the current catalog.

Defaults: one worker, eight additional queued jobs, 10,000 iterations/warmups, 10 repetitions, 128 cases, 100,000 aggregate measured+warmup operations, 120 seconds, 10 MiB result ceiling. `CRYPTO_MAX_*` settings may lower supported budgets; the gateway applies its own limits too. Container limits are additionally enforced by Compose. The child sets zero core dumps, CPU time limits, and a Linux address-space ceiling where supported.

On Linux and macOS, the supervisor terminates the coordinator's dedicated process group on cancellation or timeout. It escalates to a kill and joins the coordinator if needed. Parent wall-time enforcement bounds native calls that never return. Process exceptions are sanitized; no input bytes or internal credentials are returned. Keep internal job traffic on trusted private networking.

The supervisor caches up to 32 completed results and up to 4096 lightweight job identities for one service lifetime. It never silently executes an evicted ID again. The gateway must persist results promptly. Restarting the worker loses its process-local execution state; interrupted jobs must fail honestly, not be blindly replayed. Redis/distributed worker coordination is not implemented.

## Correctness and security scope

Fresh-key KEM agreement, signature round trips and X25519 peer agreement execute real operations. Security experiments check signature/message/key tampering, malformed signature/ciphertext lengths, empty-message boundaries and ML-KEM implicit rejection. Ed25519 also checks the independently published [RFC 8032 §7.1 test 1](https://www.rfc-editor.org/rfc/rfc8032#section-7.1).

Selected pinned NIST ACVP samples test all three ML-KEM parameter sets and ML-DSA verification for all three parameter sets. Deterministic ML-DSA key generation and signing remain unsupported by the pinned wheel. The [methodology](../docs/cryptography-lab/methodology-v2.md) describes coverage and fixture provenance. Timing leakage, sanitizers, verified zeroization, hardware traces and protocol experiments remain unsupported.

## Adapter SDK

1. Choose the primitive interface from [interfaces.py](./app/algorithms/interfaces.py). Implement typed key/result objects, `metadata()`, required operations, and resource `cleanup()` as needed.
2. Use a reputable native library; never seed its cryptographic RNG with the experiment seed. Operations must not log/return secrets through the reporting layer.
3. Add a **developer-reviewed static factory** to `FACTORIES` in [registry.py](./app/algorithms/registry.py). User IDs are looked up in this map, never interpolated into imports or shell commands. Add pinned dependencies only during an offline-reviewed build, not at request time.
4. Add real round-trip and invalid-input tests. If introducing a new primitive category, add its lifecycle/preparation strategy to the engine; new implementations of an existing category need no engine changes.
5. Rebuild/restart the service. Discover the new installed implementation in Algorithm Registry. The UI registration workflow records researcher metadata/provenance and validates the contract; it does not upload, install or approve code.

`ReviewedEd25519Example` is a working, allowlisted example. Its operation implementation delegates to the existing primitive, while its implementation ID and revision are distinct. Future Python/C/C++/Rust runner plugins must conform to the versioned JSON job/result contract, with separately reviewed process launchers and stronger isolation before untrusted code is accepted.

## Verification

```sh
.venv/bin/python -m pytest -q
.venv/bin/python -m pip_audit -r requirements.txt
cd ..
CRYPTO_SMOKE_PYTHON="$PWD/cryptography-service/.venv/bin/python" npm run test:crypto:smoke
```

The smoke test starts a disposable local MongoDB, gateway and real execution worker, authenticates a synthetic user, benchmarks all three ML-KEM parameter sets with 10 repetitions and checks ML-DSA robustness. It verifies persisted measurements, ownership, baseline analysis and seven exports. Add `-- --serve` to keep the disposable gateway at port 3002 for manual UI testing; Ctrl+C cleans up.

## Dedicated security evaluation

Worker 4.0.0 advertises evaluator capabilities through `GET /capabilities`. Version 4 security results use the same reviewed worker, allowlist and job deadlines as benchmarks. The worker reports native safety instrumentation and physical side-channel analysis as unavailable for the shipped image. Validate Linux host process and network restrictions before enabling future reviewed instrumentation. [Methods and deployment limits](../docs/cryptography-lab/security-methodology.md)

Run the isolated SDK approval and security smoke from the repository root:

```sh
CRYPTO_SMOKE_PYTHON="$PWD/cryptography-service/.venv/bin/python" npm run test:crypto:smoke -- --security-only
```

## Network and protocol benchmarks

Worker 5.0.0 measures TLS 1.3 and standalone key establishment over dedicated IPv4 loopback. The system OpenSSL 3.5/3.6 adapter records the loaded library version. Set `CRYPTO_TLS_OPENSSL_VERSION=3.6.3` to enforce the locally verified release, or pin a separately verified compatible deployment release. Standalone benchmarks remain available if TLS discovery fails. No privileged runtime or host network changes are required. [Protocol methods and deployment limits](../docs/cryptography-lab/protocol-methodology.md)

```sh
CRYPTO_SMOKE_PYTHON="$PWD/cryptography-service/.venv/bin/python" npm run test:crypto:smoke -- --protocol-only
```
