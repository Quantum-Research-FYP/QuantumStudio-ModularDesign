"""Developer-reviewed adapters only. The HTTP API can never add a factory."""
import importlib
from importlib.metadata import version
from typing import Callable
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519, padding, rsa, x25519
from .interfaces import Adapter, Encapsulation, KEMAdapter, KeyAgreementAdapter, KeyPair, KnownAnswer, SignatureAdapter
from .sdk import DESCRIPTORS, managed_factory

FIPS = {
    "ML-KEM": "https://csrc.nist.gov/pubs/fips/203/final",
    "ML-DSA": "https://csrc.nist.gov/pubs/fips/204/final",
}


def metadata(identifier: str, name: str, category: str, operations: list[str], library: str,
             family: str, parameter: str, claim: str, reference: str) -> dict:
    return {
        "id": identifier, "algorithmId": name, "name": name, "category": category,
        "family": family, "parameterSet": parameter, "standardization": "FIPS 203" if name.startswith("ML-KEM") else "FIPS 204" if name.startswith("ML-DSA") else "Published classical specification",
        "securityClaim": claim, "library": library, "libraryVersion": version(library),
        "language": "C / Python CFFI" if library == "pqcrypto" else "OpenSSL / Rust / Python",
        "operations": operations, "available": True, "custom": False,
        "sourceReference": reference, "sourceRevision": f"{library}=={version(library)}",
        "optimization": "Packaged native wheel; compiler flags not exposed by the binding",
        "artifactSizes": {}, "contractVersion": 1,
    }


class PQKEM(KEMAdapter):
    def __init__(self, parameter: int):
        self.parameter = parameter
        # Module path is constructed only from static factory constants, never request data.
        self.module = importlib.import_module(f"pqcrypto.kem.ml_kem_{parameter}")

    def metadata(self) -> dict:
        result = metadata(f"pqcrypto-ml-kem-{self.parameter}", f"ML-KEM-{self.parameter}", "kem",
            ["keygen", "encapsulate", "decapsulate"], "pqcrypto", "Module lattice", str(self.parameter),
            f"NIST category { {512: 1, 768: 3, 1024: 5}[self.parameter] } (published algorithm claim)", FIPS["ML-KEM"])
        result["artifactSizes"] = {"publicKey": self.module.PUBLIC_KEY_SIZE, "privateKey": self.module.SECRET_KEY_SIZE,
            "ciphertext": self.module.CIPHERTEXT_SIZE, "sharedSecret": self.module.PLAINTEXT_SIZE}
        return result

    def keygen(self) -> KeyPair[bytes, bytes]:
        public, secret = self.module.generate_keypair()
        return KeyPair(public, secret)

    def encapsulate(self, public_key: bytes) -> Encapsulation:
        ciphertext, secret = self.module.encrypt(public_key)
        return Encapsulation(ciphertext, secret)

    def decapsulate(self, secret_key: bytes, ciphertext: bytes) -> bytes:
        return self.module.decrypt(secret_key, ciphertext)


class PQSignature(SignatureAdapter[bytes, bytes]):
    def __init__(self, parameter: int):
        self.parameter = parameter
        self.module = importlib.import_module(f"pqcrypto.sign.ml_dsa_{parameter}")

    def metadata(self) -> dict:
        result = metadata(f"pqcrypto-ml-dsa-{self.parameter}", f"ML-DSA-{self.parameter}", "signature",
            ["keygen", "sign", "verify"], "pqcrypto", "Module lattice", str(self.parameter),
            f"NIST category { {44: 2, 65: 3, 87: 5}[self.parameter] } (published algorithm claim)", FIPS["ML-DSA"])
        result["artifactSizes"] = {"publicKey": self.module.PUBLIC_KEY_SIZE,
            "privateKey": self.module.SECRET_KEY_SIZE, "signature": self.module.SIGNATURE_SIZE}
        return result

    def keygen(self) -> KeyPair[bytes, bytes]:
        public, secret = self.module.generate_keypair()
        return KeyPair(public, secret)

    def sign(self, secret_key: bytes, message: bytes) -> bytes:
        return self.module.sign(secret_key, message)

    def verify(self, public_key: bytes, message: bytes, signature: bytes) -> bool:
        return self.module.verify(public_key, message, signature)

    def key_sizes(self, pair: KeyPair[bytes, bytes]) -> dict[str, int]:
        return {"publicKey": len(pair.public), "privateKey": len(pair.secret)}


# NIST ACVP FIPS 205 key generation, source SHA-256:
# 05d9585dee6b1dba1095f6527ee708aa003b64c56d7e5f23077dfcca19b9da73
SLH_VECTORS = {
    "128s": (1, 1, "AC379F047FAAB2004F3AE32350AC9A3D", "829FFF0AA59E956A87F3971C4D58E710",
             "0566D240CC519834322EAFBCC73C79F5", "A4B84F02E8BF0CBD54017B2D3C494B57"),
    "128f": (3, 21, "AED6F6F5C5408BBFFA1136BC9049A701", "4D4CE0711E176A0C8A023508A692C207",
             "74D98D5000AF53B98F36389A1292BED3", "F4A650C56C426FCFDB88E3355459440C"),
}
SLH_VECTOR_SOURCE = (
    "https://github.com/usnistgov/ACVP-Server/blob/85f8742965b2691862079172982683757d8d91db/"
    "gen-val/json-files/SLH-DSA-keyGen-FIPS205/internalProjection.json"
)


class SLHSignature(SignatureAdapter):
    def __init__(self, parameter: str):
        # Lazy import keeps discovery functional when this optional provider is absent.
        from Crypto.PublicKey import SLHDSA
        from Crypto.Signature import slhdsa
        self.keys = SLHDSA
        self.signatures = slhdsa
        self.parameter = parameter
        self.name = f"SLH-DSA-SHA2-{parameter}"
        self.param_set = SLHDSA.ParamSet(self.name)

    def metadata(self) -> dict:
        info = metadata(f"pycryptodome-{self.name.lower()}", self.name, "signature",
            ["keygen", "sign", "verify"], "pycryptodome", "Stateless hash-based", f"SHA2-{self.parameter}",
            "NIST category 1 (published algorithm claim)", "https://csrc.nist.gov/pubs/fips/205/final")
        info.update(standardization="FIPS 205", language="Python / C",
                    optimization="Packaged wheel with native hash acceleration; single-threaded",
                    artifactSizes={"publicKey": 32, "privateKey": 64,
                                   "signature": 7856 if self.parameter == "128s" else 17088})
        return info

    def keygen(self):
        secret = self.keys.generate(param_set=self.param_set)
        return KeyPair(secret.public_key(), secret)

    def sign(self, secret_key, message: bytes) -> bytes:
        return self.signatures.new(secret_key).sign(message)

    def verify(self, public_key, message: bytes, signature: bytes) -> bool:
        try:
            self.signatures.new(public_key).verify(message, signature)
        except ValueError:
            return False
        return True

    def key_sizes(self, pair) -> dict[str, int]:
        return {"publicKey": len(pair.public.pk), "privateKey": len(pair.secret.sk)}

    def known_answers(self) -> list[KnownAnswer]:
        group, case, sk_seed, sk_prf, pk_seed, root = SLH_VECTORS[self.parameter]
        seeds = iter(bytes.fromhex(value) for value in (sk_seed, sk_prf, pk_seed))

        def sample_random(length: int) -> bytes:
            seed = next(seeds)
            if len(seed) != length:
                raise ValueError("Provider requested a different ACVP seed length")
            return seed

        secret = self.keys.generate(param_set=self.param_set, randfunc=sample_random)
        matched = (secret.sk == bytes.fromhex(sk_seed + sk_prf + pk_seed + root)
                   and secret.pk == bytes.fromhex(pk_seed + root))
        return [KnownAnswer("NIST ACVP SLH-DSA key generation", SLH_VECTOR_SOURCE, matched,
                            f"FIPS 205 group {group}, case {case}; compare raw public and private keys outside timed measurements.")]


SignaturePublic = ed25519.Ed25519PublicKey | ec.EllipticCurvePublicKey | rsa.RSAPublicKey
SignatureSecret = ed25519.Ed25519PrivateKey | ec.EllipticCurvePrivateKey | rsa.RSAPrivateKey


class ClassicalSignature(SignatureAdapter[SignaturePublic, SignatureSecret]):
    def __init__(self, kind: str):
        self.kind = kind

    def metadata(self) -> dict:
        return metadata(f"cryptography-{self.kind.lower()}", self.kind, "signature", ["keygen", "sign", "verify"],
            "cryptography", "RSA" if self.kind == "RSA-PSS-2048" else "Elliptic curve", self.kind,
            "Classical security only; not a post-quantum security claim", "https://cryptography.io/en/latest/hazmat/primitives/asymmetric/")

    def keygen(self) -> KeyPair[SignaturePublic, SignatureSecret]:
        key = ed25519.Ed25519PrivateKey.generate() if self.kind == "Ed25519" else ec.generate_private_key(ec.SECP256R1()) if self.kind == "ECDSA-P256" else rsa.generate_private_key(public_exponent=65537, key_size=2048)
        return KeyPair(key.public_key(), key)

    def sign(self, secret_key: SignatureSecret, message: bytes) -> bytes:
        if isinstance(secret_key, ed25519.Ed25519PrivateKey):
            return secret_key.sign(message)
        if isinstance(secret_key, ec.EllipticCurvePrivateKey):
            return secret_key.sign(message, ec.ECDSA(hashes.SHA256()))
        return secret_key.sign(message, padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=32), hashes.SHA256())

    def verify(self, public_key: SignaturePublic, message: bytes, signature: bytes) -> bool:
        try:
            if isinstance(public_key, ed25519.Ed25519PublicKey):
                public_key.verify(signature, message)
            elif isinstance(public_key, ec.EllipticCurvePublicKey):
                public_key.verify(signature, message, ec.ECDSA(hashes.SHA256()))
            else:
                public_key.verify(signature, message, padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=32), hashes.SHA256())
            return True
        except (InvalidSignature, ValueError):
            return False

    def key_sizes(self, pair: KeyPair[SignaturePublic, SignatureSecret]) -> dict[str, int]:
        return {"publicKey": len(pair.public.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)),
            "privateKey": len(pair.secret.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))}


class X25519Adapter(KeyAgreementAdapter[x25519.X25519PublicKey, x25519.X25519PrivateKey]):
    def metadata(self) -> dict:
        result = metadata("cryptography-x25519", "X25519", "key-agreement", ["keygen", "derive"], "cryptography",
            "Montgomery elliptic curve", "Curve25519", "Classical security; not post-quantum", "https://www.rfc-editor.org/rfc/rfc7748")
        result["artifactSizes"] = {"publicKey": 32, "privateKey": 32, "sharedSecret": 32}
        result["protocolWireVersion"] = 1
        return result

    def keygen(self) -> KeyPair[x25519.X25519PublicKey, x25519.X25519PrivateKey]:
        key = x25519.X25519PrivateKey.generate()
        return KeyPair(key.public_key(), key)

    def derive(self, secret_key: x25519.X25519PrivateKey, public_key: x25519.X25519PublicKey) -> bytes:
        return secret_key.exchange(public_key)

    def key_sizes(self, pair: KeyPair[x25519.X25519PublicKey, x25519.X25519PrivateKey]) -> dict[str, int]:
        return {"publicKey": len(pair.public.public_bytes_raw()), "privateKey": len(pair.secret.private_bytes_raw())}

    def encode_public(self, public_key):
        return public_key.public_bytes_raw()

    def decode_public(self, data):
        return x25519.X25519PublicKey.from_public_bytes(data)


class P256Adapter(KeyAgreementAdapter):
    def metadata(self):
        result = metadata("cryptography-ecdh-p256", "ECDH P-256", "key-agreement", ["keygen", "derive"], "cryptography",
            "Weierstrass elliptic curve", "P-256", "Classical security", "https://csrc.nist.gov/pubs/sp/800/56/a/r3/final")
        result.update(protocolWireVersion=1, artifactSizes={"publicKey": 65, "privateKey": 32, "sharedSecret": 32})
        return result

    def keygen(self):
        key = ec.generate_private_key(ec.SECP256R1())
        return KeyPair(key.public_key(), key)

    def derive(self, secret_key, public_key):
        return secret_key.exchange(ec.ECDH(), public_key)

    def key_sizes(self, pair):
        return {"publicKey": len(self.encode_public(pair.public)), "privateKey": 32}

    def encode_public(self, public_key):
        return public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)

    def decode_public(self, data):
        return ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), data)


class ReviewedEd25519Example(ClassicalSignature):
    """SDK example: composition around an existing primitive, not a new algorithm."""
    def __init__(self):
        super().__init__("Ed25519")

    def metadata(self) -> dict:
        result = super().metadata()
        result.update(id="example-reviewed-ed25519", name="Ed25519 reviewed adapter example", custom=True,
            sourceRevision="quantum-studio-adapter-contract-v1", optimization="Reviewed SDK example; same native Ed25519 primitive")
        return result


FACTORIES: dict[str, Callable[[], Adapter]] = {
    **{f"pqcrypto-ml-kem-{p}": (lambda p=p: PQKEM(p)) for p in (512, 768, 1024)},
    **{f"pqcrypto-ml-dsa-{p}": (lambda p=p: PQSignature(p)) for p in (44, 65, 87)},
    **{f"pycryptodome-slh-dsa-sha2-{p}": (lambda p=p: SLHSignature(p)) for p in SLH_VECTORS},
    **{f"cryptography-{k.lower()}": (lambda k=k: ClassicalSignature(k)) for k in ("Ed25519", "ECDSA-P256", "RSA-PSS-2048")},
    "cryptography-x25519": X25519Adapter,
    "cryptography-ecdh-p256": P256Adapter,
    "example-reviewed-ed25519": ReviewedEd25519Example,
}


def get_adapter(identifier: str) -> Adapter:
    if identifier in DESCRIPTORS:
        return managed_factory(identifier)
    if identifier not in FACTORIES:
        raise ValueError("IMPLEMENTATION_NOT_AVAILABLE")
    return FACTORIES[identifier]()


def describe(identifier: str) -> dict:
    if identifier in DESCRIPTORS:
        return DESCRIPTORS[identifier]()
    adapter = get_adapter(identifier)
    try:
        return adapter.metadata()
    finally:
        adapter.cleanup()


def catalog() -> list[dict]:
    result = []
    for identifier in (*FACTORIES, *DESCRIPTORS):
        try:
            result.append(describe(identifier))
        except (ImportError, OSError):
            # Missing native modules are not advertised as executable.
            continue
    return result
