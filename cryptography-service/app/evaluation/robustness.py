"""Bounded, seeded negative-input properties against local reviewed adapters."""
import hashlib
import random
import time
from secrets import compare_digest

from ..algorithms.interfaces import KEMAdapter, KeyAgreementAdapter, SignatureAdapter


def rejected(call):
    try:
        return call() is False
    except (ValueError, TypeError):
        return True


def trial(adapter, config, repetition, deadline):
    seed = config.inputSeed + repetition * 65537
    rng = random.Random(seed)
    pair = adapter.keygen()
    message = bytes(32)
    if isinstance(adapter, KEMAdapter):
        encapsulated = adapter.encapsulate(pair.public)
        artifact = encapsulated.ciphertext
        implicit = adapter.metadata()["algorithmId"].upper().startswith("ML-KEM-")

        def check(data, same_length):
            try:
                value = adapter.decapsulate(pair.secret, data)
            except (ValueError, TypeError):
                return not same_length or not implicit
            return same_length and isinstance(value, bytes) and len(value) == len(encapsulated.shared_secret) and not compare_digest(value, encapsulated.shared_secret)
    elif isinstance(adapter, SignatureAdapter):
        artifact = adapter.sign(pair.secret, message)

        def check(data, _):
            return rejected(lambda: adapter.verify(pair.public, message, data))
    elif isinstance(adapter, KeyAgreementAdapter):
        artifact = b""

        def check(data, _):
            return rejected(lambda: adapter.derive(pair.secret, data))
    else:
        raise ValueError("Unsupported robustness adapter")
    if len(artifact) > 65520:
        raise ValueError("Artifact exceeds the robustness input budget")

    mutations = ("empty", "truncated", "extended", "random", "text", "null", "invalid-peer-type", "changed")
    rows = []
    for index in range(config.evaluation.robustnessCases):
        if time.monotonic() >= deadline:
            raise TimeoutError()
        mutation = mutations[index % len(mutations)]
        if not artifact and mutation in ("truncated", "extended", "changed"):
            mutation = "invalid-peer-type"
        if mutation == "empty":
            data = b""
        elif mutation == "truncated":
            data = artifact[:rng.randrange(len(artifact))]
        elif mutation == "extended":
            data = artifact + rng.randbytes(rng.randint(1, 16))
        elif mutation == "random":
            data = rng.randbytes(len(artifact) or rng.randint(1, 64))
            if data == artifact and artifact:
                data = bytes([data[0] ^ 1]) + data[1:]
        elif mutation == "text":
            data = "malformed"
        elif mutation == "null":
            data = None
        elif mutation == "invalid-peer-type":
            data = 0
        else:
            position = rng.randrange(len(artifact))
            data = artifact[:position] + bytes([artifact[position] ^ rng.randint(1, 255)]) + artifact[position + 1:]
        try:
            outcome = "expected-rejection" if check(data, type(data) is bytes and len(data) == len(artifact)) else "unexpected-return"
        except Exception:
            outcome = "unexpected-exception"
        rows.append({"case": index + 1, "mutation": mutation, "outcome": outcome,
                     "inputBytes": len(data) if isinstance(data, bytes) else None,
                     "syntheticInputHex": data.hex() if mutation == "random" and outcome != "expected-rejection" and len(data) <= 64 else None,
                     "publicInputSha256": hashlib.sha256(data).hexdigest() if isinstance(data, bytes) and outcome != "expected-rejection" else None})
    return {"seed": seed, "repetition": repetition, "cases": rows}
