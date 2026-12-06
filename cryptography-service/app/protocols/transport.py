"""Bounded loopback transport with observed bidirectional payload counters."""
import socket
import time

LOOPBACK = "127.0.0.1"
MAX_FRAME = 65536


def remaining(deadline):
    timeout = deadline - time.monotonic()
    if timeout <= 0:
        raise TimeoutError()
    return timeout


def connect(port, deadline):
    start = time.perf_counter_ns()
    sock = socket.create_connection((LOOPBACK, port), timeout=remaining(deadline))
    sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    return sock, time.perf_counter_ns() - start


class FramedSocket:
    def __init__(self, sock, deadline):
        self.sock, self.deadline = sock, deadline
        self.sent, self.received = 0, 0

    def read(self, size):
        output = bytearray()
        while len(output) < size:
            self.sock.settimeout(remaining(self.deadline))
            part = self.sock.recv(size - len(output))
            if not part:
                raise ValueError("Unexpected end of local stream")
            output.extend(part)
            self.received += len(part)
        return bytes(output)

    def receive(self):
        size = int.from_bytes(self.read(4), "big")
        if not 0 < size <= MAX_FRAME:
            raise ValueError("Invalid local frame length")
        return self.read(size)

    def send(self, data):
        if type(data) is not bytes or not 0 < len(data) <= MAX_FRAME:
            raise ValueError("Invalid local frame")
        frame = memoryview(len(data).to_bytes(4, "big") + data)
        while frame:
            self.sock.settimeout(remaining(self.deadline))
            count = self.sock.send(frame)
            if count == 0:
                raise ValueError("Unexpected end of local stream")
            self.sent += count
            frame = frame[count:]
