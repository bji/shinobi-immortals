#!/bin/bash

set -e

# Values below are expanded unquoted, so that they are split into separate solxact arguments; do not also let the shell
# replace them with the names of matching files
set -f

# Emits an encoded transaction that adds entries to a block.  Assumes that admin is the funding_account.

# Exits with the usage message unless $1 is a single non-empty word.  A value with white space in it would be split
# into several solxact arguments, and so could encode as a different transaction.
function require ()
{
    if [[ -z "$1" || "$1" =~ [[:space:]] ]]; then
        cat <<EOF

Usage: admin_add_entries_to_block_tx.sh <ADMIN_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <METAPLEX_METADATA_URI> \\
                                        <SECOND_METAPLEX_METADATA_CREATOR or "none"> <FIRST_ENTRY_INDEX> \\
                                        <SHA_256>...

EOF
        exit 1
    fi
}

ADMIN_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
METAPLEX_METADATA_URI=$4
SECOND_METAPLEX_METADATA_CREATOR_OR_NONE=$5
FIRST_ENTRY_INDEX=$6

require "$ADMIN_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$METAPLEX_METADATA_URI"
require "$SECOND_METAPLEX_METADATA_CREATOR_OR_NONE"
require "$FIRST_ENTRY_INDEX"

if [ "$SECOND_METAPLEX_METADATA_CREATOR_OR_NONE" = "none" ]; then
    SECOND_METAPLEX_METADATA_CREATOR_OR_NONE="11111111111111111111111111111111"
fi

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

# Compute entry pubkeys and sha256               
ENTRY_ACCOUNTS=
SHA256_DATA=
ENTRY_INDEX=$FIRST_ENTRY_INDEX
require "$7"
while [ $# -gt 6 ]; do
    MINT_PUBKEY="pda $PROGRAM_PUBKEY [ u8 4 $BLOCK_PUBKEY u16 $ENTRY_INDEX ]"
    ENTRY_PUBKEY="pda $PROGRAM_PUBKEY [ u8 11 $MINT_PUBKEY ]"
    TOKEN_PUBKEY="pda $PROGRAM_PUBKEY [ u8 5 $MINT_PUBKEY ]"
    METADATA_PUBKEY="pda $METAPLEX_PROGRAM_PUBKEY [ string metadata pubkey $METAPLEX_PROGRAM_PUBKEY                   \
                                                    $MINT_PUBKEY ]"
    
    ENTRY_ACCOUNTS="$ENTRY_ACCOUNTS account $ENTRY_PUBKEY w account $MINT_PUBKEY w account $TOKEN_PUBKEY w            \
                    account $METADATA_PUBKEY w"

    # Each value must be exactly 64 hex characters.  A mistyped value would otherwise give an entry a wrong hash, and
    # that entry could then never be revealed.
    if [[ ! "$7" =~ ^[0123456789abcdefABCDEF]{64}$ ]]; then
        echo "Invalid SHA-256 for entry $ENTRY_INDEX: \"$7\" is not 64 hex characters" >&2
        exit 1
    fi

    # Add the value's 32 bytes, each converted from 2 hex characters to a decimal number
    for ((i = 0; i < 64; i += 2)); do
        SHA256_DATA="$SHA256_DATA $((16#${7:$i:2}))"
    done
    shift
    ENTRY_INDEX=$(($ENTRY_INDEX+1))
done

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $ADMIN_PUBKEY                                                                                       \
        program $PROGRAM_PUBKEY                                                                                       \
        account $STATE_PUBKEY                                                                                        \
        account $ADMIN_PUBKEY s                                                                                       \
        account $ADMIN_PUBKEY ws                                                                                      \
        account $BLOCK_PUBKEY w                                                                                       \
        account $AUTHORITY_PUBKEY                                                                                     \
        account $SYSTEM_PROGRAM_PUBKEY                                                                                \
        account $SPL_TOKEN_PROGRAM_PUBKEY                                                                             \
        account $METAPLEX_PROGRAM_PUBKEY                                                                              \
        account $RENT_SYSVAR_PUBKEY                                                                                   \
        $ENTRY_ACCOUNTS                                                                                               \
        // Instruction code 3 = AddEntriesToBlockData //                                                              \
        u8 3                                                                                                          \
        c_string 200 "$METAPLEX_METADATA_URI"                                                                         \
        pubkey $SECOND_METAPLEX_METADATA_CREATOR_OR_NONE                                                              \
        u16 $FIRST_ENTRY_INDEX                                                                                        \
        u8 $SHA256_DATA
