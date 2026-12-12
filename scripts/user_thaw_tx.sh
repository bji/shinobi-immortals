#!/bin/bash

# Emits an encoded transaction that thaws the token account holding an entry's token.  This is only needed after a
# destake that left the token account frozen (user_destake_tx.sh with no_thaw).  It must be signed by the owner of the
# token account, and only succeeds if the entry is not staked and the token account is frozen.  The entry cannot be
# staked again until its token account has been thawed.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: user_thaw_tx.sh <USER_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> [<TOKEN_PUBKEY>]

If <TOKEN_PUBKEY> is not provided, it is assumed to be the Associated Token Account.

EOF
    exit 1
}

USER_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
ENTRY_INDEX=$4
TOKEN_PUBKEY=$5

require "$USER_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$ENTRY_INDEX"

# Set the addresses used below
compute_user_pubkeys

# The token account defaults to the user's associated token account for the entry's mint
if [ -z "$TOKEN_PUBKEY" ]; then
    TOKEN_PUBKEY=$TOKEN_DESTINATION_PUBKEY
fi

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $USER_PUBKEY                                                                                        \
        program $PROGRAM_PUBKEY                                                                                       \
        account $BLOCK_PUBKEY                                                                                         \
        account $ENTRY_PUBKEY                                                                                         \
        // The token owner must sign //                                                                               \
        account $USER_PUBKEY s                                                                                        \
        // The token account is writable because it is thawed //                                                      \
        account $TOKEN_PUBKEY w                                                                                       \
        // The entry mint is needed to thaw the token account //                                                      \
        account $ENTRY_MINT_PUBKEY                                                                                    \
        // The program authority, which is the freeze authority of the entry mint //                                  \
        account $AUTHORITY_PUBKEY                                                                                     \
        account $SPL_TOKEN_PROGRAM_PUBKEY                                                                             \
        // Instruction code 15 = Thaw //                                                                              \
        u8 15
