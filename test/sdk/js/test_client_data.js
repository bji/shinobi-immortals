'use strict';

// Tests what sdk/js gives the Shinobi Immortals web sites for reading published data (the clients' www/design.txt,
// sections 12 and 14), against a mock RPC server (see make_mock_rpc in common.js):
//
// - The summary of all entries (make_summary, make_summary_incremental, decode_summary of shinobi_immortals_base.js):
//   that it round trips, that a veiled entry's metadata is left out, that incrementals hold exactly what changed (and
//   keep what changed back), and that Entry and Block objects made from it behave as those made from the accounts
// - A Cluster fed from outside: no update loops, apply_block and its callbacks, and published validator names
// - CachingRpcConnections: which reads it answers itself and which go to RPC, newer data winning, and the clock
//
// This needs @solana/kit from npm (see package.json); it is skipped if that is not installed.

const path = require("path");
const { SDK_DIR, Base, Results, random_bytes, random_address, use_packages, make_mock_rpc,
        make_mock_rpc_connections, to_json } = require("./common.js");

const results = new Results("client data");

if (!use_packages(results.name)) {
    process.exit(0);
}

const SDK = require(path.join(SDK_DIR, "shinobi_immortals.js"));


// Accounts -----------------------------------------------------------------------------------------------------------

const NOW = Math.floor(Date.now() / 1000);
const SLOT = 200000000;
const VEILED_SHA256 = Buffer.alloc(32, 0x5a);

// A complete block of group 1, block 0, with entry_count entries, completed a day ago, with an auction-less final sale
function make_block_data(entry_count, veiled_count)
{
    let data = Buffer.alloc(100);
    data.writeUInt32LE(2, 0);
    data.writeUInt32LE(1, 8);                                      // group_number
    data.writeUInt32LE(0, 12);                                     // block_number
    data.writeBigUInt64LE(2000000000n, 16);                        // veiled_start_price_lamports
    data.writeBigUInt64LE(100000000n, 24);                         // minimum_price_lamports
    data.writeBigUInt64LE(1000000000n, 32);                        // non_auction_start_price_lamports
    data.writeUInt32LE(3 * 86400, 40);                             // veiled_phase_duration
    data.writeUInt32LE(86400, 44);                                 // unveil_period_duration
    data.writeUInt32LE(7 * 86400, 52);                             // final_sale_duration
    data.writeUInt16LE(entry_count, 60);                           // total_entry_count
    data.writeUInt16LE(veiled_count, 62);                          // total_veiled_count
    data.writeUInt16LE(entry_count, 64);                           // added_entries_count
    data.writeBigInt64LE(BigInt(NOW - 86400), 72);                 // block_start_timestamp
    return data;
}

// An entry of that block: unveiled (an hour ago) unless veiled, at level 1 with a name and title, and staked if
// stake_account is given
function make_entry_data(entry_index, options)
{
    let data = random_bytes(3264);
    data.writeUInt32LE(3, 0);
    data.writeUInt32LE(1, 36);
    data.writeUInt32LE(0, 40);
    data.writeUInt16LE(entry_index, 44);
    data[152] = 0;                                                 // has_auction
    data.writeUInt32LE(7 * 86400, 156);                            // duration
    data.writeBigUInt64LE(100000000n, 144);                        // minimum_price_lamports
    data.writeBigUInt64LE(1000000000n, 160);                       // non_auction_start_price_lamports
    if (options.veiled) {
        data.set(VEILED_SHA256, 168);
        data.writeBigInt64LE(0n, 200);
    }
    else {
        data.fill(0, 168, 200);
        data.writeBigInt64LE(BigInt(NOW - 3600), 200);             // unveil_timestamp
    }
    data.writeBigUInt64LE(options.purchase_price ?? 0n, 208);
    data[216] = 0;                                                 // refund_awarded
    data[217] = 0;                                                 // reauthorized
    data.writeBigUInt64LE(0n, 224);                                // auction_highest_bid_lamports
    data.set(Base.address_to_bytes(options.stake_account ?? Base.g_system_program_address), 264);
    data[304] = 1;                                                 // level
    // Level 1's metadata: form, name, title, and the JSON's SHA-256
    let level = 372 + 316;
    data.writeUInt32LE(options.form ?? 2, level);
    let name = Buffer.alloc(32);
    name.write(options.name ?? ("Immortal " + entry_index));
    data.set(name, level + 12);
    let title = Buffer.alloc(40);
    title.write(options.title ?? "The Tested");
    data.set(title, level + 44);
    data.fill(entry_index + 1, level + 284, level + 316);
    data.writeBigUInt64LE(77n, 3240);                              // total_level_credits
    return data;
}

const BLOCK_ADDRESS = Base.get_block_address(1, 0);
const ENTRY_ADDRESSES = [ 0, 1, 2 ].map((i) => Base.get_entry_address(Base.get_entry_mint_address(BLOCK_ADDRESS, i)));
const STAKE_ACCOUNT = random_address();

// Entry 0 is unveiled, bought, and staked; entry 1 is veiled (its metadata, though present, must not be shown);
// entry 2 is unveiled and unsold, with a name that fills its whole field
const block_data = make_block_data(3, 1);
const entries_data = [
    make_entry_data(0, { purchase_price : 1000000000n, stake_account : STAKE_ACCOUNT }),
    make_entry_data(1, { veiled : true }),
    make_entry_data(2, { name : "Abcdefghijklmnopqrstuvwxyz012345" })
];

function summary_blocks(block, entries, stakes)
{
    return [ { block : Base.decode_block(block),
               entries : entries.map((data, i) => ({ entry : Base.decode_entry(data),
                                                     stake_lamports : (stakes ?? [ 5000000000n, 0n, 0n ])[i] })) } ];
}


// The mock RPC server, holding the accounts in ACCOUNTS: address -> [ lamports, owner, data ]

const ACCOUNTS = new Map();
ACCOUNTS.set(BLOCK_ADDRESS, [ 2000000, Base.g_self_program_address, block_data ]);
ENTRY_ADDRESSES.forEach((address, i) => ACCOUNTS.set(address, [ 8000000, Base.g_self_program_address,
                                                                entries_data[i] ]));

function base64_account(address, data_slice)
{
    let account = ACCOUNTS.get(address);
    if (account == null) {
        return null;
    }
    let data = account[2];
    if (data_slice != null) {
        data = data.subarray(data_slice.offset, data_slice.offset + data_slice.length);
    }
    return { data : [ Buffer.from(data).toString("base64"), "base64" ], executable : false, lamports : account[0],
             owner : account[1], rentEpoch : 0, space : account[2].length };
}

const mock = make_mock_rpc({
    getGenesisHash : () => random_address(),
    getEpochInfo : () => ({ absoluteSlot : SLOT, blockHeight : SLOT - 1000, epoch : 500, slotIndex : 1000,
                            slotsInEpoch : 432000, transactionCount : 5 }),
    getBlockTime : () => NOW,
    getAccountInfo : ([ address, config ]) => ({ context : { slot : SLOT },
                                                 value : base64_account(address, config.dataSlice) }),
    getMultipleAccounts : ([ addresses ]) => ({ context : { slot : SLOT },
                                                value : addresses.map((a) => base64_account(a)) }),
    getProgramAccounts : () => [ ]
});

// How many requests of the method the mock has had since the last call (of any method)
let seen_requests = 0;
function requests_since(method)
{
    let since = mock.requests.slice(seen_requests);
    seen_requests = mock.requests.length;
    return (method == null) ? since.length : since.filter((r) => r.method == method).length;
}

function delay(ms)
{
    return new Promise((resolve) => setTimeout(resolve, ms));
}


// The summary --------------------------------------------------------------------------------------------------------

function test_summary()
{
    let full = Base.make_summary(summary_blocks(block_data, entries_data), 1000, NOW - 60);
    let decoded = Base.decode_summary(full);

    results.check("A full summary's header has its slot and time",
                  (decoded.slot == 1000) && (decoded.unix_timestamp == (NOW - 60)) && (decoded.full_slot == 1000));
    results.check("A full summary has its block and every entry",
                  (decoded.blocks.length == 1) && (decoded.blocks[0].entries.length == 3));

    // Every field that the summary holds is as decode_block and decode_entry give it
    let block = Base.decode_block(block_data);
    let block_fields = [ "group_number", "block_number", "total_entry_count", "total_veiled_count",
                         "added_entries_count", "veiled_sold_count", "block_start_timestamp",
                         "veiled_phase_end_timestamp", "veiled_phase_duration", "unveil_period_duration",
                         "auction_duration", "final_sale_duration", "veiled_start_price_lamports",
                         "minimum_price_lamports", "non_auction_start_price_lamports" ];
    results.check("A summary's block has decode_block's fields",
                  block_fields.every((f) => decoded.blocks[0].block[f] === block[f]),
                  to_json(decoded.blocks[0].block));

    let entry_fields = [ "group_number", "block_number", "entry_index", "level", "has_auction", "refund_awarded",
                         "reauthorized", "duration", "unveil_timestamp", "purchase_price_lamports",
                         "minimum_price_lamports", "non_auction_start_price_lamports", "auction_highest_bid_lamports",
                         "total_level_credits", "unveil_sha256", "owned_stake_account" ];
    entries_data.forEach((data, i) => {
        let entry = Base.decode_entry(data);
        let summary_entry = decoded.blocks[0].entries[i];
        results.check("A summary's entry " + i + " has decode_entry's fields",
                      entry_fields.every((f) => summary_entry[f] === entry[f]),
                      entry_fields.filter((f) => summary_entry[f] !== entry[f]).join(", "));
    });

    let [ e0, e1, e2 ] = decoded.blocks[0].entries;
    let level = Base.decode_entry(entries_data[0]).level_metadata[1];
    results.check("An unveiled entry has its current level's name, title, form, and JSON SHA-256",
                  (e0.name == level.name) && (e0.title == level.title) && (e0.form == level.form) &&
                  (e0.uri_contents_sha256 == level.uri_contents_sha256) &&
                  (e0.level_metadata[1].name == level.name) && (e0.level_metadata[0] == null));
    results.check("An entry has its stake account's delegated stake", e0.stake_lamports === 5000000000n);
    results.check("A veiled entry's metadata is left out",
                  (e1.name == "") && (e1.title == "") && (e1.form == 0) && (e1.uri_contents_sha256 == "0".repeat(64)) &&
                  e1.level_metadata.every((l) => l == null));
    results.check("A name that fills its field is whole, without the NUL that decode_entry adds",
                  e2.name == "Abcdefghijklmnopqrstuvwxyz012345");
    results.check("A summary's entries are marked as such", e0.from_summary === true);

    // Incrementals
    results.check("An unchanged summary has no incremental",
                  Base.make_summary_incremental(full, null, summary_blocks(block_data, entries_data), 1100, NOW)
                  === null);

    let bought = entries_data.map((d) => Buffer.from(d));
    bought[2].writeBigUInt64LE(900000000n, 208);
    let inc = Base.make_summary_incremental(full, null, summary_blocks(block_data, bought), 1100, NOW);
    let inc_decoded = Base.decode_summary(full, inc);
    results.check("An incremental's header has its slot and time",
                  (inc_decoded.slot == 1100) && (inc_decoded.unix_timestamp == NOW) && (inc_decoded.full_slot == 1000));
    results.check("An incremental changes only what changed",
                  (inc_decoded.blocks[0].entries[2].purchase_price_lamports === 900000000n) &&
                  (to_json(inc_decoded.blocks[0].entries[0]) == to_json(decoded.blocks[0].entries[0])) &&
                  (to_json(inc_decoded.blocks[0].entries[1]) == to_json(decoded.blocks[0].entries[1])));
    results.check("An incremental holds only the changed entry, and its block",
                  inc.length == (40 + 80 + 168 + 2 + 32 + 10), inc.length);

    // A change back stays in the incremental, as long as the previous incremental is given
    let back = Base.make_summary_incremental(full, inc, summary_blocks(block_data, entries_data), 1200, NOW);
    results.check("A record that changes back stays in the incremental",
                  (back != null) && (Base.decode_summary(full, back).blocks[0].entries[2].purchase_price_lamports
                                     === 0n));
    results.check("A record that changes back is not in an incremental made without the previous one",
                  Base.make_summary_incremental(full, null, summary_blocks(block_data, entries_data), 1200, NOW)
                  === null);

    // A change to a block alone
    let sold = Buffer.from(block_data);
    sold.writeUInt16LE(1, 80);
    let block_inc = Base.make_summary_incremental(full, null, summary_blocks(sold, entries_data), 1300, NOW);
    let block_decoded = Base.decode_summary(full, block_inc);
    results.check("An incremental can hold a changed block without entries",
                  (block_inc.length == (40 + 80)) && (block_decoded.blocks[0].block.veiled_sold_count == 1) &&
                  (block_decoded.blocks[0].entries.length == 3));

    // Errors
    let other_block = summary_blocks(block_data, entries_data);
    other_block[0].block = Object.assign({ }, other_block[0].block, { block_number : 1 });
    results.check_throws("An incremental cannot add a block",
                         () => Base.make_summary_incremental(full, null, other_block, 1400, NOW), "not in the full");
    let other_full = Base.make_summary(summary_blocks(block_data, entries_data), 999, NOW);
    results.check_throws("An incremental is refused with another full summary",
                         () => Base.decode_summary(other_full, inc), "Not an incremental of the full summary");
    results.check_throws("A previous incremental of another full summary is refused",
                         () => Base.make_summary_incremental(other_full, inc, summary_blocks(block_data, entries_data),
                                                             1500, NOW), "not one of the full summary");
    results.check_throws("Bytes that are not a summary are refused", () => Base.decode_summary(random_bytes(100)),
                         "Not a summary");
    results.check_throws("A cut short summary is refused", () => Base.decode_summary(full.subarray(0, 200)),
                         "ends early");

    // Block and Entry made from the summary behave as those made from the accounts
    let account_block = new SDK.Block(null, BLOCK_ADDRESS, block_data);
    let summary_block = new SDK.Block(null, null, decoded.blocks[0].block);
    for (let i = 0; i < 3; i++) {
        let from_account = new SDK.Entry(account_block, ENTRY_ADDRESSES[i], entries_data[i]);
        let from_summary = new SDK.Entry(summary_block, null, decoded.blocks[0].entries[i]);
        for (let offset of [ -2 * 86400, 0, 2 * 86400, 10 * 86400 ]) {
            let clock = { unix_timestamp : NOW + offset };
            results.check("An Entry " + i + " made from the summary has the same state and price " + offset +
                          " seconds from now",
                          (from_summary.get_entry_state(clock) == from_account.get_entry_state(clock)) &&
                          (from_summary.get_price(clock) === from_account.get_price(clock)));
        }
    }

    // Entry.update with a summary's fields
    let entry = new SDK.Entry(summary_block, null, decoded.blocks[0].entries[2]);
    results.check("Entry.update with the same summary fields is no change",
                  entry.update(decoded.blocks[0].entries[2]) === false);
    results.check("Entry.update with changed summary fields is a change, and takes them",
                  (entry.update(inc_decoded.blocks[0].entries[2]) === true) &&
                  (entry.purchase_price_lamports === 900000000n));
}


// A Cluster fed from outside -----------------------------------------------------------------------------------------

async function test_cluster()
{
    let calls = [ ];
    let callbacks = { on_new_entry : (e) => calls.push("new " + e.entry_index),
                      on_entry_changed : (e) => calls.push("changed " + e.entry_index) };
    let take_calls = async () => {
        await delay(10);
        let taken = calls.sort().join(",");
        calls = [ ];
        return taken;
    };

    requests_since();
    let cluster = SDK.Cluster.create(make_mock_rpc_connections(SDK, mock.rpc), null, null, callbacks, null,
                                     { update_loops : false });
    try {
        await delay(50);
        results.check("A Cluster without update loops makes no requests of its own", requests_since() == 0);

        let given = [ 2, 0 ].map((i) => ({ address : ENTRY_ADDRESSES[i], data : entries_data[i] }));
        let block = cluster.apply_block(BLOCK_ADDRESS, block_data, given);
        results.check("apply_block makes the Block", (block != null) && (block.total_entry_count == 3) &&
                      (cluster.blocks.get(BLOCK_ADDRESS) == block));
        results.check("apply_block makes the entries given, in the order given",
                      (cluster.entry_count() == 2) && (cluster.entry_at(0).entry_index == 2) &&
                      (cluster.entry_at(1).entry_index == 0) && (cluster.entry_at(0).block == block));
        results.check("apply_block calls on_new_entry for new entries", (await take_calls()) == "new 0,new 2");

        cluster.apply_block(BLOCK_ADDRESS, block_data, [ { address : ENTRY_ADDRESSES[0], data : entries_data[0] } ]);
        results.check("apply_block of the same data calls back nothing", (await take_calls()) == "");

        let changed = Buffer.from(entries_data[0]);
        changed.writeBigUInt64LE(5n, 296);
        cluster.apply_block(BLOCK_ADDRESS, block_data, [ { address : ENTRY_ADDRESSES[0], data : changed } ]);
        results.check("apply_block calls on_entry_changed for a changed entry", (await take_calls()) == "changed 0");

        let sold = Buffer.from(block_data);
        sold.writeUInt16LE(1, 80);
        cluster.apply_block(BLOCK_ADDRESS, sold, [ ]);
        results.check("apply_block of a changed block calls on_entry_changed for each of its entries",
                      (await take_calls()) == "changed 0,changed 2");

        let incomplete = make_block_data(3, 1);
        incomplete.writeUInt32LE(5, 12);
        incomplete.writeUInt16LE(2, 64);
        results.check("apply_block ignores a block that is not complete",
                      cluster.apply_block(Base.get_block_address(1, 5), incomplete, [ ]) === null);

        let vote = random_address();
        cluster.set_validator_names(new Map([ [ vote, { name : "Published Validator", icon_url : null } ] ]));
        requests_since();
        results.check("get_validator_name gives a published name without RPC",
                      ((await cluster.get_validator_name(vote)) == "Published Validator") && (requests_since() == 0));
    }
    finally {
        cluster.shutdown();
    }
}


// CachingRpcConnections ----------------------------------------------------------------------------------------------

async function test_cache()
{
    let rpc_connections = make_mock_rpc_connections(SDK, mock.rpc);
    let cache = SDK.CachingRpcConnections.create(rpc_connections);

    results.check("CachingRpcConnections shows the real connections", cache.array == rpc_connections.array);

    // Reads from RPC give their slot
    requests_since();
    let read = await cache.run((c) => c.get_account(ENTRY_ADDRESSES[0]));
    results.check("get_account gives the slot it was read at", read.slot === BigInt(SLOT));
    let multiple = await cache.run((c) => c.get_multiple_accounts([ ENTRY_ADDRESSES[0], random_address() ]));
    results.check("get_multiple_accounts gives the slot it was read at",
                  (multiple[0].slot === BigInt(SLOT)) && (multiple[1] === null));
    results.check("Accounts that are not held are read from RPC", requests_since() == 2);
    await cache.run((c) => c.get_account(ENTRY_ADDRESSES[0]));
    results.check("An account read from RPC that is not held is not kept", requests_since("getAccountInfo") == 1);

    // Accounts put in
    let published = Buffer.from(entries_data[1]);
    published.writeBigUInt64LE(123n, 208);
    let changed = cache.put_accounts([ { address : ENTRY_ADDRESSES[1], slot : SLOT - 10,
                                         account : { lamports : 8000000, owner : Base.g_self_program_address,
                                                     executable : false, data : published } } ]);
    results.check("put_accounts says which accounts changed", to_json(changed) == to_json([ ENTRY_ADDRESSES[1] ]));
    let held = await cache.run((c) => c.get_account(ENTRY_ADDRESSES[1]));
    results.check("A held account is answered without RPC",
                  (requests_since() == 0) && (Base.decode_entry(held.data).purchase_price_lamports === 123n) &&
                  (held.slot === BigInt(SLOT - 10)) && (held.lamports === 8000000n));
    let slice = await cache.run((c) => c.get_account(ENTRY_ADDRESSES[1], { offset : 208, length : 8 }));
    results.check("A data slice of a held account is answered without RPC",
                  (requests_since() == 0) && (slice.data.length == 8) && (Buffer.from(slice.data)
                                                                          .readBigUInt64LE(0) === 123n));
    held.data[208] = 99;
    results.check("What the cache answers is a copy",
                  Base.decode_entry(cache.get_held_account(ENTRY_ADDRESSES[1]).data).purchase_price_lamports === 123n);

    let older = Buffer.from(published);
    older.writeBigUInt64LE(5n, 208);
    results.check("An older record does not replace a newer one",
                  (cache.put_accounts([ { address : ENTRY_ADDRESSES[1], slot : SLOT - 20,
                                          account : { lamports : 1, owner : Base.g_self_program_address,
                                                      executable : false, data : older } } ]).length == 0) &&
                  (cache.get_held_account(ENTRY_ADDRESSES[1]).lamports === 8000000n));

    let both = await cache.run((c) => c.get_multiple_accounts([ ENTRY_ADDRESSES[1], ENTRY_ADDRESSES[2] ]));
    let request = mock.requests[mock.requests.length - 1];
    results.check("get_multiple_accounts reads only the accounts not held, in one call",
                  (requests_since("getMultipleAccounts") == 1) && (request.params[0].length == 1) &&
                  (request.params[0][0] == ENTRY_ADDRESSES[2]) && (both[0].slot === BigInt(SLOT - 10)) &&
                  (both[1].slot === BigInt(SLOT)));

    // A fresh read goes to RPC, and its newer copy replaces the held one
    let fresh = await cache.run_fresh((c) => c.get_account(ENTRY_ADDRESSES[1]));
    results.check("run_fresh reads a held account from RPC",
                  (requests_since("getAccountInfo") == 1) && (fresh.slot === BigInt(SLOT)));
    results.check("A newer read from RPC replaces the held account",
                  (cache.get_held_account(ENTRY_ADDRESSES[1]).slot === BigInt(SLOT)) &&
                  (Base.decode_entry(cache.get_held_account(ENTRY_ADDRESSES[1]).data).purchase_price_lamports
                   === 0n));

    // A removed record forgets the account
    cache.put_accounts([ { address : ENTRY_ADDRESSES[1], slot : SLOT + 5, account : null } ]);
    await cache.run((c) => c.get_account(ENTRY_ADDRESSES[1]));
    results.check("A removed record makes the cache forget the account",
                  (cache.get_held_account(ENTRY_ADDRESSES[1]) == null) && (requests_since("getAccountInfo") == 1));

    // Other methods go to the real connection
    await cache.run((c) => c.get_parsed_program_accounts(Base.g_config_program_address, [ ]));
    results.check("Other methods go to RPC", requests_since("getProgramAccounts") == 1);

    // The clock
    let epoch_info = await cache.run((c) => c.get_epoch_info());
    results.check("Without a clock, get_epoch_info goes to RPC",
                  (requests_since("getEpochInfo") == 1) && (epoch_info.absoluteSlot == BigInt(SLOT)));

    let clock = { slot : 5000, unix_timestamp : NOW - 100, epoch : 7, slot_index : 431990, slots_in_epoch : 432000,
                  read_ms : Date.now() - 8000, slot_ms : 400 };
    cache.set_clock(clock, 0);
    epoch_info = await cache.run((c) => c.get_epoch_info());
    let block_time = await cache.run((c) => c.get_block_time(epoch_info.absoluteSlot));
    results.check("get_epoch_info moves the clock forward, without RPC",
                  (requests_since() == 0) && (epoch_info.absoluteSlot >= 5020n) && (epoch_info.absoluteSlot <= 5021n),
                  to_json(epoch_info));
    results.check("get_epoch_info moves into the next epoch",
                  (epoch_info.epoch === 8n) && (epoch_info.slotIndex === (epoch_info.absoluteSlot - 5000n - 10n)) &&
                  (epoch_info.slotsInEpoch === 432000n), to_json(epoch_info));
    results.check("get_block_time of the slot answered gives the clock's time moved forward",
                  (block_time >= BigInt(NOW - 92)) && (block_time <= BigInt(NOW - 91)), String(block_time));
    results.check("get_block_time of the clock's own slot gives its time",
                  (await cache.run((c) => c.get_block_time(5000))) === BigInt(NOW - 100));
    results.check("get_block_time of another slot goes to RPC",
                  ((await cache.run((c) => c.get_block_time(4000))) === BigInt(NOW)) &&
                  (requests_since("getBlockTime") == 1));

    cache.set_clock(clock, 4000);
    epoch_info = await cache.run((c) => c.get_epoch_info());
    results.check("The clock offset moves the clock",
                  (epoch_info.absoluteSlot >= 5030n) && (epoch_info.absoluteSlot <= 5031n), to_json(epoch_info));

    // A Cluster on the cache takes its clock from it
    let cluster = SDK.Cluster.create(cache, null, null, null, null, { update_loops : false });
    try {
        await cluster.update_clock();
        let cluster_clock = cluster.get_clock();
        results.check("A Cluster's clock comes from the cache",
                      (requests_since() == 0) && (cluster_clock.confirmed_epoch == 8) &&
                      (cluster_clock.confirmed_slot >= 5030));
    }
    finally {
        cluster.shutdown();
    }
}


async function main()
{
    test_summary();
    await test_cluster();
    await test_cache();
    results.finish();
}


main().then(() => process.exit(0)).catch((error) => {
    console.log("FAIL: " + results.name + ": " + error.stack);
    process.exit(1);
});
