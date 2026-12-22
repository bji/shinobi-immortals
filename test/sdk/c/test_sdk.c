/* Tests of the Shinobi Immortals C SDK (sdk/c), built for the host.  run_tests.sh runs it; see
 * README.txt.
 *
 * Usage:
 *   test_sdk instruction <SCRIPT> <ARGUMENTS>...
 *       Builds, with the SDK's builders, the instruction that scripts/<SCRIPT> makes from the same arguments, and
 *       prints it as JSON: { "program_id" : address, "accounts" : [ [ address, is_signer, is_writable ]... ],
 *       "data" : [ byte... ] }
 *   test_sdk pda <KIND> <ARGUMENTS>...
 *       Derives an address with the SDK, and prints it as <address>.<bump seed>, as "solxact pda" does
 *   test_sdk base58 <HEX>
 *       Prints the base58 encoding of the 32 bytes given in hex
 *   test_sdk ids
 *       Prints each address and bump seed of id.h, as <NAME> <bytes>, for comparison with build_program.sh
 *   test_sdk calc
 *       Checks the SDK's calculations against the calculation vectors (test/program/calculation_vectors.sh), read
 *       from standard input
 *   test_sdk selftest
 *       Checks what needs no other program: SHA-256 against its published test vectors, base58, the curve check,
 *       checked casts and verification of accounts (with forged accounts), the states of entries and blocks, and
 *       the builders' input checks
 *
 * Each exits with status 0 on success, and prints what failed otherwise.
 */

// The C SDK's headers; its source files are compiled separately and linked with this (see run_tests.sh)
#include "shinobi_immortals.h"

// Base58, which the tests use to read and print addresses (base58.c, compiled and linked with this)
#include "base58.h"

// The SDK's private headers (in sdk/c/src), whose SHA-256 and derivation of program derived addresses the tests check
// directly
#include "array_len.h"
#include "derive.h"
#include "sha256.h"

#include "../../program/calculation_cases.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>


// Failures ------------------------------------------------------------------------------------------------------------

static unsigned g_failures = 0;
static unsigned g_checks = 0;

// Records a check named [name], which failed unless [ok]
static void check(const char *name, bool ok)
{
    g_checks++;
    if (!ok) {
        g_failures++;
        printf("FAIL: %s\n", name);
    }
}

// Exits with an error about the arguments
static void usage(const char *message)
{
    fprintf(stderr, "test_sdk: %s\n", message);
    exit(2);
}


// Parsing arguments ---------------------------------------------------------------------------------------------------

static SolPubkey address_arg(const char *string)
{
    SolPubkey address;
    if (!base58_decode_address(string, &address)) {
        usage("not an address");
    }
    return address;
}

static uint64_t number_arg(const char *string)
{
    char *end;
    uint64_t value = strtoull(string, &end, 10);
    if (!*string || *end) {
        usage("not a number");
    }
    return value;
}

static void hex_arg(const char *string, uint8_t *bytes, size_t length)
{
    if (strlen(string) != (length * 2)) {
        usage("hex of the wrong length");
    }
    for (size_t i = 0; i < length; i++) {
        unsigned value;
        if (sscanf(&(string[i * 2]), "%2x", &value) != 1) {
            usage("not hex");
        }
        bytes[i] = (uint8_t) value;
    }
}

// Decodes the base64 string [string] into [bytes], returning the number of bytes
static size_t base64_arg(const char *string, uint8_t *bytes, size_t capacity)
{
    static const char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t length = 0;
    uint32_t accumulator = 0;
    unsigned bits = 0;
    for (const char *c = string; *c && (*c != '='); c++) {
        const char *p = strchr(alphabet, *c);
        if (!p) {
            usage("not base64");
        }
        accumulator = (accumulator << 6) | (uint32_t) (p - alphabet);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            if (length == capacity) {
                usage("too much base64");
            }
            bytes[length++] = (uint8_t) (accumulator >> bits);
        }
    }
    return length;
}

// Returns the entry [entry_index] of the block [block_number] of group [group_number], with the addresses that the
// program gives it, and bound to [stake_account] if it is not 0 (null): what the builders need of an entry
static SI_Entry make_entry(const char *group_number, const char *block_number, const char *entry_index,
                           const char *stake_account)
{
    static SI_Entry entry;
    memset(&entry, 0, sizeof(entry));
    entry.account_type = SI_AccountType_Entry;
    entry.group_number = (uint32_t) number_arg(group_number);
    entry.block_number = (uint32_t) number_arg(block_number);
    entry.entry_index = (uint16_t) number_arg(entry_index);
    SI_find_block_address(entry.group_number, entry.block_number, &(entry.block_pubkey), 0);
    SI_find_entry_mint_address(&(entry.block_pubkey), entry.entry_index, &(entry.mint_pubkey), 0);
    SI_find_entry_token_address(&(entry.mint_pubkey), &(entry.token_pubkey), 0);
    SI_find_metaplex_metadata_address(&(entry.mint_pubkey), &(entry.metaplex_metadata_pubkey), 0);
    if (stake_account && strcmp(stake_account, "none")) {
        entry.owned.stake_account = address_arg(stake_account);
    }
    return entry;
}


// test_sdk instruction ------------------------------------------------------------------------------------------------

static void print_address(const SolPubkey *address)
{
    char string[BASE58_ADDRESS_MAX_LENGTH + 1];
    base58_encode_address(address, string);
    printf("\"%s\"", string);
}

static int instruction_command(int argc, char **argv)
{
    if (argc < 1) {
        usage("instruction needs a script");
    }
    const char *script = argv[0];
    char **a = &(argv[1]);
    int n = argc - 1;

    // Room for any instruction; the builder initializes it
    SI_Instruction ix;
    SI_BuildError error;

#define NEED(count) if (n < (count)) usage("too few arguments")
    if (!strcmp(script, "super_initialize_tx.sh")) {
        NEED(3);
        SolPubkey superuser = address_arg(a[0]), admin = address_arg(a[1]);
        error = SI_build_initialize(&ix, &superuser, &admin, (uint32_t) number_arg(a[2]));
    }
    else if (!strcmp(script, "super_set_admin_tx.sh")) {
        NEED(2);
        SolPubkey superuser = address_arg(a[0]), admin = address_arg(a[1]);
        error = SI_build_set_admin(&ix, &superuser, &admin);
    }
    else if (!strcmp(script, "admin_create_block_tx.sh")) {
        NEED(13);
        SolPubkey admin = address_arg(a[0]);
        SI_BlockConfiguration config;
        memset(&config, 0, sizeof(config));
        config.group_number = (uint32_t) number_arg(a[1]);
        config.block_number = (uint32_t) number_arg(a[2]);
        config.total_entry_count = (uint16_t) number_arg(a[3]);
        config.total_veiled_count = (uint16_t) number_arg(a[4]);
        config.veiled_phase_duration = (uint32_t) number_arg(a[5]);
        config.veiled_start_price_lamports = number_arg(a[6]);
        config.unveil_period_duration = (uint32_t) number_arg(a[7]);
        config.minimum_price_lamports = number_arg(a[8]);
        config.auction_duration = (uint32_t) number_arg(a[9]);
        config.final_sale_duration = (uint32_t) number_arg(a[10]);
        config.final_start_price_lamports = number_arg(a[11]);
        config.whitelist_duration = (uint32_t) number_arg(a[12]);
        error = SI_build_create_block(&ix, &admin, &config, 0);
    }
    else if (!strcmp(script, "admin_add_entries_to_block_tx.sh")) {
        NEED(6);
        SolPubkey admin = address_arg(a[0]);
        SolPubkey second_creator;
        bool has_second_creator = strcmp(a[4], "none");
        if (has_second_creator) {
            second_creator = address_arg(a[4]);
        }
        SI_sha256_t sha256s[256];
        int count = n - 6;
        for (int i = 0; i < count; i++) {
            hex_arg(a[6 + i], sha256s[i].x, 32);
        }
        error = SI_build_add_entries_to_block(&ix, &admin, (uint32_t) number_arg(a[1]), (uint32_t) number_arg(a[2]),
                                              a[3], has_second_creator ? &second_creator : 0,
                                              (uint16_t) number_arg(a[5]), sha256s, (uint32_t) count, 0);
    }
    else if (!strcmp(script, "admin_set_metadata_bytes_tx.sh")) {
        NEED(6);
        SolPubkey admin = address_arg(a[0]);
        static uint8_t bytes[4096];
        size_t length = base64_arg(a[5], bytes, sizeof(bytes));
        error = SI_build_set_metadata_bytes(&ix, &admin, (uint32_t) number_arg(a[1]), (uint32_t) number_arg(a[2]),
                                            (uint16_t) number_arg(a[3]), (uint16_t) number_arg(a[4]), bytes, length);
    }
    else if (!strcmp(script, "admin_unveil_entries_tx.sh")) {
        NEED(4);
        SolPubkey admin = address_arg(a[0]);
        SI_salt_t salts[256];
        int count = n - 4;
        for (int i = 0; i < count; i++) {
            salts[i] = number_arg(a[4 + i]);
        }
        error = SI_build_unveil_entries(&ix, &admin, (uint32_t) number_arg(a[1]), (uint32_t) number_arg(a[2]),
                                        (uint16_t) number_arg(a[3]), salts, (uint32_t) count);
    }
    else if (!strcmp(script, "admin_add_whitelist_entries_tx.sh")) {
        NEED(3);
        SolPubkey admin = address_arg(a[0]);
        SolPubkey addresses[SI_MAX_WHITELIST_ADD_ENTRIES + 1];
        int count = n - 3;
        if (count > (int) ARRAY_LEN(addresses)) {
            usage("too many addresses");
        }
        for (int i = 0; i < count; i++) {
            addresses[i] = address_arg(a[3 + i]);
        }
        error = SI_build_add_whitelist_entries(&ix, &admin, (uint32_t) number_arg(a[1]), (uint32_t) number_arg(a[2]),
                                               addresses, (uint32_t) count, 0);
    }
    else if (!strcmp(script, "admin_delete_whitelist_tx.sh")) {
        NEED(3);
        SolPubkey admin = address_arg(a[0]);
        error = SI_build_delete_whitelist(&ix, &admin, (uint32_t) number_arg(a[1]), (uint32_t) number_arg(a[2]));
    }
    else if (!strcmp(script, "admin_withdraw_excess_tx.sh")) {
        NEED(2);
        SolPubkey admin = address_arg(a[0]);
        SolPubkey address = { { 0 } };
        SI_WithdrawExcessAccountType type;
        if (!strcmp(a[1], "state")) {
            type = SI_WithdrawExcessAccountType_ProgramState;
        }
        else if (!strcmp(a[1], "authority")) {
            type = SI_WithdrawExcessAccountType_Authority;
        }
        else if (!strcmp(a[1], "block") || !strcmp(a[1], "whitelist")) {
            NEED(4);
            type = strcmp(a[1], "block") ? SI_WithdrawExcessAccountType_Whitelist : SI_WithdrawExcessAccountType_Block;
            SI_find_block_address((uint32_t) number_arg(a[2]), (uint32_t) number_arg(a[3]), &address, 0);
        }
        else if (!strcmp(a[1], "entry")) {
            NEED(5);
            type = SI_WithdrawExcessAccountType_Entry;
            SI_Entry entry = make_entry(a[2], a[3], a[4], 0);
            SI_find_entry_address(&(entry.mint_pubkey), &address, 0);
        }
        else {
            usage("not an account type");
            return 2;
        }
        error = SI_build_withdraw_excess(&ix, &admin, type, &address);
    }
    else if (!strcmp(script, "user_buy_tx.sh")) {
        NEED(6);
        SolPubkey admin = address_arg(a[0]), user = address_arg(a[1]);
        SI_Entry entry = make_entry(a[2], a[3], a[4], 0);
        error = SI_build_buy(&ix, &entry, number_arg(a[5]), &user, &admin);
    }
    else if (!strcmp(script, "user_refund_tx.sh")) {
        NEED(4);
        SolPubkey user = address_arg(a[0]);
        SI_Entry entry = make_entry(a[1], a[2], a[3], 0);
        SolPubkey token;
        if (n > 4) {
            token = address_arg(a[4]);
        }
        error = SI_build_refund(&ix, &entry, &user, (n > 4) ? &token : 0);
    }
    else if (!strcmp(script, "user_bid_tx.sh")) {
        NEED(6);
        SolPubkey user = address_arg(a[0]);
        SI_Entry entry = make_entry(a[1], a[2], a[3], 0);
        error = SI_build_bid(&ix, &entry, number_arg(a[4]), number_arg(a[5]), &user,
                             (n > 6) && !strcmp(a[6], "raise_own_bid"));
    }
    else if (!strcmp(script, "user_claim_losing_tx.sh")) {
        NEED(4);
        SolPubkey user = address_arg(a[0]);
        SI_Entry entry = make_entry(a[1], a[2], a[3], 0);
        // The script reclaims the bid marker only if given "true"
        error = SI_build_claim_losing(&ix, &entry, &user, !((n > 4) && !strcmp(a[4], "true")));
    }
    else if (!strcmp(script, "user_bind_tx.sh")) {
        NEED(5);
        SolPubkey user = address_arg(a[0]), stake = address_arg(a[4]);
        SI_Entry entry = make_entry(a[1], a[2], a[3], 0);
        error = SI_build_bind(&ix, &entry, &stake, &user);
    }
    else if (!strcmp(script, "user_release_tx.sh")) {
        NEED(5);
        SolPubkey user = address_arg(a[0]);
        SI_Entry entry = make_entry(a[1], a[2], a[3], a[4]);
        bool no_ki_harvest = false, no_thaw = false;
        for (int i = 5; i < n; i++) {
            no_ki_harvest |= !strcmp(a[i], "no_ki_harvest");
            no_thaw |= !strcmp(a[i], "no_thaw");
        }
        error = SI_build_release(&ix, &entry, &user, no_ki_harvest, no_thaw);
    }
    else if (!strcmp(script, "user_thaw_tx.sh")) {
        NEED(4);
        SolPubkey user = address_arg(a[0]);
        SI_Entry entry = make_entry(a[1], a[2], a[3], 0);
        error = SI_build_thaw(&ix, &entry, &user);
    }
    else if (!strcmp(script, "user_harvest_tx.sh")) {
        NEED(5);
        SolPubkey user = address_arg(a[0]);
        SI_Entry entry = make_entry(a[1], a[2], a[3], a[4]);
        error = SI_build_harvest(&ix, &entry, &user);
    }
    else if (!strcmp(script, "user_level_up_tx.sh")) {
        NEED(5);
        SolPubkey user = address_arg(a[0]);
        SI_Entry entry = make_entry(a[1], a[2], a[3], (n > 5) ? a[5] : 0);
        // a[6] is the token account, which is always "none" (the associated token account) here
        error = SI_build_level_up(&ix, &entry, number_arg(a[4]), (n > 7) ? number_arg(a[7]) : 0, &user);
    }
    else if (!strcmp(script, "anyone_settle_winning_bid_tx.sh")) {
        NEED(6);
        SolPubkey wallet = address_arg(a[0]), admin = address_arg(a[1]), bidder = address_arg(a[2]);
        SI_Entry entry = make_entry(a[3], a[4], a[5], 0);
        error = SI_build_settle_winning_bid(&ix, &entry, &bidder, &admin, &wallet,
                                            (n > 6) && !strcmp(a[6], "keep_bid_marker"));
    }
    else if (!strcmp(script, "anyone_delegate_tx.sh")) {
        NEED(5);
        SI_Entry entry = make_entry(a[1], a[2], a[3], a[4]);
        error = SI_build_delegate(&ix, &entry);
    }
    else if (!strcmp(script, "anyone_update_epochs_bound_tx.sh")) {
        NEED(4);
        SI_Entry entry = make_entry(a[1], a[2], a[3], (n > 4) ? a[4] : 0);
        error = SI_build_update_epochs_bound(&ix, &entry);
    }
    else if (!strcmp(script, "anyone_measure_reward_rate_tx.sh")) {
        NEED(1);
        error = SI_build_measure_reward_rate(&ix, (n > 1) && !strcmp(a[1], "require_measured"));
    }
    else if (!strcmp(script, "special_reauthorize_tx.sh")) {
        NEED(9);
        SolPubkey admin = address_arg(a[1]), user = address_arg(a[2]), new_authority = address_arg(a[7]);
        SI_Entry entry = make_entry(a[3], a[4], a[5], a[6]);
        SolPubkey token;
        if (n > 9) {
            token = address_arg(a[9]);
        }
        error = SI_build_reauthorize(&ix, &entry, &admin, &user, strcmp(a[8], "true") ? 0 : &new_authority,
                                     (n > 9) ? &token : 0);
    }
    else {
        usage("not a script");
        return 2;
    }
#undef NEED

    if (error != SI_BuildError_None) {
        fprintf(stderr, "test_sdk: building the instruction failed with %d\n", (int) error);
        return 1;
    }

    printf("{\"program_id\":");
    print_address(&(ix.program_id));
    printf(",\"accounts\":[");
    for (uint32_t i = 0; i < ix.account_count; i++) {
        printf("%s[", i ? "," : "");
        print_address(&(ix.accounts[i].pubkey));
        printf(",%s,%s]", ix.accounts[i].is_signer ? "true" : "false", ix.accounts[i].is_writable ? "true" : "false");
    }
    printf("],\"data\":[");
    for (uint32_t i = 0; i < ix.data_len; i++) {
        printf("%s%u", i ? "," : "", ix.data[i]);
    }
    printf("]}\n");

    return 0;
}


// test_sdk pda --------------------------------------------------------------------------------------------------------

static int pda_command(int argc, char **argv)
{
    if (argc < 1) {
        usage("pda needs a kind");
    }
    const char *kind = argv[0];
    SolPubkey result;
    uint8_t bump;
    bool found;

    if (!strcmp(kind, "block") && (argc == 3)) {
        found = SI_find_block_address((uint32_t) number_arg(argv[1]), (uint32_t) number_arg(argv[2]), &result, &bump);
    }
    else if (!strcmp(kind, "whitelist") && (argc == 2)) {
        SolPubkey block = address_arg(argv[1]);
        found = SI_find_whitelist_address(&block, &result, &bump);
    }
    else if (!strcmp(kind, "entry_mint") && (argc == 3)) {
        SolPubkey block = address_arg(argv[1]);
        found = SI_find_entry_mint_address(&block, (uint16_t) number_arg(argv[2]), &result, &bump);
    }
    else if (!strcmp(kind, "entry") && (argc == 2)) {
        SolPubkey mint = address_arg(argv[1]);
        found = SI_find_entry_address(&mint, &result, &bump);
    }
    else if (!strcmp(kind, "entry_token") && (argc == 2)) {
        SolPubkey mint = address_arg(argv[1]);
        found = SI_find_entry_token_address(&mint, &result, &bump);
    }
    else if (!strcmp(kind, "bid_marker_token") && (argc == 3)) {
        SolPubkey mint = address_arg(argv[1]), bidder = address_arg(argv[2]);
        found = SI_find_bid_marker_token_address(&mint, &bidder, &result, &bump);
    }
    else if (!strcmp(kind, "bid") && (argc == 2)) {
        SolPubkey bid_marker_token = address_arg(argv[1]);
        found = SI_find_bid_address(&bid_marker_token, &result, &bump);
    }
    else if (!strcmp(kind, "metaplex_metadata") && (argc == 2)) {
        SolPubkey mint = address_arg(argv[1]);
        found = SI_find_metaplex_metadata_address(&mint, &result, &bump);
    }
    else if (!strcmp(kind, "associated_token") && (argc == 3)) {
        SolPubkey owner = address_arg(argv[1]), mint = address_arg(argv[2]);
        found = SI_find_associated_token_address(&owner, &mint, &result, &bump);
    }
    else if (!strcmp(kind, "seeds") && (argc >= 2)) {
        // Any program, and any seeds, each given in hex
        SolPubkey program_id = address_arg(argv[1]);
        static uint8_t seed_bytes[SI_MAX_SEEDS][SI_MAX_SEED_LENGTH];
        SI_Bytes seeds[SI_MAX_SEEDS];
        int count = argc - 2;
        if (count > SI_MAX_SEEDS) {
            usage("too many seeds");
        }
        for (int i = 0; i < count; i++) {
            size_t length = strlen(argv[2 + i]) / 2;
            if (length > SI_MAX_SEED_LENGTH) {
                usage("seed too long");
            }
            hex_arg(argv[2 + i], seed_bytes[i], length);
            seeds[i].bytes = seed_bytes[i];
            seeds[i].length = length;
        }
        found = SI_find_program_address(seeds, (uint64_t) count, &program_id, &result, &bump);
    }
    else {
        usage("not a kind of address");
        return 2;
    }

    if (!found) {
        printf("none\n");
        return 1;
    }
    char string[BASE58_ADDRESS_MAX_LENGTH + 1];
    base58_encode_address(&result, string);
    printf("%s.%u\n", string, bump);
    return 0;
}


// test_sdk ids --------------------------------------------------------------------------------------------------------

static void print_id(const char *name, const SolPubkey address)
{
    printf("%s ", name);
    for (unsigned i = 0; i < 32; i++) {
        printf("%s%u", i ? "," : "", address.x[i]);
    }
    printf("\n");
}

static int ids_command(void)
{
    // The names are those of build_program.sh
#define ID(name, array) print_id(name, (SolPubkey) { array })
    ID("SELF_PROGRAM", SI_SELF_PROGRAM_PUBKEY_ARRAY);
    ID("STATE", SI_STATE_PUBKEY_ARRAY);
    ID("AUTHORITY", SI_AUTHORITY_PUBKEY_ARRAY);
    ID("KI_MINT", SI_KI_MINT_PUBKEY_ARRAY);
    ID("KI_METADATA", SI_KI_METADATA_PUBKEY_ARRAY);
    ID("BID_MARKER_MINT", SI_BID_MARKER_MINT_PUBKEY_ARRAY);
    ID("BID_MARKER_METADATA", SI_BID_MARKER_METADATA_PUBKEY_ARRAY);
    ID("REFERENCE_STAKE", SI_REFERENCE_STAKE_PUBKEY_ARRAY);
    ID("SHINOBI_SYSTEMS_VOTE", SI_SHINOBI_SYSTEMS_VOTE_PUBKEY_ARRAY);
    ID("SYSTEM_PROGRAM", SI_SYSTEM_PROGRAM_PUBKEY_ARRAY);
    ID("METAPLEX_PROGRAM", SI_METAPLEX_PROGRAM_PUBKEY_ARRAY);
    ID("SPL_TOKEN_PROGRAM", SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY);
    ID("SPLATA_PROGRAM", SI_SPL_ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_PUBKEY_ARRAY);
    ID("STAKE_PROGRAM", SI_STAKE_PROGRAM_PUBKEY_ARRAY);
    ID("CLOCK_SYSVAR", SI_CLOCK_SYSVAR_PUBKEY_ARRAY);
    ID("RENT_SYSVAR", SI_RENT_SYSVAR_PUBKEY_ARRAY);
    ID("STAKE_HISTORY_SYSVAR", SI_STAKE_HISTORY_SYSVAR_PUBKEY_ARRAY);
    ID("STAKE_CONFIG_SYSVAR", SI_STAKE_CONFIG_SYSVAR_PUBKEY_ARRAY);
    ID("EPOCH_REWARDS_SYSVAR", SI_EPOCH_REWARDS_SYSVAR_PUBKEY_ARRAY);
#undef ID
    printf("STATE_BUMP_SEED %u\n", SI_STATE_BUMP_SEED);
    printf("AUTHORITY_BUMP_SEED %u\n", SI_AUTHORITY_BUMP_SEED);
    printf("KI_MINT_BUMP_SEED %u\n", SI_KI_MINT_BUMP_SEED);
    printf("BID_MARKER_MINT_BUMP_SEED %u\n", SI_BID_MARKER_MINT_BUMP_SEED);
    printf("REFERENCE_STAKE_BUMP_SEED %u\n", SI_REFERENCE_STAKE_BUMP_SEED);

    // And each of the program's fixed accounts is the program derived address of its seed, with its bump seed
    struct { const char *name; uint8_t seed; SolPubkey address; uint8_t bump; } fixed[] = {
        { "STATE", SI_PDA_Account_Seed_Prefix_State, { SI_STATE_PUBKEY_ARRAY }, SI_STATE_BUMP_SEED },
        { "AUTHORITY", SI_PDA_Account_Seed_Prefix_Authority, { SI_AUTHORITY_PUBKEY_ARRAY }, SI_AUTHORITY_BUMP_SEED },
        { "KI_MINT", SI_PDA_Account_Seed_Prefix_Ki_Mint, { SI_KI_MINT_PUBKEY_ARRAY }, SI_KI_MINT_BUMP_SEED },
        { "BID_MARKER_MINT", SI_PDA_Account_Seed_Prefix_Bid_Marker_Mint, { SI_BID_MARKER_MINT_PUBKEY_ARRAY },
          SI_BID_MARKER_MINT_BUMP_SEED },
        { "REFERENCE_STAKE", SI_PDA_Account_Seed_Prefix_Reference_Stake, { SI_REFERENCE_STAKE_PUBKEY_ARRAY },
          SI_REFERENCE_STAKE_BUMP_SEED },
    };
    for (unsigned i = 0; i < ARRAY_LEN(fixed); i++) {
        SI_Bytes seeds[] = { { &(fixed[i].seed), 1 } };
        SolPubkey address;
        uint8_t bump;
        bool found = SI_find_self_address(seeds, 1, &address, &bump);
        char name[64];
        snprintf(name, sizeof(name), "%s is the program derived address of its seed", fixed[i].name);
        check(name, found && SI_pubkey_same(&address, &(fixed[i].address)) && (bump == fixed[i].bump));
    }
    // The metadata of the program's mints are where Metaplex puts them
    SolPubkey address, mint = { SI_KI_MINT_PUBKEY_ARRAY }, metadata = { SI_KI_METADATA_PUBKEY_ARRAY };
    check("KI_METADATA is the Ki mint's metadata",
          SI_find_metaplex_metadata_address(&mint, &address, 0) && SI_pubkey_same(&address, &metadata));
    SolPubkey bid_marker_mint = { SI_BID_MARKER_MINT_PUBKEY_ARRAY };
    SolPubkey bid_marker_metadata = { SI_BID_MARKER_METADATA_PUBKEY_ARRAY };
    check("BID_MARKER_METADATA is the bid marker mint's metadata",
          SI_find_metaplex_metadata_address(&bid_marker_mint, &address, 0) &&
          SI_pubkey_same(&address, &bid_marker_metadata));

    return g_failures ? 1 : 0;
}


// test_sdk calc -------------------------------------------------------------------------------------------------------

// Each vector is a pipe-delimited line: name, known defect, operation, initial overflow, expected failure, expected
// overflow, the four operands, and the expected result (see calculation_vectors.sh).  The status of each is as the
// program's calculation tests (unit_tests.c) decide it.
static int calc_command(void)
{
    static char line[4096];
    unsigned count = 0, passed = 0, expected_failures = 0;
    while (fgets(line, sizeof(line), stdin)) {
        char *fields[11];
        unsigned field_count = 0;
        char *p = line;
        line[strcspn(line, "\n")] = 0;
        while (field_count < 11) {
            fields[field_count++] = p;
            char *bar = strchr(p, '|');
            if (!bar) {
                break;
            }
            *bar = 0;
            p = bar + 1;
        }
        if (field_count != 11) {
            printf("FAIL: malformed vector: %s\n", fields[0]);
            g_failures++;
            continue;
        }
        bool overflow = !strcmp(fields[3], "1");
        bool expected_failure = !strcmp(fields[4], "1");
        bool expected_overflow = !strcmp(fields[5], "1");
        uint64_t actual_result = 0;
        unsigned invalid = run_calculation((uint8_t) strtoul(fields[2], 0, 10), strtoull(fields[6], 0, 10),
                                           strtoull(fields[7], 0, 10), strtoull(fields[8], 0, 10),
                                           strtoull(fields[9], 0, 10), &actual_result, &overflow);
        count++;
        if (invalid) {
            printf("FAIL: %s: the operands are not valid (%u)\n", fields[0], invalid);
            g_failures++;
            continue;
        }
        // The level credit conversion rejects the value when overflow is set
        bool matches = ((overflow == expected_overflow) &&
                        (((strtoul(fields[2], 0, 10) == 6) && overflow) ||
                         (actual_result == strtoull(fields[10], 0, 10))));
        if (expected_failure) {
            if (matches) {
                printf("FAIL: %s: expected to fail (%s), but passed\n", fields[0], fields[1]);
                g_failures++;
            }
            else {
                expected_failures++;
            }
        }
        else if (!matches) {
            printf("FAIL: %s: got %llu (overflow %d), expected %s (overflow %s)\n", fields[0],
                   (unsigned long long) actual_result, overflow, fields[10], fields[5]);
            g_failures++;
        }
        else {
            passed++;
        }
    }
    printf("%u vectors: %u passed, %u expected failures\n", count, passed, expected_failures);
    return (g_failures || !count) ? 1 : 0;
}


// test_sdk selftest ---------------------------------------------------------------------------------------------------

static bool sha256_is(const char *message, uint64_t repeat, const char *expected_hex)
{
    // The message is hashed [repeat] times over, as one string per repetition
    static SI_Bytes strings[1000000];
    for (uint64_t i = 0; i < repeat; i++) {
        strings[i].bytes = (const uint8_t *) message;
        strings[i].length = strlen(message);
    }
    SI_sha256_t hash, expected;
    SI_sha256(strings, repeat, &hash);
    hex_arg(expected_hex, expected.x, 32);
    return !memcmp(hash.x, expected.x, 32);
}

static void sha256_tests(void)
{
    // The test vectors of FIPS 180-4 (NIST's examples), and the one million "a"s of FIPS 180-2
    check("sha256 of the empty string",
          sha256_is("", 1, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"));
    check("sha256 of \"abc\"",
          sha256_is("abc", 1, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
    check("sha256 of the 448 bit message",
          sha256_is("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", 1,
                    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"));
    check("sha256 of the 896 bit message",
          sha256_is("abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmn"
                    "opqrstnopqrstu", 1, "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1"));
    check("sha256 of one million \"a\"s",
          sha256_is("a", 1000000, "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"));
    // A message that is exactly one block, and one that needs a whole block of padding (their hashes are those that
    // Python's hashlib gives)
    check("sha256 of 64 bytes",
          sha256_is("0123456789012345678901234567890123456789012345678901234567890123", 1,
                    "9674d9e078535b7cec43284387a6ee39956188e735a85452b0050b55341cda56"));
    check("sha256 of 56 bytes",
          sha256_is("01234567890123456789012345678901234567890123456789012345", 1,
                    "83aa034bda83e458a0dc9cbce0d4e354716aa0ff770ed37ac0ed2b292052e4af"));
}

static void base58_tests(void)
{
    // Known addresses, including those with leading zero bytes
    const char *known[] = { "11111111111111111111111111111111", "11111111111111111111111111111112",
                            "Shin1cdrR1pmemXZU3yDV3PnQ48SX9UmrtHF4GbKzWG",
                            "SysvarC1ock11111111111111111111111111111111" };
    for (unsigned i = 0; i < ARRAY_LEN(known); i++) {
        SolPubkey address;
        char string[BASE58_ADDRESS_MAX_LENGTH + 1];
        bool ok = base58_decode_address(known[i], &address);
        base58_encode_address(&address, string);
        check(known[i], ok && !strcmp(string, known[i]));
    }
    SolPubkey address;
    check("base58 of the system program is all zeroes",
          base58_decode_address("11111111111111111111111111111111", &address) &&
          SI_is_all_zeroes(&address, sizeof(address)));
    // Strings that are not addresses
    check("base58 rejects a character outside of the alphabet",
          !base58_decode_address("Shin1cdrR1pmemXZU3yDV3PnQ48SX9UmrtHF4GbKzW0", &address));
    check("base58 rejects too few bytes", !base58_decode_address("1111111111111111111111111111111", &address));
    check("base58 rejects too many bytes",
          !base58_decode_address("Shin1cdrR1pmemXZU3yDV3PnQ48SX9UmrtHF4GbKzWGG", &address));
    check("base58 rejects the empty string", !base58_decode_address("", &address));
}

static void curve_tests(void)
{
    // Points on the curve: the identity (y = 1), the base point (y = 4/5), and y = 0 (for which x^2 = -1, a square,
    // since p is 1 modulo 4)
    uint8_t point[32] = { 0 };
    point[0] = 1;
    check("the identity is on the curve", SI_is_on_curve(point));
    uint8_t base[32];
    hex_arg("5866666666666666666666666666666666666666666666666666666666666666", base, 32);
    check("the base point is on the curve", SI_is_on_curve(base));
    memset(point, 0, sizeof(point));
    check("y = 0 is on the curve", SI_is_on_curve(point));
    // The sign bit of x does not matter
    base[31] |= 0x80;
    check("the base point with its sign bit set is on the curve", SI_is_on_curve(base));
    // y = 2 is not on the curve: (4 - 1) / (4 d + 1) is not a square
    memset(point, 0, sizeof(point));
    point[0] = 2;
    check("y = 2 is not on the curve", !SI_is_on_curve(point));
    // y = p + 1 reduces to y = 1, as curve25519-dalek reduces y
    hex_arg("eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f", point, 32);
    check("y = p + 1 is on the curve", SI_is_on_curve(point));
}

// An account's parts, for the checked cast tests
typedef struct
{
    SolPubkey owner;
    uint8_t *data;
    uint64_t data_len;
} Account;

static void checked_cast_tests(void)
{
    SolPubkey program_id = { SI_SELF_PROGRAM_PUBKEY_ARRAY };
    SolPubkey spl_token = { SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY };
    SolPubkey other_program = { { 7 } };
    SolPubkey wallet = { { 9 } }, other_wallet = { { 10 } };

    // A genuine entry, 8 byte aligned, as account data is
    static SI_Entry entry_storage[2];
    SI_Entry *entry = &(entry_storage[0]);
    memset(entry, 0, sizeof(*entry));
    entry->account_type = SI_AccountType_Entry;
    entry->mint_pubkey.x[0] = 42;
    entry->block_pubkey.x[0] = 43;
    entry->purchase_price_lamports = 1;
    // Each checked cast returns the data as the account type, and sets the error to SI_CheckedCastError_None; or
    // returns 0, and sets the error to the reason
    SI_CheckedCastError error;
    check("a genuine entry is cast", (SI_checked_cast_entry(&program_id, (uint8_t *) entry, sizeof(*entry), &error) ==
                                      entry) && (error == SI_CheckedCastError_None));
    check("the error need not be returned",
          SI_checked_cast_entry(&program_id, (uint8_t *) entry, sizeof(*entry), 0) == entry);
    check("an entry owned by another program is refused",
          !SI_checked_cast_entry(&other_program, (uint8_t *) entry, sizeof(*entry), &error) &&
          (error == SI_CheckedCastError_WrongOwner));
    check("a refused entry need not return the error",
          !SI_checked_cast_entry(&other_program, (uint8_t *) entry, sizeof(*entry), 0));
    check("an entry of the wrong size is refused",
          !SI_checked_cast_entry(&program_id, (uint8_t *) entry, sizeof(*entry) - 1, &error) &&
          (error == SI_CheckedCastError_WrongSize));
    check("an entry with extra data is refused",
          !SI_checked_cast_entry(&program_id, (uint8_t *) entry, sizeof(*entry) + 1, &error) &&
          (error == SI_CheckedCastError_WrongSize));
    entry->account_type = SI_AccountType_Block;
    check("an entry of another account type is refused",
          !SI_checked_cast_entry(&program_id, (uint8_t *) entry, sizeof(*entry), &error) &&
          (error == SI_CheckedCastError_WrongAccountType));
    entry->account_type = SI_AccountType_Entry;
    // Misaligned data can't be used in place
    static uint8_t misaligned[sizeof(SI_Entry) + 1];
    memcpy(&(misaligned[1]), entry, sizeof(*entry));
    check("misaligned entry data is refused in place",
          !SI_checked_cast_entry(&program_id, &(misaligned[1]), sizeof(*entry), &error) &&
          (error == SI_CheckedCastError_Misaligned));

    // The other account types
    static SI_ProgramState state;
    memset(&state, 0, sizeof(state));
    state.account_type = SI_AccountType_ProgramState;
    check("a genuine program state is cast",
          SI_checked_cast_program_state(&program_id, (uint8_t *) &state, sizeof(state), &error) == &state);
    static SI_Bid bid;
    memset(&bid, 0, sizeof(bid));
    bid.account_type = SI_AccountType_Bid;
    check("a genuine bid is cast", SI_checked_cast_bid(&program_id, (uint8_t *) &bid, sizeof(bid), &error) == &bid);
    check("a bid is not a whitelist",
          !SI_checked_cast_whitelist(&program_id, (uint8_t *) &bid, sizeof(bid), &error) &&
          (error == SI_CheckedCastError_WrongSize));
    // A block of 9 entries is followed by a 2 byte bitmap
    static uint64_t block_storage[(sizeof(SI_Block) / 8) + 1];
    SI_Block *block = (SI_Block *) block_storage;
    memset(block_storage, 0, sizeof(block_storage));
    block->account_type = SI_AccountType_Block;
    block->config.total_entry_count = 9;
    check("a block's size includes its bitmap", SI_compute_block_size(9) == (sizeof(SI_Block) + 2));
    check("a genuine block is cast",
          SI_checked_cast_block(&program_id, (uint8_t *) block, SI_compute_block_size(9), &error) == block);
    check("a block without its bitmap is refused",
          !SI_checked_cast_block(&program_id, (uint8_t *) block, sizeof(SI_Block), &error) &&
          (error == SI_CheckedCastError_WrongSize));
    ((uint8_t *) block)[sizeof(SI_Block) + 1] = 0x01;
    check("entry 8 of the block has been added", SI_block_entry_added((uint8_t *) block, SI_compute_block_size(9), 8));
    check("entry 7 of the block has not been added",
          !SI_block_entry_added((uint8_t *) block, SI_compute_block_size(9), 7));
    check("entry 16 of the block is beyond its bitmap",
          !SI_block_entry_added((uint8_t *) block, SI_compute_block_size(9), 16));

    // Token accounts: mint, owner, amount, delegate, and state, in the 165 bytes of an SPL Token account
    static uint8_t token[165];
    memset(token, 0, sizeof(token));
    memcpy(&(token[0]), &(entry->mint_pubkey), 32);
    memcpy(&(token[32]), &wallet, 32);
    token[64] = 1;
    token[108] = 1;
    const SI_Entry *verified;
    check("a genuine Immortal is verified",
          (SI_verify_immortal(&program_id, (uint8_t *) entry, sizeof(*entry), &spl_token, token, sizeof(token),
                              &wallet, &verified) == SI_CheckedCastError_None) && (verified == entry));
    token[108] = 2;
    check("a bound Immortal (frozen token account) is verified",
          SI_verify_immortal(&program_id, (uint8_t *) entry, sizeof(*entry), &spl_token, token, sizeof(token),
                             &wallet, &verified) == SI_CheckedCastError_None);
    check("another wallet's Immortal is refused",
          SI_verify_immortal(&program_id, (uint8_t *) entry, sizeof(*entry), &spl_token, token, sizeof(token),
                             &other_wallet, &verified) == SI_CheckedCastError_WrongTokenOwner);
    check("a forged token account is refused",
          SI_verify_immortal(&program_id, (uint8_t *) entry, sizeof(*entry), &other_program, token, sizeof(token),
                             &wallet, &verified) == SI_CheckedCastError_WrongOwner);
    check("a token account of the wrong size is refused",
          SI_verify_immortal(&program_id, (uint8_t *) entry, sizeof(*entry), &spl_token, token, 82, &wallet,
                             &verified) == SI_CheckedCastError_NotTokenAccount);
    token[108] = 0;
    check("an uninitialized token account is refused",
          SI_verify_immortal(&program_id, (uint8_t *) entry, sizeof(*entry), &spl_token, token, sizeof(token),
                             &wallet, &verified) == SI_CheckedCastError_NotTokenAccount);
    token[108] = 1;
    token[0] ^= 1;
    check("a token account of another mint is refused",
          SI_verify_immortal(&program_id, (uint8_t *) entry, sizeof(*entry), &spl_token, token, sizeof(token),
                             &wallet, &verified) == SI_CheckedCastError_WrongMint);
    token[0] ^= 1;
    token[64] = 0;
    check("an empty token account is refused",
          SI_verify_immortal(&program_id, (uint8_t *) entry, sizeof(*entry), &spl_token, token, sizeof(token),
                             &wallet, &verified) == SI_CheckedCastError_TokenNotHeld);
    token[64] = 1;
    entry->reauthorized = true;
    check("a reauthorized Immortal is refused",
          SI_verify_immortal(&program_id, (uint8_t *) entry, sizeof(*entry), &spl_token, token, sizeof(token),
                             &wallet, &verified) == SI_CheckedCastError_Reauthorized);
    entry->reauthorized = false;
    check("a forged entry is refused",
          SI_verify_immortal(&other_program, (uint8_t *) entry, sizeof(*entry), &spl_token, token, sizeof(token),
                             &wallet, &verified) == SI_CheckedCastError_WrongOwner);

    // The entry's block
    SolPubkey block_address = entry->block_pubkey, other_block = { { 44 } };
    check("an entry of the block is accepted",
          (SI_checked_cast_entry_of_block(&block_address, &program_id, (uint8_t *) entry, sizeof(*entry), &error) ==
           entry) && (error == SI_CheckedCastError_None));
    check("an entry of another block is refused",
          !SI_checked_cast_entry_of_block(&other_block, &program_id, (uint8_t *) entry, sizeof(*entry), &error) &&
          (error == SI_CheckedCastError_WrongBlock));
    check("an entry of the block is still checked as an entry",
          !SI_checked_cast_entry_of_block(&block_address, &other_program, (uint8_t *) entry, sizeof(*entry), &error) &&
          (error == SI_CheckedCastError_WrongOwner));
    check("the entry's block is accepted",
          SI_checked_cast_block_of_entry(entry, &block_address, &program_id, (uint8_t *) block,
                                         SI_compute_block_size(9), &error) == block);
    check("another block is refused",
          !SI_checked_cast_block_of_entry(entry, &other_block, &program_id, (uint8_t *) block,
                                          SI_compute_block_size(9), &error) &&
          (error == SI_CheckedCastError_WrongBlock));
}

static void state_tests(void)
{
    static SI_Entry entry;
    static SI_Block block;
    memset(&entry, 0, sizeof(entry));
    memset(&block, 0, sizeof(block));

    // A veiled entry, in a block whose veiled phase lasts until 1000 + 100
    entry.unveil_sha256.x[0] = 1;
    block.config.total_veiled_count = 2;
    block.block_start_timestamp = 1000;
    block.config.veiled_phase_duration = 100;
    check("pre-unveil without the block", SI_entry_state(&entry, 0, 1050) == SI_EntryState_PreUnveil);
    check("pre-unveil unowned", SI_entry_state(&entry, &block, 1050) == SI_EntryState_PreUnveilUnowned);
    entry.purchase_price_lamports = 5;
    check("pre-unveil owned", SI_entry_state(&entry, &block, 1050) == SI_EntryState_PreUnveilOwned);
    check("waiting for unveiling, owned", SI_entry_state(&entry, &block, 1101) == SI_EntryState_WaitingForUnveilOwned);
    check("the veiled phase ends at its duration", SI_block_veiled_phase_end_timestamp(&block) == 1100);
    entry.purchase_price_lamports = 0;
    block.veiled_sold_count = 2;
    block.veiled_phase_end_timestamp = 1020;
    check("waiting for unveiling, unowned, once all veiled entries are sold",
          SI_entry_state(&entry, &block, 1050) == SI_EntryState_WaitingForUnveilUnowned);
    check("the veiled phase ends when all veiled entries are sold",
          SI_block_veiled_phase_end_timestamp(&block) == 1020);

    // Unveiled, with an auction of 50 seconds from 2000
    memset(&(entry.unveil_sha256), 0, sizeof(entry.unveil_sha256));
    entry.has_auction = true;
    entry.duration = 50;
    entry.unveil_timestamp = 2000;
    check("in auction", SI_entry_state(&entry, &block, 2049) == SI_EntryState_InAuction);
    check("unowned after an auction without bids", SI_entry_state(&entry, &block, 2050) == SI_EntryState_Unowned);
    entry.auction.highest_bid_lamports = 10;
    check("waiting to be claimed", SI_entry_state(&entry, &block, 2050) == SI_EntryState_WaitingToBeClaimed);
    entry.purchase_price_lamports = 10;
    check("owned", SI_entry_state(&entry, &block, 2050) == SI_EntryState_Owned);
    entry.owned.stake_account.x[5] = 1;
    check("owned and bound", SI_entry_state(&entry, &block, 2050) == SI_EntryState_OwnedAndBound);
    entry.epochs_bound_counted_to_epoch = 7;
    check("epochs_bound is current", SI_entry_epochs_bound_is_current(&entry, 7));
    check("epochs_bound is not current", !SI_entry_epochs_bound_is_current(&entry, 8));
    entry.reauthorized = true;
    check("reauthorized", SI_entry_state(&entry, &block, 2050) == SI_EntryState_Reauthorized);

    // Levels
    entry.level = 3;
    entry.metadata.level_metadata[3].skill = 0x5a;
    const SI_LevelMetadata *level = SI_entry_current_level_metadata(&entry);
    check("the current level's metadata", level == &(entry.metadata.level_metadata[3]));
    check("attack and defense", level && (SI_level_attack(level) == 5) && (SI_level_defense(level) == 10));
    entry.unveil_sha256.x[0] = 1;
    check("no level metadata before unveiling", SI_entry_current_level_metadata(&entry) == 0);
}

static void builder_tests(void)
{
    SolPubkey admin = { { 1 } };
    char long_uri[SI_MAX_URI_LENGTH + 2];
    memset(long_uri, 'x', sizeof(long_uri) - 1);
    long_uri[sizeof(long_uri) - 1] = 0;
    SI_sha256_t sha256s[SI_MAX_ADD_ENTRIES + 1];
    memset(sha256s, 1, sizeof(sha256s));
    SI_salt_t salts[SI_MAX_UNVEIL_ENTRIES + 1];
    memset(salts, 2, sizeof(salts));
    static uint8_t bytes[SI_MAX_INSTRUCTION_DATA];
    // An SI_Instruction needs no initialization or cleanup: each builder initializes it
    SI_Instruction ix;

    // The limits match the program's: 21 accounts, so 3 entries to add and 7 to unveil
    check("the account limit is the program's", SI_MAX_INSTRUCTION_ACCOUNTS == 21);
    check("3 entries can be added at once", SI_MAX_ADD_ENTRIES == 3);
    check("7 entries can be unveiled at once", SI_MAX_UNVEIL_ENTRIES == 7);

    // Bad arguments are refused, and the error is recorded in the instruction as well as returned
    check("a uri longer than 200 bytes is refused",
          (SI_build_add_entries_to_block(&ix, &admin, 1, 2, long_uri, 0, 0, sha256s, 1, 0) ==
           SI_BuildError_UriTooLong) && (ix.error == SI_BuildError_UriTooLong));
    check("no whitelist addresses is refused",
          SI_build_add_whitelist_entries(&ix, &admin, 1, 2, &admin, 0, 0) == SI_BuildError_InvalidWhitelistCount);
    check("more than 65535 metadata bytes is refused",
          SI_build_set_metadata_bytes(&ix, &admin, 1, 2, 3, 0, bytes, 65536) == SI_BuildError_TooManyBytes);

    // The most entries that the program accepts can be added and unveiled, and no more
    check("adding SI_MAX_ADD_ENTRIES entries fills the accounts",
          (SI_build_add_entries_to_block(&ix, &admin, 1, 2, "uri", 0, 0, sha256s, SI_MAX_ADD_ENTRIES, 0) ==
           SI_BuildError_None) && (ix.account_count == SI_MAX_INSTRUCTION_ACCOUNTS));
    check("adding more than SI_MAX_ADD_ENTRIES entries is refused",
          (SI_build_add_entries_to_block(&ix, &admin, 1, 2, "uri", 0, 0, sha256s, SI_MAX_ADD_ENTRIES + 1, 0) ==
           SI_BuildError_TooManyEntries) && (ix.error == SI_BuildError_TooManyEntries));
    check("unveiling SI_MAX_UNVEIL_ENTRIES entries is possible",
          (SI_build_unveil_entries(&ix, &admin, 1, 2, 0, salts, SI_MAX_UNVEIL_ENTRIES) == SI_BuildError_None) &&
          (ix.account_count == 6 + (2 * SI_MAX_UNVEIL_ENTRIES)));
    check("unveiling more than SI_MAX_UNVEIL_ENTRIES entries is refused",
          SI_build_unveil_entries(&ix, &admin, 1, 2, 0, salts, SI_MAX_UNVEIL_ENTRIES + 1) ==
          SI_BuildError_TooManyEntries);

    // Metadata bytes are limited only by SI_MAX_INSTRUCTION_DATA: as many as fit with the rest of the data, and no more
    uint64_t room = SI_MAX_INSTRUCTION_DATA - offsetof(SI_SetMetadataBytesData, bytes);
    check("as many metadata bytes as fit can be set",
          (SI_build_set_metadata_bytes(&ix, &admin, 1, 2, 3, 0, bytes, room) == SI_BuildError_None) &&
          (ix.data_len == SI_MAX_INSTRUCTION_DATA));
    check("more metadata bytes than fit is refused",
          SI_build_set_metadata_bytes(&ix, &admin, 1, 2, 3, 0, bytes, room + 1) == SI_BuildError_DataFull);

    // An instruction can be reused: building into one that held another instruction (here, one that failed after
    // the instruction that filled it) gives exactly what building into a fresh one gives
    SI_Instruction fresh;
    memset(&fresh, 0, sizeof(fresh));
    check("a fresh instruction builds", SI_build_measure_reward_rate(&fresh, true) == SI_BuildError_None);
    check("a reused instruction builds", SI_build_measure_reward_rate(&ix, true) == SI_BuildError_None);
    check("a reused instruction is the same as a fresh one",
          (ix.account_count == fresh.account_count) && (ix.data_len == fresh.data_len) &&
          !memcmp(&(ix.program_id), &(fresh.program_id), sizeof(ix.program_id)) &&
          !memcmp(ix.accounts, fresh.accounts, ix.account_count * sizeof(ix.accounts[0])) &&
          !memcmp(ix.data, fresh.data, ix.data_len));
}

static int selftest_command(void)
{
    sha256_tests();
    base58_tests();
    curve_tests();
    checked_cast_tests();
    state_tests();
    builder_tests();
    printf("%u checks, %u failed\n", g_checks, g_failures);
    return g_failures ? 1 : 0;
}


int main(int argc, char **argv)
{
    if (argc < 2) {
        usage("no command");
    }
    if (!strcmp(argv[1], "instruction")) {
        return instruction_command(argc - 2, &(argv[2]));
    }
    if (!strcmp(argv[1], "pda")) {
        return pda_command(argc - 2, &(argv[2]));
    }
    if (!strcmp(argv[1], "base58") && (argc == 3)) {
        SolPubkey address;
        hex_arg(argv[2], address.x, 32);
        char string[BASE58_ADDRESS_MAX_LENGTH + 1];
        base58_encode_address(&address, string);
        printf("%s\n", string);
        return 0;
    }
    if (!strcmp(argv[1], "ids")) {
        return ids_command();
    }
    if (!strcmp(argv[1], "calc")) {
        return calc_command();
    }
    if (!strcmp(argv[1], "selftest")) {
        return selftest_command();
    }
    usage("not a command");
    return 2;
}
