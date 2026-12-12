#!/bin/bash

# Emits an encoded transaction that refunds an entry.  Assumes that the user account is the refund destination account.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: user_refund_tx.sh <USER_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> [<TOKEN_PUBKEY>]

If <TOKEN_PUBKEY> is not provided, it is assumed to be the Associated Token Account.

EOF
    exit 1
}

USER_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
ENTRY_INDEX=$4
# The token account that holds the entry's token; optional, defaulting to the user's associated token account
TOKEN_PUBKEY=$5

require "$USER_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$ENTRY_INDEX"

# Set the addresses used below
compute_user_pubkeys

# If no token account was given, use the user's associated token account for the entry's mint
if [ -z "$TOKEN_PUBKEY" ]; then
    TOKEN_PUBKEY="$TOKEN_DESTINATION_PUBKEY"
fi

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $USER_PUBKEY                                                                                        \
        program $PROGRAM_PUBKEY                                                                                       \
        account $USER_PUBKEY s                                                                                        \
        account $BLOCK_PUBKEY                                                                                         \
        account $ENTRY_PUBKEY w                                                                                       \
        account $AUTHORITY_PUBKEY w                                                                                   \
        // The token account that holds the token of the entry //                                                    \
        account $TOKEN_PUBKEY                                                                                         \
        account $USER_PUBKEY w                                                                                        \
        // Instruction code 10 = Refund //                                                                            \
        u8 10
