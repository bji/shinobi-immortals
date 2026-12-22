'use strict';

// Tests every instruction builder of sdk/js/shinobi_immortals_base.js against the transaction that the corresponding
// script in scripts/ produces for the same inputs.  The scripts are the reference for each instruction's accounts and
// data, and are what the program tests (test/program) use to exercise the program.
//
// Each script's transaction is decoded with "solxact decode", and its instruction compared with the builder's: the
// program, every account in order, whether each signs and is writable, and the data.  A transaction gives each
// address one set of permissions (the most that any use of it needs, and the fee payer always signs and is
// writable), so the builder's accounts are compared after combining their permissions in the same way.

const { execFileSync } = require("child_process");
const { Base, Results, random_bytes, random_int, random_bigint, random_address, require_tools, run_script,
        solxact_decode, make_entry, transaction_permissions, to_json } = require("./common.js");

const results = new Results("instructions");

require_tools(results.name, [ "bash", "solxact" ]);


// Compares the instruction that a builder made with the one in the transaction that a script makes
function compare(description, script, args, instruction)
{
    let decoded;
    try {
        decoded = solxact_decode(run_script(script, args));
    }
    catch (error) {
        results.check(description, false, "running " + script + " failed: " + error.message);
        return;
    }

    if (!results.check(description + ": the script makes one instruction", decoded.instructions.length == 1)) {
        return;
    }

    let expected_instruction = decoded.instructions[0];
    let expected = {
        program : expected_instruction.program_id,
        accounts : expected_instruction.addresses.map((a) => [ a.address, !!a.is_signed, !!a.is_read_write ]),
        data : Base.bytes_to_hex(expected_instruction.data)
    };

    // Combine the permissions of the builder's accounts as the transaction does, including the fee payer's
    let fee_payer = decoded.addresses.find((a) => a.fee_payer).address;
    let actual = {
        program : instruction.programAddress,
        accounts : transaction_permissions(instruction, fee_payer),
        data : Base.bytes_to_hex(instruction.data)
    };

    results.check(description + ": program", actual.program == expected.program);
    results.check(description + ": number of accounts", actual.accounts.length == expected.accounts.length,
                  actual.accounts.length + " != " + expected.accounts.length);
    for (let i = 0; i < Math.max(actual.accounts.length, expected.accounts.length); i++) {
        results.check(description + ": account " + i, to_json(actual.accounts[i]) == to_json(expected.accounts[i]),
                      "builder " + to_json(actual.accounts[i]) + ", script " + to_json(expected.accounts[i]));
    }
    results.check(description + ": data", actual.data == expected.data,
                  "builder " + actual.data + ", script " + expected.data);
}


// Random inputs
const SUPERUSER = random_address();
const ADMIN = random_address();
const USER = random_address();
const OTHER = random_address();
const STAKE = random_address();
const TOKEN = random_address();
const G = random_int(0x100000000);
const B = random_int(0x100000000);
const I = random_int(0x10000);
const ENTRY = make_entry(G, B, I, null);
const BOUND_ENTRY = make_entry(G, B, I, STAKE);
const U64_MAX = 18446744073709551615n;


// Superuser instructions ---------------------------------------------------------------------------------------------

compare("Initialize", "super_initialize_tx.sh", [ SUPERUSER, ADMIN, 650 ],
        Base.make_initialize_instruction(SUPERUSER, ADMIN, 650));

compare("SetAdmin", "super_set_admin_tx.sh", [ SUPERUSER, OTHER ], Base.make_set_admin_instruction(SUPERUSER, OTHER));


// The instructions that have the Shinobi Systems vote account, on a cluster where another stands in for it.  compare runs
// the scripts with this environment.
const OTHER_VOTE = random_address();
process.env.SHINOBI_SYSTEMS_VOTE_PUBKEY = OTHER_VOTE;
compare("Initialize (other vote account)", "super_initialize_tx.sh", [ SUPERUSER, ADMIN, 650 ],
        Base.make_initialize_instruction(SUPERUSER, ADMIN, 650, OTHER_VOTE));
compare("Bind (other vote account)", "user_bind_tx.sh", [ USER, G, B, I, STAKE ],
        Base.make_bind_instruction(ENTRY, STAKE, USER, OTHER_VOTE));
compare("Delegate (other vote account)", "anyone_delegate_tx.sh", [ OTHER, G, B, I, STAKE ],
        Base.make_delegate_instruction(BOUND_ENTRY, OTHER_VOTE));
compare("MeasureRewardRate (other vote account)", "anyone_measure_reward_rate_tx.sh", [ OTHER ],
        Base.make_measure_reward_rate_instruction(false, OTHER_VOTE));
delete process.env.SHINOBI_SYSTEMS_VOTE_PUBKEY;


// Admin instructions -------------------------------------------------------------------------------------------------

// With an auction (and a whitelist), and without (and with no whitelist)
for (let [ auction_duration, whitelist_duration ] of [ [ random_int(0xFFFFFFFF) + 1, random_int(100000) + 1 ],
                                                      [ 0, 0 ] ]) {
    let config = {
        group_number : G, block_number : B, total_entry_count : random_int(0x10000),
        total_veiled_count : random_int(0x10000), veiled_phase_duration : random_int(0x100000000),
        veiled_start_price_lamports : random_bigint(64), unveil_period_duration : random_int(0x100000000),
        minimum_price_lamports : random_bigint(64), auction_duration : auction_duration,
        final_sale_duration : random_int(0x100000000), final_start_price_lamports : random_bigint(64),
        whitelist_duration : whitelist_duration
    };
    compare("CreateBlock (auction_duration " + auction_duration + ")", "admin_create_block_tx.sh",
            [ ADMIN, G, B, config.total_entry_count, config.total_veiled_count, config.veiled_phase_duration,
              config.veiled_start_price_lamports, config.unveil_period_duration, config.minimum_price_lamports,
              auction_duration, config.final_sale_duration, config.final_start_price_lamports, whitelist_duration ],
            Base.make_create_block_instruction(ADMIN, config));
}

let sha256s = [ 1, 2, 3 ].map(() => random_bytes(32).toString("hex"));
compare("AddEntriesToBlock", "admin_add_entries_to_block_tx.sh",
        [ ADMIN, G, B, "https://shinobi.example/initial.json", "none", I ].concat(sha256s),
        Base.make_add_entries_to_block_instruction(ADMIN, G, B, "https://shinobi.example/initial.json", null, I,
                                                   sha256s));
compare("AddEntriesToBlock (second creator, SHA-256s as bytes)", "admin_add_entries_to_block_tx.sh",
        [ ADMIN, G, B, "u", OTHER, 0, sha256s[0] ],
        Base.make_add_entries_to_block_instruction(ADMIN, G, B, "u", OTHER, 0, [ Base.hex_to_bytes(sha256s[0]) ]));
compare("AddEntriesToBlock (200 byte uri)", "admin_add_entries_to_block_tx.sh",
        [ ADMIN, G, B, "x".repeat(200), "none", 7 ].concat(sha256s.slice(0, 2)),
        Base.make_add_entries_to_block_instruction(ADMIN, G, B, "x".repeat(200), null, 7, sha256s.slice(0, 2)));

let metadata_bytes = random_bytes(1 + random_int(600));
let start_index = random_int(2000);
compare("SetMetadataBytes", "admin_set_metadata_bytes_tx.sh",
        [ ADMIN, G, B, I, start_index, metadata_bytes.toString("base64") ],
        Base.make_set_metadata_bytes_instruction(ADMIN, G, B, I, start_index, metadata_bytes));

let salts = [ random_bigint(64), U64_MAX, 0n ];
compare("UnveilEntries", "admin_unveil_entries_tx.sh", [ ADMIN, G, B, I ].concat(salts),
        Base.make_unveil_entries_instruction(ADMIN, G, B, I, salts));

for (let count of [ 1, 3, Base.MAX_WHITELIST_ADD_ENTRIES ]) {
    let addresses = Array.from({ length : count }, random_address);
    compare("AddWhitelistEntries (" + count + ")", "admin_add_whitelist_entries_tx.sh",
            [ ADMIN, G, B ].concat(addresses), Base.make_add_whitelist_entries_instruction(ADMIN, G, B, addresses));
}

compare("DeleteWhitelist", "admin_delete_whitelist_tx.sh", [ ADMIN, G, B ],
        Base.make_delete_whitelist_instruction(ADMIN, G, B));

let block_address = Base.get_block_address(G, B);
const WithdrawExcessAccountType = Base.WithdrawExcessAccountType;
compare("WithdrawExcess (program state)", "admin_withdraw_excess_tx.sh", [ ADMIN, "state" ],
        Base.make_withdraw_excess_instruction(WithdrawExcessAccountType.ProgramState, null, ADMIN));
compare("WithdrawExcess (authority)", "admin_withdraw_excess_tx.sh", [ ADMIN, "authority" ],
        Base.make_withdraw_excess_instruction(WithdrawExcessAccountType.Authority, null, ADMIN));
compare("WithdrawExcess (block)", "admin_withdraw_excess_tx.sh", [ ADMIN, "block", G, B ],
        Base.make_withdraw_excess_instruction(WithdrawExcessAccountType.Block, block_address, ADMIN));
compare("WithdrawExcess (entry)", "admin_withdraw_excess_tx.sh", [ ADMIN, "entry", G, B, I ],
        Base.make_withdraw_excess_instruction(WithdrawExcessAccountType.Entry, Base.entry_address_of(ENTRY), ADMIN));
compare("WithdrawExcess (whitelist)", "admin_withdraw_excess_tx.sh", [ ADMIN, "whitelist", G, B ],
        Base.make_withdraw_excess_instruction(WithdrawExcessAccountType.Whitelist, block_address, ADMIN));


// User instructions --------------------------------------------------------------------------------------------------

let price = random_bigint(64);
compare("Buy", "user_buy_tx.sh", [ ADMIN, USER, G, B, I, price ],
        Base.make_buy_instruction(ENTRY, price, USER, ADMIN));

compare("Refund", "user_refund_tx.sh", [ USER, G, B, I ], Base.make_refund_instruction(ENTRY, USER));
compare("Refund (token account given)", "user_refund_tx.sh", [ USER, G, B, I, TOKEN ],
        Base.make_refund_instruction(ENTRY, USER, TOKEN));

let minimum_bid = random_bigint(63);
let maximum_bid = minimum_bid + random_bigint(62);
compare("Bid", "user_bid_tx.sh", [ USER, G, B, I, minimum_bid, maximum_bid ],
        Base.make_bid_instruction(ENTRY, minimum_bid, maximum_bid, USER));
compare("Bid (raise_own_bid)", "user_bid_tx.sh", [ USER, G, B, I, minimum_bid, maximum_bid, "raise_own_bid" ],
        Base.make_bid_instruction(ENTRY, minimum_bid, maximum_bid, USER, true));

// The script reclaims the bid marker only if asked to ("true"); the builder reclaims it unless asked not to
compare("ClaimLosing (reclaiming the bid marker)", "user_claim_losing_tx.sh", [ USER, G, B, I, "true" ],
        Base.make_claim_losing_instruction(ENTRY, USER));
compare("ClaimLosing (keeping the bid marker)", "user_claim_losing_tx.sh", [ USER, G, B, I ],
        Base.make_claim_losing_instruction(ENTRY, USER, true));

compare("Bind", "user_bind_tx.sh", [ USER, G, B, I, STAKE ], Base.make_bind_instruction(ENTRY, STAKE, USER));

for (let [ no_ki_harvest, no_thaw ] of [ [ false, false ], [ true, false ], [ false, true ], [ true, true ] ]) {
    let flags = (no_ki_harvest ? [ "no_ki_harvest" ] : [ ]).concat(no_thaw ? [ "no_thaw" ] : [ ]);
    compare("Release (" + (flags.join(", ") || "no flags") + ")", "user_release_tx.sh",
            [ USER, G, B, I, STAKE ].concat(flags),
            Base.make_release_instruction(BOUND_ENTRY, USER, no_ki_harvest, no_thaw));
}

compare("Thaw", "user_thaw_tx.sh", [ USER, G, B, I ], Base.make_thaw_instruction(ENTRY, USER));

compare("Harvest", "user_harvest_tx.sh", [ USER, G, B, I, STAKE ], Base.make_harvest_instruction(BOUND_ENTRY, USER));

let ki = random_bigint(64);
compare("LevelUp (bound)", "user_level_up_tx.sh", [ USER, G, B, I, ki, STAKE ],
        Base.make_level_up_instruction(BOUND_ENTRY, ki, USER));
compare("LevelUp (not bound)", "user_level_up_tx.sh", [ USER, G, B, I, ki, "none" ],
        Base.make_level_up_instruction(ENTRY, ki, USER));
let minimum_credits = random_bigint(64);
compare("LevelUp (minimum credits)", "user_level_up_tx.sh", [ USER, G, B, I, ki, STAKE, "none", minimum_credits ],
        Base.make_level_up_instruction(BOUND_ENTRY, ki, USER, minimum_credits));


// Anyone instructions ------------------------------------------------------------------------------------------------

// The bid marker is reclaimed only when the bidder settles their own bid, and does not ask to keep it
compare("SettleWinningBid (by another account)", "anyone_settle_winning_bid_tx.sh", [ OTHER, ADMIN, USER, G, B, I ],
        Base.make_settle_winning_bid_instruction(ENTRY, USER, ADMIN, OTHER));
compare("SettleWinningBid (by the bidder)", "anyone_settle_winning_bid_tx.sh", [ USER, ADMIN, USER, G, B, I ],
        Base.make_settle_winning_bid_instruction(ENTRY, USER, ADMIN, USER));
compare("SettleWinningBid (by the bidder, keeping the bid marker)", "anyone_settle_winning_bid_tx.sh",
        [ USER, ADMIN, USER, G, B, I, "keep_bid_marker" ],
        Base.make_settle_winning_bid_instruction(ENTRY, USER, ADMIN, USER, true));

compare("Delegate", "anyone_delegate_tx.sh", [ OTHER, G, B, I, STAKE ], Base.make_delegate_instruction(BOUND_ENTRY));

compare("UpdateEpochsBound (bound)", "anyone_update_epochs_bound_tx.sh", [ OTHER, G, B, I, STAKE ],
        Base.make_update_epochs_bound_instruction(BOUND_ENTRY));
compare("UpdateEpochsBound (not bound)", "anyone_update_epochs_bound_tx.sh", [ OTHER, G, B, I, "none" ],
        Base.make_update_epochs_bound_instruction(ENTRY));

compare("MeasureRewardRate", "anyone_measure_reward_rate_tx.sh", [ OTHER ],
        Base.make_measure_reward_rate_instruction(false));
compare("MeasureRewardRate (require measured)", "anyone_measure_reward_rate_tx.sh", [ OTHER, "require_measured" ],
        Base.make_measure_reward_rate_instruction(true));


// Special instructions -----------------------------------------------------------------------------------------------

compare("ReAuthorize (metadata)", "special_reauthorize_tx.sh", [ OTHER, ADMIN, USER, G, B, I, STAKE, TOKEN, "true" ],
        Base.make_reauthorize_instruction(BOUND_ENTRY, ADMIN, USER, TOKEN, true));
compare("ReAuthorize (stake account only, token account given)", "special_reauthorize_tx.sh",
        [ OTHER, ADMIN, USER, G, B, I, STAKE, OTHER, "false", TOKEN ],
        Base.make_reauthorize_instruction(BOUND_ENTRY, ADMIN, USER, OTHER, false, TOKEN));


// Every instruction is covered ---------------------------------------------------------------------------------------

// System program instructions of durable nonce accounts ---------------------------------------------------------------
//
// There are no scripts for these, as the program does not use them; instead each is compared with the transaction
// that "solxact encode" makes from the system program's instruction layout (bincode, with fixed size integers, and
// a u32 enum index as the instruction code), as the system program's own instruction builders lay them out.

// Compares the instruction that a builder made with the one in the transaction that "solxact encode" makes from args
// (everything after the fee payer), with fee_payer as fee payer
function compare_encoded(description, fee_payer, args, instruction)
{
    let decoded;
    try {
        decoded = solxact_decode(execFileSync("solxact", [ "encode", "encoding", "rust_bincode_fixedint",
                                                           "fee_payer", fee_payer ].concat(args.map(String)),
                                              { maxBuffer : 1 << 24 }));
    }
    catch (error) {
        results.check(description, false, "solxact encode failed: " + error.message);
        return;
    }

    let expected_instruction = decoded.instructions[0];
    let expected = {
        program : expected_instruction.program_id,
        accounts : expected_instruction.addresses.map((a) => [ a.address, !!a.is_signed, !!a.is_read_write ]),
        data : Base.bytes_to_hex(expected_instruction.data)
    };
    let actual = {
        program : instruction.programAddress,
        accounts : transaction_permissions(instruction, fee_payer),
        data : Base.bytes_to_hex(instruction.data)
    };

    results.check(description + ": matches solxact encode", to_json(actual) == to_json(expected),
                  "builder " + to_json(actual) + ", solxact " + to_json(expected));
}

const SYSTEM = Base.g_system_program_address;
const RECENT_BLOCKHASHES = Base.g_recent_blockhashes_sysvar_address;
const RENT = Base.g_rent_sysvar_address;
const NONCE = Base.get_nonce_account_address(USER);
const SEED = Base.NONCE_ACCOUNT_SEED;
const LAMPORTS = random_bigint(64);

compare_encoded("Transfer", USER,
                [ "program", SYSTEM, "account", USER, "ws", "account", OTHER, "w",
                  "enum", 2, "[", "u64", LAMPORTS, "]" ],
                Base.make_transfer_instruction(USER, OTHER, LAMPORTS));

compare_encoded("CreateAccountWithSeed", USER,
                [ "program", SYSTEM, "account", USER, "ws", "account", NONCE, "w", "account", USER, "s",
                  "enum", 3, "[", "pubkey", USER, "string", SEED, "u64", LAMPORTS, "u64", Base.NONCE_ACCOUNT_SIZE,
                  "pubkey", SYSTEM, "]" ],
                Base.make_create_account_with_seed_instruction(USER, USER, SEED, LAMPORTS, Base.NONCE_ACCOUNT_SIZE,
                                                               SYSTEM));

// With a funder that is not the base, and another owner and seed
compare_encoded("CreateAccountWithSeed (other funder)", OTHER,
                [ "program", SYSTEM, "account", OTHER, "ws",
                  "account", Base.create_address_with_seed(USER, "other seed", STAKE), "w", "account", USER, "s",
                  "enum", 3, "[", "pubkey", USER, "string", "other seed", "u64", 1, "u64", 200, "pubkey", STAKE, "]" ],
                Base.make_create_account_with_seed_instruction(OTHER, USER, "other seed", 1, 200, STAKE));

compare_encoded("AllocateWithSeed", USER,
                [ "program", SYSTEM, "account", NONCE, "w", "account", USER, "s",
                  "enum", 9, "[", "pubkey", USER, "string", SEED, "u64", Base.NONCE_ACCOUNT_SIZE, "pubkey", SYSTEM,
                  "]" ],
                Base.make_allocate_with_seed_instruction(USER, SEED, Base.NONCE_ACCOUNT_SIZE, SYSTEM));

compare_encoded("InitializeNonceAccount", USER,
                [ "program", SYSTEM, "account", NONCE, "w", "account", RECENT_BLOCKHASHES, "account", RENT,
                  "enum", 6, "[", "pubkey", OTHER, "]" ],
                Base.make_initialize_nonce_account_instruction(NONCE, OTHER));

compare_encoded("AdvanceNonceAccount", USER,
                [ "program", SYSTEM, "account", NONCE, "w", "account", RECENT_BLOCKHASHES, "account", USER, "s",
                  "enum", 4 ],
                Base.make_advance_nonce_account_instruction(NONCE, USER));

compare_encoded("WithdrawNonceAccount", USER,
                [ "program", SYSTEM, "account", NONCE, "w", "account", OTHER, "w", "account", RECENT_BLOCKHASHES,
                  "account", RENT, "account", USER, "s", "enum", 5, "[", "u64", LAMPORTS, "]" ],
                Base.make_withdraw_nonce_account_instruction(NONCE, USER, OTHER, LAMPORTS));


// Instructions of stake accounts made from SOL ------------------------------------------------------------------------
//
// The stake program's Initialize is compared, as the system program's instructions are above, with what "solxact
// encode" makes from the stake program's instruction layout: the u32 enum index 0, then Authorized (the staker and the
// withdrawer) and Lockup (unix_timestamp, epoch, and custodian), all zero for no lockup.

const STAKE_PROGRAM = Base.g_stake_program_address;
const NEW_STAKE = Base.get_stake_account_address(USER, 3);
const NO_CUSTODIAN = "11111111111111111111111111111111";

compare_encoded("Stake Initialize", USER,
                [ "program", STAKE_PROGRAM, "account", NEW_STAKE, "w", "account", RENT,
                  "enum", 0, "[", "pubkey", USER, "pubkey", OTHER, "i64", 0, "u64", 0, "pubkey", NO_CUSTODIAN, "]" ],
                Base.make_initialize_stake_instruction(NEW_STAKE, USER, OTHER));

// make_create_stake_account_instructions: CreateAccountWithSeed of the numbered seed, owned by the stake program and
// holding the stake and the rent exempt minimum together, then Initialize with the wallet as both authorities
{
    const RENT_EXEMPT = 2282880n;
    let instructions = Base.make_create_stake_account_instructions(USER, 3, LAMPORTS / 2n, RENT_EXEMPT);
    results.check("make_create_stake_account_instructions gives two instructions", instructions.length == 2);
    compare_encoded("make_create_stake_account_instructions: CreateAccountWithSeed", USER,
                    [ "program", SYSTEM, "account", USER, "ws", "account", NEW_STAKE, "w", "account", USER, "s",
                      "enum", 3, "[", "pubkey", USER, "string", Base.STAKE_ACCOUNT_SEED + "-3",
                      "u64", (LAMPORTS / 2n) + RENT_EXEMPT, "u64", Base.STAKE_ACCOUNT_SIZE, "pubkey", STAKE_PROGRAM,
                      "]" ],
                    instructions[0]);
    results.check("make_create_stake_account_instructions: Initialize with the wallet as both authorities",
                  to_json(instructions[1]) == to_json(Base.make_initialize_stake_instruction(NEW_STAKE, USER, USER)));
}

results.check("get_stake_account_seed numbers its seeds", (Base.get_stake_account_seed(0) == "shinobi-immortals-stake-0") &&
              (Base.get_stake_account_seed(Base.MAX_STAKE_ACCOUNT_NUMBER).length == 32));
results.check_throws("get_stake_account_seed rejects a negative number", () => Base.get_stake_account_seed(-1),
                     "Invalid stake account number");
results.check_throws("get_stake_account_seed rejects a number too large for the seed",
                     () => Base.get_stake_account_seed(Base.MAX_STAKE_ACCOUNT_NUMBER + 1), "Invalid stake account number");
results.check_throws("get_stake_account_seed rejects a fraction", () => Base.get_stake_account_seed(1.5),
                     "Invalid stake account number");


// Each builder appears above; this makes sure that a newly added builder is not left untested
const TESTED_BUILDERS = [
    "initialize", "set_admin", "create_block", "add_entries_to_block", "set_metadata_bytes", "unveil_entries",
    "add_whitelist_entries", "delete_whitelist", "withdraw_excess", "buy", "refund", "bid", "claim_losing", "bind",
    "release", "thaw", "harvest", "level_up", "settle_winning_bid", "delegate", "update_epochs_bound",
    "measure_reward_rate", "reauthorize", "transfer", "create_account_with_seed", "allocate_with_seed",
    "initialize_nonce_account", "advance_nonce_account", "withdraw_nonce_account", "initialize_stake"
].map((name) => "make_" + name + "_instruction");
for (let builder of Object.keys(Base).filter((k) => /^make_\w+_instruction$/.test(k))) {
    results.check(builder + " is tested", TESTED_BUILDERS.includes(builder));
}


// Input validation ---------------------------------------------------------------------------------------------------

results.check_throws("AddEntriesToBlock rejects a uri longer than 200 bytes",
                     () => Base.make_add_entries_to_block_instruction(ADMIN, G, B, "x".repeat(201), null, 0, sha256s),
                     "longer than 200");
results.check_throws("AddEntriesToBlock rejects an invalid SHA-256",
                     () => Base.make_add_entries_to_block_instruction(ADMIN, G, B, "u", null, 0, [ "abc" ]),
                     "Invalid SHA-256");
results.check_throws("AddWhitelistEntries rejects no addresses",
                     () => Base.make_add_whitelist_entries_instruction(ADMIN, G, B, [ ]), "may be added at once");
results.check_throws("AddWhitelistEntries rejects too many addresses",
                     () => Base.make_add_whitelist_entries_instruction(
                         ADMIN, G, B, Array.from({ length : Base.MAX_WHITELIST_ADD_ENTRIES + 1 }, random_address)),
                     "may be added at once");
results.check_throws("ReAuthorize of metadata requires a new metadata authority",
                     () => Base.make_reauthorize_instruction(BOUND_ENTRY, ADMIN, USER, null, true),
                     "new metadata authority is required");
results.check_throws("Buy rejects a negative price",
                     () => Base.make_buy_instruction(ENTRY, -1, USER, ADMIN), "out of u64 range");
results.check_throws("Buy rejects a price beyond u64",
                     () => Base.make_buy_instruction(ENTRY, U64_MAX + 1n, USER, ADMIN), "out of u64 range");
results.check_throws("Buy rejects an invalid address", () => Base.make_buy_instruction(ENTRY, 1, "x", ADMIN),
                     "Invalid");

// A builder accepts a plain decoded entry, or an entry with its own address and block (as an Entry of
// shinobi_immortals.js has), and gives the same instruction either way
let entry_with_addresses = Object.assign({ address : Base.entry_address_of(ENTRY),
                                           block : { address : block_address } }, ENTRY);
results.check("a builder gives the same instruction for an entry with or without its own addresses",
              to_json(Base.make_buy_instruction(ENTRY, 5, USER, ADMIN)) ==
              to_json(Base.make_buy_instruction(entry_with_addresses, 5, USER, ADMIN)));


results.finish();
