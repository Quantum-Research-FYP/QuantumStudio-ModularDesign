"""Readable Ed25519 reference based on RFC 8032 §5.1. For research only.

Python integer and point operations are variable time. Use disposable keys.
"""

from hashlib import sha512

P = 2**255 - 19
L = 2**252 + 27742317777372353535851937790883648493
D = -121665 * pow(121666, -1, P) % P
SQRT_MINUS_ONE = pow(2, (P - 1) // 4, P)
IDENTITY = (0, 1, 1, 0)


def decode(encoded):
    if len(encoded) != 32:
        raise ValueError('Ed25519 points are 32 bytes')
    bits = int.from_bytes(encoded, 'little')
    y, parity = bits & ((1 << 255) - 1), bits >> 255
    if y >= P:
        raise ValueError('Non-canonical Ed25519 point')
    x2 = (y*y - 1) * pow(D*y*y + 1, -1, P) % P
    x = pow(x2, (P + 3) // 8, P)
    if (x*x - x2) % P:
        x = x * SQRT_MINUS_ONE % P
    if (x*x - x2) % P or (x == 0 and parity):
        raise ValueError('Invalid Ed25519 point')
    if x % 2 != parity:
        x = P - x
    return x, y, 1, x*y % P


BASE = decode((4 * pow(5, -1, P) % P).to_bytes(32, 'little'))


def encode(point):
    x, y, z, _ = point
    inverse = pow(z, -1, P)
    x, y = x * inverse % P, y * inverse % P
    return (y | ((x & 1) << 255)).to_bytes(32, 'little')


def add(left, right):
    x1, y1, z1, t1 = left
    x2, y2, z2, t2 = right
    a = (y1 - x1) * (y2 - x2) % P
    b = (y1 + x1) * (y2 + x2) % P
    c = 2 * D * t1 * t2 % P
    d = 2 * z1 * z2 % P
    e, f, g, h = b - a, d - c, d + c, b + a
    return e * f % P, g * h % P, f * g % P, e * h % P


def multiply(scalar, point):
    result = IDENTITY
    while scalar:
        if scalar & 1:
            result = add(result, point)
        point = add(point, point)
        scalar >>= 1
    return result


def expand(seed):
    if len(seed) != 32:
        raise ValueError('Ed25519 private seeds are 32 bytes')
    hashed = sha512(seed).digest()
    scalar = int.from_bytes(hashed[:32], 'little')
    return (scalar & ((1 << 254) - 8)) | (1 << 254), hashed[32:]


def hash_integer(data):
    return int.from_bytes(sha512(data).digest(), 'little') % L


def public_key(seed):
    scalar, _ = expand(seed)
    return encode(multiply(scalar, BASE))


def sign(seed, message):
    scalar, prefix = expand(seed)
    public = encode(multiply(scalar, BASE))
    nonce = hash_integer(prefix + message)
    encoded_r = encode(multiply(nonce, BASE))
    challenge = hash_integer(encoded_r + public + message)
    s = (nonce + challenge * scalar) % L
    return encoded_r + s.to_bytes(32, 'little')


def verify(public, message, signature):
    if len(signature) != 64:
        return False
    encoded_r = signature[:32]
    s = int.from_bytes(signature[32:], 'little')
    if s >= L:
        return False
    try:
        a, r = decode(public), decode(encoded_r)
    except ValueError:
        return False
    if encode(multiply(8, a)) == encode(IDENTITY):
        return False
    challenge = hash_integer(encoded_r + public + message)
    left = multiply(8 * s, BASE)
    right = multiply(8, add(r, multiply(challenge, a)))
    return encode(left) == encode(right)
