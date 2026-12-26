"""Reviewed SDK demonstration using PyCA Ed25519, not a new primitive."""
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric import ed25519
from .interfaces import KeyPair, KnownAnswer, SignatureAdapter


class ResearchEd25519(SignatureAdapter[ed25519.Ed25519PublicKey, ed25519.Ed25519PrivateKey]):
    def metadata(self):
        from .sdk import example_descriptor
        return example_descriptor()

    def keygen(self):
        private = ed25519.Ed25519PrivateKey.generate()
        return KeyPair(private.public_key(), private)

    def sign(self, secret_key, message):
        return secret_key.sign(message)

    def verify(self, public_key, message, signature):
        try:
            public_key.verify(signature, message)
            return True
        except InvalidSignature:
            return False

    def key_sizes(self, pair):
        return {"publicKey": len(pair.public.public_bytes_raw()), "privateKey": len(pair.secret.private_bytes_raw())}

    def known_answers(self):
        # RFC 8032 section 7.1, TEST 1: public verification input, no private seed.
        public = ed25519.Ed25519PublicKey.from_public_bytes(bytes.fromhex(
            "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"))
        signature = bytes.fromhex("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555f"
                                  "b8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b")
        return [KnownAnswer("RFC 8032 verification", "https://www.rfc-editor.org/rfc/rfc8032#section-7.1",
            self.verify(public, b"", signature), "Verify the published signature and empty message using the SDK adapter.")]
