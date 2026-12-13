#!/bin/bash

# Emits an encoded transaction that withdraws to the admin the excess lamports of an account that the program
# controls: everything that the account holds beyond what it is required to hold.  The amount is computed by the
# program; there is nothing to specify.  Must be signed by the admin, who is also the fee payer and the recipient of
# the lamports.
#
# The account is named by its type, plus the block and entry numbers for those types that need them:
#
#   state                                The program state account
#   authority                            The authority account.  The purchase prices of veiled entries that have not yet
#                                        been unveiled or refunded are held there in escrow, and are never withdrawn.
#   block <GROUP_NUMBER> <BLOCK_NUMBER>
#   entry <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX>
#   whitelist <GROUP_NUMBER> <BLOCK_NUMBER>

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: admin_withdraw_excess_tx.sh <ADMIN_PUBKEY> state
       admin_withdraw_excess_tx.sh <ADMIN_PUBKEY> authority
       admin_withdraw_excess_tx.sh <ADMIN_PUBKEY> block <GROUP_NUMBER> <BLOCK_NUMBER>
       admin_withdraw_excess_tx.sh <ADMIN_PUBKEY> entry <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX>
       admin_withdraw_excess_tx.sh <ADMIN_PUBKEY> whitelist <GROUP_NUMBER> <BLOCK_NUMBER>

EOF
    exit 1
}

ADMIN_PUBKEY=$1
ACCOUNT_TYPE=$2
GROUP_NUMBER=$3
BLOCK_NUMBER=$4
ENTRY_INDEX=$5

require "$ADMIN_PUBKEY"
require "$ACCOUNT_TYPE"

# Check that the block and entry numbers needed to find an account of the given type were supplied
case "$ACCOUNT_TYPE" in
    state|authority)
        ;;
    block|whitelist)
        require "$GROUP_NUMBER"
        require "$BLOCK_NUMBER"
        ;;
    entry)
        require "$GROUP_NUMBER"
        require "$BLOCK_NUMBER"
        require "$ENTRY_INDEX"
        ;;
    *)
        usage
        ;;
esac

# Set the addresses used below
compute_entry_pubkeys

# Choose the account to withdraw from, and the account type code that the program knows it by
# (SI_WithdrawExcessAccountType in sdk/c/inc/shinobi_immortals/instruction.h)
case "$ACCOUNT_TYPE" in
    state)
        FROM_PUBKEY=$STATE_PUBKEY
        ACCOUNT_TYPE_CODE=0
        ;;
    authority)
        FROM_PUBKEY=$AUTHORITY_PUBKEY
        ACCOUNT_TYPE_CODE=1
        ;;
    block)
        FROM_PUBKEY=$BLOCK_PUBKEY
        ACCOUNT_TYPE_CODE=2
        ;;
    entry)
        FROM_PUBKEY=$ENTRY_PUBKEY
        ACCOUNT_TYPE_CODE=3
        ;;
    whitelist)
        FROM_PUBKEY=$WHITELIST_PUBKEY
        ACCOUNT_TYPE_CODE=4
        ;;
esac

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $ADMIN_PUBKEY                                                                                       \
        program $PROGRAM_PUBKEY                                                                                       \
        account $STATE_PUBKEY                                                                                         \
        account $ADMIN_PUBKEY ws                                                                                      \
        account $FROM_PUBKEY w                                                                                        \
        // Instruction code 8 = WithdrawExcess //                                                                     \
        u8 8                                                                                                          \
        u8 $ACCOUNT_TYPE_CODE
