#pragma once

#include "shinobi_immortals/checked_cast.h"
#include "shinobi_immortals/instruction.h"
#include "util/util_token.c"
#include "util/util_transfer_lamports.c"


// Forward declaration
static uint64_t unveil_single_entry(const SI_Block *block,
                                    SI_Entry *entry,
                                    const Clock *clock,
                                    SI_salt_t salt,
                                    const SolAccountInfo *admin_account,
                                    const SolAccountInfo *authority_account,
                                    const SolAccountInfo *metaplex_metadata_account,
                                    const SolAccountInfo *transaction_accounts,
                                    int transaction_accounts_len,
                                    /* modifies */ uint64_t *total_lamports_to_move);


static uint64_t compute_unveil_entries_data_size(uint16_t entry_count)
{
    const SI_UnveilEntriesData *d = 0;

    // The total space needed is from the beginning of SI_UnveilEntriesData to the entries element one beyond the
    // total supported (i.e. if there are 100 entries, then then entry at index 100 starts at the first byte beyond
    // the array)
    return ((uint64_t) &(d->entry_salt[entry_count]));
}


static uint64_t admin_unveil_entries(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,   state_account,                 ReadOnly,   NotSigner,  KnownAccount_ProgramState);
        DECLARE_ACCOUNT(1,   admin_account,                 ReadWrite,  Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(2,   block_account,                 ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(3,   authority_account,             ReadWrite,  NotSigner,  KnownAccount_Authority);
        DECLARE_ACCOUNT(4,   system_program_account,        ReadOnly,   NotSigner,  KnownAccount_SystemProgram);
        DECLARE_ACCOUNT(5,   metaplex_program_account,      ReadOnly,   NotSigner,  KnownAccount_MetaplexProgram);
    }

    // There are 2 accounts per entry, following the 6 fixed accounts
    uint8_t entry_count = (params->ka_num - 6) / 2;

    // Must be exactly the fixed accounts + 2 accounts per entry
    DECLARE_ACCOUNTS_NUMBER(6 + (entry_count * 2));

    // Ensure the the transaction has been authenticated by the admin
    if (!is_admin_account(state_account, admin_account->key)) {
        return SI_Error_PermissionDenied;
    }

    // Make sure that the data is properly sized given the number of entries
    if (params->data_len != compute_unveil_entries_data_size(entry_count)) {
        return SI_Error_InvalidDataSize;
    }

    // Data can be used now
    const SI_UnveilEntriesData *data = (SI_UnveilEntriesData *) params->data;

    // Get the valid block data
    SI_Block *block = (SI_Block *) SI_checked_cast_block_account(block_account, 0);
    if (!block) {
        return SI_Error_InvalidAccount_First + 2;
    }

    // Load the clock, which is needed below
    Clock clock;
    if (sol_get_clock_sysvar(&clock)) {
        return SI_Error_FailedToGetClock;
    }

    // Ensure that the block is complete; cannot unveil entries of a block that is not complete yet
    if (!SI_block_is_complete(block)) {
        return SI_Error_BlockNotComplete;
    }

    // Ensure that the block has reached its unveil criteria; cannot unveil entries of a block that has not reached
    // unveil
    if (!SI_block_is_unveilable(block, clock.unix_timestamp)) {
        return SI_Error_BlockNotUnveilable;
    }

    // Make sure that the last entry to unveil does not exceed the number of entries in the block
    if ((data->first_entry + entry_count) > block->config.total_entry_count) {
        return SI_Error_InvalidData_First + 1;
    }

    // Keep track of total number of escrow lamports, paid to the authority account by purchasers of "veiled"
    // un-unveiled entries, that need to be moved to the admin account now that the entries are unveiled.
    uint64_t total_lamports_to_move = 0;

    // Unveil entries one by one
    for (uint16_t i = 0; i < entry_count; i++) {
        uint16_t destination_index = data->first_entry + i;

        // _account_num is defined by DECLARE_ACCOUNTS

        // This is the account info of the entry, as passed into the accounts list
        const SolAccountInfo *entry_account = &(params->ka[_account_num++]);

        // Ensure that the entry account is writable
        if (!entry_account->is_writable) {
            return SI_Error_InvalidAccountPermissions_First + 6;
        }

        // The salt is the corresponding entry in the input data
        SI_salt_t salt = data->entry_salt[i];

        // Get the validated Entry and ensure that it's for the provided block
        SI_Entry *entry = (SI_Entry *) SI_checked_cast_entry_of_block_account(block_account->key, entry_account, 0);
        if (!entry) {
            return SI_Error_InvalidAccount_First + 6;
        }

        // Make sure that it's the correct entry for the index
        if (entry->entry_index != destination_index) {
            return SI_Error_InvalidAccount_First + 6;
        }

        // This is the account info of the metaplex metadata for the entry, as passed into the accounts list
        const SolAccountInfo *metaplex_metadata_account = &(params->ka[_account_num++]);

        // Ensure that it's the correct metadata account for this entry
        if (!SolPubkey_same(metaplex_metadata_account->key, &(entry->metaplex_metadata_pubkey))) {
            return SI_Error_InvalidAccount_First + 7;
        }

        // Ensure that the metaplex metadata account is writable
        if (!metaplex_metadata_account->is_writable) {
            return SI_Error_InvalidAccountPermissions_First + 7;
        }

        // Do the unveiling of this entry
        uint64_t result = unveil_single_entry(block, entry, &clock, salt, admin_account, authority_account,
                                              metaplex_metadata_account, params->ka, params->ka_num,
                                              /* modifies */ &total_lamports_to_move);

        // If that unveil failed, then the entire transaction fails
        if (result) {
            return result;
        }
    }

    // All entries unveiled successfully.  Move the escrow lamports that needed to move.  This must be done at the end
    // to avoid errors with modified accounts used in cross-program invoke elsewhere in the transaction execution.
    if (total_lamports_to_move) {
        // Get the authority account's data, which records the total held in escrow
        SI_Authority *authority = (SI_Authority *) authority_account->data;

        *(admin_account->lamports) += total_lamports_to_move;
        *(authority_account->lamports) -= total_lamports_to_move;

        // The purchase prices of the unveiled entries are no longer held in escrow
        if (total_lamports_to_move > authority->veiled_escrow_lamports) {
            authority->veiled_escrow_lamports = 0;
        }
        else {
            authority->veiled_escrow_lamports -= total_lamports_to_move;
        }
    }

    return 0;
}


// This function unveils a single entry, which means ensuring that it meets all requirements for being a valid
// unveil, and then updates the entry state to their post-unveil values.  It returns nonzero on error, zero on
// success.
static uint64_t unveil_single_entry(const SI_Block *block,
                                    SI_Entry *entry,
                                    const Clock *clock,
                                    SI_salt_t salt,
                                    const SolAccountInfo *admin_account,
                                    const SolAccountInfo *authority_account,
                                    const SolAccountInfo *metaplex_metadata_account,
                                    const SolAccountInfo *transaction_accounts,
                                    int transaction_accounts_len,
                                    /* modifies */ uint64_t *total_lamports_to_move)
{
    // Ensure that the metaplex metadata account passed in is the actual metaplex metadata account for this token
    if (!SolPubkey_same(metaplex_metadata_account->key, &(entry->metaplex_metadata_pubkey))) {
        return SI_Error_InvalidMetadataAccount;
    }

    // Only do an unveiling if the entry is waiting to be unveiled
    switch (SI_entry_state(entry, block, clock->unix_timestamp)) {
    case SI_EntryState_WaitingForUnveilUnowned:
        break;
    case SI_EntryState_WaitingForUnveilOwned:
        // The SOL that was originally paid by the purchaser was moved into the authority account as a form of escrow,
        // in case the unveiling did not happen, the user could request a refund after the unveil period completed.  If
        // a refund was not completed, then move the funds from the escrow to the admin account.  The lamports to move
        // is added to the total value that is accumulated during the tx, to be moved at the very end.
        if (!entry->refund_awarded) {
            *total_lamports_to_move += entry->purchase_price_lamports;
        }
        break;
    default:
        // Already unveiled
        return SI_Error_AlreadyUnveiled;
    }

    // OK at this point, it is known that the mint account is valid, the token account is valid, the metaplex metadata
    // accounts is valid, and the entry is in a valid state.  So now compute the SHA-256 hash that will ensure that
    // these are correct for the unveiling of this entry.
    SI_sha256_t computed_sha256;

    // The computation of the hash is a two step process:
    // 1. Compute the SHA-256 hash of the entry metadata, into a contiguous buffer of bytes.  Then append the 8 bytes
    //    of salt onto the end.
    // 2. Compute SHA-256 of this buffer
    {
        uint8_t buffer[sizeof(SI_sha256_t) + 8];
        {
            SolBytes bytes;
            bytes.addr = (uint8_t *) &(entry->metadata);
            bytes.len = sizeof(entry->metadata);
            if (sol_sha256(&bytes, 1, buffer)) {
                return SI_Error_InvalidHash;
            }
        }

        * (SI_salt_t *) &(((SI_sha256_t *) buffer)[1]) = salt;

        {
            SolBytes bytes;
            bytes.addr = buffer;
            bytes.len = sizeof(buffer);
            if (sol_sha256(&bytes, 1, (uint8_t *) &computed_sha256)) {
                return SI_Error_InvalidHash;
            }
        }
    }

    // Now ensure that the entry's unveil_sha256 hash matches the computed hash.  This then verifies that the entry
    // has had its metadata set already to the correct unveiled values.
    if (sol_memcmp(&computed_sha256, &(entry->unveil_sha256), sizeof(SI_sha256_t))) {
        return SI_Error_InvalidHash;
    }

    // Update the metaplex metadata for the entry to include the level 0 state.
    uint64_t ret = set_metaplex_metadata_for_level(entry, 0, metaplex_metadata_account, transaction_accounts,
                                                   transaction_accounts_len);
    if (ret) {
        return ret;
    }

    // Now that the entry is unveiled, set its unveil timestamp, and zero out its unveil_sha256, which is what puts
    // the Entry into its unveiled state.
    entry->unveil_timestamp = clock->unix_timestamp;
    sol_memset(&(entry->unveil_sha256), 0, sizeof(entry->unveil_sha256));

    // That's all that is needed to complete the unveiling of an entry
    return 0;
}
