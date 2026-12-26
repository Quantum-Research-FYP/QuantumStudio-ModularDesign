# Implementation security evaluation

Choose **Security Evaluation** in the lab. Select built-in or ready private implementations, the evaluators and the sample budget. The local reviewed worker is the available execution environment. A saved run can be opened, cancelled, rerun, or exported from its result page. The **Environment** and **Raw Data** sections retain the settings, version and source details, and test evidence.

The worker uses a versioned evaluator registry and separate fresh processes for completed repetitions. Security evaluators share the gateway's approval, authorization, cancellation and persistence, and use their own result schema and measurement scope. Performance experiments and historical security runs retain their existing format. Approved managed versions carry their Phase 4 artifact digest into the job and result.

## Correctness and conformance

The conformance evaluator tests primitive-specific behavior, negative cases and available independent vectors. Its offline fixture contains 36 samples from the pinned [NIST ACVP Server release](https://github.com/usnistgov/ACVP-Server/releases/tag/v1.1.0.38). This covers eight ML-KEM cases per parameter set across deterministic key generation, encapsulation, decapsulation and implicit rejection, plus four pure ML-DSA verification cases per parameter set. Historical benchmark-mode checks retain the original subset. Findings retain revision, group and case, commit, source hash and fixture hash. The installed PQClean ML-DSA wheel exposes random key generation and signing, so deterministic key generation and signing on that implementation remain unsupported. Ed25519 uses independently published RFC 8032 evidence. Passing samples do not confer certification.

## Timing leakage screening

The screen uses a fixed budget of 64–2,000 observations per class and 2–5 independent fresh processes. It compares repeated use of one public artifact with randomized selections from 32 equal-size valid artifacts under the same synthetic key. The selected operation is KEM decapsulation, signature verification of 32-byte messages, or key derivation. For signature verification, signing and artifact preparation occur before measurement. For key agreement, peer public keys come from freshly generated peers.

For each repetition, balanced labels are shuffled with a recorded seed. The worker warms the operation on both classes when the warmup budget permits and times each call with `perf_counter_ns`. Timed work includes the Python call/binding overhead. The worker retains every observation in order. Each repetition also measures a class-independent SHA-256 workload and a positive control with 64 hashes in one class and one in the other. These controls test basic instrumentation sensitivity and a class-independent comparator.

The reported difference is random-corpus minus fixed-input mean, together with Welch's t, Welch–Satterthwaite degrees of freedom, Cohen's d and an approximate two-sided 95% interval. Intervals use a two-term approximation to the Student t critical value, assume independent within-trial observations and are unadjusted. The fixed screening threshold for this evaluator version is absolute t of 4.5. A potential issue requires crossings in the same direction in every repetition and passing controls. Inconsistent crossings, failed controls or degenerate variance yield an inconclusive result. No crossing with qualifying controls yields **No significant evidence detected**. This is a fixed-budget screen inspired by the [dudect paper](https://eprint.iacr.org/2016/1123). It uses neither sequential stopping nor percentile cropping.

Host noise, timing dependence between samples, fixed-artifact cache reuse and the short synthetic corpus can affect the result. The test evaluates public-input classes. In particular, a crossing may reflect ordinary public-input behavior. A null finding does not establish constant-time execution or resistance to secret-dependent side channels.

## Robustness and cleanup

The bounded evaluator records up to 128 cases per fresh repetition. It exercises empty, truncated, extended, randomized and altered artifacts plus invalid input types as applicable. For same-length modified ML-KEM ciphertexts, the expected implicit-rejection behavior is a different fallback shared secret. The report records only mutation names, outcomes, lengths, trial seeds and, for unexpected results, a public input digest or bounded bytes from independently generated synthetic input. The cryptographic library retains control of key generation and encapsulation randomness.

A fresh trial records process exit, unexpected exception or timeout without raw exception content. The trial has a 15-second subdeadline within the job's global deadline. Replaying the seed reproduces mutation and selection choices, with different library-generated keys and artifacts possible. Hypothesis is used in development tests against real Ed25519; the live evaluator uses its fixed-budget seeded generator.

**Secret Handling** runs the adapter's documented cleanup callback after generating a synthetic key. A passing callback is lifecycle evidence. Verified native buffer clearing requires a dedicated reviewed probe and is currently unsupported.

## Instrumentation and deployment

**Memory Safety** reports unsupported for the installed optimized wheels. A compatible future configuration needs a pinned reviewed native build, control harness, tool/compiler versions, flags and sanitized diagnostic parser. Evaluate ASan, UBSan, LSan and Valgrind on an intended deployment host before enabling an instrumented backend. Sanitizer runtimes can impose special virtual address requirements. Keep instrumented builds and their evidence separate from optimized performance measurements, and confirm resource ceilings without privileged containers.

**Hardware-Assisted Analysis** currently records the absence of reviewed security traces. Phase 3 aggregate counters and energy metrics are performance measurements. Physical power and electromagnetic traces require appropriate hardware, calibration and a reviewed procedure.

The private worker uses the normal process-group, resource and output limits. No artifact upload can select a launcher, tool, target, or command. Verify process cleanup, network and filesystem restrictions, and tooling on a suitable Linux Docker host before treating deployment isolation as verified. If process-group cleanup is denied, worker health reports unavailable and new work is refused until restart. Older stored results stay accessible through the gateway.

Exports include full JSON, findings CSV, ordered raw timing CSV with controls when timing data exists, and a research HTML report. Comparability requires matching evaluator versions, input classes, workload settings and measured environment. Provenance differences remain visible so researchers can inspect evidence across implementation versions without ranking their overall security.
