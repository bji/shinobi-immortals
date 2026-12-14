#pragma once

#include "shinobi_immortals/instruction.h"
#include "inc/types.h"
#include "checked_math.h"
#include "shinobi_immortals/calc.h"
#include "shinobi_immortals/checked_cast.h"
#include "util/util_token.c"
#include "util/util_transfer_lamports.c"
#include "util/util_whitelist.c"


static uint64_t user_buy(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts.  There is deliberately no separate
    // account for the owner of the token destination account: the funding account, which pays and must sign, is always
    // the owner of what it buys.  If these could be different wallets, then someone could be tricked into paying for an
    // entry that goes to someone else.  A buyer who wants another wallet to have the entry can transfer it afterwards.
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,   funding_account,                  ReadWrite,  Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(1,   state_account,                    ReadOnly,   NotSigner,  KnownAccount_ProgramState);
        DECLARE_ACCOUNT(2,   admin_account,                    ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(3,   authority_account,                ReadWrite,  NotSigner,  KnownAccount_Authority);
        DECLARE_ACCOUNT(4,   block_account,                    ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(5,   whitelist_account,                ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(6,   entry_account,                    ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(7,   entry_token_account,              ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(8,   entry_mint_account,               ReadOnly,   NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(9,   token_destination_account,        ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(10,  program_account,                  ReadOnly,   NotSigner,  KnownAccount_SelfProgram);
        DECLARE_ACCOUNT(11,  spl_token_program_account,        ReadOnly,   NotSigner,  KnownAccount_SPLTokenProgram);
        DECLARE_ACCOUNT(12,  spl_ata_program_account,          ReadOnly,   NotSigner,  KnownAccount_SPLATAProgram);
        DECLARE_ACCOUNT(13,  system_program_account,           ReadOnly,   NotSigner,  KnownAccount_SystemProgram);
    }
    DECLARE_ACCOUNTS_NUMBER(14);

    // Ensure that the correct admin account was passed in
    if (!is_admin_account(state_account, admin_account->key)) {
        return SI_Error_InvalidAccount_First + 2;
    }

    // Make sure that the input data is the correct size
    if (params->data_len != sizeof(SI_BuyData)) {
        return SI_Error_InvalidDataSize;
    }

    // Cast to instruction data
    const SI_BuyData *data = (SI_BuyData *) params->data;

    // This is the block data
    SI_Block *block = (SI_Block *) SI_checked_cast_block_account(block_account, 0);
    if (!block) {
        return SI_Error_InvalidAccount_First + 4;
    }

    // Ensure that the block is complete; cannot buy anything from a block that is not complete yet
    if (!SI_block_is_complete(block)) {
        return SI_Error_BlockNotComplete;
    }

    // This is the entry data
    SI_Entry *entry = (SI_Entry *) SI_checked_cast_entry_of_block_account(block_account->key, entry_account, 0);
    if (!entry) {
        return SI_Error_InvalidAccount_First + 6;
    }

    // Check that the correct token account address is supplied
    if (!SolPubkey_same(entry_token_account->key, &(entry->token_pubkey))) {
        return SI_Error_InvalidAccount_First + 7;
    }

    // Check that the correct mint account address is supplied
    if (!SolPubkey_same(entry_mint_account->key, &(entry->mint_pubkey))) {
        return SI_Error_InvalidAccount_First + 8;
    }

    // Get the clock sysvar, needed below
    Clock clock;
    if (sol_get_clock_sysvar(&clock)) {
        return SI_Error_FailedToGetClock;
    }

    // No need to check that the token is owned by the program; if it is not, then the SPL token program invoke of the
    // transfer of the token from the token account to the destination account will simply fail and the transaction
    // will then fail

    const SolAccountInfo *funds_destination_account;
    uint64_t purchase_price_lamports;

    switch (SI_entry_state(entry, block, clock.unix_timestamp)) {
    case SI_EntryState_PreUnveilOwned:
    case SI_EntryState_WaitingForUnveilOwned:
    case SI_EntryState_Owned:
    case SI_EntryState_OwnedAndStaked:
    case SI_EntryState_Reauthorized:
        // Already owned (a reauthorized entry was necessarily owned when it was reauthorized), can't be purchased again
        return SI_Error_AlreadyOwned;

    case SI_EntryState_WaitingForUnveilUnowned:
        // In unveil grace period waiting to be unveiled, can't be purchased
        return SI_Error_EntryWaitingForUnveil;

    case SI_EntryState_InAuction:
        // In auction, can't be purchased, can only be bid on
        return SI_Error_EntryInAuction;

    case SI_EntryState_WaitingToBeClaimed:
        // Has a winning auction bid, can't be purchased
        return SI_Error_EntryWaitingToBeClaimed;

    case SI_EntryState_PreUnveilUnowned:
        // Pre-unveil but not owned yet.  Can be purchased as a veiled entry.

        // The destination of funds is the authority account, which is where the purchase price is stored until
        // the entry is unveiled (and if the entry is never unveiled and the user requests a refund, then the
        // funds are removed from that account and returned back to the user)
        funds_destination_account = authority_account;

        // Compute price of veiled entry
        purchase_price_lamports =
            SI_compute_price(block->config.veiled_phase_duration, block->config.veiled_start_price_lamports,
                             block->config.minimum_price_lamports,
                             SI_saturating_sub(clock.unix_timestamp, block->block_start_timestamp));

        // Update the entry's block to indicate that one more veiled entry was purchased.  If this is the last
        // veiled entry to purchase before the block becomes unveilable, then the block unveil period begins.
        block->veiled_sold_count += 1;
        if (block->veiled_sold_count == block->config.total_veiled_count) {
            block->veiled_phase_end_timestamp = clock.unix_timestamp;
        }

        break;

    case SI_EntryState_Unowned:
        // Unowned, unveiled, and not in an auction.  Can be purchased.

        // The destination of funds is the admin account
        funds_destination_account = admin_account;

        // Compute purchase price.  If the entry had an auction, then being unowned means that it was never bid on,
        // so its price post-auction is the minimum price
        if (entry->has_auction) {
            purchase_price_lamports = block->config.minimum_price_lamports;
        }
        // Else, use SI_compute_price to compute the price of a non-auction entry
        else {
            purchase_price_lamports =
                SI_compute_price(entry->duration, entry->non_auction_start_price_lamports,
                                 entry->minimum_price_lamports,
                                 SI_saturating_sub(clock.unix_timestamp, entry->unveil_timestamp));
        }

        break;

    case SI_EntryState_PreUnveil:
        // This case isn't possible because a block was provided to SI_entry_state
        return SI_Error_InternalProgrammingError;
    }

    // Check to make sure that the actual price is not higher than the price that the user has indicated willingness
    // to pay
    if (purchase_price_lamports > data->maximum_price_lamports) {
        return SI_Error_PriceTooHigh;
    }

    // Check to ensure that the funds source has at least the purchase price lamports
    if (purchase_price_lamports > *(funding_account->lamports)) {
        return SI_Error_InsufficientFunds;
    }

    // If the block has a whitelist enabled, check to make sure that the funding account is whitelisted.  This will
    // remove the funding account from the whitelist on success, thus preventing the funding account from buying another
    // entry in this block (unless it has an additional entry in the whitelist) until the whitelist period ends.
    if ((block->config.whitelist_duration > 0) &&
        (clock.unix_timestamp < (block->block_start_timestamp + block->config.whitelist_duration)) &&
        !whitelist_check(whitelist_account, block_account->key, funding_account->key)) {
        return SI_Error_FailedWhitelistCheck;
    }

    // Transfer the purchase price from the funds source to the funds destination account
    util_transfer_lamports(funding_account->key, funds_destination_account->key, purchase_price_lamports,
                           params->ka, params->ka_num);

    // Record the purchase price of a veiled entry as held in escrow, so that it is never mistaken for excess lamports
    // that the admin may withdraw from the authority account.  It leaves escrow when the entry is unveiled or
    // refunded.
    if (funds_destination_account == authority_account) {
        SI_Authority *authority = (SI_Authority *) authority_account->data;
        authority->veiled_escrow_lamports += purchase_price_lamports;
    }

    // Ensure that the token destination account exists, and is owned by the funding account.  If it is neither a token
    // account that the funding account already owns, nor the address of the funding account's associated token account,
    // then this aborts the transaction.
    create_associated_token_account_idempotent(token_destination_account, &(entry->mint_pubkey),
                                               funding_account->key, funding_account->key, params->ka,
                                               params->ka_num);

    // Transfer the token to the token destination account
    transfer_entry_token(entry, token_destination_account, params->ka, params->ka_num);

    // Set the purchase price in the Entry now that it's been purchased
    entry->purchase_price_lamports = purchase_price_lamports;

    // The Metaplex metadata's primary_sale_happened flag is deliberately not set.  Its only use is to distinguish
    // primary from secondary sales for royalties, and entries have no royalties (seller_fee_basis_points is 0); and
    // the token's owner can set it at any time with the Metaplex Metadata program's UpdatePrimarySaleHappenedViaToken
    // instruction.  Setting it here would only make buying, and settling winning bids, depend on the Metaplex
    // Metadata program for no benefit.

    // Finally, close the entry's token account since it will never be used again.  The lamports go to the admin
    // account.
    close_entry_token(entry, admin_account->key, params->ka, params->ka_num);

    return 0;
}
