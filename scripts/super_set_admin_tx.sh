#!/bin/bash

# Emits an encoded transaction that sets the Shinobi Immortals admin pubkey for a cluster

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: super_set_admin_tx.sh <SUPERUSER_PUBKEY> <NEW_ADMIN_PUBKEY>

EOF
    exit 1
}

SUPERUSER_PUBKEY=$1
NEW_ADMIN_PUBKEY=$2

require "$SUPERUSER_PUBKEY"
require "$NEW_ADMIN_PUBKEY"

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $SUPERUSER_PUBKEY                                                                                   \
        program $PROGRAM_PUBKEY                                                                                       \
        account $SUPERUSER_PUBKEY s                                                                                   \
        account $STATE_PUBKEY w                                                                                      \
        // Instruction code 1 = UpdateAdmin //                                                                        \
        u8 1                                                                                                          \
        // Admin pubkey //                                                                                            \
        pubkey $NEW_ADMIN_PUBKEY
