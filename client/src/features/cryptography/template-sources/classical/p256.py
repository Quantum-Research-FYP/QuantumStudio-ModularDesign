"""Readable ECDSA P-256 with SHA-256. For research only.

Point arithmetic and signing are variable time. Keys must be disposable.
"""

from hashlib import sha256
from secrets import randbelow

P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
A = P - 3
B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
G = (
    0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296,
    0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5,
)


def add(left, right):
    if left is None:
        return right
    if right is None:
        return left
    x1, y1 = left
    x2, y2 = right
    if x1 == x2:
        if (y1 + y2) % P == 0:
            return None
        slope = (3 * x1 * x1 + A) * pow(2 * y1, -1, P) % P
    else:
        slope = (y2 - y1) * pow(x2 - x1, -1, P) % P
    x3 = (slope * slope - x1 - x2) % P
    return x3, (slope * (x1 - x3) - y1) % P


def multiply(scalar, point):
    result = None
    while scalar:
        if scalar & 1:
            result = add(result, point)
        point = add(point, point)
        scalar >>= 1
    return result


def scalar():
    return randbelow(N - 1) + 1


def valid_point(point):
    if point is None:
        return False
    x, y = point
    return 0 <= x < P and 0 <= y < P and (y*y - x*x*x - A*x - B) % P == 0


def sign(private, message):
    if not 1 <= private < N:
        raise ValueError('Invalid ECDSA private scalar')
    z = int.from_bytes(sha256(message).digest(), 'big')
    while True:
        k = scalar()
        r = multiply(k, G)[0] % N
        s = pow(k, -1, N) * (z + r * private) % N
        if r and s:
            return r, s


def verify(public, message, r, s):
    if not valid_point(public) or not (1 <= r < N and 1 <= s < N):
        return False
    z = int.from_bytes(sha256(message).digest(), 'big')
    w = pow(s, -1, N)
    point = add(multiply(z * w % N, G), multiply(r * w % N, public))
    return point is not None and point[0] % N == r
