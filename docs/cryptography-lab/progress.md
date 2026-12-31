# Implementation progress

## Baseline inspection

- Existing React/Vite client, Express/MongoDB gateway, independent Qiskit/QML service inspected.
- Existing route URLs, authentication, shared theme and quantum data models will be preserved.
- Working tree reported clean before implementation; feature branch created using Homebrew Git because system Git lacks Apple Command Line Tools.
- Baseline `npm test`: **75 client + 101 server tests passed**.
- Baseline client production build passed (existing vendor chunk-size warning).
- Baseline server build failed: `server/src/db/mongo.ts` declared its memory-server handle without `getUri`. Fixed the structural type to match its existing calls; no behavior change.
- Baseline `npm run lint`: **118 errors, 10 warnings**, predominantly pre-existing QML unused imports/`any` and hook dependencies. Unrelated lint cleanup is out of scope; changed code gets focused lint checks.

## Milestones

- [x] Repository and attachment inspection; API contract agreed.
- [x] Independent cryptography execution service and reviewed adapter registry.
- [x] Authenticated gateway, ownership-scoped persistence, durable jobs.
- [x] Native research workspace, experiment configuration, run monitoring and analytics.
- [x] Scientific exports, comparison, correctness and robustness evaluations.
- [x] Container isolation configuration, SDK and operational documentation (Docker execution unavailable on this host).
- [x] Real-library tests and full-stack acceptance verification.

No measurements are fabricated. Optional unsupported measurements remain explicitly unavailable.

## Verification during implementation

- Worker: `cryptography-service/.venv/bin/python -m pytest -q` — **30 passed**, one upstream Starlette/httpx deprecation warning. Includes real cryptographic operations, RFC 8032 Ed25519 known-answer verification, malformed inputs, scientific statistics, resource limits, actual subprocess termination and timeout cleanup.
- Worker dependency audit: `pip_audit -r requirements.txt -f json` — **no known vulnerabilities found** for the 18 pinned runtime packages.
- Full-stack acceptance: `CRYPTO_SMOKE_PYTHON=... npm run test:crypto:smoke` — **passed** with disposable MongoDB, existing cookie auth, two ML-KEM parameter sets, 144 actual timing/CPU samples, correct shared-secret agreement, immutable persisted results, all five exports, cross-user isolation and real ML-DSA robustness checks.
- Final acceptance rerun against the completed gateway: **passed with exit code 0**. Includes equivalent-environment comparison (`comparable=true`), incompatible comparison, cancellation, worker outage, retained offline results, and continued core-platform health. Fixed the acceptance script's signal-exit cleanup race so successful checks also clean up and exit successfully.
- Full client suite: **80 passed** (75 existing + 5 research utility regressions).
- Full server suite with serial workers: **111 passed** (including 10 new gateway/repository/runner/export tests).
- Full client + server production build: **passed**. Existing vendor bundle-size warning remains.
- Focused ESLint for cryptography frontend/gateway and server integration: **passed, zero warnings**.
- Browser acceptance using the existing development UI and disposable API: created a two-implementation ML-KEM benchmark, observed **18/18 cases**, **1,800 successful measured operations**, **zero failures**, real latency chart, immutable configuration, and shared-secret agreement PASS findings. Registry, registration, security configuration, comparison, history, reports and research guide routes rendered successfully.
- Fixed the frontend load-blocking syntax error, resource-hook React key warning, effect dependency warning, browser aggregate warmup+measurement validation, and signature keygen case-count alignment. Gateway capabilities expose the enforced sample ceiling.
- Docker/Compose execution could not be validated: the `docker` executable is not installed. Container hardening configuration was inspected; deployment-host verification remains an operational step, not an executed check.

## Completion boundary

The contract-v1 MVP is implemented and locally verified across UI, Express/MongoDB and the real Python worker. No push, merge or external deployment was performed. Existing long-running development processes may require their normal restart to load gateway changes; this task did not restart services owned by another session.

Deferred capabilities remain explicitly unsupported: arbitrary uploaded code, distributed execution, official ML-KEM/ML-DSA ACVP/KAT certification, rigorous side-channel evaluation, and additional AEAD/hash/password-hash adapters. These are not represented as implemented measurements.
