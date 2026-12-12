#!/bin/bash

# Prints the requested account as JSON to stdout.  Errors are printed to stderr.  The exit code is:
#   0 if the account was shown
#   1 if it could not be shown: it does not exist, or its contents are not valid, or the arguments are not valid
#   2 if an RPC request failed, in which case nothing is known about the account

# This script uses bash features (function, local -a, [[ =~ ]], ${var:0:1}, +=), so it must be run by bash

function usage_exit ()
{
    # Everything that is not the requested JSON goes to stderr
    cat >&2 <<EOF
Usage: show.sh [-u <RPC_SPECIFIER>] state
       show.sh [-u <RPC_SPECIFIER>] authority
       show.sh [-u <RPC_SPECIFIER>] block <GROUP_NUMBER> <BLOCK_NUMBER>
       show.sh [-u <RPC_SPECIFIER>] entry <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX>
       show.sh [-u <RPC_SPECIFIER>] bid <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX> <BIDDER_PUBKEY>
       show.sh [-u <RPC_SPECIFIER>] whitelist <GROUP_NUMBER> <BLOCK_NUMBER>
       show.sh [-u <RPC_SPECIFIER>] metaplex <GROUP_NUMBER> <BLOCK_NUMBER> <ENTRY_INDEX>

RPC_SPECIFIER, if provided, is either a URL, or a mnemonic:
l, localhost : http://localhost:8899
d, devnet : https://api.devnet.solana.com
t, testnet : https://api.testnet.solana.com
m, mainnet : https://api.mainnet-beta.solana.com

If RPC_SPECIFIER is not provided, the default is "mainnet".
EOF
    exit 1
}

function pda ()
{
    solxact pda "$@" | cut -d . -f 1
}

function normalize_float ()
{
    local float=$1

    while [ "${float%%0}" != "$float" ]; do
        float="${float%%0}"
    done

    if [ "${float%%.}" != "$float" ]; then
        float="${float%%.}"
    fi

    if [ -z "$float" ]; then
        echo "0"
    elif [ "${float:0:1}" = "." ]; then
        echo "0$float"
    else
        echo $float
    fi
}

# Prints $1 lamports as SOL.  The decimal point is placed by editing the string of digits, because arithmetic would fail
# for values of 2^63 and above, which bash treats as negative.
function to_sol ()
{
    local lamports=$1

    # Pad to at least 10 digits, so that there is always a digit before the decimal point
    while [ ${#lamports} -lt 10 ]; do
        lamports="0$lamports"
    done

    # The last 9 digits are the fractional part
    local whole=${lamports%?????????}

    normalize_float "$whole.${lamports#$whole}"
}

# Prints the reward rate $1, which is a fraction of 2^32, in basis points, to 10 decimal places
function to_reward_rate_bps ()
{
    local value=$(($1*10000))
    local whole=$(($value/4294967296))

    # Long division, 5 decimal places at a time, because 10 at once would overflow 64 bits
    local remainder=$((($value%4294967296)*100000))
    local high=$(($remainder/4294967296))
    local low=$((($remainder%4294967296)*100000/4294967296))

    normalize_float `printf '%d.%05d%05d' $whole $high $low`
}

function to_bool ()
{
    local value=$1

    if [ "0$value" -ne 0 ]; then
        echo true
    else
        echo false
    fi
}

# Prints the whole number of seconds $1 as days, hours, minutes, and seconds
function to_duration ()
{
    local T=$1
    local D=$((T/60/60/24))
    local H=$((T/60/60%24))
    local M=$((T/60%60))
    local S=$((T%60))

    (($D > 0)) && printf '%d day%s ' $D $((($D > 1)) && echo s)
    (($D+$H > 0)) && printf '%d hr%s ' $H $((($H > 1)) && echo s)
    (($D+$H+$M > 0)) && printf '%d min%s ' $M $((($M > 1)) && echo s)

    printf '%d.00 sec' $S
}

function to_timestamp ()
{
    local now=`date -u +%s`

    local timestamp=$1

    # POSIX date cannot print a given timestamp, so jq does it, in local time
    echo -n `jq -nr "$timestamp | strflocaltime(\"%a %b %e %H:%M:%S %Z %Y\")"` "("

    if [ "0$timestamp" -gt "0$now" ]; then
        echo -n "in "
        echo -n `to_duration $(($timestamp-$now))`
    else
        echo -n `to_duration $(($now-$timestamp))`
        echo -n " ago"
    fi

    echo -n ")"
}

function bit_bool ()
{
    local value=$1
    local bit=$2

    to_bool $(($value & $((1 << $bit))))
}

# Prints the bytes given as arguments, each a decimal number, as a Base58 string
function to_base58 ()
{
    local alphabet=123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz
    local result=
    # The Base58 digits of the number that the bytes make up, least significant first
    local -a digits=()
    local byte
    local carry
    local i

    # Each leading zero byte is represented by a 1
    while [ "$1" = 0 ]; do
        result+=1
        shift
    done

    for byte in "$@"; do
        # Multiply the number by 256 and add the byte, carrying from each digit to the next
        carry=$byte
        for ((i = 0; i < ${#digits[@]}; i++)); do
            carry=$((carry+digits[i]*256))
            digits[i]=$((carry%58))
            carry=$((carry/58))
        done
        # Whatever is left over becomes new digits
        while ((carry > 0)); do
            digits[${#digits[@]}]=$((carry%58))
            carry=$((carry/58))
        done
    done

    # Print the most significant digit first
    for ((i = ${#digits[@]}-1; i >= 0; i--)); do
        result+=${alphabet:${digits[i]}:1}
    done

    echo "$result"
}

# Makes the JSON-RPC call $2 with JSON params $3 to the RPC server $1, and prints the response.  If there is no
# valid response, prints the reason to stderr and returns 2.
function rpc_call ()
{
    local url=$1
    local method=$2
    local params=$3
    # These are declared separately from their assignments because "local" would replace the assigned command's status
    local response
    local message

    # -sS: no progress meter, but curl still explains its own failures on stderr
    response=$(curl -sS --connect-timeout 10 --max-time 30 "$url" -X POST -H "Content-Type: application/json"        \
                    -d '{"jsonrpc":"2.0","id":1,"method":"'"$method"'","params":'"$params"'}')
    if [ $? -ne 0 ]; then
        echo "RPC request $method to $url failed" >&2
        return 2
    fi

    # A usable response is a JSON object that has a result (which may be null) and no error
    if ! echo "$response" | jq -e 'type == "object" and has("result") and (.error == null)' >/dev/null 2>&1; then
        message=$(echo "$response" | jq -r '.error.message // empty' 2>/dev/null)
        echo "RPC request $method to $url failed: ${message:-invalid response}" >&2
        return 2
    fi

    echo "$response"
}

# The following functions return nonzero if the RPC request fails.  They are run in subshells, so they cannot exit
# the script themselves: every caller must check for failure, for example with "|| exit".

# Prints the base64 data of the account $2, or nothing if the account does not exist.  If $3 is given, only the $4
# bytes of data at offset $3 are loaded.
function get_account_data ()
{
    local RPC_URL=$1
    local ACCOUNT_PUBKEY=$2
    local DATA_OFFSET=$3
    local DATA_LEN=$4
    local DATA_SLICE=
    local response

    if [ -n "$DATA_OFFSET" ]; then
        DATA_SLICE="\"dataSlice\":{\"offset\":$DATA_OFFSET,\"length\":$DATA_LEN},"
    fi

    response=$(rpc_call "$RPC_URL" getAccountInfo "[\"$ACCOUNT_PUBKEY\",{$DATA_SLICE\"encoding\":\"base64\"}]") || return

    echo "$response" | jq -r ".result.value.data[0] // empty"
}

# Given base64 data $3 (as loaded by get_account_data), prints the $2 bytes at offset $1 as decimal numbers
function get_data_bytes ()
{
    local offset=$1
    local length=$2

    echo "$3" | base64 -d | od -An -j$offset -N$length -tu1 -v
}

# Given base64 data $3 (as loaded by get_account_data), prints the unsigned little endian number of $2 bytes at offset
# $1, or nothing if there is no data there.  The bytes are read one at a time and combined here, because od reads
# larger numbers in the byte order of the host.
function get_data_uint ()
{
    local bytes=`get_data_bytes $1 $2 "$3"`
    local value=0
    local shift=0
    local byte

    [ -z "$bytes" ] && return

    for byte in $bytes; do
        value=$((value | (byte << shift)))
        shift=$((shift+8))
    done

    # %u because bash numbers are signed, so u64 values of 2^63 and above are negative here
    printf '%u' $value
}

# Given base64 data $2 (as loaded by get_account_data), returns the numeric u8 value at offset $1
function get_data_u8 ()
{
    get_data_uint $1 1 "$2"
}

# Given base64 data $2 (as loaded by get_account_data), returns the numeric u16 value at offset $1
function get_data_u16 ()
{
    get_data_uint $1 2 "$2"
}

# Given base64 data $2 (as loaded by get_account_data), returns the numeric u32 value at offset $1
function get_data_u32 ()
{
    get_data_uint $1 4 "$2"
}

# Given base64 data $2 (as loaded by get_account_data), returns the numeric u64 value at offset $1
function get_data_u64 ()
{
    get_data_uint $1 8 "$2"
}

# Given base64 data $2 (as loaded by get_account_data), returns the bool value at offset $1
function get_data_bool ()
{
    local bv=`get_data_u8 $1 "$2"`

    if [ "0$bv" -eq 0 ]; then
        echo false
    else
        echo true
    fi
}

# Given base64 data $2 (as loaded by get_account_data), returns the pubkey value at offset $1 (as Base58 string)
function get_data_pubkey ()
{
    # Not quoted, so that each byte is a separate argument
    to_base58 `get_data_bytes $1 32 "$2"`
}

# Given base64 data $2 (as loaded by get_account_data), returns the SHA-256 value at offset $1 (as hex)
function get_data_sha256 ()
{
    local offset=$1
    echo "$2" | base64 -d | od -An -j$offset -N32 -tx1 -v | tr -d '[:space:]'
}

# Data is piped in, and printed as a JSON string, including its quotes
function to_json_string ()
{
    jq -Rs .
}

# Given base64 data $3 (as loaded by get_account_data), prints the string at offset $1, of at most $2 bytes, as a JSON
# string
function get_data_string ()
{
    local offset=$1
    local max_length=$2
    # dd always reports its transfer counts on stderr, so that is discarded
    echo "$3" | base64 -d | dd bs=1 count=$max_length skip=$offset 2>/dev/null | tr -d '\0' | to_json_string
}

# Prints the number of lamports held by the account $2, or nothing if the account does not exist
function get_account_lamports ()
{
    local RPC_URL=$1
    local ACCOUNT_PUBKEY=$2
    local response

    # Request a zero length slice of the account's data, since only its lamports are wanted
    response=$(rpc_call "$RPC_URL" getAccountInfo                                                                     \
                        "[\"$ACCOUNT_PUBKEY\",{\"dataSlice\":{\"offset\":0,\"length\":0},\"encoding\":\"base64\"}]") || return

    echo "$response" | jq -r ".result.value.lamports // empty"
}

# Prints the rent exempt minimum, in lamports, of an account with $2 bytes of data
function get_rent_exempt_minimum ()
{
    local RPC_URL=$1
    local DATA_LEN=$2
    local response

    response=$(rpc_call "$RPC_URL" getMinimumBalanceForRentExemption "[$DATA_LEN]") || return

    echo "$response" | jq -r ".result"
}

# Prints the excess of an account that holds $1 lamports and is required to hold $2 lamports: the amount that the
# WithdrawExcess instruction would withdraw from it, which is zero if it holds no more than is required
function to_excess ()
{
    local lamports=$1
    local required=$2

    if [ "$lamports" -gt "$required" ]; then
        echo $(($lamports-$required))
    else
        echo 0
    fi
}

RPC_URL=https://api.mainnet-beta.solana.com

if [ "$1" = "-u" ]; then
    shift
    if [ -z "$1" ]; then
        usage_exit
    fi
    case $1 in
        l | localhost) RPC_URL=http://localhost:8899 ;;
        d | devnet) RPC_URL=https://api.devnet.solana.com ;;
        t | testnet) RPC_URL=https://api.testnet.solana.com ;;
        m | mainnet) ;;
        *) RPC_URL=$1 ;;
    esac
    shift
fi

if [ -z "$PROGRAM_PUBKEY" ]; then
    PROGRAM_PUBKEY=Shin1cdrR1pmemXZU3yDV3PnQ48SX9UmrtHF4GbKzWG
fi

# Compute pubkeys

      SYSTEM_PROGRAM_PUBKEY="11111111111111111111111111111111"
   SPL_TOKEN_PROGRAM_PUBKEY="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
      SPLATA_PROGRAM_PUBKEY="ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
       STAKE_PROGRAM_PUBKEY="Stake11111111111111111111111111111111111111"
        CLOCK_SYSVAR_PUBKEY="SysvarC1ock11111111111111111111111111111111"
         RENT_SYSVAR_PUBKEY="SysvarRent111111111111111111111111111111111"
    METAPLEX_PROGRAM_PUBKEY="metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
STAKE_HISTORY_SYSVAR_PUBKEY="SysvarStakeHistory1111111111111111111111111"
        STAKE_CONFIG_PUBKEY="StakeConfig11111111111111111111111111111111"
              STATE_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 1 ]`
           AUTHORITY_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 2 ]`
             KI_MINT_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 3 ]`
     BID_MARKER_MINT_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 7 ]`
     REFERENCE_STAKE_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 12 ]`
         KI_METADATA_PUBKEY=`pda $METAPLEX_PROGRAM_PUBKEY                                                             \
                                 [ string metadata                                                                    \
                                   pubkey $METAPLEX_PROGRAM_PUBKEY                                                    \
                                   pubkey $KI_MINT_PUBKEY ]`
 BID_MARKER_METADATA_PUBKEY=`pda $METAPLEX_PROGRAM_PUBKEY                                                             \
                                 [ string metadata                                                                    \
                                   pubkey $METAPLEX_PROGRAM_PUBKEY                                                    \
                                   pubkey $BID_MARKER_MINT_PUBKEY ]`

case $1 in

    state)

        shift

        if [ -n "$1" ]; then
            usage_exit
        fi

        ACCOUNT_DATA=`get_account_data $RPC_URL $STATE_PUBKEY` || exit

        if [ -z "$ACCOUNT_DATA" ]; then
            echo "State account does not exist" >&2
            exit 1
        fi

        ACCOUNT_TYPE=`get_data_u32 0 "$ACCOUNT_DATA"`

        if [ "0$ACCOUNT_TYPE" -ne 1 ]; then
            echo "Invalid account type: $ACCOUNT_TYPE" >&2
            exit 1
        fi

        # State is 72 bytes: the account type, the admin pubkey, the reward rate (u32), the window in which it was last
        # measured (u64), and the reference stake account snapshot: its delegated stake (u64), epoch (u64) and epoch
        # start timestamp (i64)
        if [ "$(echo "$ACCOUNT_DATA" | base64 -d | wc -c)" -ne 72 ]; then
            echo "State account has invalid size; expected 72" >&2
            exit 1
        fi

        ADMIN_PUBKEY=`get_data_pubkey 4 "$ACCOUNT_DATA"`

        # The reward rate, as a fraction of 2^32 per year
        REWARD_RATE=`get_data_u32 36 "$ACCOUNT_DATA"`
        REWARD_RATE_WINDOW=`get_data_u64 40 "$ACCOUNT_DATA"`
        SNAPSHOT_STAKE=`get_data_u64 48 "$ACCOUNT_DATA"`
        SNAPSHOT_EPOCH=`get_data_u64 56 "$ACCOUNT_DATA"`
        SNAPSHOT_EPOCH_START_TIMESTAMP=`get_data_u64 64 "$ACCOUNT_DATA"`

        # Load everything else that is needed before printing anything, so that an RPC failure never leaves partial JSON
        REFERENCE_DATA=`get_account_data $RPC_URL $REFERENCE_STAKE_PUBKEY` || exit
        REFERENCE_LAMPORTS=`get_account_lamports $RPC_URL $REFERENCE_STAKE_PUBKEY` || exit

        echo -n '{"state_account":"'$STATE_PUBKEY'","admin_pubkey":"'$ADMIN_PUBKEY'",'

        # The reward rate (set by Initialize, then updated by MeasureRewardRate) is shown both as stored, and in basis
        # points (with its fractional part), and as LevelUp uses it: rounded to the nearest basis point
        echo -n '"reward_rate":'$REWARD_RATE','
        echo -n '"reward_rate_bps":'`to_reward_rate_bps $REWARD_RATE`','
        echo -n '"level_up_reward_bps":'$((($REWARD_RATE*10000+2147483648)/4294967296))','
        echo -n '"reward_rate_window":'$REWARD_RATE_WINDOW','

        # The snapshot of the reference stake account that the next measurement is made from; a stake of zero means
        # that there is none
        if [ "0$SNAPSHOT_STAKE" -eq 0 ]; then
            echo -n '"snapshot":null,'
        else
            echo -n '"snapshot":{"stake":'`to_sol $SNAPSHOT_STAKE`',"epoch":'$SNAPSHOT_EPOCH','
            echo -n '"epoch_start_timestamp":"'`to_timestamp $SNAPSHOT_EPOCH_START_TIMESTAMP`'"},'
        fi

        # The reference stake account itself: its balance, and, if it is delegated, its delegation.  A stake account
        # in the Stake state (2) holds, after the 4 byte state and the 120 byte Meta, the voter pubkey (offset 124),
        # the delegated stake (156), the activation epoch (164), and the deactivation epoch (172).
        echo -n '"reference_stake":{"account":"'$REFERENCE_STAKE_PUBKEY'",'
        if [ -z "$REFERENCE_DATA" ]; then
            echo '"exists":false}}'
        else
            echo -n '"balance":'`to_sol $REFERENCE_LAMPORTS`','
            if [ "0`get_data_u32 0 "$REFERENCE_DATA"`" -eq 2 ]; then
                echo -n '"voter":"'`get_data_pubkey 124 "$REFERENCE_DATA"`'",'
                echo -n '"delegated_stake":'`to_sol \`get_data_u64 156 "$REFERENCE_DATA"\``','
                echo -n '"activation_epoch":'`get_data_u64 164 "$REFERENCE_DATA"`','
                DEACTIVATION_EPOCH=`get_data_u64 172 "$REFERENCE_DATA"`
                if [ "$DEACTIVATION_EPOCH" = "18446744073709551615" ]; then
                    echo '"deactivation_epoch":null}}'
                else
                    echo '"deactivation_epoch":'$DEACTIVATION_EPOCH'}}'
                fi
            else
                echo '"delegated":false}}'
            fi
        fi
    ;;

    authority)

        shift

        if [ -n "$1" ]; then
            usage_exit
        fi

        ACCOUNT_DATA=`get_account_data $RPC_URL $AUTHORITY_PUBKEY` || exit

        if [ -z "$ACCOUNT_DATA" ]; then
            echo "Authority account does not exist" >&2
            exit 1
        fi

        ACCOUNT_DATA_LEN=`echo "$ACCOUNT_DATA" | base64 -d | wc -c`

        # Authority is 16 bytes: the account type, 4 bytes of padding, and the total of mystery escrow lamports
        if [ $ACCOUNT_DATA_LEN -ne 16 ]; then
            echo "Authority account has invalid size $ACCOUNT_DATA_LEN, expected 16" >&2
            exit 1
        fi

        ACCOUNT_TYPE=`get_data_u32 0 "$ACCOUNT_DATA"`

        if [ "0$ACCOUNT_TYPE" -ne 6 ]; then
            echo "Invalid account type: $ACCOUNT_TYPE" >&2
            exit 1
        fi

        # The total purchase price of all mysteries that have been bought and not yet revealed or refunded
        ESCROW_LAMPORTS=`get_data_u64 8 "$ACCOUNT_DATA"`

        # Everything that the account holds
        LAMPORTS=`get_account_lamports $RPC_URL $AUTHORITY_PUBKEY` || exit

        # The rent exempt minimum of the account
        RENT_LAMPORTS=`get_rent_exempt_minimum $RPC_URL $ACCOUNT_DATA_LEN` || exit

        # The account is required to hold its rent exempt minimum plus the escrow; the admin can withdraw the rest
        # with the WithdrawExcess instruction
        EXCESS_LAMPORTS=`to_excess $LAMPORTS $(($RENT_LAMPORTS+$ESCROW_LAMPORTS))`

        echo -n '{"authority_pubkey":"'$AUTHORITY_PUBKEY'",'

        echo -n '"balance":'`to_sol $LAMPORTS`','

        echo -n '"rent_exempt_minimum":'`to_sol $RENT_LAMPORTS`','

        echo -n '"mystery_escrow":'`to_sol $ESCROW_LAMPORTS`','

        echo '"withdrawable_excess":'`to_sol $EXCESS_LAMPORTS`'}'
    ;;

    block)

        shift
        
        if [ -z "$1" -o -z "$2" -o -n "$3" ]; then
            usage_exit
        fi

        BLOCK_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 10 u32 $1 $2 ]`

        ACCOUNT_DATA=`get_account_data $RPC_URL $BLOCK_PUBKEY` || exit

        if [ -z "$ACCOUNT_DATA" ]; then
            echo "Block account $1 $2 does not exist" >&2
            exit 1
        fi

        ACCOUNT_DATA_LEN=`echo "$ACCOUNT_DATA" | base64 -d | wc -c`

        # The Block structure (sdk/c/inc/shinobi_immortals/block.h) is 96 bytes, followed by the entries added bitmap
        if [ $ACCOUNT_DATA_LEN -lt 96 ]; then
            echo "Block account has invalid size $ACCOUNT_DATA_LEN, expected at least 96" >&2
            exit 1
        fi

        ACCOUNT_TYPE=`get_data_u32 0 "$ACCOUNT_DATA"`

        if [ "0$ACCOUNT_TYPE" -ne 2 ]; then
            echo "Invalid account type: $ACCOUNT_TYPE" >&2
            exit 1
        fi

        echo -n '{'

        echo -n '"block_pubkey":"'$BLOCK_PUBKEY'",'

        # The configuration (BlockConfiguration) starts at offset 8, its fields ordered so that it has no padding: the
        # group and block numbers, the three u64 prices, the other u32 values, and the two u16 counts
        echo -n '"configuration":{'
        
        echo -n '"group_number":'`get_data_u32 8 "$ACCOUNT_DATA"`','

        echo -n '"block_number":'`get_data_u32 12 "$ACCOUNT_DATA"`','

        TOTAL_ENTRY_COUNT=`get_data_u16 60 "$ACCOUNT_DATA"`
        
        echo -n '"total_entry_count":'$TOTAL_ENTRY_COUNT','

        MYSTERY_COUNT=`get_data_u16 62 "$ACCOUNT_DATA"`

        echo -n '"total_mystery_count":'$MYSTERY_COUNT','

        if [ "0$MYSTERY_COUNT" -ne 0 ]; then
            echo -n '"mystery_phase_duration":'`get_data_u32 40 "$ACCOUNT_DATA"`','

            echo -n '"mystery_start_price":'`to_sol \`get_data_u64 16 "$ACCOUNT_DATA"\``','
        fi
        
        DURATION=`get_data_u32 44 "$ACCOUNT_DATA"`
        
        echo -n '"reveal_period_duration":'$DURATION','
        
        echo -n '"reveal_period_duration_display":"'`to_duration $DURATION`'",'
        
        echo -n '"minimum_price":'`to_sol \`get_data_u64 24 "$ACCOUNT_DATA"\``','

        # A nonzero auction duration means that the block's revealed entries are auctioned for that long; zero means
        # that there is no auction, and they are instead sold at a price that decays over the final sale duration
        DURATION=`get_data_u32 48 "$ACCOUNT_DATA"`

        echo -n '"auction_duration":'$DURATION','

        echo -n '"auction_duration_display":"'`to_duration $DURATION`'",'

        DURATION=`get_data_u32 52 "$ACCOUNT_DATA"`

        echo -n '"final_sale_duration":'$DURATION','

        echo -n '"final_sale_duration_display":"'`to_duration $DURATION`'",'

        echo -n '"final_start_price":'`to_sol \`get_data_u64 32 "$ACCOUNT_DATA"\``','

        WHITELIST_DURATION=`get_data_u32 56 "$ACCOUNT_DATA"`
        
        echo -n '"whitelist_duration":'$WHITELIST_DURATION','
        
        echo -n '"whitelist_duration_display":"'`to_duration $WHITELIST_DURATION`'"'

        echo -n '},'

        echo -n '"added_entries_count":'`get_data_u16 64 "$ACCOUNT_DATA"`','

        BLOCK_START_TIMESTAMP=`get_data_u64 72 "$ACCOUNT_DATA"`

        echo -n '"block_start_timestamp":'$BLOCK_START_TIMESTAMP','

        if [ "0$BLOCK_START_TIMESTAMP" -ne 0 ]; then
            echo -n '"block_start_timestamp_display":"'`to_timestamp $BLOCK_START_TIMESTAMP`'",'
        fi

        if [ "0$MYSTERY_COUNT" -ne 0 ]; then
        
            echo -n '"mysteries_sold_count":'`get_data_u16 80 "$ACCOUNT_DATA"`','

            TIMESTAMP=`get_data_u64 88 "$ACCOUNT_DATA"`

            echo -n '"mystery_phase_end_timestamp":'$TIMESTAMP','

            if [ "0$TIMESTAMP" -ne 0 ]; then
                echo -n '"mystery_phase_end_timestamp_display":"'`to_timestamp $TIMESTAMP`'",'
            fi
        fi

        # There is no block-wide auction end: each entry's auction starts when that entry is revealed, and can be
        # extended by late bids, so the auction end is shown per entry (see "show.sh entry")

        echo -n '"entries_added":['

        # Skip to the entries added bitmap
        BITMAP_BYTES=`echo "$ACCOUNT_DATA" | base64 -d | od -An -j96 -tu1 -v`

        N=0
        COMMA=
        for byte in $BITMAP_BYTES; do
            [ $N -eq "0$TOTAL_ENTRY_COUNT" ] && break;
            [ -n "$COMMA" ] && echo -n ,;
            COMMA=1
            echo -n `bit_bool $byte 0`
            [ $((N+1)) -eq "0$TOTAL_ENTRY_COUNT" ] && break;
            [ -n "$COMMA" ] && echo -n ,;
            echo -n `bit_bool $byte 1`
            [ $((N+2)) -eq "0$TOTAL_ENTRY_COUNT" ] && break;
            [ -n "$COMMA" ] && echo -n ,;
            echo -n `bit_bool $byte 2`
            [ $((N+3)) -eq "0$TOTAL_ENTRY_COUNT" ] && break;
            [ -n "$COMMA" ] && echo -n ,;
            echo -n `bit_bool $byte 3`
            [ $((N+4)) -eq "0$TOTAL_ENTRY_COUNT" ] && break;
            [ -n "$COMMA" ] && echo -n ,;
            echo -n `bit_bool $byte 4`
            [ $((N+5)) -eq "0$TOTAL_ENTRY_COUNT" ] && break;
            [ -n "$COMMA" ] && echo -n ,;
            echo -n `bit_bool $byte 5`
            [ $((N+6)) -eq "0$TOTAL_ENTRY_COUNT" ] && break;
            [ -n "$COMMA" ] && echo -n ,;
            echo -n `bit_bool $byte 6`
            [ $((N+7)) -eq "0$TOTAL_ENTRY_COUNT" ] && break;
            [ -n "$COMMA" ] && echo -n ,;
            echo -n `bit_bool $byte 7`
            N=$(($N+8))
        done

        echo ']}'
    ;;

    entry)

        shift
        
        if [ -z "$1" -o -z "$2" -o -z "$3" -o -n "$4" ]; then
            usage_exit
        fi

        BLOCK_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 10 u32 $1 $2 ]`

        MINT_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 4 pubkey $BLOCK_PUBKEY u16 $3 ]`

        ENTRY_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 11 pubkey $MINT_PUBKEY ]`

        ACCOUNT_DATA=`get_account_data $RPC_URL $ENTRY_PUBKEY` || exit

        if [ -z "$ACCOUNT_DATA" ]; then
            echo "Entry account $1 $2 $3 does not exist" >&2
            exit 1
        fi

        ACCOUNT_DATA_LEN=`echo "$ACCOUNT_DATA" | base64 -d | wc -c`

        if [ $ACCOUNT_DATA_LEN -ne 3192 ]; then
            echo "Entry account has invalid size $ACCOUNT_DATA_LEN, expected 3192" >&2
            exit 1
        fi

        ACCOUNT_TYPE=`get_data_u32 0 "$ACCOUNT_DATA"`

        if [ "0$ACCOUNT_TYPE" -ne 3 ]; then
            echo "Invalid account type: $ACCOUNT_TYPE" >&2
            exit 1
        fi

        echo -n '{"entry_pubkey":"'$ENTRY_PUBKEY'",'

        echo -n '"block_pubkey":"'`get_data_pubkey 4 "$ACCOUNT_DATA"`'",'

        echo -n '"group_number":'`get_data_u32 36 "$ACCOUNT_DATA"`','
        
        echo -n '"block_number":'`get_data_u32 40 "$ACCOUNT_DATA"`','

        echo -n '"entry_index":'`get_data_u16 44 "$ACCOUNT_DATA"`','

        echo -n '"mint_pubkey":"'`get_data_pubkey 46 "$ACCOUNT_DATA"`'",'

        echo -n '"token_pubkey":"'`get_data_pubkey 78 "$ACCOUNT_DATA"`'",'

        echo -n '"metaplex_metadata_pubkey":"'`get_data_pubkey 110 "$ACCOUNT_DATA"`'",'

        echo -n '"minimum_price":'`to_sol \`get_data_u64 144 "$ACCOUNT_DATA"\``','

        ENTRY_HAS_AUCTION=`get_data_u8 152 "$ACCOUNT_DATA"`

        echo -n '"has_auction":'`to_bool $ENTRY_HAS_AUCTION`','

        # The entry's own duration, which late bids extend
        ENTRY_DURATION=`get_data_u32 156 "$ACCOUNT_DATA"`

        echo -n '"duration":'$ENTRY_DURATION','

        echo -n '"non_auction_start_price":'`to_sol \`get_data_u64 160 "$ACCOUNT_DATA"\``','

        echo -n '"reveal_sha256":"'`get_data_sha256 168 "$ACCOUNT_DATA"`'",'

        TIMESTAMP=`get_data_u64 200 "$ACCOUNT_DATA"`

        echo -n '"reveal_timestamp":'$TIMESTAMP','

        if [ "0$TIMESTAMP" -ne 0 ]; then
            echo -n '"reveal_timestamp_display":"'`to_timestamp $TIMESTAMP`'",'

            # An entry's auction starts when the entry is revealed and lasts for the entry's duration (which includes
            # any extensions from late bids)
            if [ "0$ENTRY_HAS_AUCTION" -ne 0 ]; then
                TIMESTAMP_SECONDS=$(($TIMESTAMP+$ENTRY_DURATION))
                echo -n '"auction_end_timestamp":'$TIMESTAMP_SECONDS','
                echo -n '"auction_end_timestamp_display":"'`to_timestamp $TIMESTAMP_SECONDS`'",'
            fi
        fi

        echo -n '"purchase_price":'`to_sol \`get_data_u64 208 "$ACCOUNT_DATA"\``','

        echo -n '"refund_awarded":'`to_bool \`get_data_u8 216 "$ACCOUNT_DATA"\``','

        # Set once the entry's metadata has been reauthorized to another program; the entry is then retired
        echo -n '"reauthorized":'`to_bool \`get_data_u8 217 "$ACCOUNT_DATA"\``','

        echo -n '"auction":{'
        
        echo -n '"highest_bid":'`to_sol \`get_data_u64 224 "$ACCOUNT_DATA"\``

        PUBKEY=`get_data_pubkey 232 "$ACCOUNT_DATA"`

        if [ "$PUBKEY" != "11111111111111111111111111111111" ]; then
            echo -n ',"winning_bid_pubkey":"'$PUBKEY'"'
        fi

        echo -n '},"owned":{'

        PUBKEY=`get_data_pubkey 264 "$ACCOUNT_DATA"`

        if [ "$PUBKEY" != "11111111111111111111111111111111" ]; then
            echo -n '"stake_account":"'`get_data_pubkey 264 "$ACCOUNT_DATA"`'",'
        fi

        echo -n '"last_harvest_ki_stake":'`to_sol \`get_data_u64 296 "$ACCOUNT_DATA"\``

        echo -n '},'

        echo -n '"level":'`get_data_u8 304 "$ACCOUNT_DATA"`','

        # Level up progress: the 5 day window in which Ki was last contributed, the whole Ki contributed in that window,
        # and all of the level credits ever earned, in tenths of a credit
        echo -n '"most_recent_ki_applied_window":'`get_data_u64 3152 "$ACCOUNT_DATA"`','
        echo -n '"ki_applied_this_window":'`get_data_u64 3160 "$ACCOUNT_DATA"`','
        echo -n '"total_level_credits":'`get_data_u64 3168 "$ACCOUNT_DATA"`','

        # Whole epochs staked with stake active at Shinobi Systems, as last counted, and the epoch counted up to
        echo -n '"epochs_staked":'`get_data_u64 3176 "$ACCOUNT_DATA"`','
        echo -n '"epochs_staked_counted_to_epoch":'`get_data_u64 3184 "$ACCOUNT_DATA"`','

        echo -n '"metadata":{'

        echo -n '"random":['

        # The 16 random values: the first 15 followed by commas, then the last
        for ((i = 0; i <= 14; i++)); do
            echo -n `get_data_u32 $(($i*4+308)) "$ACCOUNT_DATA"`','
        done

        echo -n `get_data_u32 368 "$ACCOUNT_DATA"`'],"level_metadata":['

        for ((i = 0; i <= 8; i++)); do
            OFFSET=$(($i*308+372))
            echo -n '{"form":'`get_data_u32 $(($OFFSET+0)) "$ACCOUNT_DATA"`','

            echo -n '"skill":'`get_data_u8 $(($OFFSET+4)) "$ACCOUNT_DATA"`','

            echo -n '"ki_factor":'`get_data_u32 $(($OFFSET+8)) "$ACCOUNT_DATA"`','

            echo -n '"name":'"$(get_data_string $(($OFFSET+12)) 32 "$ACCOUNT_DATA")"','

            echo -n '"title":'"$(get_data_string $(($OFFSET+44)) 32 "$ACCOUNT_DATA")"','

            echo -n '"uri":'"$(get_data_string $(($OFFSET+76)) 200 "$ACCOUNT_DATA")"','

            echo -n '"uri_contents_sha256":"'`get_data_sha256 $(($OFFSET+276)) "$ACCOUNT_DATA"`'"'

            echo -n '}'

            if [ $i -lt 8 ]; then
                echo -n ','
            fi
        done            

        # The fraction, of UINT32_MAX, by which Ki harvests are reduced per day of the entry's life span
        echo -n '],"ki_harvest_reduction_per_day":'`get_data_u32 3144 "$ACCOUNT_DATA"`

        echo '}}'

    ;;

    bid)

        shift

        if [ -z "$1" -o -z "$2" -o -z "$3" -o -z "$4" -o -n "$5" ]; then
            usage_exit
        fi

        USER_PUBKEY=`solxact pubkey $4`

        BLOCK_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 10 u32 $1 $2 ]`

        MINT_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 4 pubkey $BLOCK_PUBKEY u16 $3 ]`

        BID_MARKER_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 8 pubkey $MINT_PUBKEY pubkey $USER_PUBKEY ]`

        BID_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 6 pubkey $BID_MARKER_PUBKEY ]`

        ACCOUNT_DATA=`get_account_data $RPC_URL $BID_PUBKEY` || exit

        if [ -z "$ACCOUNT_DATA" ]; then
            echo "Bid account $1 $2 $3 for pubkey $4 does not exist" >&2
            exit 1
        fi

        ACCOUNT_DATA_LEN=`echo "$ACCOUNT_DATA" | base64 -d | wc -c`

        if [ "0$ACCOUNT_DATA_LEN" -ne 68 ]; then
            echo "Bid account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        ACCOUNT_TYPE=`get_data_u32 0 "$ACCOUNT_DATA"`

        if [ "0$ACCOUNT_TYPE" -ne 4 ]; then
            echo "Invalid account type: $ACCOUNT_TYPE" >&2
            exit 1
        fi

        BID_MINT_PUBKEY=`get_data_pubkey 4 "$ACCOUNT_DATA"`

        BIDDER_PUBKEY=`get_data_pubkey 36 "$ACCOUNT_DATA"`

        # Everything that the bid account holds.  This is at least the bid, but can be more, since anyone can transfer
        # lamports to the account.
        BID_LAMPORTS=`get_account_lamports $RPC_URL $BID_PUBKEY` || exit

        # The bid account does not record the amount that was bid, but the entry does, for the highest bid only
        ENTRY_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 11 pubkey $MINT_PUBKEY ]`

        ENTRY_DATA=`get_account_data $RPC_URL $ENTRY_PUBKEY` || exit

        # 3 is AccountType_Entry
        if [ -z "$ENTRY_DATA" ] || [ "0`get_data_u32 0 "$ENTRY_DATA"`" -ne 3 ]; then
            echo "Entry account $1 $2 $3 does not exist or is invalid" >&2
            exit 1
        fi

        if [ "`get_data_pubkey 232 "$ENTRY_DATA"`" = "$BID_PUBKEY" ]; then
            IS_HIGHEST_BID=true
            BID_AMOUNT=`to_sol \`get_data_u64 224 "$ENTRY_DATA"\``
        else
            IS_HIGHEST_BID=false
            BID_AMOUNT=null
        fi

        echo -n '{"mint_pubkey":"'$BID_MINT_PUBKEY'",'

        echo -n '"bidder_pubkey":"'$BIDDER_PUBKEY'",'

        echo -n '"is_highest_bid":'$IS_HIGHEST_BID','

        # null if this is not the highest bid, since the amount is then not recorded on chain
        echo -n '"bid_amount":'$BID_AMOUNT','

        echo -n '"balance":'`to_sol $BID_LAMPORTS`'}'

    ;;
    
    whitelist)

        shift
        
        if [ -z "$1" -o -z "$2" -o -n "$3" ]; then
            usage_exit
        fi

        BLOCK_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 10 u32 $1 $2 ]`

        WHITELIST_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 9 pubkey $BLOCK_PUBKEY ]`
        
        ACCOUNT_DATA=`get_account_data $RPC_URL $WHITELIST_PUBKEY` || exit

        if [ -z "$ACCOUNT_DATA" ]; then
            echo "Whitelist account for $1 $2 does not exist" >&2
            exit 1
        fi

        ACCOUNT_DATA_LEN=`echo "$ACCOUNT_DATA" | base64 -d | wc -c`

        if [ $ACCOUNT_DATA_LEN -ne 9608 ]; then
            echo "Whitelist account has invalid size $ACCOUNT_DATA_LEN, expected 9608" >&2
            exit 1
        fi

        ACCOUNT_TYPE=`get_data_u32 0 "$ACCOUNT_DATA"`

        if [ "0$ACCOUNT_TYPE" -ne 5 ]; then
            echo "Invalid account type: $ACCOUNT_TYPE" >&2
            exit 1
        fi

        LIST_COUNT=`get_data_u16 4 "$ACCOUNT_DATA"`

        # A count of 0 is valid: a whitelist empties out as its entries are used by purchases
        if [ "0$LIST_COUNT" -gt 300 ]; then
            echo "Invalid list count: $LIST_COUNT" >&2
            exit 1
        fi

        echo -n '{'

        echo -n '"block_pubkey":"'$BLOCK_PUBKEY'",'
        
        echo -n '"whitelist_pubkey":"'$WHITELIST_PUBKEY'",'

        echo -n '"whitelisted_pubkeys":['

        # (A loop rather than seq, so that a count of 0 prints nothing everywhere)
        i=1
        while [ $i -le $LIST_COUNT ]; do
            if [ $i -gt 1 ]; then
                echo -n ","
            fi
            echo -n '"'`get_data_pubkey $((32*$i-26)) "$ACCOUNT_DATA"`'"'
            i=$(($i+1))
        done

        echo -n ']}'
    ;;

    metaplex)

        shift
        
        if [ -z "$1" -o -z "$2" -o -z "$3" -o -n "$4" ]; then
            usage_exit
        fi

        BLOCK_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 10 u32 $1 $2 ]`

        MINT_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 4 pubkey $BLOCK_PUBKEY u16 $3 ]`

        METADATA_PUBKEY=`pda $METAPLEX_PROGRAM_PUBKEY [ string metadata                                               \
                                                        pubkey $METAPLEX_PROGRAM_PUBKEY                               \
                                                        pubkey $MINT_PUBKEY ]`

        ACCOUNT_DATA=`get_account_data $RPC_URL $METADATA_PUBKEY` || exit

        if [ -z "$ACCOUNT_DATA" ]; then
            echo "Metaplex metadata account $1 $2 $3 does not exist" >&2
            exit 1
        fi

        ACCOUNT_DATA_LEN=`echo "$ACCOUNT_DATA" | base64 -d | wc -c`
        REMAINING_DATA_LEN=$ACCOUNT_DATA_LEN

        # 1 byte -- Key
        if [ $REMAINING_DATA_LEN -lt 1 ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        KEY=`get_data_u8 0 "$ACCOUNT_DATA"`
        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-1))
        OFFSET=1
        
        if [ "0$KEY" -ne 4 ]; then # 4 is MetadataV1
           echo "Metaplex metadata account has invalid key $KEY" >&2
           exit 1
        fi

        if [ $REMAINING_DATA_LEN -lt 64 ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        # Update authority
        UPDATE_AUTHORITY=`get_data_pubkey $OFFSET "$ACCOUNT_DATA"`
        OFFSET=$(($OFFSET+32))

        MINT=`get_data_pubkey $OFFSET "$ACCOUNT_DATA"`
        OFFSET=$(($OFFSET+32))

        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-64))

        # The metadata must be for the entry's mint
        if [ "$MINT" != "$MINT_PUBKEY" ]; then
            echo "Metaplex metadata account is for mint $MINT, expected $MINT_PUBKEY" >&2
            exit 1
        fi

        if [ $(($REMAINING_DATA_LEN)) -lt 4 ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        NAME_LEN=`get_data_u32 $OFFSET "$ACCOUNT_DATA"`
        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-4))
        OFFSET=$(($OFFSET+4))

        if [ $REMAINING_DATA_LEN -lt $NAME_LEN ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        if [ "0$NAME_LEN" -eq 0 ]; then
            NAME='""'
        else
            NAME=`get_data_string $OFFSET $NAME_LEN "$ACCOUNT_DATA"`
        fi

        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-$NAME_LEN))
        OFFSET=$(($OFFSET+$NAME_LEN))

        if [ $(($REMAINING_DATA_LEN)) -lt 4 ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi
        
        SYMBOL_LEN=`get_data_u32 $OFFSET "$ACCOUNT_DATA"`
        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-4))
        OFFSET=$(($OFFSET+4))

        if [ $REMAINING_DATA_LEN -lt $SYMBOL_LEN ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        if [ "0$SYMBOL_LEN" -eq 0 ]; then
            SYMBOL='""'
        else
            SYMBOL=`get_data_string $OFFSET $SYMBOL_LEN "$ACCOUNT_DATA"`
        fi

        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-$SYMBOL_LEN))
        OFFSET=$(($OFFSET+$SYMBOL_LEN))

        if [ $(($REMAINING_DATA_LEN)) -lt 4 ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi
        
        URI_LEN=`get_data_u32 $OFFSET "$ACCOUNT_DATA"`
        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-4))
        OFFSET=$(($OFFSET+4))

        if [ $REMAINING_DATA_LEN -lt $URI_LEN ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        if [ "0$URI_LEN" -eq 0 ]; then
            URI='""'
        else
            URI=`get_data_string $OFFSET $URI_LEN "$ACCOUNT_DATA"`
        fi

        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-$URI_LEN))
        OFFSET=$(($OFFSET+$URI_LEN))

        if [ $REMAINING_DATA_LEN -lt 2 ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        SELLER_FEE_BASIS_POINTS=`get_data_u16 $OFFSET "$ACCOUNT_DATA"`
        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-2))
        OFFSET=$(($OFFSET+2))

        # Creators vec
        if [ $REMAINING_DATA_LEN -lt 1 ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        HAS_CREATORS=`get_data_u8 $OFFSET "$ACCOUNT_DATA"`
        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-1))
        OFFSET=$(($OFFSET+1))

        CREATORS_JSON=""
        
        if [ "0$HAS_CREATORS" -ne 0 ]; then
            if [ $REMAINING_DATA_LEN -lt 4 ]; then
                echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
                exit 1
            fi
            
            CREATORS_COUNT=`get_data_u32 $OFFSET "$ACCOUNT_DATA"`
            REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-4))
            OFFSET=$(($OFFSET+4))

            if [ "0$CREATORS_COUNT" -ne 0 ]; then
                # Each Creator is 34 bytes long
                if [ $(($CREATORS_COUNT*34)) -gt $REMAINING_DATA_LEN ]; then
                    echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
                    exit 1
                fi
                CREATORS_JSON='"creators":['
                for ((i = 1; i <= CREATORS_COUNT; i++)); do
                    ADDRESS=`get_data_pubkey $OFFSET "$ACCOUNT_DATA"`
                    VERIFIED=`get_data_bool $(($OFFSET+32)) "$ACCOUNT_DATA"`
                    SHARE=`get_data_u8 $(($OFFSET+33)) "$ACCOUNT_DATA"`
                    if [ $i -gt 1 ]; then
                        CREATORS_JSON+=','
                    fi
                    CREATORS_JSON+='{"address":"'$ADDRESS'","verified":'$VERIFIED',"share":'$SHARE'}'
                    REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-34))
                    OFFSET=$(($OFFSET+34))
                done
                CREATORS_JSON+="]"
            fi
        fi

        if [ $REMAINING_DATA_LEN -lt 1 ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        PRIMARY_SALE_HAPPENED=`get_data_bool $OFFSET "$ACCOUNT_DATA"`
        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-1))
        OFFSET=$(($OFFSET+1))

        if [ $REMAINING_DATA_LEN -lt 1 ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        IS_MUTABLE=`get_data_bool $OFFSET "$ACCOUNT_DATA"`
        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-1))
        OFFSET=$(($OFFSET+1))
        
        if [ $REMAINING_DATA_LEN -lt 1 ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        HAS_EDITION_NONCE=`get_data_u8 $OFFSET "$ACCOUNT_DATA"`
        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-1))
        OFFSET=$(($OFFSET+1))

        EDITION_NONCE_JSON=

        if [ "0$HAS_EDITION_NONCE" -ne 0 ]; then
            if [ $REMAINING_DATA_LEN -lt 1 ]; then
                echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
                exit 1
            fi

            EDITION_NONCE_JSON='"edition_nonce":'`get_data_u8 $OFFSET "$ACCOUNT_DATA"`
            REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-1))
            OFFSET=$(($OFFSET+1))
        fi

        if [ $REMAINING_DATA_LEN -lt 1 ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        HAS_TOKEN_STANDARD=`get_data_u8 $OFFSET "$ACCOUNT_DATA"`
        REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-1))
        OFFSET=$(($OFFSET+1))

        TOKEN_STANDARD_JSON=

        if [ "0$HAS_TOKEN_STANDARD" -ne 0 ]; then
            if [ $REMAINING_DATA_LEN -lt 1 ]; then
                echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
                exit 1
            fi

            TOKEN_STANDARD=`get_data_u8 $OFFSET "$ACCOUNT_DATA"`
            REMAINING_DATA_LEN=$(($REMAINING_DATA_LEN-1))
            OFFSET=$(($OFFSET+1))

            TOKEN_STANDARD_JSON='"token_standard":"'

            case $TOKEN_STANDARD in
                0) TOKEN_STANDARD_JSON+="NonFungible" ;;
                1) TOKEN_STANDARD_JSON+="FungibleAsset" ;;
                2) TOKEN_STANDARD_JSON+="Fungible" ;;
                3) TOKEN_STANDARD_JSON+="NonFungibleEdition" ;;
                *) echo "Invalid token_standard $TOKEN_STANDARD" >&2; exit 1 ;;
            esac

            TOKEN_STANDARD_JSON+='"'
        fi

        # Shinobi Immortals metadata never has collection or uses
        
        if [ $REMAINING_DATA_LEN -lt 2 ]; then
            echo "Metaplex metadata account has invalid size $ACCOUNT_DATA_LEN" >&2
            exit 1
        fi

        if [ 0`get_data_u8 $OFFSET "$ACCOUNT_DATA"` -ne 0 ]; then
            echo "Metaplex metadata account has collection" >&2
            exit 1
        fi

        if [ 0`get_data_u8 $(($OFFSET+1)) "$ACCOUNT_DATA"` -ne 0 ]; then
            echo "Metaplex metadata account has uses" >&2
            exit 1
        fi

        echo -n '{"metadata_pubkey":"'$METADATA_PUBKEY'",'

        echo -n '"update_authority_pubkey":"'$UPDATE_AUTHORITY'",'

        echo -n '"mint_pubkey":"'$MINT_PUBKEY'",'

        echo -n '"name":'"$NAME"','

        echo -n '"symbol":'"$SYMBOL"','

        echo -n '"uri":'"$URI"','

        echo -n '"seller_fee_basis_points":'$SELLER_FEE_BASIS_POINTS

        if [ -n "$CREATORS_JSON" ]; then
            echo -n ','$CREATORS_JSON
        fi

        echo -n ',"primary_sale_happened":'$PRIMARY_SALE_HAPPENED',"is_mutable":'$IS_MUTABLE

        if [ -n "$EDITION_NONCE_JSON" ]; then
            echo -n ','$EDITION_NONCE_JSON
        fi

        if [ -n "$TOKEN_STANDARD_JSON" ]; then
            echo -n ','$TOKEN_STANDARD_JSON
        fi

        echo -n '}'
        
    ;;

    *)
        usage_exit
        
    ;;
esac
