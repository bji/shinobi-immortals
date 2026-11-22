#pragma once

#include "shinobi_immortals/instruction.h"
#include "shinobi_immortals/block.h"
#include "util/util_whitelist.c"


// Deletes a whitelist that is no longer needed
static uint64_t admin_delete_whitelist(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,   state_account,                 ReadOnly,   NotSigner,  KnownAccount_ProgramState);
        DECLARE_ACCOUNT(1,   admin_account,                 ReadWrite,  Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(2,   block_account,                 ReadOnly,   NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(3,   whitelist_account,             ReadWrite,  NotSigner,  KnownAccount_NotKnown);
    }
    DECLARE_ACCOUNTS_NUMBER(4);

    // Ensure the the transaction has been authenticated by the admin
    if (!is_admin_account(state_account, admin_account->key)) {
        return SI_Error_PermissionDenied;
    }

    // Ensure that the instruction data is the correct size
    if (params->data_len != sizeof(SI_DeleteWhitelistData)) {
        return SI_Error_InvalidDataSize;
    }

    // Get the clock sysvar, needed below
    Clock clock;
    if (sol_get_clock_sysvar(&clock)) {
        return SI_Error_FailedToGetClock;
    }

    // Delete the whitelist account if the conditions are correct for doing so, returning the lamports to the
    // admin account
    return delete_whitelist_account(whitelist_account, block_account, &clock, admin_account,
                                    params->ka, params->ka_num);
}
