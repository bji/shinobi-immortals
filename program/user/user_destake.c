#pragma once

#include "shinobi_immortals/checked_cast.h"
#include "shinobi_immortals/instruction.h"
#include "util/util_ki.c"
#include "util/util_stake.c"


static uint64_t user_destake(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts.  The accounts that are only used
    // to harvest Ki (6, 7 and 13) are declared here with no requirements, because they must not be able to cause a
    // failure when no Ki is to be harvested; their requirements are checked below if Ki is to be harvested.  In the
    // same way, the token account (4) is declared read-only and the entry mint account (14) with no requirements,
    // because they only need more than that if the token account is to be thawed; that is checked below.
    //
    // There is deliberately no separate account for the owner of the Ki destination account: harvested Ki, like the
    // stake account, always goes to the token owner, who must sign (see user_harvest.c for why).
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,   funding_account,                  ReadWrite,  Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(1,   block_account,                    ReadOnly,   NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(2,   entry_account,                    ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(3,   token_owner_account,              ReadOnly,   Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(4,   token_account,                    ReadOnly,   NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(5,   stake_account,                    ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(6,   ki_destination_account,           ReadOnly,   NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(7,   ki_mint_account,                  ReadOnly,   NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(8,   authority_account,                ReadOnly,   NotSigner,  KnownAccount_Authority);
        DECLARE_ACCOUNT(9,   clock_sysvar_account,             ReadOnly,   NotSigner,  KnownAccount_ClockSysvar);
        DECLARE_ACCOUNT(10,  system_program_account,           ReadOnly,   NotSigner,  KnownAccount_SystemProgram);
        DECLARE_ACCOUNT(11,  stake_program_account,            ReadOnly,   NotSigner,  KnownAccount_StakeProgram);
        DECLARE_ACCOUNT(12,  spl_token_program_account,        ReadOnly,   NotSigner,  KnownAccount_SPLTokenProgram);
        DECLARE_ACCOUNT(13,  spl_ata_program_account,          ReadOnly,   NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(14,  entry_mint_account,               ReadOnly,   NotSigner,  KnownAccount_NotKnown);
    }
    DECLARE_ACCOUNTS_NUMBER(15);

    // Make sure that the input data is the correct size
    if (params->data_len != sizeof(SI_DestakeData)) {
        return SI_Error_InvalidDataSize;
    }

    // Cast to instruction data
    const SI_DestakeData *data = (SI_DestakeData *) params->data;

    // The no_ki_harvest flag must be exactly 0 or 1, so that a malformed transaction cannot be mistaken for a request
    // to forfeit Ki
    if (data->no_ki_harvest > 1) {
        return SI_Error_InvalidData_First;
    }

    // The no_thaw flag must be exactly 0 or 1, so that a malformed transaction cannot be mistaken for a request to
    // leave the token account frozen
    if (data->no_thaw > 1) {
        return SI_Error_InvalidData_First + 1;
    }

    // To make the remaining code a little more readable ...
    bool should_harvest_ki = !data->no_ki_harvest;
    bool should_thaw_token = !data->no_thaw;

    // If Ki is to be harvested, then the accounts that are used to harvest it must be the correct accounts with the
    // correct permissions.  These are the checks that the account declarations above would otherwise have made, and
    // they fail with the same errors.
    if (should_harvest_ki) {
        // The Ki destination account must be writable, since Ki is minted into it
        if (!ki_destination_account->is_writable) {
            return SI_Error_InvalidAccountPermissions_First + 6;
        }
        // The Ki mint must be the Ki mint, and writable, since Ki is minted from it
        if (!check_known_account(ki_mint_account, KnownAccount_KiMint)) {
            return SI_Error_InvalidAccount_First + 7;
        }
        if (!ki_mint_account->is_writable) {
            return SI_Error_InvalidAccountPermissions_First + 7;
        }
        // The Associated Token Account program is used to create the Ki destination account if it doesn't exist
        if (!check_known_account(spl_ata_program_account, KnownAccount_SPLATAProgram)) {
            return SI_Error_InvalidAccount_First + 13;
        }
    }

    // Get validated block and entry, which checks all validity of those accounts
    const SI_Block *block = SI_checked_cast_block_account(block_account, 0);
    if (!block) {
        return SI_Error_InvalidAccount_First + 1;
    }

    // Ensure that the block is complete; cannot stake in a block that is not complete yet
    if (!SI_block_is_complete(block)) {
        return SI_Error_BlockNotComplete;
    }

    // This is the entry data
    SI_Entry *entry = (SI_Entry *) SI_checked_cast_entry_of_block_account(block_account->key, entry_account, 0);
    if (!entry) {
        return SI_Error_InvalidAccount_First + 2;
    }

    // Get the clock sysvar, needed below
    Clock clock;
    if (sol_get_clock_sysvar(&clock)) {
        return SI_Error_FailedToGetClock;
    }

    // Check to make sure that the entry is staked
    if (SI_entry_state(entry, block, clock.unix_timestamp) != SI_EntryState_OwnedAndStaked) {
        return SI_Error_NotStaked;
    }

    // Check to make sure that the entry token is owned by the token owner account.  The entry is staked, so its token
    // account is frozen.
    if (!is_token_owner(token_account, token_owner_account->key, &(entry->mint_pubkey), 1, true)) {
        return SI_Error_InvalidAccount_First + 4;
    }

    // If the token account is to be thawed, then it must be writable, and the correct entry mint account must have
    // been passed in, since it is needed to thaw the token account.  These are the checks that the account
    // declarations above would otherwise have made, and they fail with the same errors.
    if (should_thaw_token) {
        if (!token_account->is_writable) {
            return SI_Error_InvalidAccountPermissions_First + 4;
        }
        if (!SolPubkey_same(entry_mint_account->key, &(entry->mint_pubkey))) {
            return SI_Error_InvalidAccount_First + 14;
        }
    }

    // Check to make sure that the stake account passed in is actually staked in the entry
    if (!SolPubkey_same(&(entry->owned.stake_account), stake_account->key)) {
        return SI_Error_InvalidAccount_First + 5;
    }

    // Harvest Ki, unless the instruction data says not to.  The stake account must be decoded if Ki is to be
    // harvested.  If not, it is not required to be decodable; this allows a destake with no Ki harvest even if
    // decoding the stake account would fail (which could occur if there were a change to the format of stake
    // accounts).
    Stake stake;
    bool stake_decoded = decode_stake_account(stake_account, &stake);
    if (should_harvest_ki) {
        if (!stake_decoded) {
            return SI_Error_InvalidAccount_First + 5;
        }

        // This also brings the count of epochs staked up to date
        harvest_ki(&stake, block, entry, ki_destination_account, token_owner_account->key,
                   funding_account->key, &clock, params->ka, params->ka_num);
    }
    // Even without a harvest, count the epochs staked since they were last counted, if the stake account can be
    // decoded; this is the last chance to count them.  If it cannot be decoded, they are forfeited, just as unharvested
    // Ki is.
    else if (stake_decoded) {
        count_epochs_staked(&stake, entry, clock.epoch);
    }

    // Use stake account program to set all authorities to the token owner; must do this signed since the
    // program authority is currently the withdraw authority of the stake account
    set_stake_authorities_signed(stake_account->key, token_owner_account->key, params->ka, params->ka_num);

    // The stake account has been returned, so thaw the token account that was frozen when the entry was staked; the
    // token can be transferred again.  This is skipped if the instruction data says not to, leaving the token account
    // frozen until the token owner runs Thaw.  The token account of a staked entry is always frozen, but this is only
    // done if it actually is, so that if it were somehow not frozen, the stake account could still be returned (the
    // SPL Token program fails an attempt to thaw an account that is not frozen).
    if (should_thaw_token && is_token_account_frozen(token_account)) {
        thaw_token_account(token_account->key, entry_mint_account->key, params->ka, params->ka_num);
    }

    // No longer staked, all fields in owned should be zeroed out
    sol_memset(&(entry->owned), 0, sizeof(entry->owned));

    return 0;
}
