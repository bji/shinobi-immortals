// The implementation of derive.h (a private header of the SDK), which documents each of its functions

#include "derive.h"
#include "shinobi_immortals/id.h"


#ifdef SI_OFF_CHAIN

// Arithmetic modulo the prime p = 2^255 - 19, over which the ed25519 curve is defined: just what the curve check
// needs.  An element is a 256 bit number, as four 64 bit limbs, least significant first, which is kept below 2^256
// (but not necessarily below p) except where it is made canonical.  This uses the 128 bit integers that host compilers
// (gcc and clang) provide.

typedef struct
{
    uint64_t v[4];

} SI_FieldElement;

// p
static const SI_FieldElement SI_FIELD_P = { { 0xffffffffffffffedull, 0xffffffffffffffffull, 0xffffffffffffffffull,
                                              0x7fffffffffffffffull } };

// The constant d of the ed25519 curve -x^2 + y^2 = 1 + d x^2 y^2, which is -121665/121666 modulo p
static const SI_FieldElement SI_FIELD_D = { { 0x75eb4dca135978a3ull, 0x00700a4d4141d8abull, 0x8cc740797779e898ull,
                                              0x52036cee2b6ffe73ull } };

// (p - 1) / 2, the exponent of Euler's criterion
static const SI_FieldElement SI_FIELD_HALF_P_MINUS_1 = { { 0xfffffffffffffff6ull, 0xffffffffffffffffull,
                                                           0xffffffffffffffffull, 0x3fffffffffffffffull } };


// Returns true if [a] >= [b], as 256 bit numbers
static bool field_at_least(const SI_FieldElement *a, const SI_FieldElement *b)
{
    for (int i = 3; i >= 0; i--) {
        if (a->v[i] != b->v[i]) {
            return (a->v[i] > b->v[i]);
        }
    }
    return true;
}


// Reduces [a] (below 2^256, so below 3p) to its canonical value, below p
static void field_canonical(SI_FieldElement *a)
{
    while (field_at_least(a, &SI_FIELD_P)) {
        unsigned __int128 borrow = 0;
        for (int i = 0; i < 4; i++) {
            unsigned __int128 d = ((unsigned __int128) a->v[i]) - SI_FIELD_P.v[i] - borrow;
            a->v[i] = (uint64_t) d;
            borrow = (d >> 64) ? 1 : 0;
        }
    }
}


// Sets [r] to the canonical value of [a] + [b] modulo p
static void field_add(SI_FieldElement *r, const SI_FieldElement *a, const SI_FieldElement *b)
{
    unsigned __int128 carry = 0;
    for (int i = 0; i < 4; i++) {
        carry += ((unsigned __int128) a->v[i]) + b->v[i];
        r->v[i] = (uint64_t) carry;
        carry >>= 64;
    }
    // 2^256 is 38 modulo p, so a carry out of the top limb is worth 38
    while (carry) {
        carry *= 38;
        for (int i = 0; i < 4; i++) {
            carry += r->v[i];
            r->v[i] = (uint64_t) carry;
            carry >>= 64;
        }
    }
    field_canonical(r);
}


// Sets [r] to the canonical value of [a] * [b] modulo p
static void field_multiply(SI_FieldElement *r, const SI_FieldElement *a, const SI_FieldElement *b)
{
    // The full 512 bit product
    uint64_t product[8] = { 0 };
    for (int i = 0; i < 4; i++) {
        unsigned __int128 carry = 0;
        for (int j = 0; j < 4; j++) {
            carry += (((unsigned __int128) a->v[i]) * b->v[j]) + product[i + j];
            product[i + j] = (uint64_t) carry;
            carry >>= 64;
        }
        product[i + 4] = (uint64_t) carry;
    }

    // 2^256 is 38 modulo p, so the top half is worth 38 times as much in the bottom half
    unsigned __int128 carry = 0;
    for (int i = 0; i < 4; i++) {
        carry += ((unsigned __int128) product[i]) + (((unsigned __int128) product[i + 4]) * 38);
        r->v[i] = (uint64_t) carry;
        carry >>= 64;
    }
    while (carry) {
        carry *= 38;
        for (int i = 0; i < 4; i++) {
            carry += r->v[i];
            r->v[i] = (uint64_t) carry;
            carry >>= 64;
        }
    }
    field_canonical(r);
}


// Sets [r] to [base] raised to the power [exponent], modulo p
static void field_power(SI_FieldElement *r, const SI_FieldElement *base, const SI_FieldElement *exponent)
{
    SI_FieldElement result = { { 1, 0, 0, 0 } };
    for (int bit = 255; bit >= 0; bit--) {
        field_multiply(&result, &result, &result);
        if ((exponent->v[bit / 64] >> (bit % 64)) & 1) {
            field_multiply(&result, &result, base);
        }
    }
    *r = result;
}


bool SI_is_on_curve(const uint8_t *bytes)
{
    // Read the little-endian y coordinate, ignoring the top bit (the sign of x), and reduce it modulo p as
    // curve25519-dalek does
    SI_FieldElement y;
    for (int i = 0; i < 4; i++) {
        y.v[i] = 0;
        for (int j = 7; j >= 0; j--) {
            y.v[i] = (y.v[i] << 8) | bytes[(i * 8) + j];
        }
    }
    y.v[3] &= 0x7fffffffffffffffull;
    field_canonical(&y);

    SI_FieldElement y2, u, v, uv, legendre;
    field_multiply(&y2, &y, &y);

    // u = y^2 - 1, as y^2 + (p - 1)
    SI_FieldElement p_minus_1 = SI_FIELD_P;
    p_minus_1.v[0] -= 1;
    field_add(&u, &y2, &p_minus_1);

    // v = d y^2 + 1
    SI_FieldElement one = { { 1, 0, 0, 0 } };
    field_multiply(&v, &SI_FIELD_D, &y2);
    field_add(&v, &v, &one);

    field_multiply(&uv, &u, &v);
    field_power(&legendre, &uv, &SI_FIELD_HALF_P_MINUS_1);

    // The result is 0, 1, or p - 1 (for a non-square)
    return ((legendre.v[1] == 0) && (legendre.v[2] == 0) && (legendre.v[3] == 0) && (legendre.v[0] <= 1));
}

#endif


bool SI_create_program_address(const SI_Bytes *seeds, uint64_t seed_count, const SolPubkey *program_id,
                               SolPubkey *result)
{
    if (seed_count > SI_MAX_SEEDS) {
        return false;
    }
    for (uint64_t i = 0; i < seed_count; i++) {
        if (seeds[i].length > SI_MAX_SEED_LENGTH) {
            return false;
        }
    }

#ifndef SI_OFF_CHAIN
    static_assert(sizeof(SI_Bytes) == sizeof(SolSignerSeed), "SI_Bytes must have the layout of SolSignerSeed");
    return (sol_create_program_address((const SolSignerSeed *) seeds, (int) seed_count, program_id, result) == 0);
#else
    // SHA-256 of the seeds, the program's address, and "ProgramDerivedAddress"
    SI_Bytes strings[SI_MAX_SEEDS + 2];
    for (uint64_t i = 0; i < seed_count; i++) {
        strings[i] = seeds[i];
    }
    strings[seed_count].bytes = program_id->x;
    strings[seed_count].length = sizeof(program_id->x);
    strings[seed_count + 1].bytes = (const uint8_t *) "ProgramDerivedAddress";
    strings[seed_count + 1].length = 21;

    SI_sha256_t hash;
    SI_sha256(strings, seed_count + 2, &hash);

    if (SI_is_on_curve(hash.x)) {
        return false;
    }

    for (unsigned i = 0; i < sizeof(result->x); i++) {
        result->x[i] = hash.x[i];
    }
    return true;
#endif
}


bool SI_find_program_address(const SI_Bytes *seeds, uint64_t seed_count, const SolPubkey *program_id,
                             SolPubkey *result, uint8_t *bump_seed)
{
    if (seed_count >= SI_MAX_SEEDS) {
        return false;
    }

#ifndef SI_OFF_CHAIN
    uint8_t bump;
    if (sol_try_find_program_address((const SolSignerSeed *) seeds, (int) seed_count, program_id, result, &bump)) {
        return false;
    }
    if (bump_seed) {
        *bump_seed = bump;
    }
    return true;
#else
    SI_Bytes with_bump[SI_MAX_SEEDS];
    for (uint64_t i = 0; i < seed_count; i++) {
        with_bump[i] = seeds[i];
    }
    for (int bump = 255; bump >= 0; bump--) {
        uint8_t bump_byte = (uint8_t) bump;
        with_bump[seed_count].bytes = &bump_byte;
        with_bump[seed_count].length = 1;
        if (SI_create_program_address(with_bump, seed_count + 1, program_id, result)) {
            if (bump_seed) {
                *bump_seed = bump_byte;
            }
            return true;
        }
    }
    return false;
#endif
}


bool SI_find_self_address(const SI_Bytes *seeds, uint64_t seed_count, SolPubkey *result,
                          uint8_t *bump_seed)
{
    const SolPubkey program_id = { SI_SELF_PROGRAM_PUBKEY_ARRAY };

    return SI_find_program_address(seeds, seed_count, &program_id, result, bump_seed);
}
