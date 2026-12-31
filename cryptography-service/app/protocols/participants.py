"""Two-party laboratory workloads using only reviewed adapters."""
import hashlib
import time

from ..algorithms.interfaces import KEMAdapter
from ..algorithms.registry import describe, get_adapter
from . import tls
from .transport import FramedSocket, connect


def guarded_adapter(identifier, digest):
    if digest and describe(identifier)["manifest"]["artifactDigest"] != digest:
        raise ValueError("Installed digest changed")
    return get_adapter(identifier)


def timed(action, *args):
    start = time.perf_counter_ns()
    result = action(*args)
    return result, time.perf_counter_ns() - start


def key_exchange(sock, deadline, identifier, digest, server):
    start = time.perf_counter_ns()
    cpu = time.thread_time_ns()
    adapter = guarded_adapter(identifier, digest)
    wire = FramedSocket(sock, deadline)
    stages = {}
    try:
        if isinstance(adapter, KEMAdapter):
            if server:
                pair, stages["keygenNs"] = timed(adapter.keygen)
                exchange = time.perf_counter_ns()
                wire.send(pair.public)
                ciphertext = wire.receive()
                stages["publicExchangeNs"] = time.perf_counter_ns() - exchange
                secret, stages["decapsulateNs"] = timed(adapter.decapsulate, pair.secret, ciphertext)
            else:
                public, stages["publicExchangeNs"] = timed(wire.receive)
                encapsulated, stages["encapsulateNs"] = timed(adapter.encapsulate, public)
                wire.send(encapsulated.ciphertext)
                secret = encapsulated.shared_secret
        else:
            pair, stages["keygenNs"] = timed(adapter.keygen)
            exchange = time.perf_counter_ns()
            if server:
                wire.send(adapter.encode_public(pair.public))
                peer = wire.receive()
            else:
                peer = wire.receive()
                wire.send(adapter.encode_public(pair.public))
            stages["publicExchangeNs"] = time.perf_counter_ns() - exchange
            secret, stages["deriveNs"] = timed(adapter.derive, pair.secret, adapter.decode_public(peer))
        # Completion marker is a fixed public byte, not a key confirmation message.
        if server:
            wire.send(b"\x01")
        elif wire.receive() != b"\x01":
            raise ValueError("Local completion marker mismatch")
        return {"elapsedNs": time.perf_counter_ns() - start, "sentBytes": wire.sent, "receivedBytes": wire.received,
                "cpuNs": time.thread_time_ns() - cpu, "stages": stages,
                "port": sock.getpeername()[1] if server else sock.getsockname()[1]}, hashlib.sha256(secret).digest()
    finally:
        adapter.cleanup()


def tls_exchange(context, sock, deadline, group, auth, payload, server, *, session=None, ticket=False):
    started = time.perf_counter_ns()
    cpu = time.thread_time_ns()
    with tls.Connection(context, sock, deadline, server=server, session=session) as connection:
        negotiated, handshake_ns = connection.handshake(group, auth, resumed=session is not None or (ticket and server))
        sent_handshake, received_handshake = connection.bytes()
        app_start = time.perf_counter_ns()
        first = None

        def first_read():
            nonlocal first
            first = time.perf_counter_ns() - started

        if server:
            request = connection.read(len(payload))
            if request != payload:
                raise ValueError("Local TLS payload mismatch")
            connection.write(payload)
        else:
            connection.write(payload)
            if connection.read(len(payload), first_read) != payload:
                raise ValueError("Local TLS response mismatch")
        app_ns = time.perf_counter_ns() - app_start
        sent, received = connection.bytes()
        output = {"handshakeNs": handshake_ns, "handshakeSentBytes": sent_handshake,
                  "handshakeReceivedBytes": received_handshake, "sentBytes": sent, "receivedBytes": received,
                  "applicationNs": app_ns, "cpuNs": time.thread_time_ns() - cpu, "firstResponseNs": first,
                  "elapsedNs": time.perf_counter_ns() - started, "negotiated": negotiated,
                  "port": sock.getpeername()[1] if server else sock.getsockname()[1]}
        library = connection.library
        captured = None
        if ticket and not server:
            captured = library.SSL_get1_session(connection.ssl)
            if not captured or library.SSL_SESSION_is_resumable(captured) != 1:
                if captured:
                    library.SSL_SESSION_free(captured)
                raise ValueError("No usable session ticket received")
        try:
            connection.shutdown()
        except BaseException:
            if captured:
                library.SSL_SESSION_free(captured)
            raise
        return output, captured


def tls_client(context, port, deadline, group, auth, payload, resumed):
    session = None
    if resumed:
        sock, _ = connect(port, deadline)
        with sock:
            _, session = tls_exchange(context, sock, deadline, group, auth, payload, False, ticket=True)
    try:
        sock, tcp = connect(port, deadline)
        with sock:
            result, _ = tls_exchange(context, sock, deadline, group, auth, payload, False, session=session)
        return {**result, "tcpNs": tcp}, None
    finally:
        if session:
            context[0].SSL_SESSION_free(session)
