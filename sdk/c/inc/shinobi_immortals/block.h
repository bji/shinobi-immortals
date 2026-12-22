#pragma once

#include "types.h"

#include "account_type.h"


// This is all configuration values that define the operational parameters of a block of entries.  These values are
// supplied when the block is first created, and can never be changed.  The fields are ordered so that the structure
// has no padding: the group and block numbers (two u32 values, which together fill 8 bytes), then the other fields by
// size, largest first.
typedef struct
{
    // Identification of the group number of this block.  Must be less than SI_MAX_GROUPS.
    uint32_t group_number;

    // Identification of the block number of this block within its group.  Must be less than SI_MAX_BLOCKS_PER_GROUP.
    uint32_t block_number;

    // If total_veiled_count > 0, this is the cost in lamports of each veiled entry at the time that the veiled phase
    // began, and must be >= the minimum_price_lamports
    uint64_t veiled_start_price_lamports;

    // This value is used in three ways:
    // - It is the final price of the veiled entry at the end of this entry's veiled phase
    // - It is the starting price of an auction for this entry
    // - It is the final price of the entry if it is unsold and not a veiled entry and past its auction phase
    uint64_t minimum_price_lamports;

    // This is the initial price to sell unveiled entry for during its final sale period, if the block has no auction
    // (auction_duration is 0), which must be >= minimum_price_lamports.
    uint64_t final_start_price_lamports;

    // Number of seconds to the timestamp of last entry add to get the end of the veiled phase.
    uint32_t veiled_phase_duration;

    // Number of seconds to add to the end of the block's veiled phase (see SI_block_veiled_phase_end_timestamp in
    // shinobi_immortals/state.h) to get the cutoff period for unveiling; any entry which has not been unveiled by this
    // point allows zero-penalty return of the purchase price (while retaining the veiled token itself).
    uint32_t unveil_period_duration;

    // If this is nonzero, then when an entry is first unveiled, if it is has not been sold already as a veiled entry,
    // then it enters an auction period of this many seconds, whose starting price is [minimum_price_lamports].  If
    // this is 0, the block has no auction: when an entry is first unveiled, if it is has not been sold already as a
    // veiled entry, it is immediately purchasable for a price that starts at [final_start_price_lamports] and decays
    // to [minimum_price_lamports] over [final_sale_duration].  The whitelist period of a block with an
    // auction is limited (see whitelist_duration).
    uint32_t auction_duration;

    // If the block has no auction (auction_duration is 0), this is the number of seconds over which an unveiled entry's
    // price decays from [final_start_price_lamports] to [minimum_price_lamports].  It is not used if the block has an
    // auction.
    uint32_t final_sale_duration;

    // Blocks may be configured to only allow purchasing of Entries by accounts that are whitelisted.  Each block has
    // at most one whitelist: a Whitelist account (see shinobi_immortals/whitelist.h) at the program derived address for
    // the block, holding a list of up to SI_MAX_WHITELIST_ENTRIES account pubkeys.  The admin adds pubkeys to it with
    // the AddWhitelistEntries instruction, which is only possible before the block is created; so the whitelist is
    // fixed from the moment that the block is created.  A block with a nonzero whitelist_duration can only be created
    // if its whitelist already exists and is non-empty (CreateBlock fails with SI_Error_WhitelistRequired otherwise).
    //
    // A whitelist never controls who may bid in an auction, so a block's whitelist period cannot be configured to
    // extend into its auctions: if auction_duration is nonzero, then whitelist_duration must be no more than
    // veiled_phase_duration, and must be 0 if total_veiled_count is 0 (CreateBlock fails with
    // SI_Error_InvalidData_First + 11 otherwise).  Auctions can still begin during the whitelist period if all of the
    // veiled entries are sold early.  So that the whitelist is always empty by then, the whitelist of a block with an
    // auction must have no more than total_veiled_count entries, counting repeated pubkeys (CreateBlock fails with
    // SI_Error_InvalidData_First + 12 otherwise).  Thus a whitelist never has any effect once a block with an auction
    // has had any of its entries unveiled.
    //
    // If whitelist_duration is 0, then no whitelist is ever used for this block.  Otherwise, the whitelist period
    // lasts from the time that the block is complete (block_start_timestamp, which is when its last entry is added)
    // until whitelist_duration seconds after that.  During the whitelist period, Buy requires that the account that
    // pays for the purchase (the funding account) be in the whitelist, and removes it from the whitelist.  A pubkey
    // that appears in the whitelist more than once can buy that many entries.  Once every pubkey has been used, the
    // whitelist is empty, and anyone may buy for the remainder of the whitelist period; likewise if that empty
    // whitelist is then deleted.  After the whitelist period, anyone may buy.
    //
    // The admin can delete the whitelist (its lamports go to the admin) with the DeleteWhitelist instruction.  An
    // empty whitelist can always be deleted, as can any whitelist before its block is created.  Once the block is
    // created, a non-empty whitelist cannot be deleted until the whitelist period is over: not while the block's
    // entries are still being added, and not during the whitelist period itself.  So once a block that uses a
    // whitelist exists, its whitelist stays in effect for the whole whitelist period.
    //
    // Note that whitelist_duration alone does not say whether a whitelist is in effect.  A tool that wants to know
    // that must do what Buy does: check that a valid, non-empty whitelist exists at the block's whitelist address, and
    // that the whitelist period has not ended.
    uint32_t whitelist_duration;

    // Total number of entries in this block.  Must be from 1 to SI_MAX_BLOCK_ENTRIES.
    uint16_t total_entry_count;

    // Number of veiled entries which may be purchased; when all are purchased, the block can be unveiled.  Must be
    // equal to or less than total_entry_count.
    uint16_t total_veiled_count;

} SI_BlockConfiguration;


// The number of groups, and of blocks in each group, and of entries in each block, that there can be: group numbers
// are 0 to 999, block numbers 0 to 9999, and entry numbers 0 to 999.  Each entry's token is named "Shinobi
// GGG-BBBB-EEE", with the group number in 3 digits and the block number in 4, so a larger number would not fit, and
// two blocks' entries would get the same names.  CreateBlock fails with SI_Error_InvalidData_First + 9 for a group
// number that is too large, + 10 for a block number that is too large, and + 0 (the error of a bad total_entry_count)
// if a block is too large.
#define SI_MAX_GROUPS 1000
#define SI_MAX_BLOCKS_PER_GROUP 10000
#define SI_MAX_BLOCK_ENTRIES 1000


// This is the format of data stored in a block account
typedef struct
{
    // This is an indicator that the data is a Block
    SI_AccountType account_type;

    // This is the configuration of the block.  It is never changed after the block is created.  An entry does not
    // hold a copy of it: when an entry is added to the block, only group_number, block_number, and the values that its
    // sale depends on are copied into the entry's own fields: minimum_price_lamports; whether there is an auction
    // (auction_duration is nonzero), as has_auction; auction_duration or final_sale_duration, whichever applies, as
    // duration; and final_start_price_lamports, as non_auction_start_price_lamports.  The rest are only here.  The
    // entry's duration does not stay equal to the block's auction_duration: a bid that extends the entry's auction
    // increases it.
    SI_BlockConfiguration config;

    // This is the total number of entries that have been added to the block thus far.
    uint16_t added_entries_count;

    // This is the timestamp that the last entry was added to the block and it became complete; at that instant,
    // the block is complete and the veiled phase begins.  It is also the beginning of the life span of each of the
    // block's entries, over which their Ki harvests are reduced (see ki_harvest_reduction_per_day in SI_EntryMetadata).
    SI_timestamp_t block_start_timestamp;

    // This is the total number of veiled entries which have been sold
    uint16_t veiled_sold_count;

    // This is the timestamp that the number of veiled entries sold became equal to the total_veiled_count, at which
    // time the unveil grace period begins.  If there were no veiled entries for this block, then this is the timestamp
    // at which the last entry was added.  If the veiled phase instead ends because veiled_phase_duration elapses
    // with veiled entries unsold, this stays 0; use SI_block_veiled_phase_end_timestamp() (see
    // shinobi_immortals/state.h) rather than reading it directly.
    SI_timestamp_t veiled_phase_end_timestamp;

    // This is a bitmap of all entries which have been added to the block.  If a bit is 1, the entry has been
    // added already; if it is 0, the entry has not been added.  This allows entries to be added in parallel.
    uint8_t entries_added_bitmap[0];

} SI_Block;
