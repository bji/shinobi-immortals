#pragma once

#include "shinobi_immortals/block.h"
#include "shinobi_immortals/checked_cast.h"
#include "shinobi_immortals/instruction.h"
#include "util/util_entry.c"
#include "util/util_rent.c"
#include "util/util_whitelist.c"


// Creates a new block of entries
static uint64_t admin_create_block(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,   state_account,                 ReadOnly,   NotSigner,  KnownAccount_ProgramState);
        DECLARE_ACCOUNT(1,   admin_account,                 ReadOnly,   Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(2,   funding_account,               ReadWrite,  Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(3,   block_account,                 ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(4,   system_program_account,        ReadOnly,   NotSigner,  KnownAccount_SystemProgram);
        // The block's whitelist account.  Only used, and only checked, if the block uses a whitelist
        // (whitelist_duration > 0); otherwise any account may be supplied.
        DECLARE_ACCOUNT(5,   whitelist_account,             ReadOnly,   NotSigner,  KnownAccount_NotKnown);
    }
    DECLARE_ACCOUNTS_NUMBER(6);

    // Ensure the the transaction has been authenticated by the admin
    if (!is_admin_account(state_account, admin_account->key)) {
        return SI_Error_PermissionDenied;
    }

    // If the block exists and is a valid block, then fail - can't re-create a valid block
    if (SI_checked_cast_block_account(block_account, 0)) {
        return SI_Error_InvalidAccount_First + 3;
    }

    // Ensure that the instruction data is the correct size
    if (params->data_len != sizeof(SI_CreateBlockData)) {
        return SI_Error_InvalidDataSize;
    }

    // Cast to instruction data
    const SI_CreateBlockData *data = (SI_CreateBlockData *) params->data;

    const SI_BlockConfiguration *config = &(data->config);

    // Sanitize inputs.  A block must have at least one entry, and at most SI_MAX_BLOCK_ENTRIES, since an entry's index
    // is written in 3 digits in the name of its token (see create_entry_metaplex_metadata); a larger index would not
    // fit, and two entries would get the same name.
    if ((config->total_entry_count == 0) || (config->total_entry_count > SI_MAX_BLOCK_ENTRIES)) {
        return SI_Error_InvalidData_First + 0;
    }
    // Likewise the group and block numbers are written in 3 and 4 digits in the names of the block's entries' tokens,
    // so they must fit in those.  (The block account's address is derived from the full u32 values, so a larger number
    // would still make a separate block; but its entries' token names would be the same as another block's.)
    if (config->group_number >= SI_MAX_GROUPS) {
        return SI_Error_InvalidData_First + 9;
    }
    if (config->block_number >= SI_MAX_BLOCKS_PER_GROUP) {
        return SI_Error_InvalidData_First + 10;
    }
    // There cannot be more veiled entries than entries.  This is checked regardless of the veiled phase duration.
    if (config->total_veiled_count > config->total_entry_count) {
        return SI_Error_InvalidData_First + 1;
    }
    // If there are veiled entries, then veiled values apply
    if (config->total_veiled_count > 0) {
        // Veiled entries are sold during the veiled phase, so there must be one.  (A zero duration would make the block
        // unveilable one second after it is completed, while leaving veiled entries purchasable in that second.)  The
        // converse, a nonzero duration with no veiled entries, is allowed: the duration then has no effect.
        if (config->veiled_phase_duration == 0) {
            return SI_Error_InvalidData_First + 8;
        }
        // Ensure that the initial veiled price is no more than 100,000,000 SOL to avoid overflow
        if (config->veiled_start_price_lamports > (100ul * 1000ul * 1000ul * LAMPORTS_PER_SOL)) {
            return SI_Error_InvalidData_First + 2;
        }
        // Ensure that the final veiled price is not greater than the initial veiled price
        if (config->minimum_price_lamports > config->veiled_start_price_lamports) {
            return SI_Error_InvalidData_First + 3;
        }
    }

    // (A block has an auction exactly when its auction_duration is nonzero, so an auction always has a nonzero
    // duration.  A block without an auction may have a final_sale_duration of 0, in which case an unveiled entry is
    // sold at minimum_price_lamports from the start.)

    // Ensure that the final start price is no more than 100,000,000 SOL, to avoid overflow
    if (config->final_start_price_lamports > (100ul * 1000ul * 1000ul * LAMPORTS_PER_SOL)) {
        return SI_Error_InvalidData_First + 5;
    }
    // Ensure that the final start price is >= the minimum price
    if (config->final_start_price_lamports < config->minimum_price_lamports) {
        return SI_Error_InvalidData_First + 6;
    }

    // Ensure that the minimum price of an entry is >= rent exempt minimum of a bid account, to ensure that bids
    // can always be created
    if (config->minimum_price_lamports < get_rent_exempt_minimum(sizeof(SI_Bid))) {
        return SI_Error_InvalidData_First + 7;
    }

    // If the block has both a whitelist and an auction, then its whitelist period must end by the end of its veiled
    // phase.  A whitelist controls only who may buy (see user_buy.c); Bid never checks it, and is not meant to.  So a
    // whitelist period that was configured to extend into the block's auctions would appear to restrict them to
    // whitelisted accounts, when in fact anyone could bid in them.  Both periods begin when the block is completed, so
    // their durations can be compared directly.  A block with no veiled entries has no veiled phase (its
    // veiled_phase_duration has no effect), and its auctions can begin as soon as it is completed, so it cannot have
    // both.
    //
    // This compares the periods as configured.  If all of the veiled entries are sold before the veiled phase would
    // otherwise end, then entries can be unveiled, and so their auctions can begin, earlier than that.  The check of
    // the number of whitelist entries below ensures that the whitelist is empty by then.
    if ((config->whitelist_duration > 0) && (config->auction_duration > 0) &&
        ((config->total_veiled_count == 0) || (config->whitelist_duration > config->veiled_phase_duration))) {
        return SI_Error_InvalidData_First + 11;
    }

    // If the block uses a whitelist, then its whitelist must already exist and have entries in it.  A whitelist can
    // only be created and added to before its block is created (see add_whitelist_entries), and a non-empty whitelist
    // cannot be deleted from the time its block is created until the block's whitelist period is over (see
    // delete_whitelist_account).  So with this check, a block that uses a whitelist always has one, fixed from the
    // moment the block is created, for its entire whitelist period; rather than having no whitelist at all, which
    // would leave it open to everyone (see whitelist_check).
    if (config->whitelist_duration > 0) {
        // The whitelist account must be the one at this block's whitelist address
        SolPubkey whitelist_address;
        if (!compute_whitelist_address(block_account->key, &whitelist_address) ||
            !SolPubkey_same(whitelist_account->key, &whitelist_address)) {
            return SI_Error_InvalidAccount_First + 5;
        }
        // And it must be a valid whitelist with entries in it
        const SI_Whitelist *whitelist = get_validated_whitelist(whitelist_account);
        if (!whitelist || (whitelist->count == 0)) {
            return SI_Error_WhitelistRequired;
        }
        // If the block has an auction, then its whitelist must have no more entries than there are veiled entries.
        // Entries can only be unveiled during the whitelist period (which ends by the end of the veiled phase, as
        // checked above) if all of the veiled entries have been sold during it, and each of those sales removed an
        // entry from the whitelist, if it was not already empty.  So with this check, the whitelist is always either
        // empty or past its period by the time that anything is unveiled, and so never restricts who may buy an entry
        // that was auctioned but received no bids.
        if ((config->auction_duration > 0) && (whitelist->count > config->total_veiled_count)) {
            return SI_Error_InvalidData_First + 12;
        }
    }

    // Create the block account
    uint64_t ret = create_block_account(block_account, config->group_number, config->block_number,
                                        config->total_entry_count, funding_account->key, params->ka, params->ka_num);
    if (ret) {
        return ret;
    }

    // The program has succeeded.  Initialize the block data.
    SI_Block *block = (SI_Block *) (block_account->data);

    block->account_type = SI_AccountType_Block;

    block->config = *config;

    return 0;
}
