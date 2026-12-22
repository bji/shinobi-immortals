#pragma once

#include "shinobi_immortals/instruction.h"
#include "shinobi_immortals/block.h"
#include "inc/clock.h"
#include "shinobi_immortals/entry.h"
#include "shinobi_immortals/checked_cast.h"
#include "util/util_accounts.c"
#include "util/util_block.c"
#include "util/util_entry.c"
#include "util/util_metaplex.c"
#include "util/util_token.c"


// Forward declaration
static uint64_t add_entry(SolAccountInfo *entry_accounts, const SolPubkey *block_key, const SI_Block *block,
                          uint16_t entry_index, const SolPubkey *funding_key, const SI_AddEntriesToBlockData *data,
                          const SI_sha256_t *entry_sha256, const SolAccountInfo *transaction_accounts,
                          int transaction_accounts_len);


static uint64_t compute_add_entries_data_size(uint16_t entry_count)
{
    const SI_AddEntriesToBlockData *d = 0;

    // The total space needed is from the beginning of SI_AddEntriesToBlockData to the entries element one beyond the
    // total supported (i.e. if there are 100 entries, then then entry at index 100 starts at the first byte beyond
    // the array)
    return ((uint64_t) &(d->entry_sha256s[entry_count]));
}


static uint64_t admin_add_entries_to_block(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,   state_account,                 ReadOnly,   NotSigner,  KnownAccount_ProgramState);
        DECLARE_ACCOUNT(1,   admin_account,                 ReadOnly,   Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(2,   funding_account,               ReadWrite,  Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(3,   block_account,                 ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(4,   authority_account,             ReadOnly,   NotSigner,  KnownAccount_Authority);
        DECLARE_ACCOUNT(5,   system_program_account,        ReadOnly,   NotSigner,  KnownAccount_SystemProgram);
        DECLARE_ACCOUNT(6,   spl_token_program_account,     ReadOnly,   NotSigner,  KnownAccount_SPLTokenProgram);
        DECLARE_ACCOUNT(7,   metaplex_program_account,      ReadOnly,   NotSigner,  KnownAccount_MetaplexProgram);
        DECLARE_ACCOUNT(8,   rent_sysvar_account,           ReadOnly,   NotSigner,  KnownAccount_RentSysvar);
    }

    // There are 4 accounts per entry following the 9 fixed accounts
    uint8_t entry_count = (params->ka_num - 9) / 4;

    // Must be exactly the fixed accounts + 4 accounts per entry
    DECLARE_ACCOUNTS_NUMBER(9 + (entry_count * 4));

    // Ensure the the transaction has been authenticated by the admin
    if (!is_admin_account(state_account, admin_account->key)) {
        return SI_Error_PermissionDenied;
    }

    // Make sure that the input data is the correct size
    if (params->data_len != compute_add_entries_data_size(entry_count)) {
        return SI_Error_InvalidDataSize;
    }

    // Cast to instruction data
    const SI_AddEntriesToBlockData *data = (SI_AddEntriesToBlockData *) params->data;

    // Get the validated Block data
    SI_Block *block = (SI_Block *) SI_checked_cast_block_account(block_account, 0);
    if (!block) {
        return SI_Error_InvalidAccount_First + 3;
    }

    // If the block is already complete, then can't add entries
    if (SI_block_is_complete(block)) {
        return SI_Error_BlockAlreadyComplete;
    }

    // Make sure that the entry range is within the range of entries in the block
    if ((data->first_entry + entry_count) > block->config.total_entry_count) {
        return SI_Error_InvalidData_First + 2;
    }

    // Add each entry one by one
    for (uint8_t i = 0; i < entry_count; i++) {
        uint16_t entry_index = ((uint16_t) data->first_entry) + i;

        // This is the group of accounts for this entry
        SolAccountInfo *entry_accounts = &(params->ka[9 + (4 * i)]);

        // This is the entry details for the entry
        const SI_sha256_t *entry_sha256 = &(data->entry_sha256s[i]);

        // If the entry has already been added, then there is nothing to do for it, as long as it was added with the
        // same SHA-256; this allows a transaction that seemed to have failed, but had not, to be submitted again.  If
        // it was added with a different SHA-256, then fail: an entry's SHA-256 can never be changed, and if this
        // succeeded, the admin would believe that the new one had been stored, and might discard the metadata and salt
        // of the one that actually was, without which the entry could never be unveiled.
        if (block->entries_added_bitmap[entry_index / 8] & (1 << (entry_index % 8))) {
            // Make sure that the entry account really is the entry of this block at this index
            const SI_Entry *entry = SI_checked_cast_entry_of_block_account(block_account->key, &(entry_accounts[0]), 0);
            if (!entry || (entry->entry_index != entry_index)) {
                return SI_Error_InvalidAccount_First + 9;
            }
            // The block was not complete when this instruction began (checked above), so the entry cannot have been
            // unveiled, and still has its SHA-256
            if (sol_memcmp(&(entry->unveil_sha256), entry_sha256, sizeof(*entry_sha256))) {
                return SI_Error_EntryAlreadyAdded;
            }
            continue;
        }

        // Don't allow an all-zero SHA-256.  It is meaningless in this context and can only cause unexpected behaviors
        if (SI_is_all_zeroes(entry_sha256, sizeof(*entry_sha256))) {
            return SI_Error_InvalidData_First + 3;
        }

        // Add the entry
        uint64_t result = add_entry(entry_accounts, block_account->key, block, entry_index, funding_account->key,
                                    data, entry_sha256, params->ka, params->ka_num);

        if (result) {
            return result;
        }

        // Set the bit indicating that the entry was added
        block->entries_added_bitmap[entry_index / 8] |= (1 << (entry_index % 8));

        // Now the total number of entries added is increased
        block->added_entries_count += 1;
    }

    // If the block has just been completed, then set the block_start_time to the current time.
    if (SI_block_is_complete(block)) {
        Clock clock;
        if (sol_get_clock_sysvar(&clock)) {
            return SI_Error_FailedToGetClock;
        }
        block->block_start_timestamp = clock.unix_timestamp;
        // If the number of veiled entries is 0, then the veiled phase is already done, and so the unveil phase starts
        // immediately.
        if (block->config.total_veiled_count == 0) {
            block->veiled_phase_end_timestamp = clock.unix_timestamp;
        }
    }

    return 0;
}


static uint64_t add_entry(SolAccountInfo *entry_accounts, const SolPubkey *block_key, const SI_Block *block,
                          uint16_t entry_index, const SolPubkey *funding_key, const SI_AddEntriesToBlockData *data,
                          const SI_sha256_t *entry_sha256, const SolAccountInfo *transaction_accounts,
                          int transaction_accounts_len)
{
    SolAccountInfo *entry_account =                     &(entry_accounts[0]);
    SolAccountInfo *mint_account =                      &(entry_accounts[1]);
    SolAccountInfo *token_account =                     &(entry_accounts[2]);
    SolAccountInfo *metaplex_metadata_account =         &(entry_accounts[3]);

    // Check permissions
    if (!entry_account->is_writable) {
        return SI_Error_InvalidAccountPermissions_First + 9;
    }
    if (!mint_account->is_writable) {
        return SI_Error_InvalidAccountPermissions_First + 10;
    }
    if (!token_account->is_writable) {
        return SI_Error_InvalidAccountPermissions_First + 11;
    }
    if (!metaplex_metadata_account->is_writable) {
        return SI_Error_InvalidAccountPermissions_First + 12;
    }

    // Create the mint account
    uint64_t ret = create_entry_mint_account(mint_account, block_key, entry_index, funding_key, transaction_accounts,
                                             transaction_accounts_len);
    if (ret) {
        return ret;
    }

    // Create the entry token account
    ret = create_entry_token_account(token_account, mint_account->key, funding_key, transaction_accounts,
                                     transaction_accounts_len);
    if (ret) {
        return ret;
    }

    // Mint one instance of the token into the token account
    mint_tokens(mint_account->key, token_account->key, 1, transaction_accounts, transaction_accounts_len);

    // Create the metaplex metadata
    create_entry_metaplex_metadata(metaplex_metadata_account->key, mint_account->key,
                                   funding_key, block->config.group_number, block->config.block_number,
                                   entry_index, data->metaplex_metadata_uri,
                                   &(Constants.shinobi_systems_vote_pubkey),
                                   &(data->second_metaplex_metadata_creator),
                                   transaction_accounts, transaction_accounts_len);

    // Revoke the mint authority so that it is not fungible
    revoke_mint_authority(mint_account->key, &(Constants.authority_pubkey), transaction_accounts,
                          transaction_accounts_len);

    // Do not create metaplex edition metadata because:
    // 1. It's useless and an extra cost
    // 2. Metaplex currently requires that they be mint authority for any token which has a master edition.  But this
    //    then gives them rights to mint another token, which in effect gives them the ability to release that token,
    //    which basically gives metaplex ownership of all stake accounts.
    //
    // Edition metadata will only be possible of metaplex changes their program to not require mint authority (which
    // they don't need anyway, they just need to verify that there is no mint authority), and is only really needed
    // if it proves necessarry for people to see this useless "master edition" metadata.

    // Create the entry account
    ret = create_entry_account(entry_account, mint_account->key, funding_key, transaction_accounts,
                               transaction_accounts_len);
    if (ret) {
        return ret;
    }

    // Initialize the entry account data
    SI_Entry *entry = (SI_Entry *) (entry_account->data);

    entry->account_type = SI_AccountType_Entry;

    entry->block_pubkey = *block_key;

    entry->group_number = block->config.group_number;

    entry->block_number = block->config.block_number;

    entry->entry_index = entry_index;

    entry->mint_pubkey = *(mint_account->key);

    entry->token_pubkey = *(token_account->key);

    entry->metaplex_metadata_pubkey = *(metaplex_metadata_account->key);

    entry->minimum_price_lamports = block->config.minimum_price_lamports;

    // The block has an auction exactly when its auction_duration is nonzero; the entry's duration is then the
    // auction's, and otherwise the final sale period's
    entry->has_auction = (block->config.auction_duration != 0);

    entry->duration = entry->has_auction ? block->config.auction_duration : block->config.final_sale_duration;

    entry->non_auction_start_price_lamports = block->config.final_start_price_lamports;

    entry->unveil_sha256 = *entry_sha256;

    return 0;
}
