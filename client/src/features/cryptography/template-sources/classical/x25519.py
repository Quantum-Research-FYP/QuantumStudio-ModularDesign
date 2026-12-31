"""Readable X25519 reference based on RFC 7748 §5. For research only.

Python big-integer arithmetic and the conditional swaps are variable time.
"""

P = 2**255 - 19
BASE_POINT = bytes([9]) + bytes(31)


def x25519(scalar, public):
    if len(scalar) != 32 or len(public) != 32:
        raise ValueError('X25519 scalars and public inputs are 32 bytes')
    k = int.from_bytes(scalar, 'little')
    k = (k & ((1 << 254) - 8)) | (1 << 254)
    u = (int.from_bytes(public, 'little') & ((1 << 255) - 1)) % P
    x2, z2, x3, z3, previous = 1, 0, u, 1, 0

    for position in range(254, -1, -1):
        bit = (k >> position) & 1
        if bit != previous:
            x2, x3 = x3, x2
            z2, z3 = z3, z2
        previous = bit
        a, b = (x2 + z2) % P, (x2 - z2) % P
        aa, bb = a * a % P, b * b % P
        e = (aa - bb) % P
        c, d = (x3 + z3) % P, (x3 - z3) % P
        da, cb = d * a % P, c * b % P
        x3 = (da + cb)**2 % P
        z3 = u * (da - cb)**2 % P
        x2 = aa * bb % P
        z2 = e * (aa + 121665 * e) % P

    if previous:
        x2, z2 = x3, z3
    return (x2 * pow(z2, P - 2, P) % P).to_bytes(32, 'little')
