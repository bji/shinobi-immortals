#!/bin/bash

# Emits an encoded transaction that adds entries to a block.  Assumes that admin is the funding_account.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: admin_add_entries_to_block_tx.sh <ADMIN_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <METAPLEX_METADATA_URI> \\
                                        <SECOND_METAPLEX_METADATA_CREATOR or "none"> <FIRST_ENTRY_INDEX> \\
                                        <SHA_256>...

EOF
    exit 1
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

# The index is counted up from below, so it must be a number that bash and solxact both read the same way
FIRST_ENTRY_INDEX=$(to_decimal "$FIRST_ENTRY_INDEX" "first entry index")

if [ "$SECOND_METAPLEX_METADATA_CREATOR_OR_NONE" = "none" ]; then
    SECOND_METAPLEX_METADATA_CREATOR_OR_NONE="11111111111111111111111111111111"
fi

# Compute entry pubkeys and sha256               
ENTRY_ACCOUNTS=
SHA256_DATA=
ENTRY_INDEX=$FIRST_ENTRY_INDEX
require "$7"
while [ $# -gt 6 ]; do
    compute_entry_pubkeys

    ENTRY_ACCOUNTS="$ENTRY_ACCOUNTS account $ENTRY_PUBKEY w account $ENTRY_MINT_PUBKEY w                              \
                    account $ENTRY_TOKEN_PUBKEY w account $ENTRY_METADATA_PUBKEY w"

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
