// The implementation of shinobi_immortals/instruction.h, which documents each of its functions

#include "shinobi_immortals/instruction.h"
#include "shinobi_immortals/id.h"
#include "shinobi_immortals/pda.h"
#include "shinobi_immortals/state.h"


// A builder for each instruction of the Shinobi Immortals program, for clients that build transactions, and for
// programs that invoke the program.
//
// Each builds an SI_Instruction holding exactly the accounts (with their permissions) and data that the program
// expects: the same as the corresponding script in scripts/ makes, which the tests check, account by account and byte
// by byte.  The builders are in the order of the instructions' codes.  The data of each is its SI_...Data structure of
// instruction.h, copied byte for byte (with its padding zeroed), so that it is laid out exactly as the program reads
// it; this needs a little-endian target, as Solana and every host that it runs on are.
//
// An SI_Instruction holds its accounts and data itself.  Each builder begins by initializing the whole of it
// (instruction_begin), and then adds the instruction's accounts and data.
//
// Instructions about an entry take the entry itself (as read from its account), from which they take the addresses
// that they need.  Addresses that must be derived (the entry's own address, associated token accounts, and so on) are
// derived with pda.c, which costs a little time off chain, and a lot of compute units on chain.
//
// Each builder returns SI_BuildError_None, or the reason that the instruction could not be built.


#ifndef SI_OFF_CHAIN

uint64_t SI_invoke_signed(const SI_Instruction *instruction, const SolAccountInfo *account_infos,
                          int account_infos_len, const SolSignerSeeds *signers_seeds, int signers_seeds_len)
{
    // An instruction that was not built successfully is incomplete, and is not invoked
    if (instruction->error != SI_BuildError_None) {
        return ERROR_INVALID_ARGUMENT;
    }

    // The runtime takes each account as a SolAccountMeta, which refers to its address rather than holding it; these
    // refer to the addresses in [instruction], and exist only for this invocation, while [instruction] does
    SolAccountMeta metas[SI_MAX_INSTRUCTION_ACCOUNTS];
    for (uint32_t i = 0; i < instruction->account_count; i++) {
        metas[i].pubkey = (SolPubkey *) &(instruction->accounts[i].pubkey);
        metas[i].is_writable = instruction->accounts[i].is_writable;
        metas[i].is_signer = instruction->accounts[i].is_signer;
    }

    // The instruction, as the runtime takes it, which likewise refers to [instruction]'s program id and data
    const SolInstruction sol_instruction = {
        .program_id = (SolPubkey *) &(instruction->program_id),
        .accounts = metas,
        .account_len = instruction->account_count,
        .data = (uint8_t *) instruction->data,
        .data_len = instruction->data_len
    };

    return sol_invoke_signed(&sol_instruction, account_infos, account_infos_len, signers_seeds, signers_seeds_len);
}


uint64_t SI_invoke(const SI_Instruction *instruction, const SolAccountInfo *account_infos, int account_infos_len)
{
    // With no signers, as sol_invoke does
    return SI_invoke_signed(instruction, account_infos, account_infos_len, 0, 0);
}

#endif


// Building blocks
// ------------------------------------------------------------------------------------------------------

// Makes [instruction] an instruction of the program with no accounts, no data, and no error, whatever it held before.
// Only the counts say how much of its accounts and data are in use, so those need not be cleared.
static void instruction_begin(SI_Instruction *instruction)
{
    const SolPubkey program_id = { SI_SELF_PROGRAM_PUBKEY_ARRAY };

    instruction->program_id = program_id;
    instruction->account_count = 0;
    instruction->data_len = 0;
    instruction->error = SI_BuildError_None;
}


// Records [error] as the error of [instruction], if it has none yet, and returns the error of [instruction]
static SI_BuildError instruction_fail(SI_Instruction *instruction, SI_BuildError error)
{
    if (instruction->error == SI_BuildError_None) {
        instruction->error = error;
    }

    return instruction->error;
}


// Adds the account [pubkey] to [instruction], with the given permissions
static void instruction_account(SI_Instruction *instruction, const SolPubkey *pubkey, bool is_signer,
                                bool is_writable)
{
    if (instruction->account_count == SI_MAX_INSTRUCTION_ACCOUNTS) {
        instruction_fail(instruction, SI_BuildError_AccountsFull);
        return;
    }

    SI_AccountMeta *meta = &(instruction->accounts[instruction->account_count++]);
    meta->pubkey = *pubkey;
    meta->is_signer = is_signer;
    meta->is_writable = is_writable;
}


// Adds the fixed account whose address is the initializer [array] (one of id.h) to [instruction]
#define SI_INSTRUCTION_FIXED_ACCOUNT(instruction, array, is_signer, is_writable)                                      \
    do {                                                                                                            \
        const SolPubkey fixed_account = { array };                                                                  \
        instruction_account((instruction), &fixed_account, (is_signer), (is_writable));                          \
    } while (0)


// Adds the [length] bytes at [bytes] to the data of [instruction]
static void instruction_bytes(SI_Instruction *instruction, const void *bytes, uint64_t length)
{
    if ((SI_MAX_INSTRUCTION_DATA - instruction->data_len) < length) {
        instruction_fail(instruction, SI_BuildError_DataFull);
        return;
    }

    const uint8_t *b = (const uint8_t *) bytes;
    for (uint64_t i = 0; i < length; i++) {
        instruction->data[instruction->data_len++] = b[i];
    }
}


// Zeroes the [length] bytes at [bytes]: an instruction's data structure, before its fields are set, so that its
// padding is zero
static void zero_bytes(void *bytes, uint64_t length)
{
    uint8_t *b = (uint8_t *) bytes;
    while (length--) {
        *b++ = 0;
    }
}


// Sets [result] to the derived address whose finding is [found] (the result of one of the SI_find_ functions of
// pda.c), recording a failure in [instruction] if it was not found
static void instruction_derived(SI_Instruction *instruction, bool found)
{
    if (!found) {
        instruction_fail(instruction, SI_BuildError_NoAddress);
    }
}


// Sets [result] to the address of [entry], derived from its mint
static void instruction_entry_address(SI_Instruction *instruction, const SI_Entry *entry, SolPubkey *result)
{
    instruction_derived(instruction, SI_find_entry_address(&(entry->mint_pubkey), result, 0));
}


// Sets [result] to [owner]'s associated token account for [mint]
static void instruction_associated_token(SI_Instruction *instruction, const SolPubkey *owner,
                                         const SolPubkey *mint, SolPubkey *result)
{
    instruction_derived(instruction, SI_find_associated_token_address(owner, mint, result, 0));
}


// Adds the instruction data structure [data], [length] bytes long, to the data of [instruction]
#define SI_INSTRUCTION_DATA(instruction, data) instruction_bytes((instruction), &(data), sizeof(data))


// Adds the data of an instruction that has no data beyond its code
static void instruction_code_only(SI_Instruction *instruction, SI_InstructionCode code)
{
    uint8_t byte = (uint8_t) code;
    instruction_bytes(instruction, &byte, 1);
}


// Superuser instructions
// -----------------------------------------------------------------------------------------------
//
// These can only be performed by the superuser, whose address is compiled into the program.

SI_BuildError SI_build_initialize(SI_Instruction *instruction, const SolPubkey *superuser,
                                  const SolPubkey *admin, uint32_t initial_reward_bps)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    // The superuser, who must sign, and who pays for the accounts that are created
    instruction_account(instruction, superuser, true, true);
    // The program state account, the program authority account, and the Ki and bid marker mints and their Metaplex
    // metadata, which are created
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_KI_MINT_PUBKEY_ARRAY, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_KI_METADATA_PUBKEY_ARRAY, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_BID_MARKER_MINT_PUBKEY_ARRAY, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_BID_MARKER_METADATA_PUBKEY_ARRAY, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_RENT_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SYSTEM_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_METAPLEX_PROGRAM_PUBKEY_ARRAY, false, false);
    // The reference stake account, which is created and delegated to Shinobi Systems, and what that needs
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_REFERENCE_STAKE_PUBKEY_ARRAY, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SHINOBI_SYSTEMS_VOTE_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_CLOCK_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_HISTORY_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_CONFIG_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_PROGRAM_PUBKEY_ARRAY, false, false);

    SI_InitializeData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_Initialize;
    data.admin_pubkey = *admin;
    data.initial_reward_bps = initial_reward_bps;
    SI_INSTRUCTION_DATA(instruction, data);

    return instruction->error;
}


SI_BuildError SI_build_set_admin(SI_Instruction *instruction, const SolPubkey *superuser,
                                 const SolPubkey *new_admin)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    // The superuser, who must sign
    instruction_account(instruction, superuser, true, false);
    // The program state account, which records the admin
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, true);

    SI_SetAdminData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_SetAdmin;
    data.admin_pubkey = *new_admin;
    SI_INSTRUCTION_DATA(instruction, data);

    return instruction->error;
}


// Admin instructions
// ---------------------------------------------------------------------------------------------------
//
// These can only be performed by the admin, whose address is held in the program state account.  Where a [funding]
// account is taken, it pays for the accounts that are created, and must also sign; if it is 0 (null), the admin pays.

SI_BuildError SI_build_create_block(SI_Instruction *instruction, const SolPubkey *admin,
                                    const SI_BlockConfiguration *config, const SolPubkey *funding)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey block, whitelist;
    instruction_derived(instruction, SI_find_block_address(config->group_number, config->block_number, &block, 0));
    instruction_derived(instruction, SI_find_whitelist_address(&block, &whitelist, 0));

    // The program state account, which identifies the admin
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, false);
    // The admin, who must sign
    instruction_account(instruction, admin, true, false);
    // The funding account, which pays for the block account
    instruction_account(instruction, funding ? funding : admin, true, true);
    // The block account, which is created
    instruction_account(instruction, &block, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SYSTEM_PROGRAM_PUBKEY_ARRAY, false, false);
    // The block's whitelist, which is used only if the block has a whitelist period
    instruction_account(instruction, &whitelist, false, false);

    SI_CreateBlockData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_CreateBlock;
    data.config = *config;
    SI_INSTRUCTION_DATA(instruction, data);

    return instruction->error;
}


SI_BuildError SI_build_add_entries_to_block(SI_Instruction *instruction, const SolPubkey *admin,
                                            uint32_t group_number, uint32_t block_number,
                                            const char *metaplex_metadata_uri,
                                            const SolPubkey *second_creator, uint16_t first_entry_index,
                                            const SI_sha256_t *entry_sha256s, uint32_t entry_count,
                                            const SolPubkey *funding)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    uint64_t uri_length = 0;
    while (metaplex_metadata_uri[uri_length]) {
        uri_length++;
    }
    if (uri_length > SI_MAX_URI_LENGTH) {
        return instruction_fail(instruction, SI_BuildError_UriTooLong);
    }
    if (entry_count > SI_MAX_ADD_ENTRIES) {
        return instruction_fail(instruction, SI_BuildError_TooManyEntries);
    }

    SolPubkey block;
    instruction_derived(instruction, SI_find_block_address(group_number, block_number, &block, 0));

    // The program state account, which identifies the admin
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, false);
    // The admin, who must sign
    instruction_account(instruction, admin, true, false);
    // The funding account, which pays for the accounts of each entry
    instruction_account(instruction, funding ? funding : admin, true, true);
    // The block
    instruction_account(instruction, &block, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SYSTEM_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_METAPLEX_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_RENT_SYSVAR_PUBKEY_ARRAY, false, false);

    for (uint32_t i = 0; i < entry_count; i++) {
        SolPubkey mint, entry, token, metadata;
        instruction_derived(instruction, SI_find_entry_mint_address(&block, (uint16_t) (first_entry_index + i),
                                                                    &mint, 0));
        instruction_derived(instruction, SI_find_entry_address(&mint, &entry, 0));
        instruction_derived(instruction, SI_find_entry_token_address(&mint, &token, 0));
        instruction_derived(instruction, SI_find_metaplex_metadata_address(&mint, &metadata, 0));
        // The entry, its mint, its own token account, and its Metaplex metadata, which are created
        instruction_account(instruction, &entry, false, true);
        instruction_account(instruction, &mint, false, true);
        instruction_account(instruction, &token, false, true);
        instruction_account(instruction, &metadata, false, true);
    }

    // The fixed part of the data, then the SHA-256 of each entry.  The program treats a second creator of all zeroes
    // (the system program's address) as none.
    SI_AddEntriesToBlockData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_AddEntriesToBlock;
    for (uint64_t i = 0; i < uri_length; i++) {
        data.metaplex_metadata_uri[i] = (uint8_t) metaplex_metadata_uri[i];
    }
    if (second_creator) {
        data.second_metaplex_metadata_creator = *second_creator;
    }
    data.first_entry = first_entry_index;
    SI_INSTRUCTION_DATA(instruction, data);
    instruction_bytes(instruction, entry_sha256s, ((uint64_t) entry_count) * sizeof(SI_sha256_t));

    return instruction->error;
}


SI_BuildError SI_build_set_metadata_bytes(SI_Instruction *instruction, const SolPubkey *admin,
                                          uint32_t group_number, uint32_t block_number,
                                          uint16_t entry_index, uint16_t start_index,
                                          const uint8_t *bytes, uint64_t bytes_count)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    if (bytes_count > UINT16_MAX) {
        return instruction_fail(instruction, SI_BuildError_TooManyBytes);
    }

    SolPubkey block, mint, entry;
    instruction_derived(instruction, SI_find_block_address(group_number, block_number, &block, 0));
    instruction_derived(instruction, SI_find_entry_mint_address(&block, entry_index, &mint, 0));
    instruction_derived(instruction, SI_find_entry_address(&mint, &entry, 0));

    // The program state account, which identifies the admin
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, false);
    // The admin, who must sign
    instruction_account(instruction, admin, true, false);
    instruction_account(instruction, &block, false, false);
    // The entry, whose metadata is set
    instruction_account(instruction, &entry, false, true);

    SI_SetMetadataBytesData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_SetMetadataBytes;
    data.start_index = start_index;
    data.bytes_count = (uint16_t) bytes_count;
    SI_INSTRUCTION_DATA(instruction, data);
    instruction_bytes(instruction, bytes, bytes_count);

    return instruction->error;
}


SI_BuildError SI_build_unveil_entries(SI_Instruction *instruction, const SolPubkey *admin,
                                      uint32_t group_number, uint32_t block_number,
                                      uint16_t first_entry_index, const SI_salt_t *salts,
                                      uint32_t salt_count)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    if (salt_count > SI_MAX_UNVEIL_ENTRIES) {
        return instruction_fail(instruction, SI_BuildError_TooManyEntries);
    }

    SolPubkey block;
    instruction_derived(instruction, SI_find_block_address(group_number, block_number, &block, 0));

    // The program state account, which identifies the admin
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, false);
    // The admin, who must sign, and who receives the escrowed purchase prices of unveiled entries
    instruction_account(instruction, admin, true, true);
    instruction_account(instruction, &block, false, true);
    // The program authority, which holds the purchase prices of veiled entries in escrow
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SYSTEM_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_METAPLEX_PROGRAM_PUBKEY_ARRAY, false, false);

    for (uint32_t i = 0; i < salt_count; i++) {
        SolPubkey mint, entry, metadata;
        instruction_derived(instruction, SI_find_entry_mint_address(&block, (uint16_t) (first_entry_index + i),
                                                                    &mint, 0));
        instruction_derived(instruction, SI_find_entry_address(&mint, &entry, 0));
        instruction_derived(instruction, SI_find_metaplex_metadata_address(&mint, &metadata, 0));
        // The entry, which is unveiled, and its Metaplex metadata, which is updated
        instruction_account(instruction, &entry, false, true);
        instruction_account(instruction, &metadata, false, true);
    }

    SI_UnveilEntriesData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_UnveilEntries;
    data.first_entry = first_entry_index;
    SI_INSTRUCTION_DATA(instruction, data);
    instruction_bytes(instruction, salts, ((uint64_t) salt_count) * sizeof(SI_salt_t));

    return instruction->error;
}


SI_BuildError SI_build_add_whitelist_entries(SI_Instruction *instruction, const SolPubkey *admin,
                                             uint32_t group_number, uint32_t block_number,
                                             const SolPubkey *addresses, uint32_t address_count,
                                             const SolPubkey *funding)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    if ((address_count == 0) || (address_count > SI_MAX_WHITELIST_ADD_ENTRIES)) {
        return instruction_fail(instruction, SI_BuildError_InvalidWhitelistCount);
    }

    SolPubkey block, whitelist;
    instruction_derived(instruction, SI_find_block_address(group_number, block_number, &block, 0));
    instruction_derived(instruction, SI_find_whitelist_address(&block, &whitelist, 0));

    // The program state account, which identifies the admin
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, false);
    // The admin, who must sign
    instruction_account(instruction, admin, true, false);
    // The funding account, which pays for the whitelist account if it is created
    instruction_account(instruction, funding ? funding : admin, true, true);
    // The block, which must not exist yet
    instruction_account(instruction, &block, false, false);
    // The block's whitelist
    instruction_account(instruction, &whitelist, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SYSTEM_PROGRAM_PUBKEY_ARRAY, false, false);

    SI_AddWhitelistEntriesData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_AddWhitelistEntries;
    data.count = (uint16_t) address_count;
    SI_INSTRUCTION_DATA(instruction, data);
    instruction_bytes(instruction, addresses, ((uint64_t) address_count) * sizeof(SolPubkey));

    return instruction->error;
}


SI_BuildError SI_build_delete_whitelist(SI_Instruction *instruction, const SolPubkey *admin,
                                        uint32_t group_number, uint32_t block_number)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey block, whitelist;
    instruction_derived(instruction, SI_find_block_address(group_number, block_number, &block, 0));
    instruction_derived(instruction, SI_find_whitelist_address(&block, &whitelist, 0));

    // The program state account, which identifies the admin
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, false);
    // The admin, who must sign, and who receives the whitelist's lamports
    instruction_account(instruction, admin, true, true);
    // The block, which need not exist
    instruction_account(instruction, &block, false, false);
    // The block's whitelist, which is deleted
    instruction_account(instruction, &whitelist, false, true);

    instruction_code_only(instruction, SI_Instruction_DeleteWhitelist);

    return instruction->error;
}


SI_BuildError SI_build_withdraw_excess(SI_Instruction *instruction, const SolPubkey *admin,
                                       SI_WithdrawExcessAccountType account_type,
                                       const SolPubkey *address)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey from = { SI_STATE_PUBKEY_ARRAY };
    switch (account_type) {
    case SI_WithdrawExcessAccountType_ProgramState:
        break;
    case SI_WithdrawExcessAccountType_Authority: {
        const SolPubkey authority = { SI_AUTHORITY_PUBKEY_ARRAY };
        from = authority;
        break;
    }
    case SI_WithdrawExcessAccountType_Whitelist:
        instruction_derived(instruction, SI_find_whitelist_address(address, &from, 0));
        break;
    default:
        from = *address;
        break;
    }

    // The program state account, which identifies the admin
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, false);
    // The admin, who must sign, and who receives the lamports
    instruction_account(instruction, admin, true, true);
    // The account to withdraw from
    instruction_account(instruction, &from, false, true);

    SI_WithdrawExcessData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_WithdrawExcess;
    data.account_type = (uint8_t) account_type;
    SI_INSTRUCTION_DATA(instruction, data);

    return instruction->error;
}


// User instructions
// ----------------------------------------------------------------------------------------------------
//
// These are performed by users: buyers and bidders, and the owners of entries.  The [wallet] is the user, who signs.

SI_BuildError SI_build_buy(SI_Instruction *instruction, const SI_Entry *entry,
                           uint64_t maximum_price_lamports, const SolPubkey *wallet,
                           const SolPubkey *admin)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey whitelist, entry_address, token;
    instruction_derived(instruction, SI_find_whitelist_address(&(entry->block_pubkey), &whitelist, 0));
    instruction_entry_address(instruction, entry, &entry_address);
    instruction_associated_token(instruction, wallet, &(entry->mint_pubkey), &token);

    // The funding account, which pays the purchase price
    instruction_account(instruction, wallet, true, true);
    // The program state account, which identifies the admin
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, false);
    // The admin, who receives the purchase price of an entry that is not veiled
    instruction_account(instruction, admin, false, true);
    // The program authority, which holds the purchase price of a veiled entry in escrow
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, true);
    instruction_account(instruction, &(entry->block_pubkey), false, true);
    // The block's whitelist, whose entry for the wallet is used up during the block's whitelist period
    instruction_account(instruction, &whitelist, false, true);
    instruction_account(instruction, &entry_address, false, true);
    // The entry's own token account, which holds the token until now, and is closed
    instruction_account(instruction, &(entry->token_pubkey), false, true);
    instruction_account(instruction, &(entry->mint_pubkey), false, false);
    // The wallet's associated token account for the entry's mint, which receives the token
    instruction_account(instruction, &token, false, true);
    // The owner of that token account
    instruction_account(instruction, wallet, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SELF_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SYSTEM_PROGRAM_PUBKEY_ARRAY, false, false);

    SI_BuyData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_Buy;
    data.maximum_price_lamports = maximum_price_lamports;
    SI_INSTRUCTION_DATA(instruction, data);

    return instruction->error;
}


SI_BuildError SI_build_refund(SI_Instruction *instruction, const SI_Entry *entry, const SolPubkey *wallet,
                              const SolPubkey *token)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey entry_address, token_address;
    instruction_entry_address(instruction, entry, &entry_address);
    if (token) {
        token_address = *token;
    }
    else {
        instruction_associated_token(instruction, wallet, &(entry->mint_pubkey), &token_address);
    }

    // The token owner, who must sign
    instruction_account(instruction, wallet, true, false);
    instruction_account(instruction, &(entry->block_pubkey), false, false);
    instruction_account(instruction, &entry_address, false, true);
    // The program authority, which holds the purchase price in escrow and pays the refund
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, true);
    // The token account holding the entry's token
    instruction_account(instruction, &token_address, false, false);
    // The account that receives the refund
    instruction_account(instruction, wallet, false, true);

    instruction_code_only(instruction, SI_Instruction_Refund);

    return instruction->error;
}


SI_BuildError SI_build_bid(SI_Instruction *instruction, const SI_Entry *entry,
                           uint64_t minimum_bid_lamports, uint64_t maximum_bid_lamports,
                           const SolPubkey *wallet)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey entry_address, bid_marker_token, bid;
    instruction_entry_address(instruction, entry, &entry_address);
    instruction_derived(instruction, SI_find_bid_marker_token_address(&(entry->mint_pubkey), wallet,
                                                                      &bid_marker_token, 0));
    instruction_derived(instruction, SI_find_bid_address(&bid_marker_token, &bid, 0));

    // The bidding account, which pays the bid
    instruction_account(instruction, wallet, true, true);
    instruction_account(instruction, &entry_address, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_BID_MARKER_MINT_PUBKEY_ARRAY, false, true);
    // The bidder's bid marker token account for the entry
    instruction_account(instruction, &bid_marker_token, false, true);
    // The bid account, which holds the bid
    instruction_account(instruction, &bid, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SYSTEM_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SELF_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY, false, false);

    SI_BidData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_Bid;
    data.minimum_bid_lamports = minimum_bid_lamports;
    data.maximum_bid_lamports = maximum_bid_lamports;
    SI_INSTRUCTION_DATA(instruction, data);

    return instruction->error;
}


SI_BuildError SI_build_claim_losing(SI_Instruction *instruction, const SI_Entry *entry,
                                    const SolPubkey *wallet, bool keep_bid_marker)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey entry_address, bid_marker_token, bid;
    instruction_entry_address(instruction, entry, &entry_address);
    instruction_derived(instruction, SI_find_bid_marker_token_address(&(entry->mint_pubkey), wallet,
                                                                      &bid_marker_token, 0));
    instruction_derived(instruction, SI_find_bid_address(&bid_marker_token, &bid, 0));

    // The bidding account, which receives the bid back
    instruction_account(instruction, wallet, true, true);
    instruction_account(instruction, &entry_address, false, false);
    // The bid account, which is closed
    instruction_account(instruction, &bid, false, true);

    if (!keep_bid_marker) {
        SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_BID_MARKER_MINT_PUBKEY_ARRAY, false, true);
        instruction_account(instruction, &bid_marker_token, false, true);
        SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, false);
        SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY, false, false);
    }

    instruction_code_only(instruction, SI_Instruction_ClaimLosing);

    return instruction->error;
}


SI_BuildError SI_build_stake(SI_Instruction *instruction, const SI_Entry *entry,
                             const SolPubkey *stake_account, const SolPubkey *wallet)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey entry_address, token;
    instruction_entry_address(instruction, entry, &entry_address);
    instruction_associated_token(instruction, wallet, &(entry->mint_pubkey), &token);

    instruction_account(instruction, &(entry->block_pubkey), false, false);
    instruction_account(instruction, &entry_address, false, true);
    // The token owner
    instruction_account(instruction, wallet, true, false);
    // The token account holding the entry's token, which is frozen
    instruction_account(instruction, &token, false, true);
    instruction_account(instruction, stake_account, false, true);
    // The withdraw authority of the stake account
    instruction_account(instruction, wallet, true, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SHINOBI_SYSTEMS_VOTE_PUBKEY_ARRAY, false, false);
    // The program authority, which becomes the stake account's authority
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_CLOCK_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_CONFIG_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_HISTORY_SYSVAR_PUBKEY_ARRAY, false, false);
    // The entry's mint, needed to freeze the token account
    instruction_account(instruction, &(entry->mint_pubkey), false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY, false, false);

    instruction_code_only(instruction, SI_Instruction_Stake);

    return instruction->error;
}


SI_BuildError SI_build_destake(SI_Instruction *instruction, const SI_Entry *entry, const SolPubkey *wallet,
                               bool no_ki_harvest, bool no_thaw)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    const SolPubkey ki_mint = { SI_KI_MINT_PUBKEY_ARRAY };
    SolPubkey entry_address, token, ki_destination;
    instruction_entry_address(instruction, entry, &entry_address);
    instruction_associated_token(instruction, wallet, &(entry->mint_pubkey), &token);
    instruction_associated_token(instruction, wallet, &ki_mint, &ki_destination);

    // The funding account, which pays for the Ki destination account if it does not exist yet
    instruction_account(instruction, wallet, true, true);
    instruction_account(instruction, &(entry->block_pubkey), false, false);
    instruction_account(instruction, &entry_address, false, true);
    // The token owner, who receives the stake account
    instruction_account(instruction, wallet, true, false);
    // The token account holding the entry's token, which is thawed unless no_thaw
    instruction_account(instruction, &token, false, true);
    instruction_account(instruction, &(entry->owned.stake_account), false, true);
    // The Ki destination account and its owner
    instruction_account(instruction, &ki_destination, false, true);
    instruction_account(instruction, wallet, false, false);
    instruction_account(instruction, &ki_mint, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_CLOCK_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SYSTEM_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_PUBKEY_ARRAY, false, false);
    // The entry's mint, needed to thaw the token account
    instruction_account(instruction, &(entry->mint_pubkey), false, false);

    SI_DestakeData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_Destake;
    data.no_ki_harvest = no_ki_harvest ? 1 : 0;
    data.no_thaw = no_thaw ? 1 : 0;
    SI_INSTRUCTION_DATA(instruction, data);

    return instruction->error;
}


SI_BuildError SI_build_thaw(SI_Instruction *instruction, const SI_Entry *entry, const SolPubkey *wallet)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey entry_address, token;
    instruction_entry_address(instruction, entry, &entry_address);
    instruction_associated_token(instruction, wallet, &(entry->mint_pubkey), &token);

    instruction_account(instruction, &(entry->block_pubkey), false, false);
    instruction_account(instruction, &entry_address, false, false);
    // The token owner
    instruction_account(instruction, wallet, true, false);
    // The token account holding the entry's token, which is thawed
    instruction_account(instruction, &token, false, true);
    instruction_account(instruction, &(entry->mint_pubkey), false, false);
    // The program authority, the freeze authority of the entry's mint
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY, false, false);

    instruction_code_only(instruction, SI_Instruction_Thaw);

    return instruction->error;
}


SI_BuildError SI_build_harvest(SI_Instruction *instruction, const SI_Entry *entry, const SolPubkey *wallet)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    const SolPubkey ki_mint = { SI_KI_MINT_PUBKEY_ARRAY };
    SolPubkey entry_address, token, ki_destination;
    instruction_entry_address(instruction, entry, &entry_address);
    instruction_associated_token(instruction, wallet, &(entry->mint_pubkey), &token);
    instruction_associated_token(instruction, wallet, &ki_mint, &ki_destination);

    // The funding account, which pays for the Ki destination account if it does not exist yet
    instruction_account(instruction, wallet, true, true);
    // The entry's block, whose block_start_timestamp begins the entry's life span
    instruction_account(instruction, &(entry->block_pubkey), false, false);
    instruction_account(instruction, &entry_address, false, true);
    // The token owner
    instruction_account(instruction, wallet, true, false);
    // The token account holding the entry's token
    instruction_account(instruction, &token, false, false);
    instruction_account(instruction, &(entry->owned.stake_account), false, false);
    // The Ki destination account and its owner
    instruction_account(instruction, &ki_destination, false, true);
    instruction_account(instruction, wallet, false, false);
    instruction_account(instruction, &ki_mint, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SYSTEM_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_PUBKEY_ARRAY, false, false);

    instruction_code_only(instruction, SI_Instruction_Harvest);

    return instruction->error;
}


SI_BuildError SI_build_level_up(SI_Instruction *instruction, const SI_Entry *entry, uint64_t ki_to_apply,
                                const SolPubkey *wallet)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    const SolPubkey ki_mint = { SI_KI_MINT_PUBKEY_ARRAY };
    SolPubkey entry_address, token, ki_source;
    instruction_entry_address(instruction, entry, &entry_address);
    instruction_associated_token(instruction, wallet, &(entry->mint_pubkey), &token);
    instruction_associated_token(instruction, wallet, &ki_mint, &ki_source);

    // The entry's block, whose block_start_timestamp begins the entry's life span
    instruction_account(instruction, &(entry->block_pubkey), false, false);
    instruction_account(instruction, &entry_address, false, true);
    // The token owner
    instruction_account(instruction, wallet, true, false);
    // The token account holding the entry's token
    instruction_account(instruction, &token, false, false);
    // The entry's Metaplex metadata, which is updated to the new level
    instruction_account(instruction, &(entry->metaplex_metadata_pubkey), false, true);
    // The Ki source account, from which Ki is burned
    instruction_account(instruction, &ki_source, false, true);
    // The owner of the Ki source account, which pays for it if it has to be created
    instruction_account(instruction, wallet, true, true);
    instruction_account(instruction, &ki_mint, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_METAPLEX_PROGRAM_PUBKEY_ARRAY, false, false);
    // The entry's stake account; all zeroes (the system program's address) if it is not staked, which is the
    // placeholder that LevelUp expects
    instruction_account(instruction, &(entry->owned.stake_account), false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SYSTEM_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_PUBKEY_ARRAY, false, false);
    // The program state, whose reward rate calibrates the level credit curve
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, false);

    SI_LevelUpData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_LevelUp;
    data.ki_to_apply = ki_to_apply;
    SI_INSTRUCTION_DATA(instruction, data);

    return instruction->error;
}


// Anyone instructions
// --------------------------------------------------------------------------------------------------
//
// These can be performed by anyone (SettleWinningBid only by the winning bidder until 30 days after the auction).

SI_BuildError SI_build_settle_winning_bid(SI_Instruction *instruction, const SI_Entry *entry,
                                          const SolPubkey *bidder, const SolPubkey *admin,
                                          const SolPubkey *wallet, bool keep_bid_marker)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey entry_address, bid_marker_token, bid, token;
    instruction_entry_address(instruction, entry, &entry_address);
    instruction_derived(instruction, SI_find_bid_marker_token_address(&(entry->mint_pubkey), bidder,
                                                                      &bid_marker_token, 0));
    instruction_derived(instruction, SI_find_bid_address(&bid_marker_token, &bid, 0));
    instruction_associated_token(instruction, bidder, &(entry->mint_pubkey), &token);

    // The funding account
    instruction_account(instruction, wallet, true, true);
    instruction_account(instruction, &entry_address, false, true);
    // The winning bid account
    instruction_account(instruction, &bid, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, false);
    // The admin, who receives the winning bid
    instruction_account(instruction, admin, false, true);
    // The entry's own token account, which holds the token until now, and is closed
    instruction_account(instruction, &(entry->token_pubkey), false, true);
    instruction_account(instruction, &(entry->mint_pubkey), false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, false);
    // The bidder's associated token account for the entry's mint, which receives the token
    instruction_account(instruction, &token, false, true);
    // The bidder, who receives any lamports of the bid account beyond the bid
    instruction_account(instruction, bidder, false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SYSTEM_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_PUBKEY_ARRAY, false, false);

    // Only the bidder can reclaim their bid marker, since it needs their signature
    if (SI_pubkey_same(wallet, bidder) && !keep_bid_marker) {
        SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_BID_MARKER_MINT_PUBKEY_ARRAY, false, true);
        instruction_account(instruction, &bid_marker_token, false, true);
    }

    instruction_code_only(instruction, SI_Instruction_SettleWinningBid);

    return instruction->error;
}


SI_BuildError SI_build_delegate(SI_Instruction *instruction, const SI_Entry *entry)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey entry_address;
    instruction_entry_address(instruction, entry, &entry_address);

    instruction_account(instruction, &(entry->block_pubkey), false, false);
    instruction_account(instruction, &entry_address, false, true);
    instruction_account(instruction, &(entry->owned.stake_account), false, true);
    // The program authority, the stake account's stake authority
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_CLOCK_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_HISTORY_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SHINOBI_SYSTEMS_VOTE_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_CONFIG_SYSVAR_PUBKEY_ARRAY, false, false);

    instruction_code_only(instruction, SI_Instruction_Delegate);

    return instruction->error;
}


SI_BuildError SI_build_update_epochs_staked(SI_Instruction *instruction, const SI_Entry *entry)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey entry_address;
    instruction_entry_address(instruction, entry, &entry_address);

    instruction_account(instruction, &entry_address, false, true);
    // The entry's stake account; all zeroes (the system program's address) if it is not staked, which
    // UpdateEpochsStaked does not use
    instruction_account(instruction, &(entry->owned.stake_account), false, false);

    instruction_code_only(instruction, SI_Instruction_UpdateEpochsStaked);

    return instruction->error;
}


SI_BuildError SI_build_measure_reward_rate(SI_Instruction *instruction, bool require_measured)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    // The program state, which records the rate and the snapshot that the next measurement is made from
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, true);
    // The reference stake account, which is writable so that it can be delegated again
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_REFERENCE_STAKE_PUBKEY_ARRAY, false, true);
    // The program authority, which is the reference stake account's stake authority
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, false);
    // What is needed to read the epoch and its rewards, and to delegate
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_CLOCK_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_HISTORY_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_EPOCH_REWARDS_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SHINOBI_SYSTEMS_VOTE_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_CONFIG_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_PROGRAM_PUBKEY_ARRAY, false, false);

    SI_MeasureRewardRateData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_MeasureRewardRate;
    data.require_measured = require_measured ? 1 : 0;
    SI_INSTRUCTION_DATA(instruction, data);

    return instruction->error;
}


// Special instructions
// -------------------------------------------------------------------------------------------------

SI_BuildError SI_build_reauthorize(SI_Instruction *instruction, const SI_Entry *entry,
                                   const SolPubkey *admin, const SolPubkey *token_owner,
                                   const SolPubkey *new_metadata_authority, const SolPubkey *token)
{
    // Start the instruction afresh
    instruction_begin(instruction);

    SolPubkey entry_address, token_address;
    instruction_entry_address(instruction, entry, &entry_address);
    if (token) {
        token_address = *token;
    }
    else {
        instruction_associated_token(instruction, token_owner, &(entry->mint_pubkey), &token_address);
    }

    // The program state account, which identifies the admin
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STATE_PUBKEY_ARRAY, false, false);
    // The admin, who must sign
    instruction_account(instruction, admin, true, false);
    instruction_account(instruction, &entry_address, false, true);
    // The token owner, who must sign, and who receives the stake account if the entry is staked
    instruction_account(instruction, token_owner, true, false);
    // The token account holding the entry's token, which is thawed if the entry is staked
    instruction_account(instruction, &token_address, false, true);
    // The entry's Metaplex metadata, whose update authority is changed
    instruction_account(instruction, &(entry->metaplex_metadata_pubkey), false, true);
    // The entry's stake account; all zeroes if it is not staked, which the program ignores
    instruction_account(instruction, &(entry->owned.stake_account), false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_AUTHORITY_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_CLOCK_SYSVAR_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_METAPLEX_PROGRAM_PUBKEY_ARRAY, false, false);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_STAKE_PROGRAM_PUBKEY_ARRAY, false, false);
    // The entry's mint, whose freeze authority passes with the metadata authority
    instruction_account(instruction, &(entry->mint_pubkey), false, true);
    SI_INSTRUCTION_FIXED_ACCOUNT(instruction, SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY, false, false);

    // The new metadata authority is ignored by the program if the metadata is not reauthorized
    SI_ReauthorizeData data;
    zero_bytes(&data, sizeof(data));
    data.instruction_code = SI_Instruction_ReAuthorize;
    data.reauthorize_metadata = new_metadata_authority ? 1 : 0;
    if (new_metadata_authority) {
        data.new_metadata_authority = *new_metadata_authority;
    }
    SI_INSTRUCTION_DATA(instruction, data);

    return instruction->error;
}
