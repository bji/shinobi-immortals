#!/bin/bash

# Emits an encoded transaction that bids on an entry.
#
# If the user's bid is already the highest bid on the entry, the bid fails unless raise_own_bid is supplied.  This is so
# that a bid that is submitted twice by mistake does not raise the user's own bid.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: user_bid_tx.sh <USER_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> <MINIMUM_BID_LAMPORTS> \\
                      <MAXIMUM_BID_LAMPORTS> [raise_own_bid]

If raise_own_bid is supplied, then the user may raise their own bid if it is already the highest bid; otherwise, such a
bid fails.

EOF
    exit 1
}

USER_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
ENTRY_INDEX=$4
MINIMUM_BID_LAMPORTS=$5
MAXIMUM_BID_LAMPORTS=$6

# The value of the raise_own_bid flag of the instruction data, which is 1 if its argument is supplied.  Anything else
# there forces the usage message.
if [ -z "$7" ]; then
    RAISE_OWN_BID_FLAG=0
elif [ "$7" = "raise_own_bid" ]; then
    RAISE_OWN_BID_FLAG=1
else
    usage
fi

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
        // raise_own_bid flag //                                                                                      \
        u8 $RAISE_OWN_BID_FLAG                                                                                        \
        u64 $MINIMUM_BID_LAMPORTS                                                                                     \
        u64 $MAXIMUM_BID_LAMPORTS
