# Definitions shared by all of the *_tx.sh scripts in this directory.  This is not a script to be run: each of those
# scripts reads it with ".", and must define a function named usage, which prints the script's usage message and exits
# with status 1, before calling require.

# Exit if any command fails
set -e

# The values used by the scripts are expanded unquoted, so that they are split into separate solxact arguments; do not
# also let the shell replace them with the names of matching files
set -f

# Exits with the usage message unless $1 is a single non-empty word.  A value with white space in it would be split
# into several solxact arguments, and so could encode as a different transaction.
function require ()
{
    if [[ -z "$1" || "$1" =~ [[:space:]] ]]; then
        usage
    fi
}

# Prints the whole number $1 without any leading zeros, which would make bash arithmetic read it as octal (010 as 8).
# Exits with an error message if $1 is not a whole number; $2 is what the message calls it.
function to_decimal ()
{
    if [[ ! "$1" =~ ^0*([0123456789]+)$ ]]; then
        echo "Invalid $2: \"$1\" is not a whole number" >&2
        exit 1
    fi
    echo "${BASH_REMATCH[1]}"
}

# Exits with an error message unless the standard input is valid UTF-8; $1 is what the message calls it.  A string that
# was cut short to fit its field can end partway through a multi-byte character, and is then not valid UTF-8.  The
# Metaplex Metadata program refuses such a string.
function check_utf8 ()
{
    # The output encoding does not matter; UTF-16 is used because it cannot represent anything beyond Unicode
    if ! iconv -f UTF-8 -t UTF-16 >/dev/null 2>&1; then
        echo "Invalid $1: not valid UTF-8 (was it cut short partway through a character?)" >&2
        exit 1
    fi
}

# Checks the string in the $3 byte field at offset $2 of the metadata file $1, and exits with an error message if it is
# bad, or may have been cut short to fit the field.  $4 is what the message calls it.
function check_metadata_string ()
{
    local BYTES i END=

    # The field's bytes, in decimal
    BYTES=($(od -An -v -tu1 -j "$2" -N "$3" "$1"))

    # Find the first zero byte, which ends the string.  Every byte after it must be zero too, or else something is wrong
    # with the way that the file was made, and part of the string would not be shown.
    for ((i = 0; i < $3; i++)); do
        if [ "${BYTES[$i]}" -eq 0 ]; then
            END=${END:-$i}
        elif [ -n "$END" ]; then
            echo "Invalid $4: there is more data after the zero byte that ends it" >&2
            exit 1
        fi
    done

    # A string that fills its field looks exactly the same as a longer one that was cut short to fit, so refuse it
    if [ -z "$END" ]; then
        echo "Invalid $4: it fills all $3 bytes, so it may have been cut short; use at most $(($3 - 1)) bytes" >&2
        exit 1
    fi

    # Pipe exactly the string's bytes to the UTF-8 check.  The exit in check_utf8 only ends the pipeline, so exit here.
    dd if="$1" bs=1 skip="$2" count="$END" 2>/dev/null | check_utf8 "$4" || exit 1
}

# Checks the file $1, which must hold the complete metadata of an entry (an SI_EntryMetadata, as defined in
# sdk/c/inc/shinobi_immortals/entry.h), and exits with an error message if any level's name, title, or uri is bad, or may
# have been cut short.  $2 is what the message calls the entry.  The program checks none of this, and metadata cannot
# be changed once its SHA-256 has been added to a block; an Immortal with a bad name or uri could never reach that level.
function check_metadata_file ()
{
    local LEVEL OFFSET

    # The size is that of SI_EntryMetadata: 64 bytes of random numbers, 9 levels of 316 bytes, and a 4 byte reduction
    if [ ! -f "$1" ] || [ $(wc -c < "$1") -ne 2912 ]; then
        echo "Invalid metadata for $2: \"$1\" is not a file of exactly 2912 bytes" >&2
        exit 1
    fi

    for ((LEVEL = 0; LEVEL < 9; LEVEL++)); do
        # Each SI_LevelMetadata has its name at offset 12, its title at 44, and its uri at 84.  Levels are reported as
        # users know them, from 1 to 9.
        OFFSET=$((64 + (LEVEL * 316)))
        check_metadata_string "$1" $((OFFSET + 12)) 32 "$2 level $((LEVEL + 1)) name"
        check_metadata_string "$1" $((OFFSET + 44)) 40 "$2 level $((LEVEL + 1)) title"
        check_metadata_string "$1" $((OFFSET + 84)) 200 "$2 level $((LEVEL + 1)) uri"
    done
}

# Prints the SHA-256, in hex, that an entry is added with: that of the SHA-256 of its metadata, which is in the file $1,
# followed by its salt $2 as 8 little-endian bytes
function compute_entry_sha256 ()
{
    local HEX ESCAPED= i

    # The metadata's SHA-256, then the salt's bytes in reverse order, all in hex
    HEX=$(sha256sum < "$1" | cut -d ' ' -f 1)
    local SALT_HEX
    SALT_HEX=$(printf '%016x' "$2")
    for ((i = 14; i >= 0; i -= 2)); do
        HEX="$HEX${SALT_HEX:$i:2}"
    done

    # Convert the hex to bytes, by way of printf escapes, and hash them
    for ((i = 0; i < ${#HEX}; i += 2)); do
        ESCAPED="$ESCAPED\\x${HEX:$i:2}"
    done
    printf "$ESCAPED" | sha256sum | cut -d ' ' -f 1
}

# The program and the vote account can be overridden by the environment, which is how the tests use their own
if [ -z "$PROGRAM_PUBKEY" ]; then
    PROGRAM_PUBKEY="Shin1cdrR1pmemXZU3yDV3PnQ48SX9UmrtHF4GbKzWG"
fi
if [ -z "$SHINOBI_SYSTEMS_VOTE_PUBKEY" ]; then
    SHINOBI_SYSTEMS_VOTE_PUBKEY="BLADE1qNA1uNjRgER6DtUFf7FU3c1TWLLdpPeEcKatZ2"
fi

# Well known programs and sysvars
      SYSTEM_PROGRAM_PUBKEY="11111111111111111111111111111111"
   SPL_TOKEN_PROGRAM_PUBKEY="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
      SPLATA_PROGRAM_PUBKEY="ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
       STAKE_PROGRAM_PUBKEY="Stake11111111111111111111111111111111111111"
    METAPLEX_PROGRAM_PUBKEY="metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
        CLOCK_SYSVAR_PUBKEY="SysvarC1ock11111111111111111111111111111111"
         RENT_SYSVAR_PUBKEY="SysvarRent111111111111111111111111111111111"
STAKE_HISTORY_SYSVAR_PUBKEY="SysvarStakeHistory1111111111111111111111111"
EPOCH_REWARDS_SYSVAR_PUBKEY="SysvarEpochRewards1111111111111111111111111"
        STAKE_CONFIG_PUBKEY="StakeConfig11111111111111111111111111111111"

# Accounts of which the program has only one.  These, and all of the addresses below, are not pubkeys but formulas that
# solxact computes the pubkeys from, so they cost nothing if they are not used.
               STATE_PUBKEY="pda $PROGRAM_PUBKEY [ u8 1 ]"
           AUTHORITY_PUBKEY="pda $PROGRAM_PUBKEY [ u8 2 ]"
             KI_MINT_PUBKEY="pda $PROGRAM_PUBKEY [ u8 3 ]"
     BID_MARKER_MINT_PUBKEY="pda $PROGRAM_PUBKEY [ u8 7 ]"
     REFERENCE_STAKE_PUBKEY="pda $PROGRAM_PUBKEY [ u8 12 ]"
         KI_METADATA_PUBKEY="pda $METAPLEX_PROGRAM_PUBKEY                                                             \
                                 [ string metadata                                                                    \
                                   pubkey $METAPLEX_PROGRAM_PUBKEY                                                    \
                                   $KI_MINT_PUBKEY ]"
 BID_MARKER_METADATA_PUBKEY="pda $METAPLEX_PROGRAM_PUBKEY                                                             \
                                 [ string metadata                                                                    \
                                   pubkey $METAPLEX_PROGRAM_PUBKEY                                                    \
                                   $BID_MARKER_MINT_PUBKEY ]"

# Each of the following functions sets the addresses that depend on the values it names, which the script must set first

# Sets the addresses of the accounts of a block.  Needs GROUP_NUMBER and BLOCK_NUMBER.
function compute_block_pubkeys ()
{
               BLOCK_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 10                                                                              \
                                   u32 $GROUP_NUMBER                                                                  \
                                   u32 $BLOCK_NUMBER ]"
           WHITELIST_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 9                                                                               \
                                   $BLOCK_PUBKEY ]"
}

# Sets the addresses of the accounts of an entry, and of its block.  Needs GROUP_NUMBER, BLOCK_NUMBER, and ENTRY_INDEX.
function compute_entry_pubkeys ()
{
    compute_block_pubkeys

          ENTRY_MINT_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 4                                                                               \
                                   $BLOCK_PUBKEY                                                                      \
                                   u16 $ENTRY_INDEX ]"
               ENTRY_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 11                                                                              \
                                   $ENTRY_MINT_PUBKEY ]"
         ENTRY_TOKEN_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 5                                                                               \
                                   $ENTRY_MINT_PUBKEY ]"
      ENTRY_METADATA_PUBKEY="pda $METAPLEX_PROGRAM_PUBKEY                                                             \
                                 [ string metadata                                                                    \
                                   pubkey $METAPLEX_PROGRAM_PUBKEY                                                    \
                                   $ENTRY_MINT_PUBKEY ]"
}

# Sets the addresses of the accounts that a user has for an entry, and of the entry and its block.  Needs GROUP_NUMBER,
# BLOCK_NUMBER, ENTRY_INDEX, and USER_PUBKEY.
function compute_user_pubkeys ()
{
    compute_entry_pubkeys

    # The user's associated token account for the entry's mint
   TOKEN_DESTINATION_PUBKEY="pda $SPLATA_PROGRAM_PUBKEY                                                               \
                                 [ pubkey $USER_PUBKEY                                                                \
                                   pubkey $SPL_TOKEN_PROGRAM_PUBKEY                                                   \
                                   $ENTRY_MINT_PUBKEY ]"
    # The user's associated token account for Ki
             USER_KI_PUBKEY="pda $SPLATA_PROGRAM_PUBKEY                                                               \
                                 [ pubkey $USER_PUBKEY                                                                \
                                   pubkey $SPL_TOKEN_PROGRAM_PUBKEY                                                   \
                                   $KI_MINT_PUBKEY ]"
    BID_MARKER_TOKEN_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 8                                                                               \
                                   $ENTRY_MINT_PUBKEY                                                                 \
                                   pubkey $USER_PUBKEY ]"
                 BID_PUBKEY="pda $PROGRAM_PUBKEY                                                                      \
                                 [ u8 6                                                                               \
                                   $BID_MARKER_TOKEN_PUBKEY ]"
}
