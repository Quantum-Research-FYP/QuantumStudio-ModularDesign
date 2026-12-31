import slhCore from './template-sources/slh-dsa/slh_fips205.py?raw';
import slhKeys from './template-sources/slh-dsa/slh_keys.py?raw';
import slhSignature from './template-sources/slh-dsa/slh_signature.py?raw';
import slhLicense from './template-sources/slh-dsa/LICENSE-SLH-DSA.txt?raw';
import mlKem from './template-sources/lattice/fips203.py?raw';
import mlDsa from './template-sources/lattice/fips204.py?raw';
import latticeLicense from './template-sources/lattice/LICENSE-UNLICENSE.txt?raw';
import x25519 from './template-sources/classical/x25519.py?raw';
import p256 from './template-sources/classical/p256.py?raw';
import ed25519 from './template-sources/classical/ed25519.py?raw';
import mcelieceC from './template-sources/mceliece/mceliece-source.c?raw';
import mcelieceH from './template-sources/mceliece/mceliece-source.h?raw';
import fips202C from './template-sources/mceliece/fips202.c?raw';
import fips202H from './template-sources/mceliece/fips202.h?raw';
import mcelieceBuild from './template-sources/mceliece/build_mceliece.py?raw';
import mcelieceLicense from './template-sources/mceliece/LICENSE-MCELIECE.txt?raw';
import type { SourceFile } from './studio-api';

const ed25519Adapter = `from secrets import token_bytes
from . import ed25519
from .interfaces import KeyPair, SignatureAdapter


class ResearchAdapter(SignatureAdapter):
    def metadata(self):
        return {"name": "Ed25519", "category": "signature"}

    def keygen(self):
        seed = token_bytes(32)
        return KeyPair(ed25519.public_key(seed), seed)

    def sign(self, secret_key, message):
        return ed25519.sign(secret_key, message)

    def verify(self, public_key, message, signature):
        return ed25519.verify(public_key, message, signature)

    def key_sizes(self, pair):
        return {"publicKey": len(pair.public), "privateKey": len(pair.secret)}
`;

const pyca = { name: 'cryptography', version: '50.0.2' };
const pycryptodome = { name: 'pycryptodome', version: '4.6.0' };
const latticeRevision = '1c859956c0217b04fa5ae76e338e5570aba622c5';
const latticeSource = `https://github.com/mjosaarinen/py-acvp-pqc/tree/${latticeRevision}`;
const mcelieceRevision = '0586a824fc0d49df0b6b6e9179d8d15d06d0974f';

type TemplateSource = {
  name: string; parameter: string; dependencies: { name: string; version: string }[];
  sourceReference: string; sourceRevision?: string; standard: string; language?: 'C';
  sourceFiles: SourceFile[]; guide: string; code: string;
};

export const templateCode: Record<'lattice-kem' | 'code-kem' | 'lattice-signature' | 'hash-signature' | 'classical-agreement' | 'classical-signature' | 'library-wrapper', TemplateSource> = {
  'lattice-kem': { name: 'ML-KEM-768', parameter: '768', dependencies: [pycryptodome], sourceReference: latticeSource,
    sourceRevision: latticeRevision, standard: 'https://csrc.nist.gov/pubs/fips/203/final',
    sourceFiles: [{ path: 'fips203.py', content: mlKem }, { path: 'LICENSE-UNLICENSE.txt', content: latticeLicense }],
    guide: 'Start in fips203.py at keygen_internal(), encaps_internal(), and decaps_internal(). Follow the K-PKE operations into sampling, compression, and the number-theoretic transform. Decapsulation decrypts, re-encrypts, and chooses a fallback secret if the ciphertext differs. The upstream research code uses PyCryptodome for SHA-3 and SHAKE.',
    code: `from secrets import token_bytes
from .fips203 import ML_KEM
from .interfaces import Encapsulation, KEMAdapter, KeyPair


class ResearchAdapter(KEMAdapter):
    def __init__(self):
        self.core = ML_KEM("ML-KEM-768")

    def metadata(self):
        return {"name": "ML-KEM-768", "category": "kem"}

    def keygen(self):
        public_key, secret_key = self.core.keygen_internal(token_bytes(32), token_bytes(32))
        return KeyPair(bytes(public_key), bytes(secret_key))

    def encapsulate(self, public_key):
        if len(public_key) != 1184:
            raise ValueError("Invalid ML-KEM-768 public key length")
        encoded = public_key[:-32]
        for offset in range(0, len(encoded), 384):
            block = encoded[offset:offset + 384]
            if self.core.byte_encode(12, self.core.byte_decode(12, block)) != block:
                raise ValueError("Non-canonical ML-KEM-768 public key")
        shared_secret, ciphertext = self.core.encaps_internal(public_key, token_bytes(32))
        return Encapsulation(bytes(ciphertext), bytes(shared_secret))

    def decapsulate(self, secret_key, ciphertext):
        if len(secret_key) != 2400 or len(ciphertext) != 1088:
            raise ValueError("Invalid ML-KEM-768 key or ciphertext length")
        if self.core.h(secret_key[1152:2336]) != secret_key[2336:2368]:
            raise ValueError("Invalid ML-KEM-768 decapsulation key hash")
        return bytes(self.core.decaps_internal(secret_key, ciphertext))
` },
  'code-kem': { name: 'Classic McEliece 348864', parameter: '348864', dependencies: [], language: 'C',
    sourceReference: `https://github.com/PQClean/PQClean/tree/${mcelieceRevision}/crypto_kem/mceliece348864/clean`,
    sourceRevision: mcelieceRevision, standard: 'https://classic.mceliece.org/spec.html',
    sourceFiles: [{ path: 'mceliece-source.c', content: mcelieceC }, { path: 'mceliece-source.h', content: mcelieceH },
      { path: 'fips202.c', content: fips202C }, { path: 'fips202.h', content: fips202H },
      { path: 'build_mceliece.py', content: mcelieceBuild }, { path: 'LICENSE-MCELIECE.txt', content: mcelieceLicense }],
    guide: 'In mceliece-source.c, search for the operations.c marker for the three KEM entry points. Follow key generation into pk_gen.c, encapsulation into encrypt.c, and decapsulation into decrypt.c and bm.c. Each marker preserves a PQClean translation unit. To build locally, download build_mceliece.py, mceliece-source.c, mceliece-source.h, fips202.c and fips202.h into the same directory. Run python build_mceliece.py with a local C compiler. For the adapter, also download adapter.py and interfaces.py (under SDK interfaces) into that package directory.',
    code: `from ctypes import CDLL, c_int, c_void_p, create_string_buffer
from pathlib import Path
from .interfaces import Encapsulation, KEMAdapter, KeyPair


class ResearchAdapter(KEMAdapter):
    def __init__(self):
        location = Path(__file__).with_name("libmceliece348864.so")
        if not location.is_file():
            raise RuntimeError("Build the editable source first with python build_mceliece.py")
        self.library = CDLL(str(location))
        prefix = "PQCLEAN_MCELIECE348864_CLEAN_crypto_kem_"
        self._keypair = getattr(self.library, prefix + "keypair")
        self._enc = getattr(self.library, prefix + "enc")
        self._dec = getattr(self.library, prefix + "dec")
        for operation, arity in ((self._keypair, 2), (self._enc, 3), (self._dec, 3)):
            operation.argtypes = [c_void_p] * arity
            operation.restype = c_int

    def metadata(self):
        return {"name": "Classic McEliece 348864", "category": "kem"}

    def keygen(self):
        public = create_string_buffer(261120)
        secret = create_string_buffer(6492)
        if self._keypair(public, secret):
            raise RuntimeError("McEliece key generation failed")
        return KeyPair(public.raw, secret.raw)

    def encapsulate(self, public_key):
        if not isinstance(public_key, bytes) or len(public_key) != 261120:
            raise ValueError("Invalid McEliece public key")
        ciphertext, shared = create_string_buffer(96), create_string_buffer(32)
        if self._enc(ciphertext, shared, public_key):
            raise RuntimeError("McEliece encapsulation failed")
        return Encapsulation(ciphertext.raw, shared.raw)

    def decapsulate(self, secret_key, ciphertext):
        if not isinstance(secret_key, bytes) or len(secret_key) != 6492:
            raise ValueError("Invalid McEliece secret key")
        if not isinstance(ciphertext, bytes) or len(ciphertext) != 96:
            raise ValueError("Invalid McEliece ciphertext")
        shared = create_string_buffer(32)
        if self._dec(shared, ciphertext, secret_key):
            raise RuntimeError("McEliece decapsulation failed")
        return shared.raw
` },
  'lattice-signature': { name: 'ML-DSA-65', parameter: '65', dependencies: [pycryptodome], sourceReference: latticeSource,
    sourceRevision: latticeRevision, standard: 'https://csrc.nist.gov/pubs/fips/204/final',
    sourceFiles: [{ path: 'fips204.py', content: mlDsa }, { path: 'LICENSE-UNLICENSE.txt', content: latticeLicense }],
    guide: 'In fips204.py, follow keygen_internal(), sign_internal(), and verify_internal(). Key generation expands a seed into the matrix and secret vectors. Signing samples a mask and uses rejection sampling until the response and hint meet the bounds. Verification reconstructs the challenge. PyCryptodome supplies the hash functions.',
    code: `from secrets import token_bytes
from .fips204 import ML_DSA
from .interfaces import KeyPair, SignatureAdapter


class ResearchAdapter(SignatureAdapter):
    def __init__(self):
        self.core = ML_DSA("ML-DSA-65")

    def metadata(self):
        return {"name": "ML-DSA-65", "category": "signature"}

    def keygen(self):
        public_key, secret_key = self.core.keygen_internal(token_bytes(32))
        return KeyPair(bytes(public_key), bytes(secret_key))

    def sign(self, secret_key, message):
        if len(secret_key) != 4032:
            raise ValueError("Invalid ML-DSA-65 secret key length")
        return bytes(self.core.sign(secret_key, message, rnd=token_bytes(32)))

    def verify(self, public_key, message, signature):
        if len(public_key) != 1952 or len(signature) != 3309:
            return False
        return self.core.verify(public_key, message, signature)

    def key_sizes(self, pair):
        return {"publicKey": len(pair.public), "privateKey": len(pair.secret)}
` },
  'hash-signature': { name: 'SLH-DSA-SHA2-128f', parameter: 'SHA2-128f', dependencies: [pycryptodome],
    sourceReference: 'https://github.com/Legrandin/pycryptodome',
    standard: 'https://csrc.nist.gov/pubs/fips/205/final',
    guide: 'Follow generate() in slh_keys.py and sign() or verify() in slh_signature.py into the internal entry points in slh_fips205.py. FORS signs the message digest, then the XMSS hypertree authenticates the FORS public key. Inside XMSS, WOTS+ produces one-time signatures. PyCryptodome supplies hashing, randomness, encoding, and native acceleration helpers.',
    sourceFiles: [
      { path: 'slh_fips205.py', content: slhCore },
      { path: 'slh_keys.py', content: slhKeys },
      { path: 'slh_signature.py', content: slhSignature },
      { path: 'LICENSE-SLH-DSA.txt', content: slhLicense },
    ],
    code: `from . import slh_keys, slh_signature
from .interfaces import KeyPair, SignatureAdapter


PARAMETER_SET = "SLH-DSA-SHA2-128f"


class ResearchAdapter(SignatureAdapter):
    def metadata(self):
        return {"name": PARAMETER_SET, "category": "signature"}

    def keygen(self):
        secret_key = slh_keys.generate(param_set=slh_keys.ParamSet(PARAMETER_SET))
        return KeyPair(secret_key.public_key(), secret_key)

    def sign(self, secret_key, message):
        return slh_signature.new(secret_key).sign(message)

    def verify(self, public_key, message, signature):
        try:
            slh_signature.new(public_key).verify(message, signature)
        except ValueError:
            return False
        return True

    def key_sizes(self, pair):
        return {"publicKey": len(pair.public.pk), "privateKey": len(pair.secret.sk)}
` },
  'classical-agreement': { name: 'X25519', parameter: 'X25519', dependencies: [],
    sourceReference: 'https://www.rfc-editor.org/rfc/rfc7748.html#section-5', standard: 'https://www.rfc-editor.org/rfc/rfc7748.html',
    sourceFiles: [{ path: 'x25519.py', content: x25519 }],
    guide: 'Read x25519() in x25519.py. It decodes and clamps the private scalar, uses a Montgomery ladder to multiply the peer u-coordinate, then converts the result back to 32 bytes. Key generation uses the same operation with the base point.',
    code: `from secrets import token_bytes
from .x25519 import BASE_POINT, x25519
from .interfaces import KeyAgreementAdapter, KeyPair


class ResearchAdapter(KeyAgreementAdapter):
    def metadata(self):
        return {"name": "X25519", "category": "key-agreement"}

    def keygen(self):
        private_key = token_bytes(32)
        return KeyPair(x25519(private_key, BASE_POINT), private_key)

    def derive(self, secret_key, public_key):
        shared = x25519(secret_key, public_key)
        if shared == bytes(32):
            raise ValueError("X25519 produced an all-zero shared secret")
        return shared

    def key_sizes(self, pair):
        return {"publicKey": len(pair.public), "privateKey": len(pair.secret)}

    def encode_public(self, public_key):
        return self.decode_public(public_key)

    def decode_public(self, data):
        if len(data) != 32:
            raise ValueError("X25519 public keys are 32 bytes")
        return bytes(data)
` },
  'classical-signature': { name: 'ECDSA P-256', parameter: 'P-256 with SHA-256', dependencies: [pyca],
    sourceReference: 'https://csrc.nist.gov/pubs/fips/186-5/final', standard: 'https://csrc.nist.gov/pubs/sp/800/186/final',
    sourceFiles: [{ path: 'p256.py', content: p256 }],
    guide: 'Read add() and multiply() in p256.py to see point arithmetic. sign() hashes the message, chooses an ephemeral scalar, and computes r and s. verify() combines the base point and public key, then checks the x-coordinate. PyCA only encodes and decodes the DER signature.',
    code: `from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature, encode_dss_signature
from . import p256
from .interfaces import KeyPair, SignatureAdapter


class ResearchAdapter(SignatureAdapter):
    def metadata(self):
        return {"name": "ECDSA P-256", "category": "signature"}

    def keygen(self):
        private_key = p256.scalar()
        return KeyPair(p256.multiply(private_key, p256.G), private_key)

    def sign(self, secret_key, message):
        return encode_dss_signature(*p256.sign(secret_key, message))

    def verify(self, public_key, message, signature):
        try:
            r, s = decode_dss_signature(signature)
        except ValueError:
            return False
        return p256.verify(public_key, message, r, s)

    def key_sizes(self, pair):
        return {"publicKey": 65, "privateKey": 32}
` },
  'library-wrapper': { name: 'Ed25519', parameter: 'Ed25519', dependencies: [],
    sourceReference: 'https://www.rfc-editor.org/rfc/rfc8032.html#section-5.1', standard: 'https://www.rfc-editor.org/rfc/rfc8032.html',
    sourceFiles: [{ path: 'ed25519.py', content: ed25519 }], code: ed25519Adapter,
    guide: 'Start at expand() and public_key() in ed25519.py. Signing derives a nonce from the private prefix and message, then computes the challenge and response. Verification decodes the points and checks the cofactored group equation. Point addition and multiplication are in the same file.', },
};

