#!/bin/bash

# Emits an encoded transaction that reveals block entries.  Assumes that admin is the funding_account.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: admin_reveal_entries_tx.sh <ADMIN_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <FIRST_ENTRY_INDEX> \\
                                  <ENTRY_SALT_U64>...

EOF
    exit 1
}

ADMIN_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
FIRST_ENTRY_INDEX=$4

require "$ADMIN_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$FIRST_ENTRY_INDEX"

# The index is counted up from below, so it must be a number that bash and solxact both read the same way
FIRST_ENTRY_INDEX=$(to_decimal "$FIRST_ENTRY_INDEX" "first entry index")

# Compose entry salt and accounts
ENTRY_ACCOUNTS=
SALT_VALUES=
ENTRY_INDEX=$FIRST_ENTRY_INDEX
require "$5"
while [ $# -gt 4 ]; do
    require "$5"

    # Each salt must be a whole number.  solxact treats some words, such as "none", as data of another kind, so a
    # mistyped value could otherwise be encoded as something other than a salt.
    if [[ ! "$5" =~ ^[0123456789]+$ ]]; then
        echo "Invalid salt for entry $ENTRY_INDEX: \"$5\" is not a whole number" >&2
        exit 1
    fi

    compute_entry_pubkeys

    ENTRY_ACCOUNTS="$ENTRY_ACCOUNTS account $ENTRY_PUBKEY w account $ENTRY_METADATA_PUBKEY w"
    SALT_VALUES="$SALT_VALUES $5"
    shift
    ENTRY_INDEX=$(($ENTRY_INDEX+1))
done

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $ADMIN_PUBKEY                                                                                       \
        program $PROGRAM_PUBKEY                                                                                       \
        account $STATE_PUBKEY                                                                                        \
        account $ADMIN_PUBKEY ws                                                                                      \
        account $BLOCK_PUBKEY w                                                                                       \
        account $AUTHORITY_PUBKEY w                                                                                   \
        account $SYSTEM_PROGRAM_PUBKEY                                                                                \
        account $METAPLEX_PROGRAM_PUBKEY                                                                              \
        $ENTRY_ACCOUNTS                                                                                               \
        // Instruction code 5 = RevealEntriesData //                                                                  \
        u8 5                                                                                                          \
        u16 $FIRST_ENTRY_INDEX                                                                                        \
        u64 $SALT_VALUES
