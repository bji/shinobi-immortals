#pragma once

#include "shinobi_immortals/checked_cast.h"
#include "shinobi_immortals/instruction.h"
#include "inc/clock.h"
#include "util/util_accounts.c"
#include "util/util_block.c"


static uint64_t compute_set_metadata_bytes_data_size(uint16_t bytes_count)
{
    const SI_SetMetadataBytesData *b = 0;

    return ((uint64_t) &(b->bytes[bytes_count]));
}


static uint64_t admin_set_metadata_bytes(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,   state_account,                 ReadOnly,   NotSigner,  KnownAccount_ProgramState);
        DECLARE_ACCOUNT(1,   admin_account,                 ReadOnly,   Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(2,   block_account,                 ReadOnly,   NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(3,   entry_account,                 ReadWrite,  NotSigner,  KnownAccount_NotKnown);
    }
    DECLARE_ACCOUNTS_NUMBER(4);

    // Ensure the the transaction has been authenticated by the admin
    if (!is_admin_account(state_account, admin_account->key)) {
        return SI_Error_PermissionDenied;
    }

    // Get the instruction data
    if (params->data_len < sizeof(SI_SetMetadataBytesData)) {
        return SI_Error_InvalidDataSize;
    }

    const SI_SetMetadataBytesData *data = (SI_SetMetadataBytesData *) params->data;

    // Get the block data
    const SI_Block *block = SI_checked_cast_block_account(block_account, 0);
    if (!block) {
        return SI_Error_InvalidAccount_First + 2;
    }

    // Get the entry data
    SI_Entry *entry = (SI_Entry *) SI_checked_cast_entry_of_block_account(block_account->key, entry_account, 0);
    if (!entry) {
        return SI_Error_InvalidAccount_First + 3;
    }

    // Make sure that the block is complete; can't be setting metadata into blocks for which all the entries
    // have not been added yet
    if (!SI_block_is_complete(block)) {
        return SI_Error_BlockNotComplete;
    }

    // Make sure that the block has achieved its unveil criteria
    Clock clock;
    if (sol_get_clock_sysvar(&clock)) {
        return SI_Error_FailedToGetClock;
    }
    if (!SI_block_is_unveilable(block, clock.unix_timestamp)) {
        return SI_Error_BlockNotUnveilable;
    }

    if (params->data_len != compute_set_metadata_bytes_data_size(data->bytes_count)) {
        return SI_Error_InvalidDataSize;
    }

    // Check to make sure that the data written will not go beyond the bounds of the metadata
    if (((uint32_t) data->start_index + (uint32_t) data->bytes_count) > sizeof(SI_EntryMetadata)) {
        return SI_Error_InvalidData_First + 1;
    }

    // The entry can only have its metadata set if it's waiting to be unveiled, i.e. in a PreUnveil state
    // Not passing in block because don't care which exact PreUnveil state it is
    if (SI_entry_state(entry, 0, clock.unix_timestamp) != SI_EntryState_PreUnveil) {
        return SI_Error_AlreadyUnveiled;
    }

    // All checks passed, set the data
    uint8_t *metadata_buffer = (uint8_t *) &(entry->metadata);

    sol_memcpy(&(metadata_buffer[data->start_index]), data->bytes, data->bytes_count);

    // All done

    return 0;
}
