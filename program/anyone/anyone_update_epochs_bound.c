#pragma once

#include "shinobi_immortals/checked_cast.h"
#include "util/util_ki.c"
#include "util/util_stake.c"


// Brings an entry's epochs_bound up to date, so that it is exact as of the current epoch: it then counts every
// completed epoch, up to but not including the current one, in which the entry was bound with stake active at Shinobi
// Systems (see count_epochs_bound in util_ki.c).
//
// epochs_bound is otherwise only brought up to date by instructions that examine the entry's stake account for other
// reasons (Harvest, LevelUp, Release, Delegate and ReAuthorize), so for a bound entry it may be out of date.  This
// instruction exists so that another program, for example a game, can rely on epochs_bound simply by reading the
// entry, without having to read and interpret the entry's stake account itself: a transaction that includes this
// instruction before the game's own instruction gives the game an exact value.  The game's website can add this
// instruction to such transactions on the user's behalf.
//
// It is permissionless because it can do only one thing, which is to count epochs that the entry has actually been
// bound for, exactly as any of the instructions listed above would.  It never counts an epoch twice, so calling it
// any number of times, at any time, has the same effect as calling it once.
//
// If the entry is not bound, then there is nothing to count: epochs_bound was brought up to date when the entry was
// last released (or reauthorized), and cannot change until it is bound again.  This instruction then succeeds without
// doing anything, and the stake account passed in is not used, and may be any account.  This allows a game to include
// this instruction in every transaction that needs an exact epochs_bound, without having to know whether the entry is
// bound.

static uint64_t anyone_update_epochs_bound(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,  entry_account,                 ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        // The entry's stake account if the entry is bound; any account otherwise, since it is then not used
        DECLARE_ACCOUNT(1,  stake_account,                 ReadOnly,   NotSigner,  KnownAccount_NotKnown);
    }
    DECLARE_ACCOUNTS_NUMBER(2);

    // This instruction takes no data beyond the instruction code byte, so ensure that no data was supplied
    if (params->data_len != 1) {
        return SI_Error_InvalidDataSize;
    }

    // This is the entry data
    SI_Entry *entry = (SI_Entry *) SI_checked_cast_entry_account(entry_account, 0);
    if (!entry) {
        return SI_Error_InvalidAccount_First + 0;
    }

    // Get the clock sysvar, needed below
    Clock clock;
    if (sol_get_clock_sysvar(&clock)) {
        return SI_Error_FailedToGetClock;
    }

    // If the entry is not bound, then epochs_bound is already exact, so there is nothing to do
    if (SI_entry_state(entry, 0, clock.unix_timestamp) != SI_EntryState_OwnedAndBound) {
        return 0;
    }

    // Check to make sure that the stake account passed in is actually bound to the entry
    if (!SolPubkey_same(&(entry->owned.stake_account), stake_account->key)) {
        return SI_Error_InvalidAccount_First + 1;
    }

    // Decode the stake account
    Stake stake;
    if (!decode_stake_account(stake_account, &stake)) {
        return SI_Error_InvalidAccount_First + 1;
    }

    // Count the epochs bound since they were last counted
    count_epochs_bound(&stake, entry, clock.epoch);

    return 0;
}
