#pragma once

#include "sha256.h"


// The derivation of program derived addresses, which the SDK uses itself to find the program's addresses (see
// shinobi_immortals/pda.h).
//
// A program derived address is the SHA-256 of its seeds, a bump seed, the program's address, and the bytes
// "ProgramDerivedAddress", which must not be a point on the ed25519 curve (so that no private key can sign for it).
// The bump seed is the highest from 255 down for which that is so.  On chain, the runtime's syscalls compute these;
// off chain, the SDK computes them itself, exactly as the runtime does.
//
// A seed is given as an SI_Bytes (see sha256.h), which has the layout of the Solana C SDK's SolSignerSeed.
//
// This is a private header of the SDK, not part of its interface: it is in src, not inc, so that clients do not see
// it.  The program's own addresses, which are the SDK's interface, are in shinobi_immortals/pda.h.


// The most seeds of a program derived address, and the longest seed (as the runtime allows)
#define SI_MAX_SEEDS 16
#define SI_MAX_SEED_LENGTH 32


#ifdef SI_OFF_CHAIN

// Off chain only: returns true if the 32 bytes at [bytes] are the compressed form of a point on the ed25519 curve,
// exactly as the Solana runtime decides it when deriving program addresses (it uses curve25519-dalek's
// CompressedEdwardsY::decompress).  A compressed point is the little-endian y coordinate, whose top bit is replaced by
// the sign of x. It is a point on the curve if there is an x for that y: if x^2 = (y^2 - 1) / (d y^2 + 1) has a
// solution, which is when the right hand side is zero or a square modulo p.  Since the division is by a nonzero number
// (d y^2 + 1 is never zero, because -1/d is not a square), it is a square exactly when u v is, for u = y^2 - 1 and v =
// d y^2 + 1; and by Euler's criterion, a number is a nonzero square modulo p exactly when raising it to (p - 1) / 2
// gives 1. This mirrors is_on_curve of the Javascript SDK (sdk/js/shinobi_immortals_base.js), whose tests check it
// against the runtime's own.
bool SI_is_on_curve(const uint8_t *bytes);

#endif


// Computes into [result] the program derived address of the [seed_count] seeds at [seeds] (the last of which is
// normally the bump seed) for the program [program_id].  Returns false if there is no such address (the hash is a
// point on the ed25519 curve) or the seeds are not valid (too many, or one too long).
bool SI_create_program_address(const SI_Bytes *seeds, uint64_t seed_count, const SolPubkey *program_id,
                               SolPubkey *result);


// Finds the program derived address of the [seed_count] seeds at [seeds] for the program [program_id]: the address
// of the seeds followed by the highest bump seed, from 255 down, for which there is one.  Sets [result] to the address
// and [bump_seed] to the bump seed (if [bump_seed] is not 0), and returns true; or returns false if there is none.
bool SI_find_program_address(const SI_Bytes *seeds, uint64_t seed_count, const SolPubkey *program_id,
                             SolPubkey *result, uint8_t *bump_seed);


// Finds the address of a program derived address of the Shinobi Immortals program
bool SI_find_self_address(const SI_Bytes *seeds, uint64_t seed_count, SolPubkey *result,
                          uint8_t *bump_seed);
