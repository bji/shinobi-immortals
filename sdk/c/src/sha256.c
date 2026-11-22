// The implementation of sha256.h (a private header of the SDK), which documents each of its functions

#include "sha256.h"


// SHA-256 of a sequence of byte strings, concatenated.  On chain, the runtime's sol_sha256 syscall computes it; off
// chain, the SDK's own implementation of FIPS 180-4 does.
//
// The SDK handles only public data, so the implementation is written for clarity, not for resistance to timing
// attacks.


#ifndef SI_OFF_CHAIN

void SI_sha256(const SI_Bytes *strings, uint64_t count, SI_sha256_t *result)
{
    static_assert(sizeof(SI_Bytes) == sizeof(SolBytes), "SI_Bytes must have the layout of SolBytes");

    sol_sha256((const SolBytes *) strings, count, result->x);
}

#else

// The round constants: the first 32 bits of the fractional parts of the cube roots of the first 64 primes
static const uint32_t SI_SHA256_K[64] =
{
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
};

// The state of a SHA-256 computation
typedef struct
{
    // The hash so far
    uint32_t h[8];

    // The bytes of the block being filled
    uint8_t block[64];

    // The number of bytes in block
    uint32_t block_length;

    // The total number of bytes hashed
    uint64_t total_length;

} SI_Sha256State;


// Rotates the 32 bit [x] right by [n] bits
static inline uint32_t sha256_rotr(uint32_t x, unsigned n)
{
    return (x >> n) | (x << (32 - n));
}


// Processes the 64 byte block in [state]
static void sha256_process_block(SI_Sha256State *state)
{
    // The message schedule: the block as 16 big-endian words, extended to 64
    uint32_t w[64];
    for (unsigned i = 0; i < 16; i++) {
        w[i] = (((uint32_t) state->block[i * 4]) << 24) | (((uint32_t) state->block[(i * 4) + 1]) << 16) |
            (((uint32_t) state->block[(i * 4) + 2]) << 8) | ((uint32_t) state->block[(i * 4) + 3]);
    }
    for (unsigned i = 16; i < 64; i++) {
        uint32_t s0 = sha256_rotr(w[i - 15], 7) ^ sha256_rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = sha256_rotr(w[i - 2], 17) ^ sha256_rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    // The 64 rounds
    uint32_t a = state->h[0], b = state->h[1], c = state->h[2], d = state->h[3];
    uint32_t e = state->h[4], f = state->h[5], g = state->h[6], h = state->h[7];
    for (unsigned i = 0; i < 64; i++) {
        uint32_t s1 = sha256_rotr(e, 6) ^ sha256_rotr(e, 11) ^ sha256_rotr(e, 25);
        uint32_t ch = (e & f) ^ (~e & g);
        uint32_t t1 = h + s1 + ch + SI_SHA256_K[i] + w[i];
        uint32_t s0 = sha256_rotr(a, 2) ^ sha256_rotr(a, 13) ^ sha256_rotr(a, 22);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t t2 = s0 + maj;
        h = g;
        g = f;
        f = e;
        e = d + t1;
        d = c;
        c = b;
        b = a;
        a = t1 + t2;
    }

    // Add the result to the hash
    state->h[0] += a;
    state->h[1] += b;
    state->h[2] += c;
    state->h[3] += d;
    state->h[4] += e;
    state->h[5] += f;
    state->h[6] += g;
    state->h[7] += h;

    state->block_length = 0;
}


// Adds the [length] bytes at [bytes] to the SHA-256 computation in [state]
static void sha256_update(SI_Sha256State *state, const uint8_t *bytes, uint64_t length)
{
    for (uint64_t i = 0; i < length; i++) {
        state->block[state->block_length++] = bytes[i];
        if (state->block_length == 64) {
            sha256_process_block(state);
        }
    }
    state->total_length += length;
}


void SI_sha256(const SI_Bytes *strings, uint64_t count, SI_sha256_t *result)
{
    // The initial hash: the first 32 bits of the fractional parts of the square roots of the first 8 primes
    SI_Sha256State state = { { 0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
                               0x5be0cd19 }, { 0 }, 0, 0 };

    for (uint64_t i = 0; i < count; i++) {
        sha256_update(&state, strings[i].bytes, strings[i].length);
    }

    // The padding: a 1 bit, zero bits up to 8 bytes before the end of a block, and the length in bits, big-endian
    uint64_t bit_length = state.total_length * 8;
    uint8_t one = 0x80;
    sha256_update(&state, &one, 1);
    uint8_t zero = 0;
    while (state.block_length != 56) {
        sha256_update(&state, &zero, 1);
    }
    uint8_t length_bytes[8];
    for (unsigned i = 0; i < 8; i++) {
        length_bytes[i] = (uint8_t) (bit_length >> (56 - (8 * i)));
    }
    sha256_update(&state, length_bytes, 8);

    // The hash, as big-endian words
    for (unsigned i = 0; i < 8; i++) {
        result->x[i * 4] = (uint8_t) (state.h[i] >> 24);
        result->x[(i * 4) + 1] = (uint8_t) (state.h[i] >> 16);
        result->x[(i * 4) + 2] = (uint8_t) (state.h[i] >> 8);
        result->x[(i * 4) + 3] = (uint8_t) state.h[i];
    }
}

#endif
