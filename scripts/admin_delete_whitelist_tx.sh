#!/bin/bash

# Emits an encoded transaction that deletes a block's whitelist.  Assumes that admin is the funding_account.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: admin_delete_whitelist_tx.sh <ADMIN_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER>

EOF
    exit 1
}

ADMIN_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3

require "$ADMIN_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"

# Set the addresses used below
compute_block_pubkeys

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $ADMIN_PUBKEY                                                                                       \
        program $PROGRAM_PUBKEY                                                                                       \
        account $STATE_PUBKEY                                                                                        \
        account $ADMIN_PUBKEY ws                                                                                      \
        account $BLOCK_PUBKEY                                                                                         \
        account $WHITELIST_PUBKEY w                                                                                   \
        // Instruction code 7 = DeleteWhitelist //                                                                    \
        u8 7
