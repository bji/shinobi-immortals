#!/bin/bash

# Emits an encoded transaction that brings an entry's epochs_staked up to date, so that it is exact as of the current
# epoch.  Anyone may do this.  If the entry is not staked, this does nothing (its epochs_staked is already exact), and
# the stake account need not be given.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: anyone_update_epochs_staked_tx.sh <FEE_PAYER_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> \\
                                         [<ENTRY_STAKE_ACCOUNT_PUBKEY>|none]

If the entry is staked, <ENTRY_STAKE_ACCOUNT_PUBKEY> must be its stake account.  If the entry is not staked, it may
be omitted or given as "none".

EOF
    exit 1
}

FEE_PAYER_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
ENTRY_INDEX=$4
ENTRY_STAKE_ACCOUNT_PUBKEY=$5

require "$FEE_PAYER_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$ENTRY_INDEX"

# Set the addresses used below
compute_entry_pubkeys

# The stake account is not used if the entry is not staked; the system program serves as a placeholder
if [ -z "$ENTRY_STAKE_ACCOUNT_PUBKEY" ] || [ "$ENTRY_STAKE_ACCOUNT_PUBKEY" = "none" ]; then
       ENTRY_STAKE_ACCOUNT_PUBKEY=$SYSTEM_PROGRAM_PUBKEY
fi

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $FEE_PAYER_PUBKEY                                                                                   \
        program $PROGRAM_PUBKEY                                                                                       \
        account $ENTRY_PUBKEY w                                                                                       \
        account $ENTRY_STAKE_ACCOUNT_PUBKEY                                                                           \
        // Instruction code 20 = UpdateEpochsStaked //                                                                \
        u8 20
