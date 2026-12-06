"""Developer-reviewed adapters only. The HTTP API can never add a factory."""
import importlib
from importlib.metadata import version
from typing import Callable
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519, padding, rsa, x25519
from .interfaces import Adapter, Encapsulation, KEMAdapter, KeyAgreementAdapter, KeyPair, SignatureAdapter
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
