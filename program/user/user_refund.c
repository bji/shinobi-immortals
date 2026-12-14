#pragma once


static uint64_t user_refund(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts.  There is deliberately no separate
    // account for the destination of the refund: it always goes to the token owner, who must sign.  If it could go
    // anywhere else, then an owner could be tricked into signing a refund that is paid to someone else.
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,   token_owner_account,              ReadWrite,  Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(1,   block_account,                    ReadOnly,   NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(2,   entry_account,                    ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(3,   authority_account,                ReadWrite,  NotSigner,  KnownAccount_Authority);
        DECLARE_ACCOUNT(4,   token_account,                    ReadOnly,   NotSigner,  KnownAccount_NotKnown);
    }
    DECLARE_ACCOUNTS_NUMBER(5);

    // This instruction takes no data beyond the instruction code byte, so ensure that no data was supplied
    if (params->data_len != 1) {
        return SI_Error_InvalidDataSize;
    }

    // Get validated block account
    const SI_Block *block = SI_checked_cast_block_account(block_account, 0);
    if (!block) {
        return SI_Error_InvalidAccount_First + 1;
    }

    // Ensure that the block is complete; cannot refund from a block that is not complete yet
    if (!SI_block_is_complete(block)) {
        return SI_Error_BlockNotComplete;
    }

    // Get validated entry account
    SI_Entry *entry = (SI_Entry *) SI_checked_cast_entry_of_block_account(block_account->key, entry_account, 0);
    if (!entry) {
        return SI_Error_InvalidAccount_First + 2;
    }

    // Check to make sure that the entry token account is the owning token account of the single token of this
    // mint, and that the token_owner_account is the proper owner of that token account
    if (!is_token_owner(token_account, token_owner_account->key, &(entry->mint_pubkey), 1, false)) {
        return SI_Error_InvalidAccount_First + 4;
    }

    // Need the clock now
    Clock clock;
    if (sol_get_clock_sysvar(&clock)) {
        return SI_Error_FailedToGetClock;
    }

    // Check to make sure that the entry is waiting to be unveiled and is owned
    if (SI_entry_state(entry, block, clock.unix_timestamp) != SI_EntryState_WaitingForUnveilOwned) {
        return SI_Error_EntryNotUnveilable;
    }

    // Check to make sure that the block's unveil grace period has passed.  The grace period begins when the veiled
    // phase ends, whether because all veiled entries were sold or because the veiled phase duration elapsed;
    // SI_block_veiled_phase_end_timestamp() handles both cases.  (Using veiled_phase_end_timestamp directly would be
    // wrong in the second case, because it is still 0 then, which would open refunds as soon as the block became
    // unveilable.)
    if ((SI_block_veiled_phase_end_timestamp(block) + block->config.unveil_period_duration) > clock.unix_timestamp) {
        return SI_Error_EntryWaitingForUnveil;
    }

    // Check to make sure that the entry was not already refunded
    if (entry->refund_awarded) {
        return SI_Error_AlreadyRefunded;
    }

    // Get the authority account's data, which records the total held in escrow
    SI_Authority *authority = (SI_Authority *) authority_account->data;

    // OK, issue the refund, by taking lamports from the authority account and giving them to the token owner
    *(authority_account->lamports) -= entry->purchase_price_lamports;
    *(token_owner_account->lamports) += entry->purchase_price_lamports;

    // The refunded purchase price is no longer held in escrow
    if (entry->purchase_price_lamports > authority->veiled_escrow_lamports) {
        authority->veiled_escrow_lamports = 0;
    }
    else {
        authority->veiled_escrow_lamports -= entry->purchase_price_lamports;
    }

    // And mark it as refunded
    entry->refund_awarded = true;

    return 0;
}
