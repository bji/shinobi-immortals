#pragma once


// The addresses of the program's accounts (blocks, entries, mints, token accounts, bids, whitelists), and of the
// Metaplex metadata and associated token accounts of its mints: each the program derived address of its seeds.  On
// chain, the runtime's syscalls derive them; off chain, the SDK derives them itself, exactly as the runtime does.
//
// Each of these finds an address, setting [result] to it, and [bump_seed] to its bump seed if [bump_seed] is not 0
// (null).  Each returns false only if there is no such address, which for these seeds does not happen.


// Finds the address of the block [block_number] of group [group_number]
bool SI_find_block_address(uint32_t group_number, uint32_t block_number, SolPubkey *result,
                           uint8_t *bump_seed);


// Finds the address of the whitelist of the block at [block]
bool SI_find_whitelist_address(const SolPubkey *block, SolPubkey *result, uint8_t *bump_seed);


// Finds the address of the mint of entry [entry_index] of the block at [block]
bool SI_find_entry_mint_address(const SolPubkey *block, uint16_t entry_index, SolPubkey *result,
                                uint8_t *bump_seed);


// Finds the address of the entry whose mint is [mint]
bool SI_find_entry_address(const SolPubkey *mint, SolPubkey *result, uint8_t *bump_seed);


// Finds the address of the own token account of the entry whose mint is [mint], which holds the token until the entry
// is bought or its auction is settled
bool SI_find_entry_token_address(const SolPubkey *mint, SolPubkey *result, uint8_t *bump_seed);


// Finds the address of [bidder]'s bid marker token account for the entry whose mint is [mint]
bool SI_find_bid_marker_token_address(const SolPubkey *mint, const SolPubkey *bidder, SolPubkey *result,
                                      uint8_t *bump_seed);


// Finds the address of the bid account of the bid marker token account at [bid_marker_token]
bool SI_find_bid_address(const SolPubkey *bid_marker_token, SolPubkey *result, uint8_t *bump_seed);


// Finds the address of the Metaplex metadata of the mint [mint]
bool SI_find_metaplex_metadata_address(const SolPubkey *mint, SolPubkey *result, uint8_t *bump_seed);


// Finds the address of [owner]'s associated token account for the mint [mint] (of the SPL Token program)
bool SI_find_associated_token_address(const SolPubkey *owner, const SolPubkey *mint, SolPubkey *result,
                                      uint8_t *bump_seed);
