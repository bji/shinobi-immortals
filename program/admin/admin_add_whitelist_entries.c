#pragma once

#include "shinobi_immortals/instruction.h"
#include "shinobi_immortals/block.h"
#include "util/util_whitelist.c"


static uint64_t add_whitelist_entries_data_size(uint16_t count)
{
    SI_AddWhitelistEntriesData *zero = 0;

    return (uint64_t) &(zero->entries[count]);
}


// Creates a new block of entries
static uint64_t admin_add_whitelist_entries(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,   state_account,                 ReadOnly,   NotSigner,  KnownAccount_ProgramState);
        DECLARE_ACCOUNT(1,   admin_account,                 ReadOnly,   Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(2,   funding_account,               ReadWrite,  Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(3,   block_account,                 ReadOnly,   NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(4,   whitelist_account,             ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(5,   system_program_account,        ReadOnly,   NotSigner,  KnownAccount_SystemProgram);
    }
    DECLARE_ACCOUNTS_NUMBER(6);

    // Ensure the the transaction has been authenticated by the admin
    if (!is_admin_account(state_account, admin_account->key)) {
        return SI_Error_PermissionDenied;
    }

    // Ensure that the instruction data is at least the minimum size
    if (params->data_len < sizeof(SI_AddWhitelistEntriesData)) {
        return SI_Error_InvalidDataSize;
    }

    // Cast to instruction data
    const SI_AddWhitelistEntriesData *data = (SI_AddWhitelistEntriesData *) params->data;

    // Ensure that the count is not too small or large
    if ((data->count == 0) || (data->count > SI_MAX_WHITELIST_ADD_ENTRIES)) {
        return SI_Error_InvalidData_First;
    }

    // Ensure that the instruction data is the correct size
    if (add_whitelist_entries_data_size(data->count) != params->data_len) {
        return SI_Error_InvalidDataSize;
    }

    // Create the whitelist entry account
    return add_whitelist_entries(whitelist_account, block_account, funding_account->key, data->count,
                                 data->entries, params->ka, params->ka_num);
}
