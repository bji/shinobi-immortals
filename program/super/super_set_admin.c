#pragma once

#include "shinobi_immortals/instruction.h"
#include "solana_sdk.h"

#include "inc/constants.h"
#include "shinobi_immortals/error.h"
#include "inc/instruction_accounts.h"
#include "shinobi_immortals/program_state.h"
#include "util/util_accounts.c"


static uint64_t super_set_admin(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,   superuser_account,             ReadOnly,   Signer,     KnownAccount_SuperUser);
        DECLARE_ACCOUNT(1,   state_account,                 ReadWrite,  NotSigner,  KnownAccount_ProgramState);
    }
    DECLARE_ACCOUNTS_NUMBER(2);

    // Ensure that the input data is the correct size
    if (params->data_len != sizeof(SI_SetAdminData)) {
        return SI_Error_InvalidDataSize;
    }

    const SI_SetAdminData *data = (SI_SetAdminData *) params->data;

    // Ensure that the program_state account data is the correct size
    if (state_account->data_len != sizeof(SI_ProgramState)) {
        return SI_Error_InvalidAccount_First + 1;
    }

    SI_ProgramState *program_state = (SI_ProgramState *) (state_account->data);

    // Ensure that the program_state account is of the correct type
    if (program_state->account_type != SI_AccountType_ProgramState) {
        return SI_Error_InvalidAccount_First + 1;
    }

    // Update the admin pubkey
    program_state->admin_pubkey = data->admin_pubkey;

    return 0;
}
