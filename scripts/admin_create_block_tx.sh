#!/bin/bash

set -e

# Values below are expanded unquoted, so that they are split into separate solxact arguments; do not also let the shell
# replace them with the names of matching files
set -f

# Emits an encoded transaction that creates a block.  Assumes that admin is the funding_account.

# Exits with the usage message unless $1 is a single non-empty word.  A value with white space in it would be split
# into several solxact arguments, and so could encode as a different transaction.
function require ()
{
    if [[ -z "$1" || "$1" =~ [[:space:]] ]]; then
        cat <<EOF

Usage: admin_create_block_tx.sh <ADMIN_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> \\
                                <TOTAL_ENTRY_COUNT> <TOTAL_MYSTERY_COUNT> <MYSTERY_PHASE_DURATION> \\
                                <MYSTERY_START_PRICE_LAMPORTS> <REVEAL_PERIOD_DURATION> <MINIMUM_PRICE_LAMPORTS> \\
                                <AUCTION_DURATION> <FINAL_SALE_DURATION> <FINAL_START_PRICE_LAMPORTS> \\
                                <WHITELIST_DURATION>

AUCTION_DURATION is the number of seconds for which each revealed entry is auctioned, or 0 for no auction.
FINAL_SALE_DURATION is, for a block with no auction, the number of seconds over which a revealed entry's price decays
from FINAL_START_PRICE_LAMPORTS to MINIMUM_PRICE_LAMPORTS; it is not used for a block with an auction.

EOF
        exit 1
    fi
}

ADMIN_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
TOTAL_ENTRY_COUNT=$4
TOTAL_MYSTERY_COUNT=$5
MYSTERY_PHASE_DURATION=$6
MYSTERY_START_PRICE_LAMPORTS=$7
REVEAL_PERIOD_DURATION=$8
MINIMUM_PRICE_LAMPORTS=$9
AUCTION_DURATION=${10}
FINAL_SALE_DURATION=${11}
FINAL_START_PRICE_LAMPORTS=${12}
WHITELIST_DURATION=${13}

require "$ADMIN_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$TOTAL_ENTRY_COUNT"
require "$TOTAL_MYSTERY_COUNT"
require "$MYSTERY_PHASE_DURATION"
require "$MYSTERY_START_PRICE_LAMPORTS"
require "$REVEAL_PERIOD_DURATION"
require "$MINIMUM_PRICE_LAMPORTS"
require "$AUCTION_DURATION"
require "$FINAL_SALE_DURATION"
require "$FINAL_START_PRICE_LAMPORTS"
require "$WHITELIST_DURATION"

# Compute program, block, entry, and related pubkeys.  These may not all be valid, depending on input parameters
# to the script, but any that are invalid won't be used by the solxact encode command that follows.

if [ -z "$PROGRAM_PUBKEY" ]; then
        PROGRAM_PUBKEY="Shin1cdrR1pmemXZU3yDV3PnQ48SX9UmrtHF4GbKzWG"
fi
if [ -z "$SHINOBI_SYSTEMS_VOTE_PUBKEY" ]; then
SHINOBI_SYSTEMS_VOTE_PUBKEY="BLADE1qNA1uNjRgER6DtUFf7FU3c1TWLLdpPeEcKatZ2"
fi
      SYSTEM_PROGRAM_PUBKEY="11111111111111111111111111111111"
   SPL_TOKEN_PROGRAM_PUBKEY="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
      SPLATA_PROGRAM_PUBKEY="ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
       STAKE_PROGRAM_PUBKEY="Stake11111111111111111111111111111111111111"
        CLOCK_SYSVAR_PUBKEY="SysvarC1ock11111111111111111111111111111111"
         RENT_SYSVAR_PUBKEY="SysvarRent111111111111111111111111111111111"
    METAPLEX_PROGRAM_PUBKEY="metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
STAKE_HISTORY_SYSVAR_PUBKEY="SysvarStakeHistory1111111111111111111111111"
        STAKE_CONFIG_PUBKEY="StakeConfig11111111111111111111111111111111"
              STATE_PUBKEY="pda $PROGRAM_PUBKEY [ u8 1 ]"
           AUTHORITY_PUBKEY="pda $PROGRAM_PUBKEY [ u8 2 ]"
             KI_MINT_PUBKEY="pda $PROGRAM_PUBKEY [ u8 3 ]"
     BID_MARKER_MINT_PUBKEY="pda $PROGRAM_PUBKEY [ u8 7 ]"
         KI_METADATA_PUBKEY="pda $METAPLEX_PROGRAM_PUBKEY                                                             \
                                 [ string metadata                                                                    \
                                   pubkey $METAPLEX_PROGRAM_PUBKEY                                                    \
                                   $KI_MINT_PUBKEY ]"
 BID_MARKER_METADATA_PUBKEY="pda $METAPLEX_PROGRAM_PUBKEY                                                             \
                                 [ string metadata                                                                    \
                                   pubkey $METAPLEX_PROGRAM_PUBKEY                                                    \
                                   $BID_MARKER_MINT_PUBKEY ]"
               BLOCK_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 10                                                                              \
                                   u32 $GROUP_NUMBER                                                                  \
                                   u32 $BLOCK_NUMBER ]"
           WHITELIST_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 9                                                                               \
                                   $BLOCK_PUBKEY ]"
          ENTRY_MINT_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 4                                                                               \
                                   $BLOCK_PUBKEY                                                                      \
                                   u16 $ENTRY_INDEX ]"
               ENTRY_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 11                                                                              \
                                   $ENTRY_MINT_PUBKEY ]"
         ENTRY_TOKEN_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 5                                                                               \
                                   $ENTRY_MINT_PUBKEY ]"
      ENTRY_METADATA_PUBKEY="pda $METAPLEX_PROGRAM_PUBKEY                                                             \
                                 [ string metadata                                                                    \
                                   pubkey $METAPLEX_PROGRAM_PUBKEY                                                    \
                                   $ENTRY_MINT_PUBKEY ]"
   TOKEN_DESTINATION_PUBKEY="pda $SPLATA_PROGRAM_PUBKEY                                                               \
                                 [ pubkey $USER_PUBKEY                                                                \
                                   pubkey $SPL_TOKEN_PROGRAM_PUBKEY                                                   \
                                   $ENTRY_MINT_PUBKEY ]"
    BID_MARKER_TOKEN_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 8                                                                               \
                                   $ENTRY_MINT_PUBKEY                                                                 \
                                   pubkey $USER_PUBKEY ]"
                 BID_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 6                                                                               \
                                   $BID_MARKER_TOKEN_PUBKEY ]"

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
        u64 $MYSTERY_START_PRICE_LAMPORTS                                                                             \
        u64 $MINIMUM_PRICE_LAMPORTS                                                                                   \
        u64 $FINAL_START_PRICE_LAMPORTS                                                                               \
        u32 $MYSTERY_PHASE_DURATION                                                                                   \
        u32 $REVEAL_PERIOD_DURATION                                                                                   \
        u32 $AUCTION_DURATION                                                                                         \
        u32 $FINAL_SALE_DURATION                                                                                      \
        u32 $WHITELIST_DURATION                                                                                       \
        u16 $TOTAL_ENTRY_COUNT                                                                                        \
        u16 $TOTAL_MYSTERY_COUNT                                                                                      \
        ]
