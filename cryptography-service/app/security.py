from secrets import compare_digest
from cryptography.hazmat.primitives.asymmetric import ed25519
from .algorithms.interfaces import Adapter, KEMAdapter, KeyAgreementAdapter, SignatureAdapter

DISCLAIMER = "Experimental results provide evidence about the tested implementation under specific conditions. They do not constitute a mathematical security proof, formal verification, certification, or a guarantee of resistance to classical or quantum attacks."


def finding(adapter: Adapter, test: str, passed: bool | None, expected: str, observed: str, method: str,
            reference: str | None = None) -> dict:
    meta = adapter.metadata()
    return {"test": test, "implementationId": meta["id"], "status": "NOT SUPPORTED" if passed is None else "PASS" if passed else "FAIL",
        "methodology": method, "expected": expected, "observed": observed,
        "evidence": f"{meta['library']} {meta['libraryVersion']}; {observed}; secret values are not retained",
        "limitations": DISCLAIMER, "reference": reference or meta["sourceReference"]}


def rejected(call) -> bool:
    try:
        return call() is False
    except (ValueError, TypeError):
        return True


def rejected_encapsulation(call, original: bytes, implicit: bool) -> tuple[bool, str]:
    try:
        fallback = call()
    except (ValueError, TypeError):
        return not implicit, "Input rejected explicitly"
    differs = isinstance(fallback, bytes) and len(fallback) == len(original) and not compare_digest(fallback, original)
    return differs, "Different shared secret returned" if differs else "Original secret or invalid fallback returned"


def evaluate(adapter: Adapter, negative: bool, *, include_capability_placeholders: bool = True) -> tuple[list[dict], list[dict]]:
    correctness, security = [], []
    message = b"Quantum Studio synthetic correctness input"
    if isinstance(adapter, KEMAdapter):
        pair = adapter.keygen()
        encapsulated = adapter.encapsulate(pair.public)
        recovered = adapter.decapsulate(pair.secret, encapsulated.ciphertext)
        agrees = compare_digest(encapsulated.shared_secret, recovered)
        correctness.append(finding(adapter, "Shared-secret agreement", agrees, "Equal encapsulated and decapsulated secrets", "Agreement confirmed" if agrees else "Secrets differ", "Generate a fresh keypair and encapsulation; constant-time byte comparison outside benchmark timing."))
        if negative:
            implicit = adapter.metadata()["algorithmId"].upper().startswith("ML-KEM-")
            expected = "Return a different fallback secret" if implicit else "Reject explicitly or return a different fallback secret"
            tampered = bytes([encapsulated.ciphertext[0] ^ 1]) + encapsulated.ciphertext[1:]
            passed, observed = rejected_encapsulation(lambda: adapter.decapsulate(pair.secret, tampered), encapsulated.shared_secret, implicit)
            test = "Modified ciphertext implicit rejection" if implicit else "Modified ciphertext rejection"
            security.append(finding(adapter, test, passed, expected, observed, "Flip one ciphertext bit and check the documented rejection behavior."))
            security.append(finding(adapter, "Invalid ciphertext length", rejected(lambda: adapter.decapsulate(pair.secret, b"")), "Reject invalid length", "Empty ciphertext tested", "Call the adapter with an empty ciphertext; record rejection only."))
            wrong = adapter.keygen()
            passed, observed = rejected_encapsulation(lambda: adapter.decapsulate(wrong.secret, encapsulated.ciphertext), encapsulated.shared_secret, implicit)
            security.append(finding(adapter, "Incorrect decapsulation key", passed, expected, observed, "Decapsulate under a separately generated key."))
    elif isinstance(adapter, SignatureAdapter):
        pair = adapter.keygen()
        signature = adapter.sign(pair.secret, message)
        valid = adapter.verify(pair.public, message, signature)
        correctness.append(finding(adapter, "Signature round trip", valid, "Valid signature accepted", "Valid signature verified" if valid else "Valid signature rejected", "Generate keys, sign synthetic message, verify under matching public key."))
        if negative:
            altered = bytes([signature[0] ^ 1]) + signature[1:]
            for name, test in [
                ("Modified signature", lambda: adapter.verify(pair.public, message, altered)),
                ("Incorrect message", lambda: adapter.verify(pair.public, message + b"!", signature)),
                ("Invalid signature length", lambda: adapter.verify(pair.public, message, b"")),
                ("Incorrect public key", lambda: adapter.verify(adapter.keygen().public, message, signature)),
            ]:
                security.append(finding(adapter, name, rejected(test), "Verification rejects input", "Synthetic negative input evaluated", "One controlled invalid input, not exhaustive fuzzing."))
            empty_signature = adapter.sign(pair.secret, b"")
            security.append(finding(adapter, "Empty message boundary", adapter.verify(pair.public, b"", empty_signature), "Empty-message signature accepted", "Zero-byte message tested", "Generate and verify a valid signature for an empty message."))
        # RFC 8032 section 7.1, TEST 1: independently published Ed25519 known-answer vector.
        if isinstance(pair.public, ed25519.Ed25519PublicKey):
            secret = ed25519.Ed25519PrivateKey.from_private_bytes(bytes.fromhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"))
            expected = bytes.fromhex("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b")
            correctness.append(finding(adapter, "RFC 8032 known-answer test", adapter.sign(secret, b"") == expected, "Exact published signature", "RFC 8032 section 7.1 test 1 compared", "Independent published test vector; not a benchmark RNG seed.", "https://www.rfc-editor.org/rfc/rfc8032#section-7.1"))
    elif isinstance(adapter, KeyAgreementAdapter):
        alice, bob = adapter.keygen(), adapter.keygen()
        matches = compare_digest(adapter.derive(alice.secret, bob.public), adapter.derive(bob.secret, alice.public))
        correctness.append(finding(adapter, "Peer shared-secret agreement", matches, "Equal derived secrets", "Two independently generated peers evaluated", "Fresh keys for both peers; compare only, never persist secrets."))
    for vector in adapter.known_answers()[:16]:
        correctness.append(finding(adapter, f"Reviewed known-answer vector: {vector.name}", vector.matched,
            "Match independent expected output", "Matched" if vector.matched else "Did not match",
            vector.method, vector.reference))
    if not any("known-answer" in item["test"] for item in correctness):
        correctness.append(finding(adapter, "Independent known-answer vectors", None, "Official algorithm test-vector validation", "Not run: vector harness not integrated for this adapter", "Round-trip tests are not substitutes for independent known-answer tests."))
    if negative and include_capability_placeholders:
        for test, reason in [
            ("Timing leakage screening", "No dudect-style classified-input harness is installed; benchmark latency is not a leakage test."),
            ("Memory safety screening", "No sanitizer-instrumented native build is installed."),
            ("Secret zeroization", "Managed memory and opaque native internals prevent verified erasure."),
            ("Power / electromagnetic side channels", "No physical measurement hardware is connected."),
        ]:
            security.append(finding(adapter, test, None, "Dedicated supported test environment", reason, reason))
    return correctness, security
