"""Versioned adapter contract for the reviewed protocol workloads."""
from contextlib import nullcontext
from typing import Protocol

from ..schemas import Protocol as Plan
from . import tls
from .participants import key_exchange, tls_client, tls_exchange
from .transport import connect


class ProtocolAdapter(Protocol):
    version: int
    kind: str
    name: str
    scenarios: tuple[str, ...]

    def credentials(self, plan: Plan): ...
    def context(self, plan: Plan, target, credentials, *, server: bool): ...
    def client(self, context, port, deadline, plan: Plan, target, digest, payload): ...
    def server(self, context, sock, deadline, plan: Plan, target, digest, payload, index): ...

    def descriptor(self):
        return {"version": self.version, "kind": self.kind, "name": self.name, "scenarios": self.scenarios}


class TLSAdapter(ProtocolAdapter):
    version = 1
    kind = "tls"
    name = "OpenSSL TLS 1.3"
    scenarios = ("single", "repeated", "concurrent", "resumed", "transfer")

    def credentials(self, plan):
        return tls.credentials(plan.authentication)

    def context(self, plan, target, credentials, *, server):
        return tls.context(target, plan.authentication, credentials[0], credentials[1] if server else None,
                           tickets=plan.scenario == "resumed")

    def client(self, context, port, deadline, plan, target, digest, payload):
        return tls_client(context, port, deadline, target, plan.authentication, payload, plan.scenario == "resumed")

    def server(self, context, sock, deadline, plan, target, digest, payload, index):
        return tls_exchange(context, sock, deadline, target, plan.authentication, payload, True,
                            ticket=plan.scenario == "resumed" and index % 2 == 1)


class StandaloneAdapter(ProtocolAdapter):
    version = 1
    kind = "key-establishment"
    name = "Standalone shared-secret establishment"
    scenarios = ("single", "repeated", "concurrent")

    def credentials(self, plan):
        return None

    def context(self, plan, target, credentials, *, server):
        return nullcontext()

    def client(self, context, port, deadline, plan, target, digest, payload):
        sock, tcp = connect(port, deadline)
        with sock:
            data, proof = key_exchange(sock, deadline, target, digest, False)
        return {**data, "tcpNs": tcp}, proof

    def server(self, context, sock, deadline, plan, target, digest, payload, index):
        return key_exchange(sock, deadline, target, digest, True)


ADAPTERS: dict[str, ProtocolAdapter] = {adapter.kind: adapter for adapter in (TLSAdapter(), StandaloneAdapter())}
