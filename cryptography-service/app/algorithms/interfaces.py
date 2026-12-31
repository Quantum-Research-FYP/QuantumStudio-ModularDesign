from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Generic, TypeVar

Public = TypeVar("Public")
Secret = TypeVar("Secret")


@dataclass(frozen=True)
class KeyPair(Generic[Public, Secret]):
    public: Public
    secret: Secret


@dataclass(frozen=True)
class Encapsulation:
    ciphertext: bytes
    shared_secret: bytes


@dataclass(frozen=True)
class KnownAnswer:
    name: str
    reference: str
    matched: bool
    method: str


class Adapter(ABC):
    contract_version = 1

    @abstractmethod
    def metadata(self) -> dict: ...

    def cleanup(self) -> None:
        """Release adapter-owned resources; does not promise managed-memory erasure."""

    def known_answers(self) -> list[KnownAnswer]:
        """Optional reviewed, offline public vectors; never executed in the HTTP process."""
        return []


class KEMAdapter(Adapter):
    @abstractmethod
    def keygen(self) -> KeyPair[bytes, bytes]: ...
    @abstractmethod
    def encapsulate(self, public_key: bytes) -> Encapsulation: ...
    @abstractmethod
    def decapsulate(self, secret_key: bytes, ciphertext: bytes) -> bytes: ...


class SignatureAdapter(Adapter, Generic[Public, Secret]):
    @abstractmethod
    def keygen(self) -> KeyPair[Public, Secret]: ...
    @abstractmethod
    def sign(self, secret_key: Secret, message: bytes) -> bytes: ...
    @abstractmethod
    def verify(self, public_key: Public, message: bytes, signature: bytes) -> bool: ...
    @abstractmethod
    def key_sizes(self, pair: KeyPair[Public, Secret]) -> dict[str, int]: ...


class KeyAgreementAdapter(Adapter, Generic[Public, Secret]):
    @abstractmethod
    def keygen(self) -> KeyPair[Public, Secret]: ...
    @abstractmethod
    def derive(self, secret_key: Secret, public_key: Public) -> bytes: ...
    @abstractmethod
    def key_sizes(self, pair: KeyPair[Public, Secret]) -> dict[str, int]: ...

    def encode_public(self, public_key: Public) -> bytes:
        raise NotImplementedError("No reviewed public-key wire encoding")

    def decode_public(self, data: bytes) -> Public:
        raise NotImplementedError("No reviewed public-key wire encoding")


class AEADAdapter(Adapter):
    @abstractmethod
    def encrypt(self, key: bytes, nonce: bytes, message: bytes, aad: bytes) -> bytes: ...
    @abstractmethod
    def decrypt(self, key: bytes, nonce: bytes, ciphertext: bytes, aad: bytes) -> bytes: ...


class HashAdapter(Adapter):
    @abstractmethod
    def digest(self, message: bytes) -> bytes: ...


class PasswordHashAdapter(Adapter):
    @abstractmethod
    def hash(self, password: bytes, salt: bytes) -> bytes: ...
    @abstractmethod
    def verify(self, password: bytes, encoded: bytes) -> bool: ...


class KeyDerivationAdapter(Adapter):
    """Reserved contract for a future executable KDF lifecycle."""
    @abstractmethod
    def derive(self, secret: bytes, salt: bytes, info: bytes, output_bytes: int) -> bytes: ...
