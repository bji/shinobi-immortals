#!/bin/bash

# Emits an encoded transaction that binds a stake account to an entry.  The stake account withdrawal authority must be the
# user pubkey.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: user_bind_tx.sh <USER_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> <STAKE_ACCOUNT_PUBKEY> \\
                        [<TOKEN_PUBKEY>]

If <TOKEN_PUBKEY> is not provided, it is assumed to be the Associated Token Account.

EOF
    exit 1
}

USER_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
ENTRY_INDEX=$4
STAKE_ACCOUNT_PUBKEY=$5
TOKEN_PUBKEY=$6

require "$USER_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$ENTRY_INDEX"
require "$STAKE_ACCOUNT_PUBKEY"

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
        account $ENTRY_PUBKEY w                                                                                       \
        // The token owner, which must also be the withdraw authority of the stake account //                         \
        account $USER_PUBKEY s                                                                                        \
        // The token account is writable because it is frozen for as long as the entry is bound //                   \
        account $TOKEN_PUBKEY w                                                                                       \
        account $STAKE_ACCOUNT_PUBKEY w                                                                               \
        account $SHINOBI_SYSTEMS_VOTE_PUBKEY                                                                          \
        account $AUTHORITY_PUBKEY                                                                                     \
        account $CLOCK_SYSVAR_PUBKEY                                                                                  \
        account $STAKE_PROGRAM_PUBKEY                                                                                 \
        account $STAKE_CONFIG_PUBKEY                                                                                  \
        account $STAKE_HISTORY_SYSVAR_PUBKEY                                                                          \
        // The entry mint and the SPL Token program are needed to freeze the token account //                         \
        account $ENTRY_MINT_PUBKEY                                                                                    \
        account $SPL_TOKEN_PROGRAM_PUBKEY                                                                             \
        // Instruction code 13 = Bind  //                                                                             \
        u8 13
