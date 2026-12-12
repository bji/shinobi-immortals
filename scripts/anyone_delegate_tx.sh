#!/bin/bash

# Emits an encoded transaction that delegates the stake account of a staked entry to Shinobi Systems, if it is not
# actively delegated.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: anyone_delegate_tx.sh <FEE_PAYER_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> \\
                             <ENTRY_STAKE_ACCOUNT_PUBKEY>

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
require "$ENTRY_STAKE_ACCOUNT_PUBKEY"

# Set the addresses used below
compute_entry_pubkeys

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $FEE_PAYER_PUBKEY                                                                                   \
        program $PROGRAM_PUBKEY                                                                                       \
        account $BLOCK_PUBKEY                                                                                         \
        account $ENTRY_PUBKEY w                                                                                       \
        account $ENTRY_STAKE_ACCOUNT_PUBKEY w                                                                         \
        account $AUTHORITY_PUBKEY                                                                                     \
        account $CLOCK_SYSVAR_PUBKEY                                                                                  \
        account $STAKE_PROGRAM_PUBKEY                                                                                 \
        account $STAKE_HISTORY_SYSVAR_PUBKEY                                                                          \
        account $SHINOBI_SYSTEMS_VOTE_PUBKEY                                                                          \
        account $STAKE_CONFIG_PUBKEY                                                                                  \
        // Instruction code 19 = Delegate //                                                                          \
        u8 19
