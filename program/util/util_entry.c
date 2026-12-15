#pragma once

#include "shinobi_immortals/entry.h"
#include "shinobi_immortals/state.h"

#include "shinobi_immortals/bid.h"
#include "inc/clock.h"
#include "inc/types.h"
#include "util_accounts.c"
#include "util_block.c"
#include "util_token.c"


// A cross-program invocation either succeeds or aborts the entire transaction with the invoked program's error;
// control never returns to this program on failure.  So functions here that do nothing but cross-program invocations
// return void, and functions that also do their own checks return only the errors of those checks.


// Returns an error if [mint_account] is not the correct account
static uint64_t create_entry_mint_account(SolAccountInfo *mint_account, const SolPubkey *block_key,
                                          uint16_t entry_index, const SolPubkey *funding_key,
                                          const SolAccountInfo *transaction_accounts, int transaction_accounts_len)
{
    // Compute the mint address
    uint8_t prefix = SI_PDA_Account_Seed_Prefix_Mint;

    uint8_t bump_seed;

    const SolSignerSeed seeds[] = { { &prefix, sizeof(prefix) },
                                    { (uint8_t *) block_key, sizeof(*block_key) },
                                    { (uint8_t *) &entry_index, sizeof(entry_index) },
                                    { &bump_seed, sizeof(bump_seed) } };

    SolPubkey pubkey;
    uint64_t ret = sol_try_find_program_address(seeds, ARRAY_LEN(seeds) - 1, &(Constants.self_program_pubkey),
                                                &pubkey, &bump_seed);
    if (ret) {
        return ret;
    }

    // Verify that the mint address is as expected
    if (!SolPubkey_same(&pubkey, mint_account->key)) {
        return SI_Error_CreateAccountFailed;
    }

    // The program authority is made the freeze authority of every entry mint, so that the token account holding an
    // entry's token can be frozen for as long as a stake account is staked to the entry (see freeze_token_account).
    // The mint authority is revoked once the entry's single token has been minted, but the freeze authority remains.
    return create_token_mint(mint_account, seeds, ARRAY_LEN(seeds), &(Constants.authority_pubkey),
                             &(Constants.authority_pubkey), funding_key, 0, transaction_accounts,
                             transaction_accounts_len);
}


// Returns an error if [mint_account] is not the correct account
static uint64_t create_entry_account(SolAccountInfo *entry_account, const SolPubkey *mint_key,
                                     const SolPubkey *funding_key, const SolAccountInfo *transaction_accounts,
                                     int transaction_accounts_len)
{
    // Compute the entry address
    uint8_t prefix = SI_PDA_Account_Seed_Prefix_Entry;

    uint8_t bump_seed;

    const SolSignerSeed seeds[] = { { &prefix, sizeof(prefix) },
                                    { (uint8_t *) mint_key, sizeof(*mint_key) },
                                    { &bump_seed, sizeof(bump_seed) } };

    SolPubkey pubkey;
    uint64_t ret = sol_try_find_program_address(seeds, ARRAY_LEN(seeds) - 1, &(Constants.self_program_pubkey),
                                                &pubkey, &bump_seed);
    if (ret) {
        return ret;
    }

    // Verify that the entry address is as expected
    if (!SolPubkey_same(&pubkey, entry_account->key)) {
        return SI_Error_CreateAccountFailed;
    }

    return create_pda(entry_account, seeds, ARRAY_LEN(seeds), funding_key, &(Constants.self_program_pubkey),
                      get_rent_exempt_minimum(sizeof(SI_Entry)), sizeof(SI_Entry), transaction_accounts,
                      transaction_accounts_len);
}


static uint64_t create_entry_token_account(SolAccountInfo *token_account, const SolPubkey *mint_key,
                                           const SolPubkey *funding_key, const SolAccountInfo *transaction_accounts,
                                           int transaction_accounts_len)
{
    // Compute the entry address
    uint8_t prefix = SI_PDA_Account_Seed_Prefix_Token;

    uint8_t bump_seed;

    const SolSignerSeed seeds[] = { { &prefix, sizeof(prefix) },
                                    { (uint8_t *) mint_key, sizeof(*mint_key) },
                                    { &bump_seed, sizeof(bump_seed) } };

    SolPubkey pubkey;
    uint64_t ret = sol_try_find_program_address(seeds, ARRAY_LEN(seeds) - 1, &(Constants.self_program_pubkey),
                                                &pubkey, &bump_seed);
    if (ret) {
        return ret;
    }

    // Verify that the entry token address is as expected
    if (!SolPubkey_same(&pubkey, token_account->key)) {
        return SI_Error_CreateAccountFailed;
    }

    // First create the token account, with owner as SPL-token program
    uint64_t funding_lamports = get_rent_exempt_minimum(sizeof(SolanaTokenProgramTokenData));

    ret = create_pda(token_account, seeds, ARRAY_LEN(seeds), funding_key, &(Constants.spl_token_program_pubkey),
                     funding_lamports, sizeof(SolanaTokenProgramTokenData), transaction_accounts,
                     transaction_accounts_len);
    if (ret) {
        return ret;
    }

    // Now initialize the token account, with owner as the authority account
    SolInstruction instruction;

    instruction.program_id = &(Constants.spl_token_program_pubkey);

    SolAccountMeta account_metas[] =
          // The account to initialize.
        { { /* pubkey */ token_account->key, /* is_writable */ true, /* is_signuer */ false },
          // The mint this account will be associated with.
          { /* pubkey */ (SolPubkey *) mint_key, /* is_writable */ false, /* is_signer */ false } };

    instruction.accounts = account_metas;
    instruction.account_len = ARRAY_LEN(account_metas);

    util_InitializeAccount3Data data = {
        /* instruction_code */ 18,
        /* owner */ Constants.authority_pubkey
    };

    instruction.data = (uint8_t *) &data;
    instruction.data_len = sizeof(data);

    sol_invoke(&instruction, transaction_accounts, transaction_accounts_len);

    return 0;
}


static void create_entry_metaplex_metadata(const SolPubkey *metaplex_metadata_key, const SolPubkey *mint_key,
                                           const SolPubkey *funding_key, uint32_t group_number,
                                           uint32_t block_number, uint16_t entry_index, const uint8_t *uri,
                                           const SolPubkey *creator_1, const SolPubkey *creator_2,
                                           const SolAccountInfo *transaction_accounts,
                                           int transaction_accounts_len)
{
    // The name of the NFT will be "Shinobi GGG-BBBB-EEE" where GGG is the group number, BBBB is the block number, and
    // EEE is the entry index, all exactly as they are on chain (group 1, block 0, entry index 0 is "Shinobi
    // 001-0000-000").  CreateBlock ensures that the group number is less than SI_MAX_GROUPS (1000), the block number
    // less than SI_MAX_BLOCKS_PER_GROUP (10000), and the entry count at most SI_MAX_BLOCK_ENTRIES (1000), so each
    // number always fits in its digits.
    uint8_t name[7 + 1 + 3 + 1 + 4 + 1 + 3 + 1];
    sol_memcpy(name, "Shinobi", 7);
    name[7] = ' ';
    number_string(&(name[8]), group_number, 3);
    name[11] = '-';
    number_string(&(name[12]), block_number, 4);
    name[16] = '-';
    number_string(&(name[17]), entry_index, 3);
    name[sizeof(name) - 1] = 0;

    create_metaplex_metadata(metaplex_metadata_key, mint_key, funding_key, name, (uint8_t *) "SHIN", uri,
                             creator_1, creator_2, transaction_accounts, transaction_accounts_len);
}
