"""Offline ACVP sample testing against the same pinned native wheel as the benchmark."""
import ctypes
import hashlib
import importlib
import json
from functools import lru_cache
from pathlib import Path
from secrets import compare_digest

from .algorithms.registry import PQKEM, PQSignature
from .security import finding

SOURCE_ROOT = "https://github.com/usnistgov/ACVP-Server/blob"
NATIVE_VERSION = "0.3.4"


@lru_cache(maxsize=1)
def fixture():
    raw = Path(__file__).with_name("acvp_samples.json").read_bytes()
    return json.loads(raw), hashlib.sha256(raw).hexdigest()


def native_function(adapter, operation, argtypes):
    if adapter.metadata()["libraryVersion"] != NATIVE_VERSION:
        raise AttributeError("Pinned native harness requires review for this wheel version")
    is_kem = isinstance(adapter, PQKEM)
    family = "kem" if is_kem else "sign"
    module = f"ml_kem_{adapter.parameter}" if is_kem else f"ml_dsa_{adapter.parameter}"
    library = ctypes.CDLL(importlib.import_module(f"pqcrypto._{family}.{module}").__file__)
    prefix = f"PQCLEAN_{'MLKEM' if is_kem else 'MLDSA'}{adapter.parameter}_CLEAN_"
    function = getattr(library, prefix + operation)
    function.argtypes = argtypes
    function.restype = ctypes.c_int
    return function


def check_vector(adapter, vector):
    values = vector["values"]
    data = {key: bytes.fromhex(value) if isinstance(value, str) else value for key, value in values.items()}
    operation = vector["operation"]
    ptr, size = ctypes.c_char_p, ctypes.c_size_t
    if operation == "keygen":
        public = ctypes.create_string_buffer(adapter.module.PUBLIC_KEY_SIZE)
        private = ctypes.create_string_buffer(adapter.module.SECRET_KEY_SIZE)
        keygen = native_function(adapter, "crypto_kem_keypair_derand", [ptr, ptr, ptr])
        return keygen(public, private, data["d"] + data["z"]) == 0 and (
            compare_digest(public.raw, data["ek"]) and compare_digest(private.raw, data["dk"]))
    if operation == "encapsulate":
        ciphertext = ctypes.create_string_buffer(adapter.module.CIPHERTEXT_SIZE)
        secret = ctypes.create_string_buffer(adapter.module.PLAINTEXT_SIZE)
        encapsulate = native_function(adapter, "crypto_kem_enc_derand", [ptr, ptr, ptr, ptr])
        return encapsulate(ciphertext, secret, data["ek"], data["m"]) == 0 and (
            compare_digest(ciphertext.raw, data["c"]) and compare_digest(secret.raw, data["k"]))
    if operation in ("decapsulate", "implicit-rejection"):
        return compare_digest(adapter.decapsulate(data["dk"], data["c"]), data["k"])
    if operation in ("verify", "reject"):
        if not data["context"]:
            valid = adapter.verify(data["pk"], data["message"], data["signature"])
        else:
            verify = native_function(adapter, "crypto_sign_verify_ctx", [ptr, size, ptr, size, ptr, size, ptr])
            valid = verify(data["signature"], len(data["signature"]), data["message"], len(data["message"]),
                data["context"], len(data["context"]), data["pk"]) == 0
        return valid == data["testPassed"]
    raise ValueError("Unknown official sample operation")


def official_findings(adapter, *, extended=False) -> list[dict]:
    if not isinstance(adapter, (PQKEM, PQSignature)):
        return []
    data, fixture_hash = fixture()
    identifier = adapter.metadata()["algorithmId"]
    output = []
    for vector in (case for case in data["cases"] if case["parameterSet"] == identifier and (extended or not case.get("extended"))):
        source = data["sources"][vector["source"]]
        link = f"{SOURCE_ROOT}/{data['commit']}/gen-val/json-files/{source['path']}"
        try:
            passed = check_vector(adapter, vector)
            observed = "Matched official expected result" if passed else "Official expected result did not match"
        except (AttributeError, OSError):
            passed, observed = None, "Pinned native test entry point is unavailable on this wheel"
        except (TypeError, ValueError):
            passed, observed = False, "Adapter rejected the supported test invocation"
        info = finding(adapter, f"NIST ACVP {vector['operation']}", passed, "Match published sample",
            observed, f"{source['revision']} group {vector['tgId']} case {vector['tcId']}; published offline sample.", link)
        info["evidence"] += f"; release commit {data['commit']}; source SHA-256 {source['sha256']}; fixture SHA-256 {fixture_hash}"
        output.append(info)
    if isinstance(adapter, PQSignature):
        output.append(finding(adapter, "NIST ACVP deterministic key generation and signing", None,
            "Compare byte-for-byte with official seed/nonce-controlled expected outputs",
            "The pinned wheel exposes no deterministic ML-DSA key generation or controlled signing randomness.",
            "Use the official verification samples above and keep round trips separate.", "https://pages.nist.gov/ACVP/draft-celi-acvp-ml-dsa.html"))
    return output
