#pragma once

#include "block.h"
#include "entry.h"
#include "types.h"
#include "whitelist.h"


// Functions that interpret the program's account data: the states of blocks and entries, exactly as the program
// itself decides them, and accessors for fields whose meaning is not plain from their type.  These take account data
// that is already trusted (see checked_cast.h, which checks it).


// Returns true if the [length] bytes at [data] are all zero
bool SI_is_all_zeroes(const void *data, uint64_t length);


// Returns true if [a] and [b] are the same address
bool SI_pubkey_same(const SolPubkey *a, const SolPubkey *b);


// Blocks --------------------------------------------------------------------------------------------------------------

// Returns the size of a Block account for a block of [entry_count] entries: the fixed part of the Block, followed by
// entries_added_bitmap, which needs one bit per entry, rounded up to a whole number of bytes.
uint64_t SI_compute_block_size(uint16_t entry_count);


// Returns true if every entry of [block] has been added, which completes the block and starts its veiled phase
bool SI_block_is_complete(const SI_Block *block);


// Returns true if [block], which must be complete, has met its unveil criteria at time [unix_timestamp]: all of its
// veiled entries have been sold (which is the case at once for a block with no veiled entries), or its veiled phase is
// over.
bool SI_block_is_unveilable(const SI_Block *block, SI_timestamp_t unix_timestamp);


// Returns the timestamp at which the veiled phase of [block], which must be complete, ended (or will end), from which
// the unveil grace period is measured.
//
// The veiled phase ends in one of two ways:
// - All veiled entries are sold (including the case where there are no veiled entries at all).  The time at which that
//   happened was recorded in veiled_phase_end_timestamp, by Buy when the last veiled entry was sold, or by
//   AddEntriesToBlock when the block was completed with no veiled entries.
// - The veiled phase duration elapses with veiled entries still unsold.  Nothing records that event, so
//   veiled_phase_end_timestamp is still 0; the end of the phase is computed instead, as SI_block_is_unveilable()
//   does.
SI_timestamp_t SI_block_veiled_phase_end_timestamp(const SI_Block *block);


// Returns true if entry [entry_index] of the block whose account data is the [data_len] bytes at [data] has been
// added, according to the entries_added_bitmap that follows the Block structure.  Returns false for an entry that the
// bitmap does not cover.
bool SI_block_entry_added(const uint8_t *data, uint64_t data_len, uint16_t entry_index);


// Levels --------------------------------------------------------------------------------------------------------------

// The number of levels that an entry has (displayed as levels 1 to 9)
#define SI_LEVEL_COUNT 9

// The index of the highest level (displayed as level 9)
#define SI_MAX_LEVEL 8

// The attack skill of a level, from 0 to 15: the top 4 bits of its skill
uint8_t SI_level_attack(const SI_LevelMetadata *level);


// The defense skill of a level, from 0 to 15: the bottom 4 bits of its skill
uint8_t SI_level_defense(const SI_LevelMetadata *level);


// Entries -------------------------------------------------------------------------------------------------------------

// Returns true if [entry] has been unveiled, which makes its metadata final
bool SI_entry_is_unveiled(const SI_Entry *entry);


// Returns true if [entry] has been bought
bool SI_entry_is_purchased(const SI_Entry *entry);


// Returns true if [entry] is staked: if it holds a stake account
bool SI_entry_is_staked(const SI_Entry *entry);


// Returns the metadata of [entry] if it has been unveiled, or 0 (null) before then, when the metadata is not final
const SI_EntryMetadata *SI_entry_unveiled_metadata(const SI_Entry *entry);


// Returns the metadata of the current level of [entry] if it has been unveiled (and its level is valid), or 0 (null)
const SI_LevelMetadata *SI_entry_current_level_metadata(const SI_Entry *entry);


// Returns true if the epochs_staked of [entry] is exact in epoch [current_epoch]: always if the entry is not staked,
// and otherwise if every epoch before the current one has been counted.  If it is not, the program's
// UpdateEpochsStaked instruction brings it up to date.
bool SI_entry_epochs_staked_is_current(const SI_Entry *entry, uint64_t current_epoch);


// Returns the state of [entry] at time [unix_timestamp], exactly as the program decides it.  The specific pre-unveil
// states can only be told apart with the entry's [block], which must then be complete; if [block] is 0 (null), an
// entry not yet unveiled is SI_EntryState_PreUnveil.
SI_EntryState SI_entry_state(const SI_Entry *entry, const SI_Block *block, SI_timestamp_t unix_timestamp);


// Whitelists ----------------------------------------------------------------------------------------------------------

// Returns true if [address] is in [whitelist]
bool SI_whitelist_contains(const SI_Whitelist *whitelist, const SolPubkey *address);
