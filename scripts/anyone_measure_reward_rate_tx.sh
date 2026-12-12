#!/bin/bash

# Emits an encoded transaction that measures the reward rate that a delegator to Shinobi Systems earns, using the
# program's reference stake account, and records it in the program state for LevelUp to use.  Anyone may do this.  At
# most one measurement is made per level credit window; if the reference stake account has been deactivated, this
# delegates it to Shinobi Systems again once that is possible.  See program/anyone/anyone_measure_reward_rate.c.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: anyone_measure_reward_rate_tx.sh <FEE_PAYER_PUBKEY> [require_measured]

If "require_measured" is given, the transaction fails if the reward rate has not been measured in the current level
credit window and cannot be measured now.  Otherwise it succeeds, doing whatever it can (it may only take a snapshot
of the reference stake account, or do nothing at all).

EOF
    exit 1
}

FEE_PAYER_PUBKEY=$1
REQUIRE_MEASURED=$2

require "$FEE_PAYER_PUBKEY"

# The require_measured flag of the instruction data: 1 if asked for, 0 otherwise
case "$REQUIRE_MEASURED" in
    "")
        REQUIRE_MEASURED=0
        ;;
    require_measured)
        REQUIRE_MEASURED=1
        ;;
    *)
        usage
        ;;
esac

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $FEE_PAYER_PUBKEY                                                                                   \
        program $PROGRAM_PUBKEY                                                                                       \
        account $STATE_PUBKEY w                                                                                       \
        account $REFERENCE_STAKE_PUBKEY w                                                                             \
        account $AUTHORITY_PUBKEY                                                                                     \
        account $CLOCK_SYSVAR_PUBKEY                                                                                  \
        account $STAKE_HISTORY_SYSVAR_PUBKEY                                                                          \
        account $EPOCH_REWARDS_SYSVAR_PUBKEY                                                                          \
        account $SHINOBI_SYSTEMS_VOTE_PUBKEY                                                                          \
        account $STAKE_CONFIG_PUBKEY                                                                                  \
        account $STAKE_PROGRAM_PUBKEY                                                                                 \
        // Instruction code 21 = MeasureRewardRate //                                                                 \
        u8 21                                                                                                         \
        // require_measured //                                                                                        \
        u8 $REQUIRE_MEASURED
