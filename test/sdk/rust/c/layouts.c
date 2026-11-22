/* Prints, as JSON, the layout of every structure of the program's accounts (from the C SDK,
 * sdk/c/inc/shinobi_immortals), as the C compiler lays them out, for tests/layouts.rs to compare with the Rust crate's
 * structures (sdk/rust/src/state.rs).
 *
 * For each structure, it prints the structure's size and alignment, the bytes of an instance filled with random bytes
 * (so that every field, and the padding between fields, holds a distinctive value; each signed field is made negative,
 * so that its signedness is tested too), and for each field its name, offset,
 * size, and value in that instance: integers as decimal, with the signedness of their C type, and arrays and addresses
 * as hex.  A field that is itself a structure (or an array of structures) has no value; its own fields are given with
 * its structure.
 *
 * It is compiled for the host, which lays out these structures as the Solana BPF target does: both are 64 bit little
 * endian targets that align each integer type to its own size.  Usage:
 *   cc -I sdk/c/inc -include shinobi_immortals/off_chain.h -o layouts layouts.c; ./layouts
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

// The C SDK's account structures; built for the host, the SDK defines the Solana types that they use itself
#include "shinobi_immortals/types.h"
#include "shinobi_immortals/account_type.h"
#include "shinobi_immortals/block.h"
#include "shinobi_immortals/entry.h"
#include "shinobi_immortals/program_state.h"
#include "shinobi_immortals/authority.h"
#include "shinobi_immortals/bid.h"
#include "shinobi_immortals/whitelist.h"


// A fixed-seed xorshift generator, so that the output is the same on every run
static uint64_t g_state = 0x5348494e4f4249ull;

static void fill_random(void *p, size_t length)
{
    for (size_t i = 0; i < length; i++) {
        g_state ^= g_state << 13;
        g_state ^= g_state >> 7;
        g_state ^= g_state << 17;
        ((uint8_t *) p)[i] = (uint8_t) g_state;
    }
}

static void print_hex(const void *p, size_t length)
{
    for (size_t i = 0; i < length; i++) {
        printf("%02x", ((const uint8_t *) p)[i]);
    }
}


// Whether a structure or field printed so far needs a comma before the next
static bool g_first_structure = true;
static bool g_first_field;

// The kinds of field value: unsigned and signed integers, bytes (arrays and addresses), and structures
enum Kind { Unsigned, Signed, Bytes, Structure };

static void print_field(const char *name, size_t offset, size_t size, enum Kind kind, const void *value)
{
    printf("%s{\"name\":\"%s\",\"offset\":%zu,\"size\":%zu", g_first_field ? "" : ",", name, offset, size);
    g_first_field = false;

    uint64_t u = 0;
    if ((kind == Unsigned) || (kind == Signed)) {
        // Little-endian, as both the host and the program's target are
        memcpy(&u, value, size);
    }
    switch (kind) {
    case Unsigned:
        printf(",\"value\":\"%llu\"", (unsigned long long) u);
        break;
    case Signed:
        // Sign extend from the field's size
        if ((size < 8) && (u & (1ull << ((size * 8) - 1)))) {
            u |= ~0ull << (size * 8);
        }
        printf(",\"value\":\"%lld\"", (long long) u);
        break;
    case Bytes:
        printf(",\"value\":\"");
        print_hex(value, size);
        printf("\"");
        break;
    case Structure:
        break;
    }
    printf("}");
}

// Declares an instance of a structure, filled with random bytes
#define DECLARE(type, var)                                                                                          \
    type var;                                                                                                       \
    fill_random(&var, sizeof(var))

// Makes a signed field of an instance negative, so that reading it as unsigned would give a different value
#define NEGATIVE(var, field) var.field = -1 - (var.field & INT64_MAX)

// Begins the output of a structure, declared with DECLARE: its size, alignment, and bytes.  The structure is named as
// the Rust crate names it, without the C SDK's SI_ prefix.
#define BEGIN(type, var)                                                                                            \
    printf("%s\"%s\":{\"size\":%zu,\"align\":%zu,\"bytes\":\"", g_first_structure ? "" : ",", (#type) + 3,          \
           sizeof(type),                                                                                            \
           _Alignof(type));                                                                                         \
    g_first_structure = false;                                                                                      \
    print_hex(&var, sizeof(var));                                                                                   \
    printf("\",\"fields\":[");                                                                                      \
    g_first_field = true

// A field of the structure begun with BEGIN; field may name a member of a member (such as auction.winning_bid_pubkey)
#define FIELD(type, var, field, kind) print_field(#field, offsetof(type, field), sizeof(var.field), kind, &var.field)

#define END() printf("]}")


int main(void)
{
    printf("{");

    DECLARE(SI_ProgramState, program_state);
    BEGIN(SI_ProgramState, program_state);
    FIELD(SI_ProgramState, program_state, account_type, Unsigned);
    FIELD(SI_ProgramState, program_state, admin_pubkey, Bytes);
    FIELD(SI_ProgramState, program_state, reward_rate, Unsigned);
    FIELD(SI_ProgramState, program_state, reward_rate_window, Unsigned);
    FIELD(SI_ProgramState, program_state, snapshot_stake, Unsigned);
    FIELD(SI_ProgramState, program_state, snapshot_epoch, Unsigned);
    FIELD(SI_ProgramState, program_state, snapshot_epoch_start_timestamp, Signed);
    END();

    DECLARE(SI_Authority, authority);
    BEGIN(SI_Authority, authority);
    FIELD(SI_Authority, authority, account_type, Unsigned);
    FIELD(SI_Authority, authority, mystery_escrow_lamports, Unsigned);
    END();

    DECLARE(SI_BlockConfiguration, config);
    BEGIN(SI_BlockConfiguration, config);
    FIELD(SI_BlockConfiguration, config, group_number, Unsigned);
    FIELD(SI_BlockConfiguration, config, block_number, Unsigned);
    FIELD(SI_BlockConfiguration, config, mystery_start_price_lamports, Unsigned);
    FIELD(SI_BlockConfiguration, config, minimum_price_lamports, Unsigned);
    FIELD(SI_BlockConfiguration, config, final_start_price_lamports, Unsigned);
    FIELD(SI_BlockConfiguration, config, mystery_phase_duration, Unsigned);
    FIELD(SI_BlockConfiguration, config, reveal_period_duration, Unsigned);
    FIELD(SI_BlockConfiguration, config, auction_duration, Unsigned);
    FIELD(SI_BlockConfiguration, config, final_sale_duration, Unsigned);
    FIELD(SI_BlockConfiguration, config, whitelist_duration, Unsigned);
    FIELD(SI_BlockConfiguration, config, total_entry_count, Unsigned);
    FIELD(SI_BlockConfiguration, config, total_mystery_count, Unsigned);
    END();

    DECLARE(SI_Block, block);
    NEGATIVE(block, block_start_timestamp);
    NEGATIVE(block, mystery_phase_end_timestamp);
    BEGIN(SI_Block, block);
    FIELD(SI_Block, block, account_type, Unsigned);
    FIELD(SI_Block, block, config, Structure);
    FIELD(SI_Block, block, added_entries_count, Unsigned);
    FIELD(SI_Block, block, block_start_timestamp, Signed);
    FIELD(SI_Block, block, mysteries_sold_count, Unsigned);
    FIELD(SI_Block, block, mystery_phase_end_timestamp, Signed);
    END();

    DECLARE(SI_LevelMetadata, level_metadata);
    BEGIN(SI_LevelMetadata, level_metadata);
    FIELD(SI_LevelMetadata, level_metadata, form, Unsigned);
    FIELD(SI_LevelMetadata, level_metadata, skill, Unsigned);
    FIELD(SI_LevelMetadata, level_metadata, ki_factor, Unsigned);
    FIELD(SI_LevelMetadata, level_metadata, name, Bytes);
    FIELD(SI_LevelMetadata, level_metadata, title, Bytes);
    FIELD(SI_LevelMetadata, level_metadata, uri, Bytes);
    FIELD(SI_LevelMetadata, level_metadata, uri_contents_sha256, Bytes);
    END();

    DECLARE(SI_EntryMetadata, entry_metadata);
    BEGIN(SI_EntryMetadata, entry_metadata);
    FIELD(SI_EntryMetadata, entry_metadata, level_1_credits, Unsigned);
    FIELD(SI_EntryMetadata, entry_metadata, random, Bytes);
    FIELD(SI_EntryMetadata, entry_metadata, level_metadata, Structure);
    FIELD(SI_EntryMetadata, entry_metadata, ki_harvest_reduction_per_day, Unsigned);
    END();

    DECLARE(SI_Entry, entry);
    NEGATIVE(entry, reveal_timestamp);
    BEGIN(SI_Entry, entry);
    FIELD(SI_Entry, entry, account_type, Unsigned);
    FIELD(SI_Entry, entry, block_pubkey, Bytes);
    FIELD(SI_Entry, entry, group_number, Unsigned);
    FIELD(SI_Entry, entry, block_number, Unsigned);
    FIELD(SI_Entry, entry, entry_index, Unsigned);
    FIELD(SI_Entry, entry, mint_pubkey, Bytes);
    FIELD(SI_Entry, entry, token_pubkey, Bytes);
    FIELD(SI_Entry, entry, metaplex_metadata_pubkey, Bytes);
    FIELD(SI_Entry, entry, minimum_price_lamports, Unsigned);
    FIELD(SI_Entry, entry, has_auction, Unsigned);
    FIELD(SI_Entry, entry, duration, Unsigned);
    FIELD(SI_Entry, entry, non_auction_start_price_lamports, Unsigned);
    FIELD(SI_Entry, entry, reveal_sha256, Bytes);
    FIELD(SI_Entry, entry, reveal_timestamp, Signed);
    FIELD(SI_Entry, entry, purchase_price_lamports, Unsigned);
    FIELD(SI_Entry, entry, refund_awarded, Unsigned);
    FIELD(SI_Entry, entry, reauthorized, Unsigned);
    FIELD(SI_Entry, entry, auction, Structure);
    FIELD(SI_Entry, entry, auction.highest_bid_lamports, Unsigned);
    FIELD(SI_Entry, entry, auction.winning_bid_pubkey, Bytes);
    FIELD(SI_Entry, entry, owned, Structure);
    FIELD(SI_Entry, entry, owned.stake_account, Bytes);
    FIELD(SI_Entry, entry, owned.last_ki_harvest_stake_account_lamports, Unsigned);
    FIELD(SI_Entry, entry, level, Unsigned);
    FIELD(SI_Entry, entry, metadata, Structure);
    FIELD(SI_Entry, entry, most_recent_ki_applied_window, Unsigned);
    FIELD(SI_Entry, entry, ki_applied_this_window, Unsigned);
    FIELD(SI_Entry, entry, total_level_credits, Unsigned);
    FIELD(SI_Entry, entry, epochs_staked, Unsigned);
    FIELD(SI_Entry, entry, epochs_staked_counted_to_epoch, Unsigned);
    END();

    DECLARE(SI_Bid, bid);
    BEGIN(SI_Bid, bid);
    FIELD(SI_Bid, bid, account_type, Unsigned);
    FIELD(SI_Bid, bid, mint_pubkey, Bytes);
    FIELD(SI_Bid, bid, bidder_pubkey, Bytes);
    END();

    DECLARE(SI_Whitelist, whitelist);
    BEGIN(SI_Whitelist, whitelist);
    FIELD(SI_Whitelist, whitelist, account_type, Unsigned);
    FIELD(SI_Whitelist, whitelist, count, Unsigned);
    FIELD(SI_Whitelist, whitelist, entries, Bytes);
    END();

    printf("}\n");

    return 0;
}
