#pragma once

#include "shinobi_immortals/block.h"
#include "shinobi_immortals/state.h"
#include "util/util_accounts.c"


// Returns an error if [block_account] is not the correct account
static uint64_t create_block_account(SolAccountInfo *block_account, uint32_t group_number,
                                     uint32_t block_number, uint16_t entry_count, const SolPubkey *funding_key,
                                     const SolAccountInfo *transaction_accounts, int transaction_accounts_len)
{
    // Compute the block address
    uint8_t prefix = SI_PDA_Account_Seed_Prefix_Block;

    uint8_t bump_seed;

    SolSignerSeed seeds[] = { { &prefix, sizeof(prefix) },
                              { (uint8_t *) &group_number, sizeof(group_number) },
                              { (uint8_t *) &block_number, sizeof(block_number) },
                              { &bump_seed, sizeof(bump_seed) } };

    SolPubkey pubkey;
    uint64_t ret = sol_try_find_program_address(seeds, ARRAY_LEN(seeds) - 1, &(Constants.self_program_pubkey),
                                                &pubkey, &bump_seed);
    if (ret) {
        return ret;
    }

    // Verify that the block address is as expected
    if (!SolPubkey_same(&pubkey, block_account->key)) {
        return SI_Error_CreateAccountFailed;
    }

    // The size of the block to create is the sizeof a block + 1 byte per 8 entries (for the entries added bitmap)
    uint64_t block_size = SI_compute_block_size(entry_count);

    return create_pda(block_account, seeds, ARRAY_LEN(seeds), funding_key, &(Constants.self_program_pubkey),
                      get_rent_exempt_minimum(block_size), block_size, transaction_accounts,
                      transaction_accounts_len);
}
