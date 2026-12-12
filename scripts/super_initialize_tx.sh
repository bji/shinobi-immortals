#!/bin/bash

# Emits an encoded transaction that initializes a cluster for use with Shinobi Immortals.  The superuser pays for all
# of the accounts that are created, including the reference stake account, which is funded with 2 SOL (see
# REFERENCE_STAKE_ACCOUNT_LAMPORTS in program/inc/constants.h) plus its rent exempt reserve, and which is delegated to
# Shinobi Systems.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: super_initialize_tx.sh <SUPERUSER_PUBKEY> <ADMIN_PUBKEY> <INITIAL_REWARD_BPS>

INITIAL_REWARD_BPS is the annual reward rate, in basis points, that a delegator to Shinobi Systems is estimated to
earn (650 is 6.50% per year), from 100 to 2000.  LevelUp uses it to calibrate the level credit curve until
MeasureRewardRate measures the real rate, which moves the rate from it gradually.

EOF
    exit 1
}

SUPERUSER_PUBKEY=$1
ADMIN_PUBKEY=$2
INITIAL_REWARD_BPS=$3

require "$SUPERUSER_PUBKEY"
require "$ADMIN_PUBKEY"
require "$INITIAL_REWARD_BPS"

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $SUPERUSER_PUBKEY                                                                                   \
        program $PROGRAM_PUBKEY                                                                                       \
        account $SUPERUSER_PUBKEY ws                                                                                  \
        account $STATE_PUBKEY w                                                                                      \
        account $AUTHORITY_PUBKEY w                                                                                   \
        account $KI_MINT_PUBKEY w                                                                                     \
        account $KI_METADATA_PUBKEY w                                                                                 \
        account $BID_MARKER_MINT_PUBKEY w                                                                             \
        account $BID_MARKER_METADATA_PUBKEY w                                                                         \
        account $RENT_SYSVAR_PUBKEY                                                                                   \
        account $SYSTEM_PROGRAM_PUBKEY                                                                                \
        account $SPL_TOKEN_PROGRAM_PUBKEY                                                                             \
        account $METAPLEX_PROGRAM_PUBKEY                                                                              \
        account $REFERENCE_STAKE_PUBKEY w                                                                             \
        account $SHINOBI_SYSTEMS_VOTE_PUBKEY                                                                          \
        account $CLOCK_SYSVAR_PUBKEY                                                                                  \
        account $STAKE_HISTORY_SYSVAR_PUBKEY                                                                          \
        account $STAKE_CONFIG_PUBKEY                                                                                  \
        account $STAKE_PROGRAM_PUBKEY                                                                                 \
        // Instruction code 0 = InitializeData //                                                                     \
        u8 0                                                                                                          \
        // Admin pubkey //                                                                                            \
        pubkey $ADMIN_PUBKEY                                                                                          \
        // Initial reward rate, in basis points //                                                                    \
        u32 $INITIAL_REWARD_BPS
