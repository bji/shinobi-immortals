#!/bin/bash

# Tests of releasing, and harvesting from, a stake account that is still activating, but that is owed Ki for rewards
# that it earned at Shinobi Systems before it was re-delegated.
#
# Usage: SOURCE=<root of the Shinobi Immortals source> test/program/test_release_activating.sh
#
# This happens when Shinobi Systems is delinquent for long enough that someone deactivates the stake account with the
# Stake program's DeactivateDelinquent instruction, and it is then delegated again with the Delegate instruction, which
# keeps the rewards that had not been harvested owed to the entry's owner.  If the owner then releases the entry before
# the epoch is over, Release must pay that Ki, because nothing can afterwards.
#
# That sequence cannot be played out on a local validator: Shinobi Systems would have to vote, to earn the rewards, and
# then stop voting, while another validator kept voting.  So its result is made directly instead.  Entries are bound to
# stake accounts in the ordinary way, on the validator that setup starts.  Then the accounts are saved, the Ki baseline
# of each entry is lowered by the rewards to be owed (which is exactly how Delegate records them), and a second
# validator is started with those accounts.  It stays in epoch 0 throughout, so the stake accounts, which were delegated
# in some epoch of the first validator, are still activating.

set -e

if [ -z "$SOURCE" ]; then
    echo "The SOURCE variable must be set to the root directory of the Shinobi Immortals source"
    exit 1
fi

# Run every test; the helpers in test/program/common consult TESTS
TESTS=

source $SOURCE/test/program/common

setup


# ---------------------------------------------------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------------------------------------------------

# Fails the test named $1 with the message $2
function fail_test ()
{
    echo "FAIL: $1: $2"
    exit 1
}


# Prints the value of field $2 of the JSON description of stake account $1
function stake_field ()
{
    solana -u l stake-account $1 --output json | jq -r ".$2"
}


# The byte offset within Entry (sdk/c/inc/shinobi_immortals/entry.h) of owned.last_ki_harvest_stake_account_lamports
ENTRY_KI_BASELINE_OFFSET=296


# Prints the Ki baseline of the entry account $1
function ki_baseline ()
{
    get_account_data $1 $ENTRY_KI_BASELINE_OFFSET 8 | base64 -d | od -An -tu8 -v | tr -d '[:space:]'
}


# Saves account $1 to $FIXTURES/$1.json, in the format that solana-test-validator --account loads
function save_account ()
{
    solana -u l account $1 --output json --output-file $FIXTURES/$1.json >/dev/null
}


# Sets the Ki baseline of the saved entry account $1 to $2
function set_saved_ki_baseline ()
{
    local FILE=$FIXTURES/$1.json
    local VALUE=$2

    jq -r '.account.data[0]' $FILE | base64 -d > $FILE.bin
    # The baseline is a little endian u64
    for i in 0 1 2 3 4 5 6 7; do
        poke_byte $FILE.bin $((ENTRY_KI_BASELINE_OFFSET + i)) $(((VALUE >> (8 * i)) & 255))
    done
    base64 < $FILE.bin | tr -d '\n' > $FILE.base64
    jq --rawfile DATA $FILE.base64 '.account.data[0] = $DATA' $FILE > $FILE.new
    mv $FILE.new $FILE
}


# Checks that rich_user1 was minted the Ki owed for the rewards, and only that, given their Ki balance before, $2.
# Fails test $1 if not.
function check_ki_paid ()
{
    local EXPECTED=$(($2 + OWED_KI))
    local ACTUAL=`get_token_balance $KI_MINT_PUBKEY $RICH_USER1_PUBKEY`

    if [ "$ACTUAL" != "$EXPECTED" ]; then
        fail_test $1 "Ki balance is $ACTUAL, expected $EXPECTED ($2 and the $OWED_KI that were owed)"
    fi
}


# ---------------------------------------------------------------------------------------------------------------------
# Setup
# ---------------------------------------------------------------------------------------------------------------------

# The entries' level 0 ki_factor, 1000000000, is one Ki per effective lamport.  It is written little-endian: 0x3B9ACA00.
KI_FACTOR=1000000000

# Entry metadata; only the level 0 ki_factor, at byte offset 72, is nonzero
METADATA=`(dd if=/dev/zero bs=1 count=72 status=none; echo 00ca9a3b | xxd -r -p; dd if=/dev/zero bs=1 count=2836 status=none) | base64 | tr -d '\n'`
# Metadata to set into entries, only needs to include up to the ki_factor
METADATA_HEAD=`(dd if=/dev/zero bs=1 count=72 status=none; echo 00ca9a3b | xxd -r -p) | base64 | tr -d '\n'`
SALT0=0
SALT1=1
SHA2560=`compute_metadata_sha256 $METADATA $SALT0`
SHA2561=`compute_metadata_sha256 $METADATA $SALT1`

# Initialize the program
assert release_activating_setup_initialize                                                                           \
`PROGRAM_PUBKEY=$PROGRAM_PUBKEY SHINOBI_SYSTEMS_VOTE_PUBKEY=$SHINOBI_SYSTEMS_VOTE_PUBKEY                             \
     $SOURCE/scripts/super_initialize_tx.sh $SUPERUSER_PUBKEY $ADMIN_PUBKEY 490                                      \
    | solxact hash l                                                                                                 \
    | solxact sign $LEDGER/super.json                                                                                \
    | solxact submit l 2>&1`

# Create block 1 0: complete and unveiled, with two entries
assert release_activating_setup_create_block                                                                         \
`PROGRAM_PUBKEY=$PROGRAM_PUBKEY $SOURCE/scripts/admin_create_block_tx.sh                                             \
     $ADMIN_PUBKEY 1 0 2 0 $((24*60*60)) \`lamports_from_sol 1000\` 1                                                \
     \`lamports_from_sol 1\` 0 $((24*60*60)) \`lamports_from_sol 1000\` 0                                            \
    | solxact hash l                                                                                                 \
    | solxact sign $LEDGER/admin.json                                                                                \
    | solxact submit l 2>&1`
assert release_activating_setup_add_entries                                                                          \
`PROGRAM_PUBKEY=$PROGRAM_PUBKEY $SOURCE/scripts/admin_add_entries_to_block_tx.sh                                     \
     $ADMIN_PUBKEY 1 0 "http://foo.bar.com" none 0 $SHA2560 $SHA2561                                                 \
    | solxact hash l                                                                                                 \
    | solxact sign $LEDGER/admin.json                                                                                \
    | solxact submit l 2>&1`
for i in 0 1; do
    assert release_activating_setup_set_metadata_$i                                                                  \
    `PROGRAM_PUBKEY=$PROGRAM_PUBKEY $SOURCE/scripts/admin_set_metadata_bytes_tx.sh                                   \
         $ADMIN_PUBKEY 1 0 $i 0 $METADATA_HEAD                                                                       \
        | solxact hash l                                                                                             \
        | solxact sign $LEDGER/admin.json                                                                            \
        | solxact submit l 2>&1`
done
assert release_activating_setup_unveil                                                                               \
`PROGRAM_PUBKEY=$PROGRAM_PUBKEY $SOURCE/scripts/admin_unveil_entries_tx.sh                                           \
     $ADMIN_PUBKEY 1 0 0 $SALT0 $SALT1                                                                               \
    | solxact hash l                                                                                                 \
    | solxact sign $LEDGER/admin.json                                                                                \
    | solxact submit l 2>&1`

# For each entry, rich_user1 buys it, and binds it to a new stake account, which Bind delegates to Shinobi Systems
BLOCK_PUBKEY=`pda $PROGRAM_PUBKEY [ u8 10 u32 1 u32 0 ]`
SAVED="$STATE_PUBKEY $AUTHORITY_PUBKEY $KI_MINT_PUBKEY $BLOCK_PUBKEY $RICH_USER1_PUBKEY"
for i in 0 1; do
    make_stake_account $LEDGER/rich_user1.json $LEDGER/stake_$i.json 1000
    STAKE_PUBKEY[$i]=`solxact pubkey $LEDGER/stake_$i.json`
    MINT_PUBKEY[$i]=`pda $PROGRAM_PUBKEY [ u8 4 pubkey $BLOCK_PUBKEY u16 $i ]`
    ENTRY_PUBKEY[$i]=`pda $PROGRAM_PUBKEY [ u8 11 pubkey ${MINT_PUBKEY[$i]} ]`
    assert release_activating_setup_buy_$i                                                                           \
    `PROGRAM_PUBKEY=$PROGRAM_PUBKEY $SOURCE/scripts/user_buy_tx.sh                                                   \
         $ADMIN_PUBKEY $RICH_USER1_PUBKEY 1 0 $i \`lamports_from_sol 1001\`                                          \
        | solxact hash l                                                                                             \
        | solxact sign $LEDGER/rich_user1.json                                                                       \
        | solxact submit l 2>&1`
    assert release_activating_setup_bind_$i                                                                          \
    `PROGRAM_PUBKEY=$PROGRAM_PUBKEY $SOURCE/scripts/user_bind_tx.sh                                                  \
         $RICH_USER1_PUBKEY 1 0 $i ${STAKE_PUBKEY[$i]}                                                               \
        | solxact hash l                                                                                             \
        | solxact sign $LEDGER/rich_user1.json                                                                       \
        | solxact submit l 2>&1`
    TOKEN_PUBKEY=`get_splata_account ${MINT_PUBKEY[$i]} $RICH_USER1_PUBKEY`
    SAVED="$SAVED ${STAKE_PUBKEY[$i]} ${MINT_PUBKEY[$i]} ${ENTRY_PUBKEY[$i]} $TOKEN_PUBKEY"
done

# Both stake accounts have the same delegated stake.  The rewards to be owed are 1 SOL, which is worth this much Ki.
DELEGATED=`stake_field ${STAKE_PUBKEY[0]} delegatedStake`
OWED_LAMPORTS=1000000000
OWED_KI=`expected_ki_mint $OWED_LAMPORTS $DELEGATED $KI_FACTOR`

# Save the accounts, and lower the entries' Ki baselines
ACCOUNT_ARGS=
for ACCOUNT in $SAVED; do
    save_account $ACCOUNT
    ACCOUNT_ARGS="$ACCOUNT_ARGS --account $ACCOUNT $FIXTURES/$ACCOUNT.json"
done
for i in 0 1; do
    set_saved_ki_baseline ${ENTRY_PUBKEY[$i]} $((DELEGATED - OWED_LAMPORTS))
done

# Replace the validator with a second one that has the saved accounts.  Its ledger is in $FIXTURES, so that the key files
# in $LEDGER are left alone, and teardown stops it, and removes its ledger, as it would have the first one.  Its epochs
# are long enough that it stays in epoch 0.  See setup in test/program/common for the port options.
echo "Restarting the test validator with the saved accounts"
kill -9 $VALIDATOR_PID
wait $VALIDATOR_PID 2>/dev/null || true
solana-test-validator --alpenglow --ledger $FIXTURES/ledger --ticks-per-slot 16 --slots-per-epoch 100000 --reset     \
                      --gossip-port 8902 --dynamic-port-range 8910-8960                                              \
                      --upgradeable-program $PROGRAM_PUBKEY $LEDGER/program.so none $ACCOUNT_ARGS >/dev/null &
export VALIDATOR_PID=$!
sleep 10
WAITED=0
while ! solana -u l cluster-version >/dev/null 2>&1; do
    if [ $WAITED -ge 60 ]; then
        fail_test release_activating_restart "the second test validator did not start"
    fi
    sleep 1
    WAITED=$((WAITED + 1))
done

# Check that the situation under test is what was intended: the stake accounts are still activating, and are owed Ki
for i in 0 1; do
    if [ `stake_field ${STAKE_PUBKEY[$i]} activationEpoch` -lt `current_epoch` ]; then
        fail_test release_activating_restart "stake account $i is not activating"
    fi
    if [ "`ki_baseline ${ENTRY_PUBKEY[$i]}`" != $((DELEGATED - OWED_LAMPORTS)) ] || [ "$OWED_KI" -le 0 ]; then
        fail_test release_activating_restart "entry $i is not owed Ki"
    fi
done


# ---------------------------------------------------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------------------------------------------------

# Release pays the Ki that is owed, and returns the stake account
TEST_NAME=release_activating
assert $TEST_NAME                                                                                                    \
`PROGRAM_PUBKEY=$PROGRAM_PUBKEY $SOURCE/scripts/user_release_tx.sh                                                   \
     $RICH_USER1_PUBKEY 1 0 0 ${STAKE_PUBKEY[0]}                                                                     \
    | solxact hash l                                                                                                 \
    | solxact sign $LEDGER/rich_user1.json                                                                           \
    | solxact submit l 2>&1`
check_ki_paid $TEST_NAME 0
if [ "`stake_field ${STAKE_PUBKEY[0]} withdrawer`" != "$RICH_USER1_PUBKEY" ]; then
    fail_test $TEST_NAME "the stake account was not returned"
fi


# Harvest pays it too, and moves the Ki baseline up to the delegated stake, so that it is not paid again
TEST_NAME=harvest_activating
assert $TEST_NAME                                                                                                    \
`PROGRAM_PUBKEY=$PROGRAM_PUBKEY $SOURCE/scripts/user_harvest_tx.sh                                                   \
     $RICH_USER1_PUBKEY 1 0 1 ${STAKE_PUBKEY[1]}                                                                     \
    | solxact hash l                                                                                                 \
    | solxact sign $LEDGER/rich_user1.json                                                                           \
    | solxact submit l 2>&1`
check_ki_paid $TEST_NAME $OWED_KI
if [ "`ki_baseline ${ENTRY_PUBKEY[1]}`" != "$DELEGATED" ]; then
    fail_test $TEST_NAME "Ki baseline is `ki_baseline ${ENTRY_PUBKEY[1]}`, expected $DELEGATED"
fi


# Now that it has been paid, Release of that entry, whose stake account is still activating, pays nothing more: the
# balance is still that of the two payments above
TEST_NAME=release_activating_nothing_owed
assert $TEST_NAME                                                                                                    \
`PROGRAM_PUBKEY=$PROGRAM_PUBKEY $SOURCE/scripts/user_release_tx.sh                                                   \
     $RICH_USER1_PUBKEY 1 0 1 ${STAKE_PUBKEY[1]}                                                                     \
    | solxact hash l                                                                                                 \
    | solxact sign $LEDGER/rich_user1.json                                                                           \
    | solxact submit l 2>&1`
check_ki_paid $TEST_NAME $OWED_KI


echo "All release_activating tests passed"
