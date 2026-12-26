# Researcher SDK and controlled installations

Phase 4 adds a private implementation/version registry beside the existing installed algorithm catalog. The benchmark result remains schema v3. An installed managed adapter carries its exact approved manifest, dependency declaration, worker target, source revision and artifact SHA-256 in the normal implementation provenance fields. The benchmark engine dispatches by the existing primitive interface and does not contain demonstration-specific logic.

## Researcher workflow

1. Open **Cryptography Lab → Registry** and choose **Develop from Scratch**, **Start from Template**, or **Import Project**. The Researcher SDK download still provides typed interfaces, the reviewed Ed25519 manifest, and its source package.
2. Implement `KEMAdapter`, `SignatureAdapter`, or `KeyAgreementAdapter` using the SDK types. Their public/secret key pairs, operation results, artifact sizes, return values, and cleanup hooks are defined in [interfaces.py](../../cryptography-service/app/algorithms/interfaces.py). Signature verification returns a Boolean; a well-formed invalid signature returns false. Invalid operation inputs may raise `ValueError` or `TypeError`. Do not put key material in logs or result fields.
3. Native implementations can use reviewed Python bindings to a pinned C/C++ build behind the same adapter contract. The Ed25519 demo uses a pinned PyCA wheel. The workspace accepts C/C++ source declarations for review, but the gateway does not compile native packages and there is no generic standalone native binary runner.
4. Package one to eight flat UTF-8 source files in `{"files":[{"path":"adapter.py","content":"..."}]}`. A path is a basename, never an archive entry or host path. The framed size limit is 128 KiB. Compute the digest from the worker checkout with `python -m app.algorithms.sdk --digest source.json`. The canonical byte stream sorts filenames ordinally and frames each file as UTF-8 filename, NUL, exact UTF-8 content, NUL. The result is `sha256:<lowercase hex>`. Run `python -m app.algorithms.sdk manifest.json source.json` for local package structure, manifest-field and digest checks. The gateway applies the complete field schema and validates pinned dependency declarations.
5. Edit and autosave a private Studio project. Static analysis parses Python and checks for a direct SDK adapter, concrete required methods, compatible signatures, a valid manifest, and a bounded source package. Native sources are reviewed separately. Submit a passing snapshot to create an immutable version and enter the existing review queue. A project can continue to evolve independently of its submitted versions.
6. When your version is ready, open its detail to start a benchmark or select **Compare Against Baseline**. Retained results use the same timing, independent repetitions, memory/CPU profiling, comparisons, and exports as built-ins.

AEAD, hash, password hashing, and KDF are SDK interface reservations. Their additional engine lifecycles do not become executable through registration.

### Optional public test vectors

The reviewed `known_answers()` hook can return up to 16 typed `KnownAnswer(name, reference, matched, method)` records. A vector fixture should record an independently published reference and revision or case identifier, operation, hex input fields, and expected output or rejection. Use offline, pinned public bytes in the installed build and compare the real operation with the expected result in the hook. Researchers may include such a JSON fixture in the submission for review. Uploaded fixtures are not loaded by the worker. The Ed25519 example verifies the published empty-message signature from RFC 8032 §7.1. Functional checks, known-answer evidence, review approval, and mathematical security claims are recorded separately.

## Operator review and installation

Set `CRYPTO_REVIEW_ADMIN_IDS` in the gateway's private environment (root `.env` with Compose, `server/.env` in local development) to comma-separated authenticated user IDs provisioned by the operator. Use account IDs, not email addresses or client claims. Keep the role list empty unless assigning reviewers deliberately. Reviewers cannot approve their own submissions and cannot read another researcher's draft before submission.

The version lifecycle is **draft → submitted → pending review → approved → installed → ready**. Static or isolated validation can fail, a reviewer can reject or disable, and owners can archive resolved versions. Transition CAS writes also append an audit event. All existing versions are immutable, including drafts; revision of source, dependencies, build configuration, or metadata uses a new version.

The review workspace exposes the submitted artifact as a JSON attachment for offline inspection. Separately provision the reviewed source and pinned dependencies into the worker image. Register a static descriptor and a lazy factory in [sdk.py](../../cryptography-service/app/algorithms/sdk.py), and add adapter tests to the reviewed checkout. Bind availability to the actual host target and package versions. If using native extensions, build and pin the artifact offline. No browser input chooses an import path, invokes a command, installs packages, or copies submitted bytes to the worker.

**Verify worker installation** requires an exact canonical manifest match against the worker's available descriptor and recomputes the stored package digest. **Run isolated validation** sends a private worker job with a digest-bound grant; **Refresh execution validation** records completed correctness and robustness evidence. Until that evidence passes, the version is hidden from benchmark selectors. Disable or archive blocks new work and the manager cancels active benchmark jobs on its next authorization check. Prior results are retained.

## Security and deployment boundaries

MongoDB keeps bounded source packages in a separate collection from version metadata and audit events. Each account can retain at most 20 versions, each at no more than 128 KiB of framed source. Built-in cache entries contain no private registration or uploaded source. Version and artifact read paths enforce owner or explicit reviewer authorization. The accepted source package format has no archive extraction, symlink, nested path, binary file, or automatic install step.

The authenticated gateway admits a managed job only for an owner with a ready version matching the installed descriptor. It forwards only the immutable digest grant. The worker validates that grant and passes the workload to a coordinator launched in its own process group with a minimal environment, no service token in the control payload, and no inherited output streams. Existing process deadlines, resource ceilings, cancellation, and bounded result persistence still apply. This is for **trusted, reviewed installations**. Development subprocesses do not form a hostile-code sandbox, and environment filtering does not substitute for filesystem, OS, or network isolation.

The worker accepts a coordinator factory at construction for future operator-controlled isolation implementations. The browser and manifest cannot select or configure a coordinator. The shipped backend is the reviewed POSIX process group runner.

In production use the existing restricted, unprivileged worker image with its read-only root, private network, resource ceilings and no host mounts or Docker socket. Review network boundaries and ensure the production gateway token and all database credentials are unavailable to adapter processes. Linux/Docker enforcement still requires a deployment-host check. Do not enable public execution of user uploads.

## API additions

All routes use the existing authenticated cryptography namespace and write protections.

- `GET /research/sdk`: official downloadable manifest, package and interfaces.
- `GET /research/algorithms`: specification groups from the visible executable catalog.
- `GET /research`, `POST /research`: own version list or create an immutable draft by supplying a manifest and artifact.
- `GET /research/projects`, `POST /research/projects`: list or create private editable Studio projects.
- `GET /research/projects/:id`, `PATCH /research/projects/:id`: read or autosave an owner-scoped draft, with static diagnostics and revision conflict detection.
- `POST /research/projects/:id/submit`: validate the selected saved revision, compute the canonical digest, and hand an immutable snapshot to the existing review workflow.
- `GET /research/review`: reviewer-only queue.
- `GET /research/versions/:id`, `GET /research/versions/:id/artifact`: scoped version details and source attachment.
- `POST /research/versions/:id/actions`: `{action, note?}` for submit, check, approve, reject, install, validate, refresh-validation, disable, or archive.

Gateway-level built-in and research benchmarks keep the same experiment/job contract. `approvedAdapters` is internal to the worker protocol and is never accepted from browser experiment configuration.

## Local acceptance test

From the repository root, use the installed worker virtual environment:

```sh
CRYPTO_SMOKE_PYTHON="$PWD/cryptography-service/.venv/bin/python" npm run test:crypto:smoke -- --sdk-only
```

The test uses disposable accounts, MongoDB and worker processes. It runs the reviewed Ed25519 example, checks a built-in baseline and digest-bearing export, revokes the version and verifies that the prior export remains available.

## Security evaluation

A ready private implementation can be selected in **Security Evaluation**. The dedicated security workflow checks only the capabilities exposed by its reviewed adapter. For a known-answer test, record an independent public reference and a revision or case identifier in the reviewed adapter hook. A cleanup callback can demonstrate that the lifecycle reaches the adapter-defined cleanup; native zeroization evidence requires a reviewed buffer probe. See the [evaluation methods and deployment limits](security-methodology.md).

## Standalone protocol compatibility

Approved KEM adapters can use the standalone exchange through the existing bytes-oriented KEM contract. A key-agreement adapter opts in by implementing `encode_public` and `decode_public` and declaring `protocolWireVersion: 1` in its reviewed installed descriptor. The codec must expose and validate the documented public-key representation. TLS uses a separate reviewed OpenSSL provider and never dispatches to a submitted primitive adapter. See the [exchange methodology](protocol-methodology.md).
