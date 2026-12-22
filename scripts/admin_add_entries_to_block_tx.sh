#!/bin/bash

# Emits an encoded transaction that adds entries to a block.  Assumes that admin is the funding_account.

# Load the definitions shared by these scripts
. "$(dirname "$0")/common.sh" || exit

# Prints the usage message and exits
function usage ()
{
    cat <<EOF

Usage: admin_add_entries_to_block_tx.sh <ADMIN_PUBKEY> <GROUP_NUMBER> <BLOCK_NUMBER> <METAPLEX_METADATA_URI> \\
                                        <SECOND_METAPLEX_METADATA_CREATOR or "none"> <FIRST_ENTRY_INDEX> \\
                                        <METADATA_FILE>:<SALT_U64>...

Each <METADATA_FILE> holds the complete 2912 bytes of an entry's metadata, and <SALT_U64> is the salt that the entry
will be unveiled with.  Every level's name, title, and uri is checked, to ensure that none was cut short to fit its
field, and the entry's SHA-256 is then computed from the metadata and the salt.  Names can be at most 31 bytes, titles
39, and uris 199: one less than the size of the field, since a string that fills its field may have been cut short.

An entry's SHA-256, as 64 hex characters, can be given instead of <METADATA_FILE>:<SALT_U64>, but then its strings
CANNOT BE CHECKED.  Metadata cannot be corrected after the entry has been added.

EOF
    exit 1
}

ADMIN_PUBKEY=$1
GROUP_NUMBER=$2
BLOCK_NUMBER=$3
METAPLEX_METADATA_URI=$4
SECOND_METAPLEX_METADATA_CREATOR_OR_NONE=$5
FIRST_ENTRY_INDEX=$6

require "$ADMIN_PUBKEY"
require "$GROUP_NUMBER"
require "$BLOCK_NUMBER"
require "$METAPLEX_METADATA_URI"
require "$SECOND_METAPLEX_METADATA_CREATOR_OR_NONE"
require "$FIRST_ENTRY_INDEX"

# The program holds the metaplex metadata uri in 200 bytes, so a longer one would not fit.  Count bytes, not characters.
if [ $(printf '%s' "$METAPLEX_METADATA_URI" | wc -c) -gt 200 ]; then
    echo "Invalid metaplex metadata uri: it is longer than 200 bytes" >&2
    exit 1
fi
printf '%s' "$METAPLEX_METADATA_URI" | check_utf8 "metaplex metadata uri" || exit 1

# The index is counted up from below, so it must be a number that bash and solxact both read the same way
FIRST_ENTRY_INDEX=$(to_decimal "$FIRST_ENTRY_INDEX" "first entry index")

if [ "$SECOND_METAPLEX_METADATA_CREATOR_OR_NONE" = "none" ]; then
    SECOND_METAPLEX_METADATA_CREATOR_OR_NONE="11111111111111111111111111111111"
fi

# Compute entry pubkeys and sha256               
ENTRY_ACCOUNTS=
SHA256_DATA=
ENTRY_INDEX=$FIRST_ENTRY_INDEX
require "$7"
while [ $# -gt 6 ]; do
    compute_entry_pubkeys

    ENTRY_ACCOUNTS="$ENTRY_ACCOUNTS account $ENTRY_PUBKEY w account $ENTRY_MINT_PUBKEY w                              \
                    account $ENTRY_TOKEN_PUBKEY w account $ENTRY_METADATA_PUBKEY w"

    ENTRY_SHA256=$7

    # If a metadata file and salt were given, check the metadata's strings, and compute the SHA-256 from them
    if [[ "$7" = *:* ]]; then
        # The salt follows the last colon, so that the file's path may itself contain colons
        METADATA_FILE=${7%:*}
        SALT=${7##*:}

        # The salt must be a whole number that fits in a u64.  Leading zeros are refused, so that it cannot be read as
        # octal.  printf fails if the number is too large.
        if [[ ! "$SALT" =~ ^(0|[123456789][0123456789]*)$ ]] || ! printf '%x' "$SALT" >/dev/null 2>&1; then
            echo "Invalid salt for entry $ENTRY_INDEX: \"$SALT\" is not a whole number that fits in 64 bits" >&2
            exit 1
        fi

        check_metadata_file "$METADATA_FILE" "entry $ENTRY_INDEX"
        ENTRY_SHA256=$(compute_entry_sha256 "$METADATA_FILE" "$SALT")
    fi

    # Each value must be exactly 64 hex characters.  A mistyped value would otherwise give an entry a wrong hash, and
    # that entry could then never be unveiled.
    if [[ ! "$ENTRY_SHA256" =~ ^[0123456789abcdefABCDEF]{64}$ ]]; then
        echo "Invalid SHA-256 for entry $ENTRY_INDEX: \"$ENTRY_SHA256\" is not 64 hex characters" >&2
        exit 1
    fi

    # Add the value's 32 bytes, each converted from 2 hex characters to a decimal number
    for ((i = 0; i < 64; i += 2)); do
        SHA256_DATA="$SHA256_DATA $((16#${ENTRY_SHA256:$i:2}))"
    done
    shift
    ENTRY_INDEX=$(($ENTRY_INDEX+1))
done

solxact encode                                                                                                        \
        encoding c                                                                                                    \
        fee_payer $ADMIN_PUBKEY                                                                                       \
        program $PROGRAM_PUBKEY                                                                                       \
        account $STATE_PUBKEY                                                                                        \
        account $ADMIN_PUBKEY s                                                                                       \
        account $ADMIN_PUBKEY ws                                                                                      \
        account $BLOCK_PUBKEY w                                                                                       \
        account $AUTHORITY_PUBKEY                                                                                     \
        account $SYSTEM_PROGRAM_PUBKEY                                                                                \
        account $SPL_TOKEN_PROGRAM_PUBKEY                                                                             \
        account $METAPLEX_PROGRAM_PUBKEY                                                                              \
        account $RENT_SYSVAR_PUBKEY                                                                                   \
        $ENTRY_ACCOUNTS                                                                                               \
        // Instruction code 3 = AddEntriesToBlockData //                                                              \
        u8 3                                                                                                          \
        c_string 200 "$METAPLEX_METADATA_URI"                                                                         \
        pubkey $SECOND_METAPLEX_METADATA_CREATOR_OR_NONE                                                              \
        u16 $FIRST_ENTRY_INDEX                                                                                        \
        u8 $SHA256_DATA
