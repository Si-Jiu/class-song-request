# Notice of Origin & Modifications (Apache License 2.0):
# The QQ Music custom Triple-DES QRC decryption implementation in this file
# (`QRC_KEY`, `_QQ_SBOX1.._QQ_SBOX8`, `_qq_key_schedule`, `_qq_ip`, `_qq_inv_ip`,
# `_qq_f`, `_qq_des_crypt_block`, `qq_triple_des_crypt`, `decrypt_qrc`) is ported
# to Python and adapted from WXRIW/Lyricify-Lyrics-Helper:
#   - Lyricify.Lyrics.Helper/Decrypter/Qrc/DESHelper.cs
#   - Lyricify.Lyrics.Helper/Decrypter/Qrc/Decrypter.cs
#   - Copyright 2023 XY Wang, WXRIW
#   - Source: https://github.com/WXRIW/Lyricify-Lyrics-Helper (Apache-2.0)
#   - License copy: LICENSES/Apache-2.0.txt
#   - KRC XOR key/decryption scheme also references Lyricify.Lyrics.Helper/Decrypter/Krc/.
#
# Key modifications made in this adaptation:
#   - Rewritten in pure Python 3.12 with `functools.lru_cache` key-schedule caching.
#   - Added QMC1 static XOR box unwrapping for locally uploaded `.qrc` files.
#   - Unified plaintext passthrough and `LyricsParseError` error reporting.

from __future__ import annotations

import functools
import zlib

from .models import LyricsParseError

QRC_KEY = b"!@#)(*$%123ZXC!@!@#)(NHL"
KRC_XOR_KEY = bytes(
    [0x40, 0x47, 0x61, 0x77, 0x5E, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2D, 0xCE, 0xD2, 0x6E, 0x69]
)

QMC1_STATIC_BOX: tuple[int, ...] = (
    0x77, 0x48, 0x32, 0x73, 0xDE, 0xF2, 0xC0, 0xC8, 0x95, 0xEC, 0x30, 0xB2, 0x51, 0xC3, 0xE1, 0xA0,
    0x9E, 0xE6, 0x9D, 0xCF, 0xFA, 0x7F, 0x14, 0xD1, 0xCE, 0xB8, 0xDC, 0xC3, 0x4A, 0x67, 0x93, 0xD6,
    0x28, 0xC2, 0x91, 0x72, 0xCA, 0xEE, 0x11, 0xAA, 0xBC, 0xE4, 0xD9, 0xFA, 0xFC, 0xCC, 0xDF, 0xAA,
    0xE9, 0xD6, 0xBF, 0xEC, 0xA3, 0xCC, 0x51, 0xE5, 0xB9, 0xAE, 0x5B, 0x1D, 0x98, 0x32, 0xC1, 0xFD,
    0x31, 0xD9, 0x59, 0xCC, 0xEA, 0x65, 0x7A, 0xBA, 0xBA, 0xD6, 0xCE, 0xDD, 0xAD, 0xAE, 0x4D, 0xE2,
    0xB7, 0x9E, 0xC9, 0xEA, 0xCC, 0xB9, 0xFB, 0xDF, 0x8A, 0xAD, 0xD8, 0xBF, 0xDC, 0x8C, 0xEA, 0xCC,
    0xC3, 0xCC, 0xC7, 0xCE, 0xEA, 0xBF, 0xB9, 0xEE, 0xDE, 0xEA, 0xCE, 0xF3, 0xDF, 0xF2, 0xEF, 0xC3,
    0xE5, 0xFA, 0xFD, 0xDE, 0xF9, 0xE7, 0xF8, 0xF7, 0xEC, 0xDF, 0xC3, 0xF2, 0xFA, 0xF6, 0xF5, 0xEE,
    0xEA, 0xAD, 0xD8, 0xBF, 0xDC, 0x8C, 0xEA, 0xCC, 0xC3, 0xCC, 0xC7, 0xCE, 0xEA, 0xBF, 0xB9, 0xEE,
    0xDE, 0xEA, 0xCE, 0xF3, 0xDF, 0xF2, 0xEF, 0xC3, 0xE5, 0xFA, 0xFD, 0xDE, 0xF9, 0xE7, 0xF8, 0xF7,
    0xEC, 0xDF, 0xC3, 0xF2, 0xFA, 0xF6, 0xF5, 0xEE, 0xEA, 0xAD, 0xD8, 0xBF, 0xDC, 0x8C, 0xEA, 0xCC,
    0xC3, 0xCC, 0xC7, 0xCE, 0xEA, 0xBF, 0xB9, 0xEE, 0xDE, 0xEA, 0xCE, 0xF3, 0xDF, 0xF2, 0xEF, 0xC3,
    0xE5, 0xFA, 0xFD, 0xDE, 0xF9, 0xE7, 0xF8, 0xF7, 0xEC, 0xDF, 0xC3, 0xF2, 0xFA, 0xF6, 0xF5, 0xEE,
    0xEA, 0xAD, 0xD8, 0xBF, 0xDC, 0x8C, 0xEA, 0xCC, 0xC3, 0xCC, 0xC7, 0xCE, 0xEA, 0xBF, 0xB9, 0xEE,
    0xDE, 0xEA, 0xCE, 0xF3, 0xDF, 0xF2, 0xEF, 0xC3, 0xE5, 0xFA, 0xFD, 0xDE, 0xF9, 0xE7, 0xF8, 0xF7,
    0xEC, 0xDF, 0xC3, 0xF2, 0xFA, 0xF6, 0xF5, 0xEE, 0xEA, 0xAD, 0xD8, 0xBF, 0xDC, 0x8C, 0xEA, 0xCC,
)

# QQ Music custom DES tables (ported from Lyricify-Lyrics-Helper Decrypter/Qrc/DESHelper.cs).
# Deliberate deviations from FIPS 46-3: _QQ_SBOX2[23] == 15, _QQ_SBOX4[53] == 10,
# and D lookup uses key_compression[j] - 27 on C/D masked with 0xFFFFFFF0.
_QQ_SBOX1 = (
    14,  4, 13,  1,  2, 15, 11,  8,  3, 10,  6, 12,  5,  9,  0,  7,
     0, 15,  7,  4, 14,  2, 13,  1, 10,  6, 12, 11,  9,  5,  3,  8,
     4,  1, 14,  8, 13,  6,  2, 11, 15, 12,  9,  7,  3, 10,  5,  0,
    15, 12,  8,  2,  4,  9,  1,  7,  5, 11,  3, 14, 10,  0,  6, 13,
)

_QQ_SBOX2 = (
    15,  1,  8, 14,  6, 11,  3,  4,  9,  7,  2, 13, 12,  0,  5, 10,
     3, 13,  4,  7, 15,  2,  8, 15, 12,  0,  1, 10,  6,  9, 11,  5,
     0, 14,  7, 11, 10,  4, 13,  1,  5,  8, 12,  6,  9,  3,  2, 15,
    13,  8, 10,  1,  3, 15,  4,  2, 11,  6,  7, 12,  0,  5, 14,  9,
)

_QQ_SBOX3 = (
    10,  0,  9, 14,  6,  3, 15,  5,  1, 13, 12,  7, 11,  4,  2,  8,
    13,  7,  0,  9,  3,  4,  6, 10,  2,  8,  5, 14, 12, 11, 15,  1,
    13,  6,  4,  9,  8, 15,  3,  0, 11,  1,  2, 12,  5, 10, 14,  7,
     1, 10, 13,  0,  6,  9,  8,  7,  4, 15, 14,  3, 11,  5,  2, 12,
)

_QQ_SBOX4 = (
     7, 13, 14,  3,  0,  6,  9, 10,  1,  2,  8,  5, 11, 12,  4, 15,
    13,  8, 11,  5,  6, 15,  0,  3,  4,  7,  2, 12,  1, 10, 14,  9,
    10,  6,  9,  0, 12, 11,  7, 13, 15,  1,  3, 14,  5,  2,  8,  4,
     3, 15,  0,  6, 10, 10, 13,  8,  9,  4,  5, 11, 12,  7,  2, 14,
)

_QQ_SBOX5 = (
     2, 12,  4,  1,  7, 10, 11,  6,  8,  5,  3, 15, 13,  0, 14,  9,
    14, 11,  2, 12,  4,  7, 13,  1,  5,  0, 15, 10,  3,  9,  8,  6,
     4,  2,  1, 11, 10, 13,  7,  8, 15,  9, 12,  5,  6,  3,  0, 14,
    11,  8, 12,  7,  1, 14,  2, 13,  6, 15,  0,  9, 10,  4,  5,  3,
)

_QQ_SBOX6 = (
    12,  1, 10, 15,  9,  2,  6,  8,  0, 13,  3,  4, 14,  7,  5, 11,
    10, 15,  4,  2,  7, 12,  9,  5,  6,  1, 13, 14,  0, 11,  3,  8,
     9, 14, 15,  5,  2,  8, 12,  3,  7,  0,  4, 10,  1, 13, 11,  6,
     4,  3,  2, 12,  9,  5, 15, 10, 11, 14,  1,  7,  6,  0,  8, 13,
)

_QQ_SBOX7 = (
     4, 11,  2, 14, 15,  0,  8, 13,  3, 12,  9,  7,  5, 10,  6,  1,
    13,  0, 11,  7,  4,  9,  1, 10, 14,  3,  5, 12,  2, 15,  8,  6,
     1,  4, 11, 13, 12,  3,  7, 14, 10, 15,  6,  8,  0,  5,  9,  2,
     6, 11, 13,  8,  1,  4, 10,  7,  9,  5,  0, 15, 14,  2,  3, 12,
)

_QQ_SBOX8 = (
    13,  2,  8,  4,  6, 15, 11,  1, 10,  9,  3, 14,  5,  0, 12,  7,
     1, 15, 13,  8, 10,  3,  7,  4, 12,  5,  6, 11,  0, 14,  9,  2,
     7, 11,  4,  1,  9, 12, 14,  2,  0,  6, 10, 13, 15,  3,  5,  8,
     2,  1, 14,  7,  4, 10,  8, 13, 15, 12,  9,  0,  3,  5,  6, 11,
)

_KEY_RND_SHIFT = (1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1)
_KEY_PERM_C = (
    56, 48, 40, 32, 24, 16, 8, 0, 57, 49, 41, 33, 25, 17,
    9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35,
)
_KEY_PERM_D = (
    62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21,
    13, 5, 60, 52, 44, 36, 28, 20, 12, 4, 27, 19, 11, 3,
)
_KEY_COMPRESSION = (
    13, 16, 10, 23, 0, 4, 2, 27, 14, 5, 20, 9,
    22, 18, 11, 3, 25, 7, 15, 6, 26, 19, 12, 1,
    40, 51, 30, 36, 46, 54, 29, 39, 50, 44, 32, 47,
    43, 48, 38, 55, 33, 52, 45, 41, 49, 35, 28, 31,
)


def _bitnum(a: bytes, b: int, c: int) -> int:
    return ((a[(b // 32) * 4 + 3 - ((b % 32) // 8)] >> (7 - (b % 8))) & 0x01) << c


def _bitnum_int_r(a: int, b: int, c: int) -> int:
    return ((a >> (31 - b)) & 0x00000001) << c


def _bitnum_int_l(a: int, b: int, c: int) -> int:
    return ((a << b) & 0x80000000) >> c


def _sbox_bit(a: int) -> int:
    return (a & 0x20) | ((a & 0x1F) >> 1) | ((a & 0x01) << 4)


def _qq_key_schedule(key8: bytes, *, decrypt: bool) -> tuple[tuple[int, int, int, int, int, int], ...]:
    c = 0
    d = 0
    for i in range(28):
        j = 31 - i
        c |= _bitnum(key8, _KEY_PERM_C[i], j)
        d |= _bitnum(key8, _KEY_PERM_D[i], j)

    schedule = [[0] * 6 for _ in range(16)]
    for i in range(16):
        shift = _KEY_RND_SHIFT[i]
        c = ((c << shift) | (c >> (28 - shift))) & 0xFFFFFFF0
        d = ((d << shift) | (d >> (28 - shift))) & 0xFFFFFFF0
        row = schedule[15 - i if decrypt else i]
        for j in range(24):
            row[j // 8] |= _bitnum_int_r(c, _KEY_COMPRESSION[j], 7 - (j % 8))
        for j in range(24, 48):
            row[j // 8] |= _bitnum_int_r(d, _KEY_COMPRESSION[j] - 27, 7 - (j % 8))
    return tuple((r[0], r[1], r[2], r[3], r[4], r[5]) for r in schedule)


def _qq_ip(inp: bytes) -> tuple[int, int]:
    s0 = (
        _bitnum(inp, 57, 31) | _bitnum(inp, 49, 30) | _bitnum(inp, 41, 29) | _bitnum(inp, 33, 28)
        | _bitnum(inp, 25, 27) | _bitnum(inp, 17, 26) | _bitnum(inp, 9, 25) | _bitnum(inp, 1, 24)
        | _bitnum(inp, 59, 23) | _bitnum(inp, 51, 22) | _bitnum(inp, 43, 21) | _bitnum(inp, 35, 20)
        | _bitnum(inp, 27, 19) | _bitnum(inp, 19, 18) | _bitnum(inp, 11, 17) | _bitnum(inp, 3, 16)
        | _bitnum(inp, 61, 15) | _bitnum(inp, 53, 14) | _bitnum(inp, 45, 13) | _bitnum(inp, 37, 12)
        | _bitnum(inp, 29, 11) | _bitnum(inp, 21, 10) | _bitnum(inp, 13, 9) | _bitnum(inp, 5, 8)
        | _bitnum(inp, 63, 7) | _bitnum(inp, 55, 6) | _bitnum(inp, 47, 5) | _bitnum(inp, 39, 4)
        | _bitnum(inp, 31, 3) | _bitnum(inp, 23, 2) | _bitnum(inp, 15, 1) | _bitnum(inp, 7, 0)
    )
    s1 = (
        _bitnum(inp, 56, 31) | _bitnum(inp, 48, 30) | _bitnum(inp, 40, 29) | _bitnum(inp, 32, 28)
        | _bitnum(inp, 24, 27) | _bitnum(inp, 16, 26) | _bitnum(inp, 8, 25) | _bitnum(inp, 0, 24)
        | _bitnum(inp, 58, 23) | _bitnum(inp, 50, 22) | _bitnum(inp, 42, 21) | _bitnum(inp, 34, 20)
        | _bitnum(inp, 26, 19) | _bitnum(inp, 18, 18) | _bitnum(inp, 10, 17) | _bitnum(inp, 2, 16)
        | _bitnum(inp, 60, 15) | _bitnum(inp, 52, 14) | _bitnum(inp, 44, 13) | _bitnum(inp, 36, 12)
        | _bitnum(inp, 28, 11) | _bitnum(inp, 20, 10) | _bitnum(inp, 12, 9) | _bitnum(inp, 4, 8)
        | _bitnum(inp, 62, 7) | _bitnum(inp, 54, 6) | _bitnum(inp, 46, 5) | _bitnum(inp, 38, 4)
        | _bitnum(inp, 30, 3) | _bitnum(inp, 22, 2) | _bitnum(inp, 14, 1) | _bitnum(inp, 6, 0)
    )
    return s0, s1


def _qq_inv_ip(s0: int, s1: int) -> bytes:
    out = bytearray(8)
    out[3] = (
        _bitnum_int_r(s1, 7, 7) | _bitnum_int_r(s0, 7, 6) | _bitnum_int_r(s1, 15, 5) | _bitnum_int_r(s0, 15, 4)
        | _bitnum_int_r(s1, 23, 3) | _bitnum_int_r(s0, 23, 2) | _bitnum_int_r(s1, 31, 1) | _bitnum_int_r(s0, 31, 0)
    )
    out[2] = (
        _bitnum_int_r(s1, 6, 7) | _bitnum_int_r(s0, 6, 6) | _bitnum_int_r(s1, 14, 5) | _bitnum_int_r(s0, 14, 4)
        | _bitnum_int_r(s1, 22, 3) | _bitnum_int_r(s0, 22, 2) | _bitnum_int_r(s1, 30, 1) | _bitnum_int_r(s0, 30, 0)
    )
    out[1] = (
        _bitnum_int_r(s1, 5, 7) | _bitnum_int_r(s0, 5, 6) | _bitnum_int_r(s1, 13, 5) | _bitnum_int_r(s0, 13, 4)
        | _bitnum_int_r(s1, 21, 3) | _bitnum_int_r(s0, 21, 2) | _bitnum_int_r(s1, 29, 1) | _bitnum_int_r(s0, 29, 0)
    )
    out[0] = (
        _bitnum_int_r(s1, 4, 7) | _bitnum_int_r(s0, 4, 6) | _bitnum_int_r(s1, 12, 5) | _bitnum_int_r(s0, 12, 4)
        | _bitnum_int_r(s1, 20, 3) | _bitnum_int_r(s0, 20, 2) | _bitnum_int_r(s1, 28, 1) | _bitnum_int_r(s0, 28, 0)
    )
    out[7] = (
        _bitnum_int_r(s1, 3, 7) | _bitnum_int_r(s0, 3, 6) | _bitnum_int_r(s1, 11, 5) | _bitnum_int_r(s0, 11, 4)
        | _bitnum_int_r(s1, 19, 3) | _bitnum_int_r(s0, 19, 2) | _bitnum_int_r(s1, 27, 1) | _bitnum_int_r(s0, 27, 0)
    )
    out[6] = (
        _bitnum_int_r(s1, 2, 7) | _bitnum_int_r(s0, 2, 6) | _bitnum_int_r(s1, 10, 5) | _bitnum_int_r(s0, 10, 4)
        | _bitnum_int_r(s1, 18, 3) | _bitnum_int_r(s0, 18, 2) | _bitnum_int_r(s1, 26, 1) | _bitnum_int_r(s0, 26, 0)
    )
    out[5] = (
        _bitnum_int_r(s1, 1, 7) | _bitnum_int_r(s0, 1, 6) | _bitnum_int_r(s1, 9, 5) | _bitnum_int_r(s0, 9, 4)
        | _bitnum_int_r(s1, 17, 3) | _bitnum_int_r(s0, 17, 2) | _bitnum_int_r(s1, 25, 1) | _bitnum_int_r(s0, 25, 0)
    )
    out[4] = (
        _bitnum_int_r(s1, 0, 7) | _bitnum_int_r(s0, 0, 6) | _bitnum_int_r(s1, 8, 5) | _bitnum_int_r(s0, 8, 4)
        | _bitnum_int_r(s1, 16, 3) | _bitnum_int_r(s0, 16, 2) | _bitnum_int_r(s1, 24, 1) | _bitnum_int_r(s0, 24, 0)
    )
    return bytes(out)


def _qq_f(state: int, k: tuple[int, int, int, int, int, int]) -> int:
    t1 = (
        _bitnum_int_l(state, 31, 0) | ((state & 0xF0000000) >> 1) | _bitnum_int_l(state, 4, 5)
        | _bitnum_int_l(state, 3, 6) | ((state & 0x0F000000) >> 3) | _bitnum_int_l(state, 8, 11)
        | _bitnum_int_l(state, 7, 12) | ((state & 0x00F00000) >> 5) | _bitnum_int_l(state, 12, 17)
        | _bitnum_int_l(state, 11, 18) | ((state & 0x000F0000) >> 7) | _bitnum_int_l(state, 16, 23)
    )
    t2 = (
        _bitnum_int_l(state, 15, 0) | ((state & 0x0000F000) << 15) | _bitnum_int_l(state, 20, 5)
        | _bitnum_int_l(state, 19, 6) | ((state & 0x00000F00) << 13) | _bitnum_int_l(state, 24, 11)
        | _bitnum_int_l(state, 23, 12) | ((state & 0x000000F0) << 11) | _bitnum_int_l(state, 28, 17)
        | _bitnum_int_l(state, 27, 18) | ((state & 0x0000000F) << 9) | _bitnum_int_l(state, 0, 23)
    )

    l0 = ((t1 >> 24) & 0xFF) ^ k[0]
    l1 = ((t1 >> 16) & 0xFF) ^ k[1]
    l2 = ((t1 >> 8) & 0xFF) ^ k[2]
    l3 = ((t2 >> 24) & 0xFF) ^ k[3]
    l4 = ((t2 >> 16) & 0xFF) ^ k[4]
    l5 = ((t2 >> 8) & 0xFF) ^ k[5]

    s = (
        (_QQ_SBOX1[_sbox_bit(l0 >> 2)] << 28)
        | (_QQ_SBOX2[_sbox_bit(((l0 & 0x03) << 4) | (l1 >> 4))] << 24)
        | (_QQ_SBOX3[_sbox_bit(((l1 & 0x0F) << 2) | (l2 >> 6))] << 20)
        | (_QQ_SBOX4[_sbox_bit(l2 & 0x3F)] << 16)
        | (_QQ_SBOX5[_sbox_bit(l3 >> 2)] << 12)
        | (_QQ_SBOX6[_sbox_bit(((l3 & 0x03) << 4) | (l4 >> 4))] << 8)
        | (_QQ_SBOX7[_sbox_bit(((l4 & 0x0F) << 2) | (l5 >> 6))] << 4)
        | _QQ_SBOX8[_sbox_bit(l5 & 0x3F)]
    )

    return (
        _bitnum_int_l(s, 15, 0) | _bitnum_int_l(s, 6, 1) | _bitnum_int_l(s, 19, 2) | _bitnum_int_l(s, 20, 3)
        | _bitnum_int_l(s, 28, 4) | _bitnum_int_l(s, 11, 5) | _bitnum_int_l(s, 27, 6) | _bitnum_int_l(s, 16, 7)
        | _bitnum_int_l(s, 0, 8) | _bitnum_int_l(s, 14, 9) | _bitnum_int_l(s, 22, 10) | _bitnum_int_l(s, 25, 11)
        | _bitnum_int_l(s, 4, 12) | _bitnum_int_l(s, 17, 13) | _bitnum_int_l(s, 30, 14) | _bitnum_int_l(s, 9, 15)
        | _bitnum_int_l(s, 1, 16) | _bitnum_int_l(s, 7, 17) | _bitnum_int_l(s, 23, 18) | _bitnum_int_l(s, 13, 19)
        | _bitnum_int_l(s, 31, 20) | _bitnum_int_l(s, 26, 21) | _bitnum_int_l(s, 2, 22) | _bitnum_int_l(s, 8, 23)
        | _bitnum_int_l(s, 18, 24) | _bitnum_int_l(s, 12, 25) | _bitnum_int_l(s, 29, 26) | _bitnum_int_l(s, 5, 27)
        | _bitnum_int_l(s, 21, 28) | _bitnum_int_l(s, 10, 29) | _bitnum_int_l(s, 3, 30) | _bitnum_int_l(s, 24, 31)
    )


def _qq_des_crypt_block(inp: bytes, schedule: tuple[tuple[int, int, int, int, int, int], ...]) -> bytes:
    s0, s1 = _qq_ip(inp)
    for idx in range(15):
        s0, s1 = s1, _qq_f(s1, schedule[idx]) ^ s0
    s0 = _qq_f(s1, schedule[15]) ^ s0
    return _qq_inv_ip(s0, s1)


@functools.lru_cache(maxsize=8)
def _qq_triple_des_schedules(
    key24: bytes,
    encrypt: bool,
) -> tuple[
    tuple[tuple[int, int, int, int, int, int], ...],
    tuple[tuple[int, int, int, int, int, int], ...],
    tuple[tuple[int, int, int, int, int, int], ...],
]:
    if encrypt:
        return (
            _qq_key_schedule(key24[0:8], decrypt=False),
            _qq_key_schedule(key24[8:16], decrypt=True),
            _qq_key_schedule(key24[16:24], decrypt=False),
        )
    return (
        _qq_key_schedule(key24[16:24], decrypt=True),
        _qq_key_schedule(key24[8:16], decrypt=False),
        _qq_key_schedule(key24[0:8], decrypt=True),
    )


def qq_triple_des_crypt(data: bytes, key: bytes = QRC_KEY, *, encrypt: bool = False) -> bytes:
    """QQ Music custom Triple-DES ECB cipher (DESHelper.cs port)."""
    key24 = key.ljust(24, b"\x00") if len(key) < 24 else key[:24]
    if len(data) == 0 or len(data) % 8 != 0:
        raise LyricsParseError("3DES 数据长度必须是 8 字节的整数倍")

    sched0, sched1, sched2 = _qq_triple_des_schedules(key24, encrypt)
    out = bytearray(len(data))
    for offset in range(0, len(data), 8):
        block = _qq_des_crypt_block(data[offset : offset + 8], sched0)
        block = _qq_des_crypt_block(block, sched1)
        block = _qq_des_crypt_block(block, sched2)
        out[offset : offset + 8] = block
    return bytes(out)


def qmc1_xor(data: bytes) -> bytes:
    """Apply QQ Music QMC1 static cipher box XOR stream."""
    out = bytearray(len(data))
    for idx, byte in enumerate(data):
        v = idx % 0x7FFF if idx > 0x7FFF else idx
        box_idx = (v * v + 80923) % 256
        out[idx] = byte ^ QMC1_STATIC_BOX[box_idx]
    return bytes(out)


def _try_zlib_text(payload: bytes) -> str | None:
    try:
        inflated = zlib.decompress(payload)
        return inflated.decode("utf-8").lstrip("\ufeff")
    except Exception:
        return None


def decrypt_qrc(data: bytes | str) -> str:
    """Decrypt QQ Music QRC lyrics (hex string, raw 3DES+zlib bytes, or QMC1-wrapped local .qrc)."""
    if isinstance(data, str):
        stripped = data.strip()
        if not stripped:
            raise LyricsParseError("QRC 歌词内容为空")
        if "<QrcInfos" in stripped or "LyricContent=" in stripped or stripped.startswith("["):
            return stripped.lstrip("\ufeff")
        compact_hex = "".join(stripped.split())
        try:
            raw = bytes.fromhex(compact_hex)
        except ValueError as exc:
            raise LyricsParseError("无法解析十六进制 QRC 密文") from exc
    else:
        raw = bytes(data)

    if not raw:
        raise LyricsParseError("QRC 歌词内容为空")

    # Plaintext bytes shortcut
    if raw.lstrip().startswith((b"<?xml", b"<QrcInfos", b"[")):
        try:
            return raw.decode("utf-8").lstrip("\ufeff")
        except UnicodeDecodeError:
            pass

    candidates: list[bytes] = [raw]
    if len(raw) > 11:
        unmasked = qmc1_xor(raw)
        if len(unmasked) > 11:
            candidates.append(unmasked[11:])

    for candidate in candidates:
        usable_len = len(candidate) - (len(candidate) % 8)
        if usable_len < 8:
            continue
        aligned = candidate[:usable_len]
        try:
            decrypted = qq_triple_des_crypt(aligned, QRC_KEY, encrypt=False)
        except LyricsParseError:
            continue
        text = _try_zlib_text(decrypted)
        if text is not None:
            return text

    raise LyricsParseError("无法解密 QRC 歌词数据")


def decrypt_krc(data: bytes) -> str:
    """Decrypt Kugou KRC binary payload (krc1 magic header + 16-byte XOR + zlib)."""
    if not isinstance(data, (bytes, bytearray)) or len(data) < 6:
        raise LyricsParseError("KRC 文件内容过短或损坏")
    raw = bytes(data)
    if raw[:4] != b"krc1":
        raise LyricsParseError("无效的 KRC 文件头（缺少 krc1 标识）")

    payload = raw[4:]
    xored = bytes(payload[i] ^ KRC_XOR_KEY[i % len(KRC_XOR_KEY)] for i in range(len(payload)))
    try:
        inflated = zlib.decompress(xored)
    except zlib.error as exc:
        raise LyricsParseError("KRC 歌词解压失败，文件可能已损坏") from exc

    try:
        return inflated.decode("utf-8").lstrip("\ufeff")
    except UnicodeDecodeError as exc:
        raise LyricsParseError("KRC 歌词 UTF-8 解码失败") from exc
