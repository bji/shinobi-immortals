#!/bin/bash

# Emits an encoded transaction that performs reauthorize on an entry.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: special_reauthorize_tx.sh <FEE_PAYER_PUBKEY> <ADMIN_PUBKEY> <USER_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> \\
                                 <ENTRY_INDEX> <ENTRY_STAKE_ACCOUNT_PUBKEY> <NEW_METADATA_AUTHORITY_PUBKEY> \\
                                 <REAUTHORIZE_METADATA> [<TOKEN_PUBKEY>]

If the entry is staked, its stake account is returned to <USER_PUBKEY>, without harvesting Ki.  It cannot be sent
anywhere else.
<REAUTHORIZE_METADATA> is "true" to also set the Metaplex metadata update authority of the entry to
<NEW_METADATA_AUTHORITY_PUBKEY>, or "false" to only return the entry's stake account without invoking the Metaplex
Metadata program at all.  "false" is only valid for a staked entry, and <NEW_METADATA_AUTHORITY_PUBKEY> is then
ignored.
If <TOKEN_PUBKEY> is not provided, it is assumed to be the Associated Token Account.
If the entry is not staked, then any key can be passed in for <ENTRY_STAKE_ACCOUNT_PUBKEY>, it will be ignored.

EOF
    exit 1
}

FEE_PAYER_PUBKEY=$1
ADMIN_PUBKEY=$2
USER_PUBKEY=$3
GROUP_NUMBER=$4
BLOCK_NUMBER=$5
ENTRY_INDEX=$6
ENTRY_STAKE_ACCOUNT_PUBKEY=$7
NEW_METADATA_AUTHORITY_PUBKEY=$8
REAUTHORIZE_METADATA=$9
TOKEN_PUBKEY=${10}

require "$FEE_PAYER_PUBKEY"
require "$ADMIN_PUBKEY"
require "$USER_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$ENTRY_INDEX"
require "$ENTRY_STAKE_ACCOUNT_PUBKEY"
require "$NEW_METADATA_AUTHORITY_PUBKEY"
require "$REAUTHORIZE_METADATA"

# The reauthorize metadata flag must be exactly "true" or "false"; anything else is a usage error
case "$REAUTHORIZE_METADATA" in
    true|false) ;;
    *) usage ;;
esac

# Set the addresses used below
compute_user_pubkeys

# The token account defaults to the user's associated token account for the entry's mint
if [ -z "$TOKEN_PUBKEY" ]; then
    TOKEN_PUBKEY=$TOKEN_DESTINATION_PUBKEY
fi

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $FEE_PAYER_PUBKEY                                                                                   \
        program $PROGRAM_PUBKEY                                                                                       \
        account $STATE_PUBKEY                                                                                        \
        account $ADMIN_PUBKEY s                                                                                       \
        account $ENTRY_PUBKEY w                                                                                       \
        account $USER_PUBKEY s                                                                                        \
        // The token account is writable because it is thawed if the entry is staked //                               \
        account $TOKEN_PUBKEY w                                                                                       \
        account $ENTRY_METADATA_PUBKEY w                                                                              \
        account $ENTRY_STAKE_ACCOUNT_PUBKEY w                                                                         \
        account $AUTHORITY_PUBKEY                                                                                     \
        account $CLOCK_SYSVAR_PUBKEY                                                                                  \
        account $METAPLEX_PROGRAM_PUBKEY                                                                              \
        account $STAKE_PROGRAM_PUBKEY                                                                                 \
        // The entry mint is writable because its freeze authority is passed on with the metadata authority //        \
        account $ENTRY_MINT_PUBKEY w                                                                                  \
        account $SPL_TOKEN_PROGRAM_PUBKEY                                                                             \
        // Instruction code 22 = Reauthorize //                                                                       \
        u8 22                                                                                                         \
        // Whether or not to reauthorize the Metaplex metadata //                                                     \
        bool $REAUTHORIZE_METADATA                                                                                    \
        pubkey $NEW_METADATA_AUTHORITY_PUBKEY
