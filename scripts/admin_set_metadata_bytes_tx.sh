#!/bin/bash

# Emits an encoded transaction that sets metadata bytes within an entry.  Assumes that admin is the funding_account.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: admin_set_metadata_bytes_tx.sh <ADMIN_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> \\
                                      <DATA_START_INDEX> <BASE64_ENCODED_DATA>

EOF
    exit 1
}

ADMIN_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
ENTRY_INDEX=$4
DATA_START_INDEX=$5
BASE64_ENCODED_DATA=$6

# Base64 output is often wrapped into lines, so ignore white space
BASE64_ENCODED_DATA=$(printf '%s' "$BASE64_ENCODED_DATA" | tr -d '[:space:]')

require "$ADMIN_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$ENTRY_INDEX"
require "$DATA_START_INDEX"
require "$BASE64_ENCODED_DATA"

# Unquoted base64 data that contains white space arrives as several arguments; do not silently use only the first
if [ $# -gt 6 ]; then
    usage
fi

# Re-encoding the decoded data must give back exactly what was provided.  This is stricter than checking the exit
# status of base64 -d, which accepts some malformed data.
if [ "$(printf '%s' "$BASE64_ENCODED_DATA" | base64 -d 2>/dev/null | base64 | tr -d '\n')" !=                         \
     "$BASE64_ENCODED_DATA" ]; then
    echo "Invalid base64 data" >&2
    exit 1
fi

# Convert BASE64_ENCODED_DATA into an array of decimal byte values
METADATA_BYTES=($(printf '%s' "$BASE64_ENCODED_DATA" | base64 -d | od -An -tu1 -v))
METADATA_BYTES_COUNT=${#METADATA_BYTES[@]}

# Set the addresses used below
compute_entry_pubkeys

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $ADMIN_PUBKEY                                                                                       \
        program $PROGRAM_PUBKEY                                                                                       \
        account $STATE_PUBKEY                                                                                        \
        account $ADMIN_PUBKEY s                                                                                       \
        account $BLOCK_PUBKEY                                                                                         \
        account $ENTRY_PUBKEY w                                                                                       \
        // Instruction code 4 = SetMetadataBytesData //                                                               \
        u8 4                                                                                                          \
        u16 $DATA_START_INDEX                                                                                         \
        u16 $METADATA_BYTES_COUNT                                                                                     \
        u8 ${METADATA_BYTES[@]}
