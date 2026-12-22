#!/bin/bash

# Emits an encoded transaction that performs an entry level up.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: user_level_up_tx.sh <USER_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> <KI_AMOUNT> \\
                           [<STAKE_ACCOUNT_PUBKEY>|none] [<TOKEN_PUBKEY>|none] [<MINIMUM_CREDITS>]

KI_AMOUNT is the most Ki to contribute, in whole Ki: 10 means ten Ki.  Only as much of it as earns level credits is
burned; any more than that would earn nothing, and is neither burned nor required to be in the Ki account.
The contribution earns level credits even if no level threshold is crossed.

If the entry is bound, <STAKE_ACCOUNT_PUBKEY> must be its stake account: the Ki that it has earned is harvested
into the user's Ki account (which is created if it does not exist yet) before the contribution is applied.  If the
entry is not bound, it may be omitted or given as "none".

If <TOKEN_PUBKEY> is not provided, or is "none", it is assumed to be the Associated Token Account.

MINIMUM_CREDITS is the least level credits to accept for the Ki, in tenths of a credit: 15 means 1.5 credits.  If the
Ki would earn fewer, the transaction fails and no Ki is burned.  If it is not provided, any amount is accepted.

EOF
    exit 1
}

USER_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
ENTRY_INDEX=$4
KI_AMOUNT=$5
STAKE_ACCOUNT_PUBKEY=$6
TOKEN_PUBKEY=$7
# 0 accepts any amount of level credits
MINIMUM_CREDITS=${8:-0}

require "$USER_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$ENTRY_INDEX"
require "$KI_AMOUNT"

# Set the addresses used below
compute_user_pubkeys

# The stake account is not used if the entry is not bound; the system program serves as a placeholder
if [ -z "$STAKE_ACCOUNT_PUBKEY" ] || [ "$STAKE_ACCOUNT_PUBKEY" = "none" ]; then
       STAKE_ACCOUNT_PUBKEY=$SYSTEM_PROGRAM_PUBKEY
fi

# The token account defaults to the user's associated token account for the entry's mint
if [ -z "$TOKEN_PUBKEY" ] || [ "$TOKEN_PUBKEY" = "none" ]; then
    TOKEN_PUBKEY=$TOKEN_DESTINATION_PUBKEY
fi

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $USER_PUBKEY                                                                                        \
        program $PROGRAM_PUBKEY                                                                                       \
        // The entry's block, whose block_start_timestamp begins the entry's life span //                             \
        account $BLOCK_PUBKEY                                                                                         \
        account $ENTRY_PUBKEY w                                                                                       \
        // The token owner is writable because it pays for the Ki source account if that has to be created //         \
        account $USER_PUBKEY ws                                                                                       \
        account $TOKEN_PUBKEY                                                                                         \
        account $ENTRY_METADATA_PUBKEY w                                                                              \
        account $USER_KI_PUBKEY w                                                                                      \
        account $KI_MINT_PUBKEY w                                                                                     \
        account $AUTHORITY_PUBKEY                                                                                     \
        account $SPL_TOKEN_PROGRAM_PUBKEY                                                                             \
        account $METAPLEX_PROGRAM_PUBKEY                                                                              \
        account $STAKE_ACCOUNT_PUBKEY                                                                                 \
        account $SYSTEM_PROGRAM_PUBKEY                                                                                \
        account $SPLATA_PROGRAM_PUBKEY                                                                                \
        // The program state, whose reward rate calibrates the level credit curve //                                  \
        account $STATE_PUBKEY                                                                                         \
        // Instruction code 17 = LevelUp //                                                                           \
        u8 17                                                                                                        \
        u64 $KI_AMOUNT                                                                                                \
        // The least level credits to accept, in tenths of a credit //                                                \
        u64 $MINIMUM_CREDITS
