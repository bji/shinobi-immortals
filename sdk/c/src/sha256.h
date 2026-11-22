#pragma once

// SHA-256, which the SDK uses itself, to derive program addresses off chain (see derive.h) and to compute the SHA-256
// that an entry is added with (see SI_compute_entry_sha256 in entry.h).  This is a private header of the SDK, not part
// of its interface: it is in src, not inc, so that clients do not see it.

#include "shinobi_immortals/types.h"


// SHA-256 of a sequence of byte strings, concatenated.  On chain, the runtime's sol_sha256 syscall computes it; off
// chain, the SDK's own implementation of FIPS 180-4 does.
//
// The SDK handles only public data, so the implementation is written for clarity, not for resistance to timing
// attacks.


// A byte string: [length] bytes at [bytes].  The same layout as the Solana C SDK's SolBytes and SolSignerSeed.
typedef struct
{
    const uint8_t *bytes;

    uint64_t length;

} SI_Bytes;


// Computes into [result] the SHA-256 of the [count] byte strings at [strings], concatenated
void SI_sha256(const SI_Bytes *strings, uint64_t count, SI_sha256_t *result);
