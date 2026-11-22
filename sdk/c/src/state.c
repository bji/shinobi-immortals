// The implementation of shinobi_immortals/state.h, which documents each of its functions

#include "shinobi_immortals/state.h"


// Functions that interpret the program's account data: the states of blocks and entries, exactly as the program
// itself decides them, and accessors for fields whose meaning is not plain from their type.  These take account data
// that is already trusted (see checked_cast.h, which checks it).


bool SI_is_all_zeroes(const void *data, uint64_t length)
{
    const uint8_t *d = (const uint8_t *) data;

    while (length--) {
        if (*d++) {
            return false;
        }
    }

    return true;
}


bool SI_pubkey_same(const SolPubkey *a, const SolPubkey *b)
{
    for (unsigned i = 0; i < sizeof(a->x); i++) {
        if (a->x[i] != b->x[i]) {
            return false;
        }
    }

    return true;
}


// Blocks --------------------------------------------------------------------------------------------------------------

uint64_t SI_compute_block_size(uint16_t entry_count)
{
    return __builtin_offsetof(SI_Block, entries_added_bitmap) + ((((uint64_t) entry_count) + 7) / 8);
}


bool SI_block_is_complete(const SI_Block *block)
{
    return (block->added_entries_count == block->config.total_entry_count);
}


bool SI_block_is_revealable(const SI_Block *block, SI_timestamp_t unix_timestamp)
{
    // If all mysteries have been sold, then the block is revealable
    if (block->mysteries_sold_count == block->config.total_mystery_count) {
        return true;
    }

    // Otherwise, it's revealable if the mystery phase has passed (even though not all mysteries were sold).
    // block_start_timestamp is a recent clock value and mystery_phase_duration is a uint32_t, so this sum cannot
    // overflow.
    SI_timestamp_t mystery_phase_end = block->block_start_timestamp + block->config.mystery_phase_duration;
    return (unix_timestamp > mystery_phase_end);
}


SI_timestamp_t SI_block_mystery_phase_end_timestamp(const SI_Block *block)
{
    // If all mysteries were sold, then the recorded timestamp is when that happened
    if (block->mysteries_sold_count == block->config.total_mystery_count) {
        return block->mystery_phase_end_timestamp;
    }

    // Otherwise the mystery phase ends (or ended) when its duration elapses (see SI_block_is_revealable)
    return block->block_start_timestamp + block->config.mystery_phase_duration;
}


bool SI_block_entry_added(const uint8_t *data, uint64_t data_len, uint16_t entry_index)
{
    uint64_t byte = __builtin_offsetof(SI_Block, entries_added_bitmap) + (entry_index / 8);

    if (byte >= data_len) {
        return false;
    }

    return (data[byte] >> (entry_index % 8)) & 1;
}


// Levels --------------------------------------------------------------------------------------------------------------


uint8_t SI_level_attack(const SI_LevelMetadata *level)
{
    return level->skill >> 4;
}


uint8_t SI_level_defense(const SI_LevelMetadata *level)
{
    return level->skill & 0x0f;
}


// Entries -------------------------------------------------------------------------------------------------------------

bool SI_entry_is_revealed(const SI_Entry *entry)
{
    return SI_is_all_zeroes(&(entry->reveal_sha256), sizeof(entry->reveal_sha256));
}


bool SI_entry_is_purchased(const SI_Entry *entry)
{
    return (entry->purchase_price_lamports != 0);
}


bool SI_entry_is_staked(const SI_Entry *entry)
{
    return !SI_is_all_zeroes(&(entry->owned.stake_account), sizeof(entry->owned.stake_account));
}


const SI_EntryMetadata *SI_entry_revealed_metadata(const SI_Entry *entry)
{
    return SI_entry_is_revealed(entry) ? &(entry->metadata) : 0;
}


const SI_LevelMetadata *SI_entry_current_level_metadata(const SI_Entry *entry)
{
    const SI_EntryMetadata *metadata = SI_entry_revealed_metadata(entry);

    if (!metadata || (entry->level > SI_MAX_LEVEL)) {
        return 0;
    }

    return &(metadata->level_metadata[entry->level]);
}


bool SI_entry_epochs_staked_is_current(const SI_Entry *entry, uint64_t current_epoch)
{
    return !SI_entry_is_staked(entry) || (entry->epochs_staked_counted_to_epoch >= current_epoch);
}


SI_EntryState SI_entry_state(const SI_Entry *entry, const SI_Block *block, SI_timestamp_t unix_timestamp)
{
    // An entry whose metadata has been reauthorized to another program is retired, whatever its other fields say.
    // This is checked first so that no instruction handler can treat a reauthorized entry as being in any other state.
    if (entry->reauthorized) {
        return SI_EntryState_Reauthorized;
    }

    // If the entry has been revealed ...
    if (SI_entry_is_revealed(entry)) {
        // If the entry has been purchased, it's owned, and possibly staked
        if (SI_entry_is_purchased(entry)) {
            return SI_entry_is_staked(entry) ? SI_EntryState_OwnedAndStaked : SI_EntryState_Owned;
        }
        // Else the entry has not been purchased, but has been revealed.  If it is configured to have an auction, then
        // it may still be in auction or post auction.
        if (entry->has_auction) {
            // If the auction is still ongoing, then it's in auction.  reveal_timestamp is a clock value, and duration
            // is a uint32_t, so this sum cannot overflow.
            if ((entry->reveal_timestamp + entry->duration) > unix_timestamp) {
                return SI_EntryState_InAuction;
            }
            // Else it's no longer in auction; if it was bid on, then it's waiting to be claimed
            if (entry->auction.highest_bid_lamports) {
                return SI_EntryState_WaitingToBeClaimed;
            }
            // Else it's no longer in auction but never bid on, so fall through to return the unowned state
        }
        // It's simply unowned
        return SI_EntryState_Unowned;
    }

    // It's pre-reveal, but with no block, the specific pre-reveal state cannot be determined
    if (!block) {
        return SI_EntryState_PreReveal;
    }

    // If the entry's block has reached its reveal criteria, then it's waiting to be revealed, owned if it has been
    // bought
    if (SI_block_is_revealable(block, unix_timestamp)) {
        return SI_entry_is_purchased(entry) ? SI_EntryState_WaitingForRevealOwned :
            SI_EntryState_WaitingForRevealUnowned;
    }

    // Else the entry's block has not yet met its reveal criteria
    return SI_entry_is_purchased(entry) ? SI_EntryState_PreRevealOwned : SI_EntryState_PreRevealUnowned;
}


// Whitelists ----------------------------------------------------------------------------------------------------------

bool SI_whitelist_contains(const SI_Whitelist *whitelist, const SolPubkey *address)
{
    for (uint16_t i = 0; (i < whitelist->count) && (i < SI_MAX_WHITELIST_ENTRIES); i++) {
        if (SI_pubkey_same(&(whitelist->entries[i]), address)) {
            return true;
        }
    }

    return false;
}
