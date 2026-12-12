#!/bin/bash

# Emits an encoded transaction that claims a losing bid.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: user_claim_losing_tx.sh <USER_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> [true]

If true is supplied as the last argument, then the bid marker will be reclaimed.


EOF
    exit 1
}

USER_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
ENTRY_INDEX=$4
RECLAIM_BID_MARKER=$5

require "$USER_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$ENTRY_INDEX"

# Anything other than true is a mistake, which must not silently leave the bid marker unreclaimed
if [ -n "$RECLAIM_BID_MARKER" ] && [ "$RECLAIM_BID_MARKER" != "true" ]; then
    usage
fi

# Set the addresses used below
compute_user_pubkeys

if [ "$RECLAIM_BID_MARKER" = "true" ]; then
    EXTRA_ACCOUNTS="account $BID_MARKER_MINT_PUBKEY w                                                                 \
                    account $BID_MARKER_TOKEN_PUBKEY w                                                                \
                    account $AUTHORITY_PUBKEY                                                                         \
                    account $SPL_TOKEN_PROGRAM_PUBKEY"
else
    EXTRA_ACCOUNTS=
fi


solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $USER_PUBKEY                                                                                        \
        program $PROGRAM_PUBKEY                                                                                       \
        account $USER_PUBKEY ws                                                                                       \
        account $ENTRY_PUBKEY                                                                                         \
        account $BID_PUBKEY w                                                                                         \
        $EXTRA_ACCOUNTS                                                                                               \
        // Instruction code 12 = ClaimLosing //                                                                       \
        u8 12
