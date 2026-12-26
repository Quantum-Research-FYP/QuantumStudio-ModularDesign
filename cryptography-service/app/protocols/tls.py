"""Thin binding to the reviewed OpenSSL ABI. TLS remains entirely inside libssl."""
from contextlib import contextmanager
import ctypes as C
from datetime import datetime, timedelta, timezone
from functools import lru_cache
import os
import select
import sys
import time

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519, rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

GROUPS = ("X25519", "P-256", "X25519MLKEM768", "SecP256r1MLKEM768", "SecP384r1MLKEM1024")
AUTH = {"rsa": ("rsa_pss_rsae_sha256", 0x0804), "ecdsa": ("ecdsa_secp256r1_sha256", 0x0403), "ed25519": ("ed25519", 0x0807)}
CIPHER = "TLS_AES_128_GCM_SHA256"
TLS13 = 0x0304
p, i, l, u, n, s = C.c_void_p, C.c_int, C.c_long, C.c_uint64, C.c_size_t, C.c_char_p
MessageCallback = C.CFUNCTYPE(None, i, i, i, p, n, p, p)


def bind(library, name, result, *args):
    function = getattr(library, name)
    function.restype, function.argtypes = result, args
    return function


@lru_cache(maxsize=1)
def lib():
    pinned_version = os.getenv("CRYPTO_TLS_OPENSSL_VERSION")
    candidates = ("/opt/homebrew/opt/openssl@3/lib/libssl.3.dylib", "/usr/local/opt/openssl@3/lib/libssl.3.dylib") if sys.platform == "darwin" else ("libssl.so.3",)
    for path in candidates:
        try:
            library = C.CDLL(path)
            version = bind(library, "OpenSSL_version", s, i)(0).decode()
            release = version.split()[1]
            if not version.startswith("OpenSSL ") or release.split(".")[:2] not in (["3", "5"], ["3", "6"]) or (pinned_version and release != pinned_version):
                continue
            functions = {
                "TLS_method": (p,), "SSL_CTX_new": (p, p), "SSL_CTX_free": (None, p),
                "SSL_CTX_ctrl": (l, p, i, l, p), "SSL_CTX_set_ciphersuites": (i, p, s),
                "SSL_CTX_set_num_tickets": (i, p, n), "SSL_CTX_set_max_early_data": (i, p, C.c_uint32),
                "SSL_CTX_set_verify": (None, p, i, p), "SSL_CTX_set_msg_callback": (None, p, MessageCallback),
                "BIO_new_mem_buf": (p, s, i), "BIO_free": (i, p),
                "PEM_read_bio_X509": (p, p, p, p, p), "PEM_read_bio_PrivateKey": (p, p, p, p, p),
                "X509_free": (None, p), "EVP_PKEY_free": (None, p), "SSL_CTX_use_certificate": (i, p, p),
                "SSL_CTX_use_PrivateKey": (i, p, p), "SSL_CTX_check_private_key": (i, p),
                "SSL_CTX_get_cert_store": (p, p), "X509_STORE_add_cert": (i, p, p),
                "SSL_new": (p, p), "SSL_free": (None, p), "SSL_set_fd": (i, p, i),
                "SSL_set_accept_state": (None, p), "SSL_set_connect_state": (None, p), "SSL_set1_host": (i, p, s),
                "SSL_do_handshake": (i, p), "SSL_get_error": (i, p, i), "SSL_read": (i, p, p, i), "SSL_write": (i, p, p, i),
                "SSL_shutdown": (i, p), "SSL_get0_group_name": (s, p), "SSL_get_version": (s, p),
                "SSL_get_current_cipher": (p, p), "SSL_CIPHER_get_name": (s, p), "SSL_get_verify_result": (l, p),
                "SSL_get_rbio": (p, p), "SSL_get_wbio": (p, p), "BIO_number_read": (u, p), "BIO_number_written": (u, p),
                "SSL_session_reused": (i, p), "SSL_get1_session": (p, p), "SSL_set_session": (i, p, p),
                "SSL_SESSION_free": (None, p), "SSL_SESSION_is_resumable": (i, p), "ERR_clear_error": (None,),
            }
            for name, signature in functions.items():
                bind(library, name, *signature)
            return library, version
        except (AttributeError, OSError, IndexError):
            continue
    raise RuntimeError("Reviewed OpenSSL 3.5 or 3.6 ABI unavailable")


def require(result):
    if not result:
        raise ValueError("TLS provider rejected the operation")
    return result


def configure_group(library, ctx, group):
    return library.SSL_CTX_ctrl(ctx, 92, 0, C.cast(C.c_char_p(group.encode()), p)) == 1


@lru_cache(maxsize=1)
def capabilities():
    try:
        library, version = lib()
        ctx = require(library.SSL_CTX_new(library.TLS_method()))
        try:
            groups = [group for group in GROUPS if configure_group(library, ctx, group)]
            auth = [key for key, (scheme, _) in AUTH.items() if library.SSL_CTX_ctrl(ctx, 98, 0,
                C.cast(C.c_char_p(scheme.encode()), p)) == 1]
        finally:
            library.SSL_CTX_free(ctx)
        return {"version": version, "groups": groups, "authentication": auth}
    except (RuntimeError, ValueError):
        return {"version": None, "groups": [], "authentication": []}


def credentials(auth):
    now = datetime.now(timezone.utc)
    if auth == "rsa":
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    elif auth == "ecdsa":
        key = ec.generate_private_key(ec.SECP256R1())
    else:
        key = ed25519.Ed25519PrivateKey.generate()
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
    certificate = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=2))
        .not_valid_after(now + timedelta(hours=2)).add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.SubjectAlternativeName([x509.DNSName("localhost")]), critical=False)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .sign(key, None if auth == "ed25519" else hashes.SHA256()))
    return (certificate.public_bytes(serialization.Encoding.PEM),
            key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()),
            len(certificate.public_bytes(serialization.Encoding.DER)))


@contextmanager
def pem_object(library, data, parse, destroy):
    bio = require(library.BIO_new_mem_buf(data, len(data)))
    try:
        pointer = require(parse(bio, None, None, None))
        try:
            yield pointer
        finally:
            destroy(pointer)
    finally:
        library.BIO_free(bio)


@contextmanager
def context(group, auth, certificate, key=None, *, tickets=False):
    library, _ = lib()
    ctx = require(library.SSL_CTX_new(library.TLS_method()))
    evidence = {}

    @MessageCallback
    def message(write, _version, content_type, buf, size, ssl, _arg):
        if content_type == 22 and size >= 4:
            message_type = C.string_at(buf, 1)[0]
            if (write and key is not None) or (not write and key is None):
                if message_type == 11:
                    evidence.setdefault(ssl, {})["certificateMessageBytes"] = size
                if message_type == 15 and size >= 8:
                    header = C.string_at(buf, 8)
                    evidence.setdefault(ssl, {}).update(signatureScheme=int.from_bytes(header[4:6], "big"),
                        signatureBytes=int.from_bytes(header[6:8], "big"))
    try:
        for which in (123, 124):
            require(library.SSL_CTX_ctrl(ctx, which, TLS13, None))
        require(configure_group(library, ctx, group))
        require(library.SSL_CTX_set_ciphersuites(ctx, CIPHER.encode()))
        require(library.SSL_CTX_ctrl(ctx, 98, 0, C.cast(C.c_char_p(AUTH[auth][0].encode()), p)))
        require(library.SSL_CTX_set_num_tickets(ctx, 1 if tickets else 0))
        require(library.SSL_CTX_set_max_early_data(ctx, 0))
        library.SSL_CTX_set_msg_callback(ctx, message)
        with pem_object(library, certificate, library.PEM_read_bio_X509, library.X509_free) as cert:
            if key is None:
                library.SSL_CTX_set_verify(ctx, 1, None)
                require(library.X509_STORE_add_cert(library.SSL_CTX_get_cert_store(ctx), cert))
            else:
                require(library.SSL_CTX_use_certificate(ctx, cert))
                with pem_object(library, key, library.PEM_read_bio_PrivateKey, library.EVP_PKEY_free) as secret:
                    require(library.SSL_CTX_use_PrivateKey(ctx, secret))
                require(library.SSL_CTX_check_private_key(ctx))
        yield library, ctx, evidence
    finally:
        library.SSL_CTX_free(ctx)


class Connection:
    def __init__(self, context, sock, deadline, server=False, session=None):
        self.library, ctx, self.evidence = context
        self.socket, self.deadline, self.server, self.session = sock, deadline, server, session
        self.ssl = require(self.library.SSL_new(ctx))
        try:
            sock.setblocking(False)
            require(self.library.SSL_set_fd(self.ssl, sock.fileno()))
            if server:
                self.library.SSL_set_accept_state(self.ssl)
            else:
                self.library.SSL_set_connect_state(self.ssl)
                require(self.library.SSL_set1_host(self.ssl, b"localhost"))
                if session:
                    require(self.library.SSL_set_session(self.ssl, session))
        except BaseException:
            self.library.SSL_free(self.ssl)
            raise

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.evidence.pop(self.ssl, None)
        self.library.SSL_free(self.ssl)

    def call(self, function, *args):
        while True:
            remaining = self.deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError()
            self.library.ERR_clear_error()
            result = function(self.ssl, *args)
            if result > 0:
                return result
            error = self.library.SSL_get_error(self.ssl, result)
            if error not in (2, 3):
                raise ValueError("TLS operation failed")
            read, write, _ = select.select([self.socket] if error == 2 else [], [self.socket] if error == 3 else [], [], remaining)
            if not read and not write:
                raise TimeoutError()

    def handshake(self, group, auth, resumed):
        started = time.perf_counter_ns()
        self.call(self.library.SSL_do_handshake)
        elapsed = time.perf_counter_ns() - started
        library, ssl = self.library, self.ssl
        name = library.SSL_get0_group_name(ssl)
        normalized = {"secp256r1": "P-256", "prime256v1": "P-256"}
        actual = name.decode() if name else ""
        actual = normalized.get(actual.lower(), next((g for g in GROUPS if g.lower() == actual.lower()), actual))
        version = library.SSL_get_version(ssl).decode()
        cipher = library.SSL_CIPHER_get_name(library.SSL_get_current_cipher(ssl)).decode()
        reused = bool(library.SSL_session_reused(ssl))
        metadata = dict(self.evidence.get(ssl, {}))
        if actual != group or version != "TLSv1.3" or cipher != CIPHER or reused != resumed:
            raise ValueError("Unexpected negotiated TLS state")
        if not self.server and library.SSL_get_verify_result(ssl) != 0:
            raise ValueError("Certificate verification failed")
        if not reused and metadata.get("signatureScheme") != AUTH[auth][1]:
            raise ValueError("Unexpected TLS authentication scheme")
        return {"group": actual, "version": version, "cipher": cipher, "resumed": reused, **metadata}, elapsed

    def bytes(self):
        return self.library.BIO_number_written(self.library.SSL_get_wbio(self.ssl)), self.library.BIO_number_read(self.library.SSL_get_rbio(self.ssl))

    def write(self, data):
        offset = 0
        while offset < len(data):
            part = data[offset:offset + 16384]
            offset += self.call(self.library.SSL_write, part, len(part))

    def read(self, size, first=None):
        result = bytearray()
        buffer = C.create_string_buffer(min(16384, size))
        while len(result) < size:
            count = self.call(self.library.SSL_read, buffer, min(len(buffer), size - len(result)))
            if first and not result:
                first()
            result.extend(buffer.raw[:count])
        return result

    def shutdown(self):
        # Both peers send close_notify after the measured traffic snapshots.
        result = self.library.SSL_shutdown(self.ssl)
        if result < 1:
            self.call(self.library.SSL_shutdown)
