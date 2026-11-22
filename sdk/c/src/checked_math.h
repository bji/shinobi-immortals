#pragma once

// Checked arithmetic, which the SDK's calculations (calc.c) use, as does the Shinobi Immortals program.  This is a
// private header of the SDK, not part of its interface: it is in src, not inc, so that clients do not see it.
//
// Each function is defined here, static and always inlined, so that every call is inlined (whether the SDK is
// compiled and linked, or included into a single translation unit), and none is an external symbol of a program that
// links the SDK.



// Adds [x] to [y] and returns the result.  The result may have overflowed, and if so, [*overflowed] is set to true;
// otherwise [*overflowed] is unchanged.
static inline __attribute__((always_inline))
uint64_t SI_checked_add(const uint64_t x, const uint64_t y, bool *overflowed)
{
    uint64_t result = x + y;

    // An unsigned sum that wrapped around is less than each of its operands
    if ((result < x) || (result < y)) {
        *overflowed = true;
    }

    return result;
}


// Multiplies [x] by [y] and returns the result.  The result may have overflowed, and if so, [*overflowed] is set to
// true; otherwise [*overflowed] is unchanged.
static inline __attribute__((always_inline))
uint64_t SI_checked_multiply(const uint64_t x, const uint64_t y, bool *overflowed)
{
    // Implemented using the schoolbook multiplication algorithm, on 32 bit halves
    const uint64_t x0 = (uint32_t) x;
    const uint64_t x1 = x >> 32;
    const uint64_t y0 = (uint32_t) y;
    const uint64_t y1 = y >> 32;
    const uint64_t p11 = x1 * y1;
    const uint64_t p01 = x0 * y1;
    const uint64_t p10 = x1 * y0;
    const uint64_t p00 = x0 * y0;

    const uint64_t middle = p10 + (p00 >> 32) + ((uint32_t) p01);

    // Anything above the low 64 bits of the product is an overflow
    if (p11 + (middle >> 32) + (p01 >> 32)) {
        *overflowed = true;
    }

    return (middle << 32) | ((uint32_t) p00);
}


// Saturating subtraction: if [a] is less than [b], returns 0 rather than underflowing; otherwise returns [a] - [b]
static inline __attribute__((always_inline))
uint64_t SI_saturating_sub(uint64_t a, uint64_t b)
{
    if (a <= b) {
        return 0;
    }
    else {
        return a - b;
    }
}
