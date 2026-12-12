#!/bin/bash

# Emits an encoded transaction that bids on an entry.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: user_bid_tx.sh <USER_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> <MINIMUM_BID_LAMPORTS> \\
                      <MAXIMUM_BID_LAMPORTS>

EOF
    exit 1
}

USER_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
ENTRY_INDEX=$4
MINIMUM_BID_LAMPORTS=$5
MAXIMUM_BID_LAMPORTS=$6

require "$USER_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$ENTRY_INDEX"
require "$MINIMUM_BID_LAMPORTS"
require "$MAXIMUM_BID_LAMPORTS"

# Set the addresses used below
compute_user_pubkeys

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $USER_PUBKEY                                                                                        \
        program $PROGRAM_PUBKEY                                                                                       \
        account $USER_PUBKEY ws                                                                                       \
        account $ENTRY_PUBKEY w                                                                                       \
        account $BID_MARKER_MINT_PUBKEY w                                                                             \
        account $BID_MARKER_TOKEN_PUBKEY w                                                                            \
        account $BID_PUBKEY w                                                                                         \
        account $AUTHORITY_PUBKEY                                                                                     \
        account $SYSTEM_PROGRAM_PUBKEY                                                                                \
        account $PROGRAM_PUBKEY                                                                                       \
        account $SPL_TOKEN_PROGRAM_PUBKEY                                                                             \
        // Instruction code 11 = Bid //                                                                               \
        u8 11                                                                                                         \
        u64 $MINIMUM_BID_LAMPORTS                                                                                     \
        u64 $MAXIMUM_BID_LAMPORTS
