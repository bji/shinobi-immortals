#pragma once

#include "shinobi_immortals/checked_cast.h"
#include "util/util_stake.c"


static uint64_t user_bind(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts.  There is deliberately no separate
    // account for the withdraw authority of the stake account: the token owner must be the withdraw authority.  Release
    // and ReAuthorize return the stake account to the token owner, so if these could be different wallets, then the
    // owner of an Immortal could trick someone else into binding their stake account to it, and then Release to take
    // that stake account for themselves.
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,  block_account,                 ReadOnly,  NotSigner,   KnownAccount_NotKnown);
        DECLARE_ACCOUNT(1,  entry_account,                 ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(2,  token_owner_account,           ReadOnly,   Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(3,  token_account,                 ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(4,  stake_account,                 ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(5,  shinobi_systems_vote_account,  ReadOnly,   NotSigner,  KnownAccount_ShinobiSystemsVote);
        DECLARE_ACCOUNT(6,  authority_account,             ReadOnly,   NotSigner,  KnownAccount_Authority);
        DECLARE_ACCOUNT(7,  clock_sysvar_account,          ReadOnly,   NotSigner,  KnownAccount_ClockSysvar);
        DECLARE_ACCOUNT(8,  stake_program_account,         ReadOnly,   NotSigner,  KnownAccount_StakeProgram);
        DECLARE_ACCOUNT(9,  stake_config_account,          ReadOnly,   NotSigner,  KnownAccount_StakeConfig);
        DECLARE_ACCOUNT(10, stake_history_sysvar_account,  ReadOnly,   NotSigner,  KnownAccount_StakeHistorySysvar);
        DECLARE_ACCOUNT(11, entry_mint_account,            ReadOnly,   NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(12, spl_token_program_account,     ReadOnly,   NotSigner,  KnownAccount_SPLTokenProgram);
    }
    DECLARE_ACCOUNTS_NUMBER(13);

    // This instruction takes no data beyond the instruction code byte, so ensure that no data was supplied
    if (params->data_len != 1) {
        return SI_Error_InvalidDataSize;
    }

    // This is the block data
    const SI_Block *block = SI_checked_cast_block_account(block_account, 0);
    if (!block) {
        return SI_Error_InvalidAccount_First;
    }

    // This is the entry data
    SI_Entry *entry = (SI_Entry *) SI_checked_cast_entry_of_block_account(block_account->key, entry_account, 0);
    if (!entry) {
        return SI_Error_InvalidAccount_First + 1;
    }

    // Get the clock sysvar, needed below
    Clock clock;
    if (sol_get_clock_sysvar(&clock)) {
        return SI_Error_FailedToGetClock;
    }

    // Check to make sure that the entry is in an Owned state, which is the only state from which a bind operation is
    // valid.
    if (SI_entry_state(entry, 0, clock.unix_timestamp) != SI_EntryState_Owned) {
        return SI_Error_NotBindable;
    }

    // Deserialize the stake account into a Stake instance
    Stake stake;
    if (!decode_stake_account(stake_account, &stake)) {
        return SI_Error_InvalidAccount_First + 4;
    }

    // - Must be in Initialized or Stake state
    switch (stake.state) {
    case StakeState_Initialized:
    case StakeState_Stake:
        break;
    default:
        return SI_Error_InvalidAccount_First + 4;
    }

    // - Must have the token owner as its withdraw authority, so that the wallet that the stake account is returned to
    //   by Release or ReAuthorize is the wallet that it came from (see above)
    if (!SolPubkey_same(&(stake.meta.authorize.withdrawer), token_owner_account->key)) {
        return SI_Error_InvalidAccount_First + 4;
    }

    // - Must not be locked.  Don't bother checking custodian, that feature just isn't supported here
    if ((stake.meta.lockup.unix_timestamp > clock.unix_timestamp) || (stake.meta.lockup.epoch > clock.epoch)) {
        return SI_Error_InvalidAccount_First + 4;
    }

    // Check to make sure that the entry token is owned by the token owner account.  A frozen token account is allowed
    // here only so that it can be refused with its own error below.
    if (!is_token_owner(token_account, token_owner_account->key, &(entry->mint_pubkey), 1, true)) {
        return SI_Error_InvalidAccount_First + 2;
    }

    // The token account must not already be frozen.  The entry is not bound (checked above), so if it is frozen, it was
    // left that way by a Release with the no_thaw flag set, and the token owner must thaw it with Thaw first.
    if (is_token_account_frozen(token_account)) {
        return SI_Error_TokenAccountFrozen;
    }

    // Check to make sure that the correct entry mint account was passed in; it is needed to freeze the token account
    if (!SolPubkey_same(entry_mint_account->key, &(entry->mint_pubkey))) {
        return SI_Error_InvalidAccount_First + 11;
    }

    // If the stake account is actively delegated to another validator, then it will be deactivated below, to be
    // delegated to Shinobi Systems once it has cooled down.  Make sure that the stake program will allow it to be
    // delegated again: stake that was delegated before the stake program's minimum delegation was raised can be smaller
    // than the minimum, and once deactivated, could not be delegated to any validator.  It would sit idle while bound,
    // and could not even go back to its original validator after being released.  What will be delegated is the whole
    // balance beyond the rent exempt reserve, so an owner can make a small stake account acceptable by transferring
    // lamports to it first.
    //
    // No other stake account needs this check: one that is not actively delegated is delegated below, which the stake
    // program itself refuses if it is too small, and one that is actively delegated to Shinobi Systems is left as it
    // is.
    if ((stake.state == StakeState_Stake) && (stake.stake.delegation.deactivation_epoch == UINT64_MAX) &&
        !is_shinobi_systems_vote_account(&(stake.stake.delegation.voter_pubkey))) {
        uint64_t minimum_delegation;
        if (!get_stake_minimum_delegation(&minimum_delegation, params->ka, params->ka_num) ||
            (SI_saturating_sub(*(stake_account->lamports), stake.meta.rent_exempt_reserve) < minimum_delegation)) {
            return SI_Error_StakeTooSmall;
        }
    }

    // Freeze the token account that holds the entry's token.  From now until the stake account is returned to the
    // token's owner (by Release or ReAuthorize), the token cannot be transferred or burned, and its token account
    // cannot be closed or given a new owner.  So the token cannot be destroyed or lost while this program holds a
    // stake account for it, and cannot change hands with a stake account attached.  This applies for the whole time
    // that the program holds the stake account, including while a stake account that was delegated elsewhere is
    // deactivating and waiting to be re-delegated.
    freeze_token_account(token_account->key, entry_mint_account->key, params->ka, params->ka_num);

    // Use stake account program to set all authorities to the authority.  The token owner is the current withdraw
    // authority, as checked above.
    set_stake_authorities(stake_account->key, token_owner_account->key, &(Constants.authority_pubkey), params->ka,
                          params->ka_num);

    // If the stake account is in an initialized state, or it's staked with a deactivation epoch (meaning it was
    // deactivated already), delegate it to Shinobi Systems.  If the deactivation is partially complete (which would
    // occur if Solana has had such high levels of stake movement that total stake movement is being spread across
    // multiple epochs - something that has never happened in the history of Solana), then this will fail; but it can
    // be tried again later when the deactivation is complete.  Delegating a stake account that is still cooling down
    // also fails, with the stake program's TooSoonToRedelegate error.  Any such failure aborts the transaction.
    if ((stake.state == StakeState_Initialized) ||
        ((stake.state == StakeState_Stake) &&
         (stake.stake.delegation.deactivation_epoch != UINT64_MAX))) {
        delegate_stake_signed(stake_account->key, &(Constants.shinobi_systems_vote_pubkey), params->ka, params->ka_num);

        // Re-decode the stake account, to get the new delegation information
        if (!decode_stake_account(stake_account, &stake)) {
            return SI_Error_InvalidAccount_First + 4;
        }
    }
    // Else the stake account is delegated (because the only other stake state possible is StakeState_Stake according
    // to the switch done already above), and if it's not delegated to Shinobi Systems, deactivate it, so that in the
    // next epoch it can be re-delegated to Shinobi Systems with the Delegate instruction.
    else if (!is_shinobi_systems_vote_account(&(stake.stake.delegation.voter_pubkey))) {
        deactivate_stake_signed(stake_account->key, params->ka, params->ka_num);

        // The Ki baseline will be updated when anyone_delegate next happens and successfully delegates to Shinobi
        // Systems
    }

    // Record the stake account address
    entry->owned.stake_account = *(stake_account->key);

    // Record current lamports in the stake account to be used for ki harvesting purposes
    entry->owned.last_ki_harvest_stake_account_lamports = stake.stake.delegation.stake;

    // Epochs bound are counted only for epochs during the whole of which the entry holds the stake account, so the
    // first epoch that can be counted is the next one.  An entry is never bound twice in the same epoch without
    // being released in between, which counts only epochs before the release's epoch, so this never causes any epoch
    // to be counted twice.
    entry->epochs_bound_counted_to_epoch = clock.epoch + 1;

    return 0;
}
