#!/bin/bash

# Emits an encoded transaction that buys an entry.  Assumes that the user is the funding account.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: user_buy_tx.sh <ADMIN_PUBKEY> <USER_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> <MAX_LAMPORTS>

EOF
    exit 1
}

ADMIN_PUBKEY=$1
USER_PUBKEY=$2
GROUP_NUMBER=$3
BLOCK_NUMBER=$4
ENTRY_INDEX=$5
MAX_LAMPORTS=$6

require "$ADMIN_PUBKEY"
require "$USER_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$ENTRY_INDEX"
require "$MAX_LAMPORTS"

# Set the addresses used below
compute_user_pubkeys

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $USER_PUBKEY                                                                                        \
        program $PROGRAM_PUBKEY                                                                                       \
        // The funding account, which pays the purchase price, and will own the token //                              \
        account $USER_PUBKEY ws                                                                                       \
        account $STATE_PUBKEY                                                                                        \
        account $ADMIN_PUBKEY w                                                                                       \
        account $AUTHORITY_PUBKEY w                                                                                   \
        account $BLOCK_PUBKEY w                                                                                       \
        account $WHITELIST_PUBKEY w                                                                                   \
        account $ENTRY_PUBKEY w                                                                                       \
        account $ENTRY_TOKEN_PUBKEY w                                                                                 \
        account $ENTRY_MINT_PUBKEY                                                                                    \
        account $TOKEN_DESTINATION_PUBKEY w                                                                           \
        account $PROGRAM_PUBKEY                                                                                       \
        account $SPL_TOKEN_PROGRAM_PUBKEY                                                                             \
        account $SPLATA_PROGRAM_PUBKEY                                                                                \
        account $SYSTEM_PROGRAM_PUBKEY                                                                                \
        // Instruction code 9 = Buy //                                                                                \
        u8 9                                                                                                          \
        u64 $MAX_LAMPORTS
