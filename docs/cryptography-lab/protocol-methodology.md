# Loopback protocol benchmarking

Open **Network & Protocol Lab** to select the workload, local implementation or TLS groups, matched baseline, bounded connection count and independent repetitions. The worker decides availability from its reviewed adapter and provider configuration. Protocol jobs share the existing queue, approvals, process-group deadlines, cancellation and owner-scoped persistence. The client cannot provide host names, addresses, ports, credential material, commands or a provider path.

## Protocols and authentication

The TLS adapter uses the OpenSSL 3.5/3.6 shared-library API. The verified macOS provider is OpenSSL **3.6.3** and certificate generation uses the pinned PyCA package. The worker reports the loaded library's full version string and discovers support by asking the provider to configure each reviewed classical or standardized hybrid group. The live handshake must then match TLS 1.3, the selected group, `TLS_AES_128_GCM_SHA256`, the expected full/resumed state and the requested certificate signature scheme. Both participants observe the actual group via OpenSSL's session API. The registry excludes superseded draft groups and other unreviewed providers. The hybrid names are defined in [RFC 10024](https://datatracker.ietf.org/doc/html/rfc10024).

Each TLS job generates one disposable self-signed certificate with the localhost DNS identity and server-authentication usage. The client trusts only that certificate for the synthetic job and checks the peer identity and verification result. RSA-2048 with RSA-PSS, ECDSA P-256 and Ed25519 are supported where the provider permits them. The test key and certificate stay in memory. TLS 1.3 `Certificate` message length and `CertificateVerify` signature length are observed from OpenSSL's handshake callback, which retains only counts and the signature scheme. The DER certificate length describes the single test certificate. TLS library events do not isolate native signing or verification duration, so comparisons measure the full handshake under the selected authentication. Hybrid key establishment uses classical certificate authentication.

The standalone adapter uses real TCP connections and reviewed KEM or key-agreement adapters. The server sends a framed public key. The client sends a framed ciphertext or its own public key. The server sends a one-byte framed completion marker. The trusted controller checks secret agreement locally and persists a success or failure status. The marker is public and gives no authentication or cryptographic key confirmation. This is a research harness for shared-secret establishment. There is no standalone hybrid construction in the lab.

## Sources of measurements

| Measurement | Boundary |
| --- | --- |
| TCP connect | Client wall time around opening the loopback connection. |
| TLS handshake | Wall time from the participant's first native handshake call through successful native completion, including socket waits. TLS context setup, negotiation inspection and certificate generation are outside this interval. |
| TLS establishment | Client TCP connect time plus the measured client TLS handshake. |
| First application response | Client connection setup through its first successfully decrypted application read. |
| Standalone establishment | Client TCP connect plus the exchange through receipt of the public completion marker. Local correctness comparison and process setup are excluded. |
| Primitive stages | Participant-side key generation, encapsulation, derivation or decapsulation. Public exchange wall time can include waits for the other participant and should not be summed across peers. |
| TLS traffic | OpenSSL socket BIO byte counters for bytes written and read over the actual TCP socket. Handshake send totals are each sender's counter at native handshake completion. TLS records can carry protocol overhead and, in resumed mode, post-handshake tickets. Total traffic is sampled after the echo, before close alerts. |
| Standalone traffic | Bytes successfully written and read by the two TCP endpoints, including length prefixes and the completion marker. |
| Application payload | Bytes actually transferred in the checked synthetic request and reply before TLS record overhead. |
| Connection throughput | Completed connections over client batch wall time, including driving the payload exchange and close. Resumed workloads also include unmeasured ticket priming in this batch rate. |
| Application throughput | Combined successful request and echo bytes over client transfer spans only. Available for the data transfer scenario. |
| Participant CPU and memory | Per-connection thread CPU time across the worker-side exchange. Process RSS baseline and high-water RSS are measured independently for client and server. The high-water mark includes initialization and warmup, and can hide short-lived changes. |

Successful traffic rows require sender and peer receiver totals to agree in both directions. These are TCP payload counters. They exclude TCP/IP headers, TCP SYN/ACK traffic and retransmitted bytes. No packet capture runs. No stored result contains a private key, shared secret, TLS session secret or captured payload.

## Workload and statistics

Scenarios cover single full establishment, sequential repeated connections, bounded concurrent connections, TLS session resumption and application transfer. Each target and repetition launches a fresh client process and a fresh server process. A fixed seed shuffles target/repetition order. Warmup connections use the same workload and their measurements are excluded. Full sessions use zero tickets. Resumed sessions use one priming connection per measured connection and require OpenSSL to confirm session reuse. Early data is disabled.

The summary gives equal weight to each independent repetition. Latency, CPU and traffic summaries use each repetition's median. Rates use each repetition's batch measurement. The Phase 2 bootstrap estimates confidence intervals once there are at least ten usable independent repetitions and observed variation. Comparisons require matched scenarios, authentication, workload and environment. Differences between TLS groups or standalone mechanisms do not establish equivalent cryptographic security. Loopback latency and throughput describe only the recorded host and conditions.

## Installation and deployment limits

The worker loads a system shared library from the reviewed OpenSSL 3.5/3.6 ABI family. For the verified macOS profile, set `CRYPTO_TLS_OPENSSL_VERSION=3.6.3` in the private worker environment to enforce that exact release. The default records the actual supported release. On Linux, provide a separately verified unprivileged image with a compatible `libssl.so.3` if TLS is required. An incompatible or missing provider disables TLS while the standalone adapters remain available. The sandbox does not accept browser-supplied library paths. Host provisioning and Linux Docker verification remain separate deployment tasks.

The only implemented network profile is IPv4 loopback. Controlled LAN, artificial latency, bandwidth limits, packet loss and jitter require a provisioned dedicated environment and are unavailable in this release. No general host network settings are changed. Protocol-specific PMU and energy attribution, ML-DSA/X.509 authentication, and native authentication-only timings are unavailable.

The schema v5 results export as full JSON, protocol configuration JSON, environment JSON, summary, raw, traffic and resources CSV, and an HTML research report. Approval and immutable provenance still apply to managed standalone adapters. The existing benchmark and security schema versions remain readable.
