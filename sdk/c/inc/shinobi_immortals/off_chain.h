#pragma once

// The definitions that the Shinobi Immortals C SDK needs off chain (in clients, tools and tests, built for the host).
//
// The SDK uses the Solana C SDK's types (such as SolPubkey), and the standard types (such as bool and uint64_t), but
// includes neither itself: whoever builds with it provides them.  On chain, that is the Solana C SDK: a program
// includes solana_sdk.h before anything of the SDK, as the Shinobi Immortals program's entrypoint.c does.  Off chain
// there is no Solana C SDK, so this header provides them instead, and must be included before anything of the SDK,
// most simply by compiling with "-include shinobi_immortals/off_chain.h".
//
// It also defines SI_OFF_CHAIN, which selects the SDK's off chain implementations (of SHA-256 and of program derived
// addresses, which are syscalls on chain), and leaves out what only a program can use (such as SI_invoke).

#define SI_OFF_CHAIN 1

#include <assert.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// A Solana address: a public key, or a program derived address.  The same layout as the Solana C SDK's SolPubkey.
typedef struct
{
    uint8_t x[32];
} SolPubkey;
