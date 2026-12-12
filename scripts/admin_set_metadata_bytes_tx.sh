#!/bin/bash

set -e

# Values below are expanded unquoted, so that they are split into separate solxact arguments; do not also let the shell
# replace them with the names of matching files
set -f

# Emits an encoded transaction that sets metadata bytes within an entry.  Assumes that admin is the funding_account.

# Exits with the usage message unless $1 is a single non-empty word.  A value with white space in it would be split
# into several solxact arguments, and so could encode as a different transaction.
function require ()
{
    if [[ -z "$1" || "$1" =~ [[:space:]] ]]; then
        cat <<EOF

Usage: admin_set_metadata_bytes_tx.sh <ADMIN_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> \\
                                      <DATA_START_INDEX> <BASE64_ENCODED_DATA>

EOF
        exit 1
    fi
}

ADMIN_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
ENTRY_INDEX=$4
DATA_START_INDEX=$5
BASE64_ENCODED_DATA=$6

# Base64 output is often wrapped into lines, so ignore white space
BASE64_ENCODED_DATA=$(printf '%s' "$BASE64_ENCODED_DATA" | tr -d '[:space:]')

require "$ADMIN_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$ENTRY_INDEX"
require "$DATA_START_INDEX"
require "$BASE64_ENCODED_DATA"

# Unquoted base64 data that contains white space arrives as several arguments; do not silently use only the first
if [ $# -gt 6 ]; then
    require ""
fi

# Re-encoding the decoded data must give back exactly what was provided.  This is stricter than checking the exit
# status of base64 -d, which accepts some malformed data.
if [ "$(printf '%s' "$BASE64_ENCODED_DATA" | base64 -d 2>/dev/null | base64 | tr -d '\n')" !=                         \
     "$BASE64_ENCODED_DATA" ]; then
    echo "Invalid base64 data" >&2
    exit 1
fi

# Convert BASE64_ENCODED_DATA into an array of decimal byte values
METADATA_BYTES=($(printf '%s' "$BASE64_ENCODED_DATA" | base64 -d | od -An -tu1 -v))
METADATA_BYTES_COUNT=${#METADATA_BYTES[@]}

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
        account $BLOCK_PUBKEY                                                                                         \
        account $ENTRY_PUBKEY w                                                                                       \
        // Instruction code 4 = SetMetadataBytesData //                                                               \
        u8 4                                                                                                          \
        u16 $DATA_START_INDEX                                                                                         \
        u16 $METADATA_BYTES_COUNT                                                                                     \
        u8 ${METADATA_BYTES[@]}
