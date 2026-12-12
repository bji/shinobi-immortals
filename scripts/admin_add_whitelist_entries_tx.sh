#!/bin/bash

# Emits an encoded transaction that adds whitelist entries to the whitelist of a block.  Assumes that admin is the
# funding_account.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: admin_add_whitelist_entries_tx.sh <ADMIN_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <PUBKEY_TO_WHITELIST>...

EOF
    exit 1
}

ADMIN_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3

# Compose whitelist pubkey list
WHITELIST_PUBKEYS=
WHITELIST_PUBKEYS_COUNT=0
require "$4"
while [ $# -gt 3 ]; do
    require "$4"
    WHITELIST_PUBKEYS="$WHITELIST_PUBKEYS pubkey $4"
    WHITELIST_PUBKEYS_COUNT=$(($WHITELIST_PUBKEYS_COUNT+1))
    shift
done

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
        account $ADMIN_PUBKEY s                                                                                       \
        account $ADMIN_PUBKEY ws                                                                                      \
        account $BLOCK_PUBKEY                                                                                         \
        account $WHITELIST_PUBKEY w                                                                                   \
        account $SYSTEM_PROGRAM_PUBKEY                                                                                \
        // Instruction code 6 = AddWhitelistEntries //                                                                \
        u8 6                                                                                                          \
        u16 $WHITELIST_PUBKEYS_COUNT                                                                                  \
        $WHITELIST_PUBKEYS
