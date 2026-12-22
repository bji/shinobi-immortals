#!/bin/bash

# Runs the tests of the Shinobi Immortals C SDK (sdk/c).  See README.txt in this directory.
#
# Usage: test/sdk/c/run_tests.sh
#
# Every step is run, even if one fails; the exit status is nonzero if any failed.

TEST_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SOURCE_ROOT=$(cd "$TEST_DIR/../../.." && pwd)
SDK_DIR="$SOURCE_ROOT/sdk/c"


# Every program that the tests need
for TOOL in cc jq solxact od base64; do
    if ! command -v $TOOL > /dev/null; then
        echo "FAIL: sdk c tests: $TOOL is required"
        exit 1
    fi
done

# Build products go in a temporary directory, which is removed at the end
BUILD_DIR=$(mktemp -d)
trap 'rm -rf "$BUILD_DIR"' EXIT

# The SDK requires whoever builds with it to define the addresses of the program's deployment (see id.h).  The tests
# define those that build_program.sh compiles into the program, in a header made from it: for each of its
# -DSI_<NAME>="$<VARIABLE>" arguments, the value of <VARIABLE>, which it sets on a line of its own.
IDS_HEADER="$BUILD_DIR/ids.h"
sed -n 's/^ *-D\(SI_[A-Z_]*\)="\$\([A-Z_]*\)".*/\1 \2/p' "$SOURCE_ROOT/build_program.sh" |
while read NAME VARIABLE; do
    # $( ) rather than backquotes, so that the backslashes of the expression reach sed as they are
    echo "#define $NAME $(sed -n "s/^$VARIABLE=\"\(.*\)\"\$/\1/p" "$SOURCE_ROOT/build_program.sh")"
done > "$IDS_HEADER"

# The include path of the SDK's headers, and the header of the addresses, which is included first in every build
SDK_INCLUDES="-I $SDK_DIR/inc -include $IDS_HEADER"

# Built for the host, the SDK needs off_chain.h, included before anything of it, in place of the Solana C SDK
HOST_INCLUDES="-include $SDK_DIR/inc/shinobi_immortals/off_chain.h $SDK_INCLUDES"

FAILED=

# Records the result of the step named $1, whose exit status is $2
function result ()
{
    if [ "$2" = 0 ]; then
        echo "PASS: sdk c: $1"
    else
        echo "FAIL: sdk c: $1"
        FAILED="$FAILED [$1]"
    fi
}

# The scripts use their default addresses, those of the published program, which build_program.sh compiles in, and so
# which the tests define for the SDK
unset PROGRAM_PUBKEY SHINOBI_SYSTEMS_VOTE_PUBKEY


# ---------------------------------------------------------------------------------------------------------------------
# Building
# ---------------------------------------------------------------------------------------------------------------------

# Each file of the SDK compiles on its own (so that each includes everything that it needs), without warnings, with
# every compiler that is installed
COMPILERS=
for COMPILER in cc gcc clang; do
    if command -v $COMPILER > /dev/null; then
        COMPILERS="$COMPILERS $COMPILER"
    fi
done
STATUS=0
for COMPILER in $COMPILERS; do
    # Each header compiles on its own: it includes whatever its declarations need.  The private headers (in src)
    # are included by their names in src.
    for FILE in "$SDK_DIR"/inc/shinobi_immortals/*.h "$SDK_DIR"/inc/shinobi_immortals.h "$SDK_DIR"/src/*.h; do
        RELATIVE=${FILE#$SDK_DIR/inc/}
        RELATIVE=${RELATIVE#$SDK_DIR/src/}
        echo "#include \"$RELATIVE\"" > "$BUILD_DIR/one.c"
        if ! $COMPILER -std=c11 -Wall -Wextra -Werror $HOST_INCLUDES -I "$SDK_DIR/src" -c -o "$BUILD_DIR/one.o" \
                       "$BUILD_DIR/one.c"; then
            echo "  `basename $FILE` does not compile on its own with $COMPILER"
            STATUS=1
        fi
    done
    # Each source file compiles as a translation unit of its own; -Wmissing-prototypes fails the build if any of its
    # external functions has no declaration (in the headers that it includes) before its definition
    for FILE in "$SDK_DIR"/src/*.c; do
        if ! $COMPILER -std=c11 -Wall -Wextra -Wmissing-prototypes -Werror $HOST_INCLUDES -c -o "$BUILD_DIR/one.o" \
                       "$FILE"; then
            echo "  `basename $FILE` does not compile on its own with $COMPILER"
            STATUS=1
        fi
    done
    # All of the source files compile together as a single translation unit, as the program includes them
    : > "$BUILD_DIR/all.c"
    for FILE in "$SDK_DIR"/src/*.c; do
        echo "#include \"${FILE#$SDK_DIR/src/}\"" >> "$BUILD_DIR/all.c"
    done
    if ! $COMPILER -std=c11 -Wall -Wextra -Werror $HOST_INCLUDES -I "$SDK_DIR/src" -c \
                   -o "$BUILD_DIR/all.o" "$BUILD_DIR/all.c"; then
        echo "  the source files do not compile as a single translation unit with $COMPILER"
        STATUS=1
    fi
done
# No file of the SDK includes a source file: the sources include only headers
if grep -n '#include .*\.c"' "$SDK_DIR"/inc/shinobi_immortals/*.h "$SDK_DIR"/inc/shinobi_immortals.h \
        "$SDK_DIR"/src/*.c; then
    echo "  the files above include a source file"
    STATUS=1
fi
# No header of the SDK's interface (in inc) includes a private header (in src), which clients cannot include
for FILE in "$SDK_DIR"/src/*.h; do
    if grep -n "#include \"`basename $FILE`\"" "$SDK_DIR"/inc/shinobi_immortals/*.h \
            "$SDK_DIR"/inc/shinobi_immortals.h; then
        echo "  the files above include the private header `basename $FILE`"
        STATUS=1
    fi
done
result "each file compiles on its own" $STATUS

# The SDK cannot be built without the addresses: id.h refuses a build without any one of them (with every other
# defined), naming the one that is missing
STATUS=0
echo '#include "shinobi_immortals/id.h"' > "$BUILD_DIR/one.c"
for NAME in `sed -n 's/^#define \(SI_[A-Z_]*\) .*/\1/p' "$IDS_HEADER"`; do
    grep -v "^#define $NAME " "$IDS_HEADER" > "$BUILD_DIR/ids_but_one.h"
    if cc -std=c11 -I "$SDK_DIR/inc" -include "$SDK_DIR/inc/shinobi_immortals/off_chain.h" \
          -include "$BUILD_DIR/ids_but_one.h" -c -o "$BUILD_DIR/one.o" "$BUILD_DIR/one.c" \
          > "$BUILD_DIR/no_ids.log" 2>&1 || ! grep -q "$NAME must be defined" "$BUILD_DIR/no_ids.log"; then
        echo "  id.h does not refuse a build without $NAME"
        STATUS=1
    fi
done
# And the header of the addresses defines all of those that id.h requires
for NAME in `sed -n 's/^#ifndef \(SI_[A-Z_]*\)$/\1/p' "$SDK_DIR/inc/shinobi_immortals/id.h"`; do
    if ! grep -q "^#define $NAME " "$IDS_HEADER"; then
        echo "  build_program.sh does not define $NAME"
        STATUS=1
    fi
done
result "the SDK requires its user to define the addresses" $STATUS

# The test program, with each compiler; the tests below use the first
TEST_SDK=
STATUS=0
for COMPILER in $COMPILERS; do
    # The SDK's source files are compiled and linked with the test program, as a client's would be.  It also tests
    # the SDK's private checked arithmetic (through calculation_cases.h), so it needs the private headers in src.
    if $COMPILER -std=c11 -O1 -Wall -Wextra -Werror $HOST_INCLUDES -I "$SDK_DIR/src" \
                 -o "$BUILD_DIR/test_sdk_$COMPILER" "$TEST_DIR/test_sdk.c" "$TEST_DIR/base58.c" "$SDK_DIR"/src/*.c; then
        TEST_SDK=${TEST_SDK:-"$BUILD_DIR/test_sdk_$COMPILER"}
    else
        STATUS=1
    fi
done
result "the test program builds with$COMPILERS" $STATUS
if [ -z "$TEST_SDK" ]; then
    echo "FAIL: sdk c tests: the test program could not be built"
    exit 1
fi

# The example game builds for the Solana target, with the program's own build tools (see build_tools/sdk)
bash "$SOURCE_ROOT/build_tools/sdk/build.sh" "$TEST_DIR/example_game.c" "$BUILD_DIR/example_game.so" \
     $SDK_INCLUDES -I "$SDK_DIR/src" > "$BUILD_DIR/example_game.log" 2>&1
STATUS=$?
[ $STATUS = 0 ] || cat "$BUILD_DIR/example_game.log"
result "example_game builds for the Solana target" $STATUS


# ---------------------------------------------------------------------------------------------------------------------
# Tests that need no other program
# ---------------------------------------------------------------------------------------------------------------------

# SHA-256, base58, the curve check, loading and verification, entry and block states, and the builders' input checks;
# with each compiler's build
STATUS=0
for COMPILER in $COMPILERS; do
    "$BUILD_DIR/test_sdk_$COMPILER" selftest > "$BUILD_DIR/selftest.log" || { cat "$BUILD_DIR/selftest.log"; STATUS=1; }
done
result "selftest (`tail -1 "$BUILD_DIR/selftest.log"`)" $STATUS


# ---------------------------------------------------------------------------------------------------------------------
# Tests against the program's own sources and tools
# ---------------------------------------------------------------------------------------------------------------------

# The addresses and bump seeds that the SDK was built with (from the header of the addresses) are those that
# build_program.sh compiles into the program, and each fixed account's is the program derived address of its seed
STATUS=0
"$TEST_SDK" ids > "$BUILD_DIR/ids" || STATUS=1
while read NAME VALUE; do
    case "$NAME" in
        FAIL:)
            echo "  $NAME $VALUE"
            STATUS=1
            ;;
        *_BUMP_SEED)
            EXPECTED=`sed -n "s/^${NAME}=\"\([0-9]*\)\"$/\1/p" "$SOURCE_ROOT/build_program.sh"`
            ;;
        *)
            EXPECTED=`sed -n "s/^${NAME}_PUBKEY_C_ARRAY=\"{\([0-9,]*\)}\"$/\1/p" "$SOURCE_ROOT/build_program.sh"`
            ;;
    esac
    if [ "$NAME" != "FAIL:" ] && [ "$VALUE" != "$EXPECTED" ]; then
        echo "  $NAME is $VALUE in the SDK's build, but $EXPECTED in build_program.sh"
        STATUS=1
    fi
done < "$BUILD_DIR/ids"
# And every address that build_program.sh compiles in (but the superuser's, which the SDK does not know) is one of the
# SDK's
for NAME in `sed -n 's/^\([A-Z_]*\)_PUBKEY_C_ARRAY=.*/\1/p' "$SOURCE_ROOT/build_program.sh"`; do
    if [ "$NAME" != SUPERUSER ] && ! grep -q "^$NAME " "$BUILD_DIR/ids"; then
        echo "  build_program.sh's $NAME is not one of the SDK's"
        STATUS=1
    fi
done
result "the addresses of the SDK's build are the program's" $STATUS

# The calculations, against the reference vectors of the program's calculation tests, on the host
bash "$SOURCE_ROOT/test/program/calculation_vectors.sh" > "$BUILD_DIR/vectors" &&
    "$TEST_SDK" calc < "$BUILD_DIR/vectors" > "$BUILD_DIR/calc.log"
STATUS=$?
[ $STATUS = 0 ] || cat "$BUILD_DIR/calc.log"
result "calculations (`tail -1 "$BUILD_DIR/calc.log"`)" $STATUS


# Random inputs
function random_hex ()
{
    od -An -N$1 -tx1 /dev/urandom | tr -d ' \n'
}
function random_address ()
{
    "$TEST_SDK" base58 `random_hex 32`
}
function random_number ()
{
    od -An -N$1 -tu$1 /dev/urandom | tr -d ' \n'
}

# base58: each random address encodes to what solxact decodes back to the same bytes
STATUS=0
for I in `seq 1 50`; do
    HEX=`random_hex 32`
    ADDRESS=`"$TEST_SDK" base58 $HEX`
    BYTES=`solxact pubkey bytes $ADDRESS | tr -d '[] '`
    # The bytes in decimal, separated by commas, as solxact prints them
    EXPECTED=`for H in \`echo $HEX | sed 's/../& /g'\`; do printf '%d,' 0x$H; done | sed 's/,$//'`
    if [ "$BYTES" != "$EXPECTED" ]; then
        echo "  $HEX encodes to $ADDRESS, which is $BYTES"
        STATUS=1
    fi
done
result "base58" $STATUS

# Program derived addresses, against "solxact pda": each derivation function, and arbitrary seeds (many of whose first
# bump seeds are on the curve, which checks the curve check)
PROGRAM=Shin1cdrR1pmemXZU3yDV3PnQ48SX9UmrtHF4GbKzWG
METAPLEX=metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
STATUS=0
function compare_pda ()
{
    local DESCRIPTION=$1 EXPECTED=$2
    shift 2
    local ACTUAL=`"$TEST_SDK" pda "$@"`
    if [ "$ACTUAL" != "$EXPECTED" ]; then
        echo "  $DESCRIPTION: $ACTUAL, solxact gives $EXPECTED"
        STATUS=1
    fi
}
for I in `seq 1 20`; do
    G=`random_number 4`; B=`random_number 4`; E=`random_number 2`; A=`random_address`; C=`random_address`
    BLOCK=`solxact pda $PROGRAM [ u8 10 u32 $G u32 $B ]`
    compare_pda "block $G $B" $BLOCK block $G $B
    compare_pda "whitelist" `solxact pda $PROGRAM [ u8 9 pubkey ${BLOCK%.*} ]` whitelist ${BLOCK%.*}
    MINT=`solxact pda $PROGRAM [ u8 4 pubkey ${BLOCK%.*} u16 $E ]`
    compare_pda "entry mint $E" $MINT entry_mint ${BLOCK%.*} $E
    compare_pda "entry" `solxact pda $PROGRAM [ u8 11 pubkey $A ]` entry $A
    compare_pda "entry token" `solxact pda $PROGRAM [ u8 5 pubkey $A ]` entry_token $A
    compare_pda "bid marker token" `solxact pda $PROGRAM [ u8 8 pubkey $A pubkey $C ]` bid_marker_token $A $C
    compare_pda "bid" `solxact pda $PROGRAM [ u8 6 pubkey $A ]` bid $A
    compare_pda "metaplex metadata" `solxact pda $METAPLEX [ string metadata pubkey $METAPLEX pubkey $A ]`         \
                metaplex_metadata $A
    compare_pda "associated token" `solxact pda ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL [ pubkey $A          \
                pubkey TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA pubkey $C ]` associated_token $A $C
done
# Returns the 8 bytes of the u64 $1, little-endian, in hex
function u64_hex ()
{
    local HEX=`printf '%016x' $1` OUT= J
    for J in 15 13 11 9 7 5 3 1; do
        OUT="$OUT`echo $HEX | cut -c $J-$((J + 1))`"
    done
    echo $OUT
}
for I in `seq 1 100`; do
    # Three seeds: a byte, an address, and a u64
    P=`random_address`; S1=`random_hex 1`; S2=`random_hex 32`; V=`random_number 8`
    compare_pda "seeds $S1 $S2 $V of $P" `solxact pda $P [ u8 $((0x$S1)) pubkey \`"$TEST_SDK" base58 $S2\`       \
                u64 $V ]` seeds $P $S1 $S2 `u64_hex $V`
done
result "program derived addresses" $STATUS


# Instructions: each builder, with its options, against the transaction that the corresponding script makes, decoded by
# "solxact decode": the program, every account and its permissions, and the data.  A transaction gives each address
# one set of permissions (the most that any use of it needs, and the fee payer always signs and is writable), so the
# builder's accounts are compared after combining their permissions in the same way.
STATUS=0
TESTED_CODES=
function compare ()
{
    local DESCRIPTION=$1 SCRIPT=$2
    shift 2
    local EXPECTED ACTUAL FEE_PAYER
    if ! EXPECTED=`bash "$SOURCE_ROOT/scripts/$SCRIPT" "$@" | solxact decode |                                       \
            jq -c '(.addresses[] | select(.fee_payer) | .address) as $fee_payer | .instructions[0] |
                   { program_id, accounts : [ .addresses[] | [ .address, (.is_signed // false),
                                                               (.is_read_write // false) ] ],
                     data, fee_payer : $fee_payer }'`; then
        echo "  $DESCRIPTION: the script failed"
        STATUS=1
        return
    fi
    FEE_PAYER=`echo "$EXPECTED" | jq -r .fee_payer`
    if ! ACTUAL=`"$TEST_SDK" instruction $SCRIPT "$@" |                                                              \
            jq -c --arg fee_payer $FEE_PAYER '
                . as $instruction |
                (reduce $instruction.accounts[] as $a ({ ($fee_payer) : [ true, true ] };
                     .[$a[0]] = [ ((.[$a[0]][0] // false) or $a[1]), ((.[$a[0]][1] // false) or $a[2]) ])) as $p |
                { program_id, accounts : [ $instruction.accounts[] | [ .[0], $p[.[0]][0], $p[.[0]][1] ] ], data,
                  fee_payer : $fee_payer }'`; then
        echo "  $DESCRIPTION: the builder failed"
        STATUS=1
        return
    fi
    TESTED_CODES="$TESTED_CODES [`echo "$ACTUAL" | jq '.data[0]'`]"
    if [ "$EXPECTED" != "$ACTUAL" ]; then
        echo "  $DESCRIPTION differs:"
        echo "    script:  $EXPECTED"
        echo "    builder: $ACTUAL"
        STATUS=1
    fi
}

SUPERUSER=`random_address`; ADMIN=`random_address`; USER=`random_address`; OTHER=`random_address`
STAKE=`random_address`; TOKEN=`random_address`
G=`random_number 4`; B=`random_number 4`; I=`random_number 2`

compare "Initialize" super_initialize_tx.sh $SUPERUSER $ADMIN 650
compare "SetAdmin" super_set_admin_tx.sh $SUPERUSER $OTHER

compare "CreateBlock (with an auction and a whitelist)" admin_create_block_tx.sh $ADMIN $G $B `random_number 2`       \
        `random_number 2` `random_number 4` `random_number 8` `random_number 4` `random_number 8`                      \
        $((`random_number 4` | 1)) `random_number 4` `random_number 8` $((`random_number 2` + 1))
compare "CreateBlock (without)" admin_create_block_tx.sh $ADMIN $G $B `random_number 2` `random_number 2`              \
        `random_number 4` `random_number 8` `random_number 4` `random_number 8` 0 `random_number 4`                   \
        `random_number 8` 0
compare "AddEntriesToBlock" admin_add_entries_to_block_tx.sh $ADMIN $G $B https://shinobi.example/initial.json none $I \
        `random_hex 32` `random_hex 32` `random_hex 32`
compare "AddEntriesToBlock (second creator)" admin_add_entries_to_block_tx.sh $ADMIN $G $B u $OTHER 0 `random_hex 32`
compare "AddEntriesToBlock (200 byte uri)" admin_add_entries_to_block_tx.sh $ADMIN $G $B                               \
        `printf 'x%.0s' \`seq 1 200\`` none 7 `random_hex 32` `random_hex 32`
compare "SetMetadataBytes" admin_set_metadata_bytes_tx.sh $ADMIN $G $B $I $((`random_number 2` % 2000))               \
        `dd if=/dev/urandom bs=700 count=1 2> /dev/null | base64 | tr -d '\n'`
compare "UnveilEntries" admin_unveil_entries_tx.sh $ADMIN $G $B $I `random_number 8` 18446744073709551615 0
for COUNT in 1 3 28; do
    ADDRESSES=
    for J in `seq 1 $COUNT`; do
        ADDRESSES="$ADDRESSES `random_address`"
    done
    compare "AddWhitelistEntries ($COUNT)" admin_add_whitelist_entries_tx.sh $ADMIN $G $B $ADDRESSES
done
compare "DeleteWhitelist" admin_delete_whitelist_tx.sh $ADMIN $G $B
compare "WithdrawExcess (program state)" admin_withdraw_excess_tx.sh $ADMIN state
compare "WithdrawExcess (authority)" admin_withdraw_excess_tx.sh $ADMIN authority
compare "WithdrawExcess (block)" admin_withdraw_excess_tx.sh $ADMIN block $G $B
compare "WithdrawExcess (entry)" admin_withdraw_excess_tx.sh $ADMIN entry $G $B $I
compare "WithdrawExcess (whitelist)" admin_withdraw_excess_tx.sh $ADMIN whitelist $G $B

compare "Buy" user_buy_tx.sh $ADMIN $USER $G $B $I `random_number 8`
compare "Refund" user_refund_tx.sh $USER $G $B $I
compare "Refund (token account given)" user_refund_tx.sh $USER $G $B $I $TOKEN
MINIMUM_BID=$((`random_number 4` + 1))
compare "Bid" user_bid_tx.sh $USER $G $B $I $MINIMUM_BID $((MINIMUM_BID * 2))
compare "Bid (raise_own_bid)" user_bid_tx.sh $USER $G $B $I $MINIMUM_BID $((MINIMUM_BID * 2)) raise_own_bid
compare "ClaimLosing (reclaiming the bid marker)" user_claim_losing_tx.sh $USER $G $B $I true
compare "ClaimLosing (keeping the bid marker)" user_claim_losing_tx.sh $USER $G $B $I
compare "Bind" user_bind_tx.sh $USER $G $B $I $STAKE
compare "Release" user_release_tx.sh $USER $G $B $I $STAKE
compare "Release (no_ki_harvest)" user_release_tx.sh $USER $G $B $I $STAKE no_ki_harvest
compare "Release (no_thaw)" user_release_tx.sh $USER $G $B $I $STAKE no_thaw
compare "Release (no_ki_harvest, no_thaw)" user_release_tx.sh $USER $G $B $I $STAKE no_ki_harvest no_thaw
compare "Thaw" user_thaw_tx.sh $USER $G $B $I
compare "Harvest" user_harvest_tx.sh $USER $G $B $I $STAKE
compare "LevelUp (bound)" user_level_up_tx.sh $USER $G $B $I `random_number 8` $STAKE
compare "LevelUp (not bound)" user_level_up_tx.sh $USER $G $B $I `random_number 8` none
compare "LevelUp (minimum credits)" user_level_up_tx.sh $USER $G $B $I `random_number 8` $STAKE none `random_number 8`

compare "SettleWinningBid (by another account)" anyone_settle_winning_bid_tx.sh $OTHER $ADMIN $USER $G $B $I
compare "SettleWinningBid (by the bidder)" anyone_settle_winning_bid_tx.sh $USER $ADMIN $USER $G $B $I
compare "SettleWinningBid (by the bidder, keeping the bid marker)" anyone_settle_winning_bid_tx.sh $USER $ADMIN $USER  \
        $G $B $I keep_bid_marker
compare "Delegate" anyone_delegate_tx.sh $OTHER $G $B $I $STAKE
compare "UpdateEpochsBound (bound)" anyone_update_epochs_bound_tx.sh $OTHER $G $B $I $STAKE
compare "UpdateEpochsBound (not bound)" anyone_update_epochs_bound_tx.sh $OTHER $G $B $I none
compare "MeasureRewardRate" anyone_measure_reward_rate_tx.sh $OTHER
compare "MeasureRewardRate (require measured)" anyone_measure_reward_rate_tx.sh $OTHER require_measured

compare "ReAuthorize (metadata)" special_reauthorize_tx.sh $OTHER $ADMIN $USER $G $B $I $STAKE $TOKEN true
compare "ReAuthorize (stake account only, token account given)" special_reauthorize_tx.sh $OTHER $ADMIN $USER $G $B $I \
        $STAKE 11111111111111111111111111111111 false $TOKEN

# Every instruction was compared
for CODE in `seq 0 22`; do
    if [[ "$TESTED_CODES" != *"[$CODE]"* ]]; then
        echo "  instruction $CODE was not compared"
        STATUS=1
    fi
done
result "instructions match the scripts" $STATUS


if [ -n "$FAILED" ]; then
    echo "FAIL: sdk c tests:$FAILED"
    exit 1
fi

echo "PASS: sdk c tests"
