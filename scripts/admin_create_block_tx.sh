#!/bin/bash

# Emits an encoded transaction that creates a block.  Assumes that admin is the funding_account.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: admin_create_block_tx.sh <ADMIN_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> \\
                                <TOTAL_ENTRY_COUNT> <TOTAL_VEILED_COUNT> <VEILED_PHASE_DURATION> \\
                                <VEILED_START_PRICE_LAMPORTS> <UNVEIL_PERIOD_DURATION> <MINIMUM_PRICE_LAMPORTS> \\
                                <AUCTION_DURATION> <FINAL_SALE_DURATION> <FINAL_START_PRICE_LAMPORTS> \\
                                <WHITELIST_DURATION>

AUCTION_DURATION is the number of seconds for which each unveiled entry is auctioned, or 0 for no auction.
FINAL_SALE_DURATION is, for a block with no auction, the number of seconds over which an unveiled entry's price decays
from FINAL_START_PRICE_LAMPORTS to MINIMUM_PRICE_LAMPORTS; it is not used for a block with an auction.
WHITELIST_DURATION is the number of seconds for which only whitelisted accounts may buy, or 0 for no whitelist.  For
a block with an auction, it must be no more than VEILED_PHASE_DURATION, and must be 0 if TOTAL_VEILED_COUNT is 0; and
the whitelist must have no more entries than TOTAL_VEILED_COUNT.

EOF
    exit 1
}

ADMIN_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
TOTAL_ENTRY_COUNT=$4
TOTAL_VEILED_COUNT=$5
VEILED_PHASE_DURATION=$6
VEILED_START_PRICE_LAMPORTS=$7
UNVEIL_PERIOD_DURATION=$8
MINIMUM_PRICE_LAMPORTS=$9
AUCTION_DURATION=${10}
FINAL_SALE_DURATION=${11}
FINAL_START_PRICE_LAMPORTS=${12}
WHITELIST_DURATION=${13}

require "$ADMIN_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$TOTAL_ENTRY_COUNT"
require "$TOTAL_VEILED_COUNT"
require "$VEILED_PHASE_DURATION"
require "$VEILED_START_PRICE_LAMPORTS"
require "$UNVEIL_PERIOD_DURATION"
require "$MINIMUM_PRICE_LAMPORTS"
require "$AUCTION_DURATION"
require "$FINAL_SALE_DURATION"
require "$FINAL_START_PRICE_LAMPORTS"
require "$WHITELIST_DURATION"

# Set the addresses used below
compute_block_pubkeys

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $ADMIN_PUBKEY                                                                                       \
        program $PROGRAM_PUBKEY                                                                                       \
        account $STATE_PUBKEY                                                                                        \
        account $ADMIN_PUBKEY s                                                                                       \
        account $ADMIN_PUBKEY ws                                                                                      \
        account $BLOCK_PUBKEY w                                                                                       \
        account $SYSTEM_PROGRAM_PUBKEY                                                                                \
        // The whitelist of the block, which must already exist if WHITELIST_DURATION is nonzero //                   \
        account $WHITELIST_PUBKEY                                                                                     \
        // Instruction code 2 = CreateBlock //                                                                        \
        u8 2                                                                                                          \
        // Block Configuration, with no padding: see sdk/c/inc/shinobi_immortals/block.h //                          \
        struct [                                                                                                      \
        u32 $GROUP_NUMBER                                                                                             \
        u32 $BLOCK_NUMBER                                                                                             \
        u64 $VEILED_START_PRICE_LAMPORTS                                                                              \
        u64 $MINIMUM_PRICE_LAMPORTS                                                                                   \
        u64 $FINAL_START_PRICE_LAMPORTS                                                                               \
        u32 $VEILED_PHASE_DURATION                                                                                    \
        u32 $UNVEIL_PERIOD_DURATION                                                                                   \
        u32 $AUCTION_DURATION                                                                                         \
        u32 $FINAL_SALE_DURATION                                                                                      \
        u32 $WHITELIST_DURATION                                                                                       \
        u16 $TOTAL_ENTRY_COUNT                                                                                        \
        u16 $TOTAL_VEILED_COUNT                                                                                       \
        ]
