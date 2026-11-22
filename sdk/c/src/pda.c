// The implementation of shinobi_immortals/pda.h, which documents each of its functions

#include "shinobi_immortals/pda.h"
#include "shinobi_immortals/id.h"
#include "array_len.h"
#include "derive.h"


// The addresses of the program's accounts, each the program derived address of its seeds (see derive.h)


bool SI_find_block_address(uint32_t group_number, uint32_t block_number, SolPubkey *result,
                           uint8_t *bump_seed)
{
    uint8_t prefix = SI_PDA_Account_Seed_Prefix_Block;
    uint8_t group[4], block[4];
    for (unsigned i = 0; i < 4; i++) {
        group[i] = (uint8_t) (group_number >> (8 * i));
        block[i] = (uint8_t) (block_number >> (8 * i));
    }
    SI_Bytes seeds[] = { { &prefix, 1 }, { group, 4 }, { block, 4 } };

    return SI_find_self_address(seeds, ARRAY_LEN(seeds), result, bump_seed);
}


bool SI_find_whitelist_address(const SolPubkey *block, SolPubkey *result, uint8_t *bump_seed)
{
    uint8_t prefix = SI_PDA_Account_Seed_Prefix_Whitelist;
    SI_Bytes seeds[] = { { &prefix, 1 }, { block->x, 32 } };

    return SI_find_self_address(seeds, ARRAY_LEN(seeds), result, bump_seed);
}


bool SI_find_entry_mint_address(const SolPubkey *block, uint16_t entry_index, SolPubkey *result,
                                uint8_t *bump_seed)
{
    uint8_t prefix = SI_PDA_Account_Seed_Prefix_Mint;
    uint8_t index[2] = { (uint8_t) entry_index, (uint8_t) (entry_index >> 8) };
    SI_Bytes seeds[] = { { &prefix, 1 }, { block->x, 32 }, { index, 2 } };

    return SI_find_self_address(seeds, ARRAY_LEN(seeds), result, bump_seed);
}


bool SI_find_entry_address(const SolPubkey *mint, SolPubkey *result, uint8_t *bump_seed)
{
    uint8_t prefix = SI_PDA_Account_Seed_Prefix_Entry;
    SI_Bytes seeds[] = { { &prefix, 1 }, { mint->x, 32 } };

    return SI_find_self_address(seeds, ARRAY_LEN(seeds), result, bump_seed);
}


bool SI_find_entry_token_address(const SolPubkey *mint, SolPubkey *result, uint8_t *bump_seed)
{
    uint8_t prefix = SI_PDA_Account_Seed_Prefix_Token;
    SI_Bytes seeds[] = { { &prefix, 1 }, { mint->x, 32 } };

    return SI_find_self_address(seeds, ARRAY_LEN(seeds), result, bump_seed);
}


bool SI_find_bid_marker_token_address(const SolPubkey *mint, const SolPubkey *bidder, SolPubkey *result,
                                      uint8_t *bump_seed)
{
    uint8_t prefix = SI_PDA_Account_Seed_Prefix_Bid_Marker_Token;
    SI_Bytes seeds[] = { { &prefix, 1 }, { mint->x, 32 }, { bidder->x, 32 } };

    return SI_find_self_address(seeds, ARRAY_LEN(seeds), result, bump_seed);
}


bool SI_find_bid_address(const SolPubkey *bid_marker_token, SolPubkey *result, uint8_t *bump_seed)
{
    uint8_t prefix = SI_PDA_Account_Seed_Prefix_Bid;
    SI_Bytes seeds[] = { { &prefix, 1 }, { bid_marker_token->x, 32 } };

    return SI_find_self_address(seeds, ARRAY_LEN(seeds), result, bump_seed);
}


bool SI_find_metaplex_metadata_address(const SolPubkey *mint, SolPubkey *result, uint8_t *bump_seed)
{
    const SolPubkey metaplex_program = { SI_METAPLEX_PROGRAM_PUBKEY_ARRAY };
    SI_Bytes seeds[] = { { (const uint8_t *) "metadata", 8 }, { metaplex_program.x, 32 }, { mint->x, 32 } };

    return SI_find_program_address(seeds, ARRAY_LEN(seeds), &metaplex_program, result, bump_seed);
}


bool SI_find_associated_token_address(const SolPubkey *owner, const SolPubkey *mint, SolPubkey *result,
                                      uint8_t *bump_seed)
{
    const SolPubkey spl_token_program = { SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY };
    const SolPubkey ata_program = { SI_SPL_ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_PUBKEY_ARRAY };
    SI_Bytes seeds[] = { { owner->x, 32 }, { spl_token_program.x, 32 }, { mint->x, 32 } };

    return SI_find_program_address(seeds, ARRAY_LEN(seeds), &ata_program, result, bump_seed);
}
