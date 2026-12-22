// shinobi_immortals.js
//
// The higher level Shinobi Immortals Javascript API: querying the cluster, tracking blocks, entries, and wallets, and
// building, signing, and submitting transactions on behalf of a wallet.  It is built on shinobi_immortals_base.js,
// which holds the program's addresses, account decoders, calculations, and instruction builders.
//
// This file uses @solana/kit to talk to the cluster, and to build, sign, and send transactions.  The instructions of
// shinobi_immortals_base.js are already in @solana/kit's form.
//
// Transactions are signed by @solana/kit signers (see "Signing" in the Wallet class).  create_callback_signer makes a
// signer from a function that obtains a signature in any way at all, such as by showing the transaction to a person
// who signs it with their own tools.  A wallet that has a durable nonce account (see "Durable nonce" in the Wallet
// class) has its transactions made with its nonce, so that they never expire, rather than with a recent blockhash.
//
// Offline signing (see "Offline signing" near the end of this file) is shared by every client that has a person sign
// with their own tools, such as the Discord bot and the web site: the comparison of a regenerated transaction with the
// one that was examined, and the matching of pasted signatures to the transactions of a batch.  Several transactions
// can be signed together, in one round trip, with Wallet.complete_batch (see "Batches" in the Wallet class), and
// Wallet.transaction_status tells whether a transaction that was sent has been processed.
//
// Reads that a transaction depends on, and reads made after one, must be current: with a CachingRpcConnections, they
// are made with run_fresh, never from its cache (see run_fresh below).
//
// Nothing in this file needs Ed25519 support in the Javascript runtime's WebCrypto (crypto.subtle): signatures are
// verified by shinobi_immortals_base.js's own ed25519_verify.  Only @solana/kit's key pair signers (such as those of
// generateKeyPairSigner and createKeyPairSignerFromBytes), for callers that hold a secret key themselves, need it.

import {
    address as to_kit_address,
    appendTransactionMessageInstruction,
    compileTransaction,
    createSolanaRpc,
    getCompiledTransactionMessageDecoder,
    getTransactionDecoder,
    createTransactionMessage,
    getBase64EncodedWireTransaction,
    getBase64Encoder,
    isSolanaError,
    isTransactionModifyingSigner,
    isTransactionPartialSigner,
    pipe,
    setTransactionMessageFeePayerSigner,
    setTransactionMessageLifetimeUsingBlockhash,
    setTransactionMessageLifetimeUsingDurableNonce,
    signTransactionMessageWithSigners,
    SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE
} from "@solana/kit";

// Names from shinobi_immortals_base.js that are used in this file
import {
    base58_decode,
    g_system_program_address,
    g_config_program_address,
    g_validator_info_address,
    g_program_authority_address,
    g_program_state_address,
    g_shinobi_systems_vote_address,
    g_ki_mint_address,
    g_bid_marker_mint_address,
    g_self_program_address,
    g_spl_token_program_address,
    g_stake_program_address,
    WithdrawExcessAccountType,
    get_metaplex_metadata_address,
    get_block_address,
    get_entry_mint_address,
    get_entry_address,
    get_bid_address,
    decode_program_state,
    decode_authority,
    decode_block,
    decode_entry,
    compute_ki_harvest_retention,
    compute_retained_ki_harvest,
    compute_effective_stake_earnings,
    compute_price,
    compute_minimum_bid,
    excess_of,
    buffer_le_u32,
    buffer_le_u64,
    buffer_address,
    buffer_string,
    address_to_bytes,
    ed25519_verify,
    make_bid_instruction,
    make_buy_instruction,
    make_claim_losing_instruction,
    make_delegate_instruction,
    make_release_instruction,
    make_harvest_instruction,
    make_level_up_instruction,
    make_measure_reward_rate_instruction,
    make_refund_instruction,
    make_settle_winning_bid_instruction,
    make_bind_instruction,
    make_thaw_instruction,
    make_update_epochs_bound_instruction,
    make_withdraw_excess_instruction,
    NONCE_ACCOUNT_SEED,
    NONCE_ACCOUNT_SIZE,
    MAX_NONCE_ACCOUNTS,
    get_nonce_account_seed,
    base58_encode,
    NONCE_VERSION_CURRENT,
    get_nonce_account_address,
    decode_nonce_account,
    make_transfer_instruction,
    make_compute_budget_instructions,
    make_create_account_with_seed_instruction,
    make_allocate_with_seed_instruction,
    make_initialize_nonce_account_instruction,
    make_withdraw_nonce_account_instruction,
    STAKE_ACCOUNT_SIZE,
    compute_bind_stake_shortfall,
    get_stake_account_address,
    make_create_stake_account_instructions
} from "./shinobi_immortals_base.js";

// The group of "special Immortals": vanity pieces that the admin makes, rather than ones that are made for users, which
// are in the groups after it.  They can be much more powerful than users' Immortals, so games are expected not to allow
// them; otherwise they are like any other, and can earn Ki.
const SPECIAL_GROUP_NUMBER = 0;

const BLOCKS_AT_ONCE = 3;
const ENTRIES_AT_ONCE = 20;

// The most bytes that a transaction may have on the wire (the size of an IPv6 packet's payload, less headers)
const MAX_TRANSACTION_SIZE = 1232;

// How many addresses of stake accounts made from SOL Wallet.get_bind_with_sol_terms reads at once (one
// getMultipleAccounts, whose limit is 100), and how many it reads at most before giving up
const STAKE_ACCOUNTS_AT_ONCE = 100;
const STAKE_ACCOUNTS_SEARCHED = 1000;

// Returns lamports (a BigInt) as a decimal number of SOL, exactly, without trailing zeros (for error messages)
function lamports_to_sol_string(lamports)
{
    let whole = lamports / 1000000000n;
    let fraction = (lamports % 1000000000n).toString().padStart(9, "0").replace(/0+$/, "");
    return whole.toString() + ((fraction.length > 0) ? "." + fraction : "");
}

// The addresses of the nonce accounts that a transaction of this process is using: from when the transaction is built
// with the nonce until it is sent or abandoned.  A nonce value can be used by only one transaction, so while one
// transaction is waiting to be signed with a wallet's nonce, any other transaction of the same wallet is made with a
// recent blockhash instead.  This is shared by every Wallet, because a client may make more than one Wallet for the
// same wallet address (for example, one for each command it is running).
const g_nonce_accounts_in_use = new Set();


// Runs func(rpc_connection) as rpc_connections.run does, but with every read going to RPC: rpc_connections.run_fresh
// where rpc_connections is a CachingRpcConnections (which then also updates the accounts that it holds with what is
// read), and run otherwise, since a plain RpcConnections always reads from RPC.  For reads that a transaction depends
// on, and reads made after a transaction to see what it changed (design: www/design.txt of the clients repository,
// section 14, item 7).
function run_fresh(rpc_connections, func, error_prefix)
{
    if (typeof(rpc_connections.run_fresh) == "function") {
        return rpc_connections.run_fresh(func, error_prefix);
    }
    return rpc_connections.run(func, error_prefix);
}


function delay(delay_ms)
{
    return new Promise((resolve) => setTimeout(resolve, delay_ms));
}


// Returns as a Uint8Array the bytes of account data as the RPC server returns it with base64 encoding: an array of
// the base64 string and the encoding name
function account_data_bytes(data)
{
    return Uint8Array.from(getBase64Encoder().encode(data[0]));
}


// Returns an account that the RPC server returned with base64 encoding, as { lamports : BigInt, data : Uint8Array,
// owner : string, executable : boolean, slot : BigInt }, or null if there was no account.  slot is the slot that the
// RPC server read the account at (its response's context.slot), so that copies of an account read at different times,
// or from different sources (such as CachingRpcConnections' published data), can be told apart: the one with the
// higher slot is newer.
function normalize_account(account, slot)
{
    if (account == null) {
        return null;
    }

    return { lamports : BigInt(account.lamports),
             data : account_data_bytes(account.data),
             owner : account.owner,
             executable : account.executable,
             slot : BigInt(slot) };
}


// Single possibly rate-limited RPC connection, to one RPC server.  If a rate limit is set, it will observe it, and
// throw an error for any request that would exceed the limit.
//
// Its methods return values in plain forms, whatever the RPC server returns: addresses as base58 strings, account
// data as Uint8Arrays, and u64 values (lamports, slots, epochs) as BigInts, except where noted.
class RpcConnection
{
    static create(rpc_endpoint, max_requests, max_data)
    {
        return new RpcConnection(rpc_endpoint, max_requests, max_data);
    }

    constructor(rpc_endpoint, max_requests, max_data)
    {
        this.requests_array = [ ];

        this.data_array = [ ];

        this.data_sum = 0;

        this.rpc_endpoint = rpc_endpoint;

        // The @solana/kit RPC client for the server
        this.rpc = createSolanaRpc(rpc_endpoint);

        this.update(max_requests, max_data);
    }

    update(max_requests, max_data)
    {
        if ((max_requests != null) && ((max_requests.limit == null) || (max_requests.duration == null))) {
            max_requests = null;
        }

        if ((max_data != null) && ((max_data.limit == null) || (max_data.duration == null))) {
            max_data = null;
        }

        this.max_requests = max_requests;

        this.max_data = max_data;
    }

    // Returns the cluster's genesis hash, as a string
    async get_genesis_hash()
    {
        return this.execute(() => this.rpc.getGenesisHash().send(), 1024);
    }

    // Returns the account at address, as normalize_account returns it (with the slot it was read at), or null if
    // there is none.  data_slice, if given, is { offset, length }: only those bytes of the account's data are
    // returned.
    async get_account(address, data_slice)
    {
        let config = { encoding : "base64", commitment : "confirmed" };
        if (data_slice != null) {
            config.dataSlice = data_slice;
        }
        let result = await this.execute(() => this.rpc.getAccountInfo(to_kit_address(address), config).send(), 10 * 1024);
        return normalize_account(result.value, result.context.slot);
    }

    // Returns the accounts at addresses, in the same order, each as get_account returns it (all with the same slot)
    async get_multiple_accounts(addresses)
    {
        let result = await this.execute(() => this.rpc.getMultipleAccounts(addresses.map((a) => to_kit_address(a)),
                                                                           { encoding : "base64",
                                                                             commitment : "confirmed" }).send(),
                                        addresses.length * 10 * 1024);
        return result.value.map((account) => normalize_account(account, result.context.slot));
    }

    // Returns the account at address as the RPC server parses it ("jsonParsed" encoding): { lamports : BigInt, data },
    // where data is the server's parsed form ({ parsed, program, space }) for accounts that it can parse.  Returns
    // null if there is no account.
    async get_parsed_account(address)
    {
        let result = await this.execute(() => this.rpc.getAccountInfo(to_kit_address(address),
                                                                      { encoding : "jsonParsed",
                                                                        commitment : "confirmed" }).send(),
                                        10 * 1024);
        return (result.value == null) ? null : { lamports : BigInt(result.value.lamports), data : result.value.data };
    }

    // Returns { epoch, absoluteSlot, blockHeight, slotIndex, slotsInEpoch }, each a BigInt
    async get_epoch_info()
    {
        return this.execute(() => this.rpc.getEpochInfo({ commitment : "confirmed" }).send(), 1024);
    }

    // Returns the estimated unix timestamp of the slot, as a BigInt, or null if it is not available
    async get_block_time(slot)
    {
        return this.execute(() => this.rpc.getBlockTime(BigInt(slot)).send(), 1024);
    }

    // Returns the current block height, as a BigInt
    async get_block_height()
    {
        return this.execute(() => this.rpc.getBlockHeight({ commitment : "confirmed" }).send(), 1024);
    }

    // Returns the lamports held by the account at address, as a BigInt
    async get_balance(address)
    {
        let result = await this.execute(() => this.rpc.getBalance(to_kit_address(address),
                                                                  { commitment : "confirmed" }).send(),
                                        1024);
        return BigInt(result.value);
    }

    // Returns the token accounts owned by owner_address that belong to the token program at program_address, as
    // [ { address, account } ], where account is as get_parsed_account returns it
    async get_parsed_token_accounts_by_owner(owner_address, program_address)
    {
        let result = await this.execute(() => this.rpc.getTokenAccountsByOwner(
            to_kit_address(owner_address), { programId : to_kit_address(program_address) },
            { encoding : "jsonParsed", commitment : "confirmed" }).send(), 20 * 1024);
        return result.value.map((a) => ({ address : a.pubkey,
                                          account : { lamports : BigInt(a.account.lamports),
                                                      data : a.account.data } }));
    }

    // Returns the accounts of the program at program_address that pass filters (as the RPC server's
    // getProgramAccounts takes them), as [ { address, account } ], where account is as get_parsed_account returns it
    async get_parsed_program_accounts(program_address, filters)
    {
        let result = await this.execute(() => this.rpc.getProgramAccounts(
            to_kit_address(program_address), { encoding : "jsonParsed", commitment : "confirmed", filters : filters })
                                        .send(), 20 * 1024);
        return result.map((a) => ({ address : a.pubkey,
                                    account : { lamports : BigInt(a.account.lamports), data : a.account.data } }));
    }

    // Returns the lamports that an account of data_length bytes must hold to be rent exempt, as a BigInt
    async get_minimum_balance_for_rent_exemption(data_length)
    {
        return this.execute(() => this.rpc.getMinimumBalanceForRentExemption(BigInt(data_length)).send(), 1024);
    }

    // Returns the least stake, in lamports (a BigInt), that the stake program allows a stake account to delegate (beyond
    // its rent exempt minimum, which it keeps back): 1 SOL on mainnet and devnet in December 2026
    async get_stake_minimum_delegation()
    {
        let result = await this.execute(() => this.rpc.getStakeMinimumDelegation({ commitment : "confirmed" }).send(),
                                        1024);
        return BigInt(result.value);
    }

    // Returns { blockhash, lastValidBlockHeight }: a recent blockhash, and the last block height (a BigInt) at which
    // a transaction using it can be processed, as @solana/kit's setTransactionMessageLifetimeUsingBlockhash takes them
    async get_latest_blockhash()
    {
        let result = await this.execute(() => this.rpc.getLatestBlockhash({ commitment : "confirmed" }).send(), 1024);
        return result.value;
    }

    // Returns the statuses of the transactions with the given signatures (base58 strings), in the same order: each
    // null if the cluster does not know of it (it has not been processed, or not yet), or
    //   { slot : BigInt, the slot in which it was processed,
    //     err : null if it succeeded, or the cluster's description of why it failed (an object, such as
    //           { InstructionError : [ 0, { Custom : 1 } ] }), in which case its fee was still charged,
    //     confirmation_status : "processed", "confirmed" or "finalized" }
    // The cluster's whole history is searched, not only its recent status cache.
    async get_signature_statuses(signatures)
    {
        let result = await this.execute(() => this.rpc.getSignatureStatuses(signatures,
                                                                            { searchTransactionHistory : true })
                                        .send(), 1024 * signatures.length);
        return result.value.map((status) => (status == null) ? null :
                                { slot : BigInt(status.slot), err : status.err ?? null,
                                  confirmation_status : status.confirmationStatus ?? null });
    }

    // Sends the base64 encoded wire transaction to the cluster, returning its signature as a base58 string
    async send_transaction(wire_transaction_base64)
    {
        return this.execute(() => this.rpc.sendTransaction(wire_transaction_base64,
                                                           { encoding : "base64",
                                                             preflightCommitment : "confirmed" }).send(),
                            5 * 1024);
    }

    // Sends a transaction again, skipping the server's simulation (see Wallet.resend)
    async resend_transaction(wire_transaction_base64)
    {
        return this.execute(() => this.rpc.sendTransaction(wire_transaction_base64,
                                                           { encoding : "base64", skipPreflight : true }).send(),
                            5 * 1024);
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Private implementation details follows -------------------------------------------------------------------------
    // ----------------------------------------------------------------------------------------------------------------

    async execute(f, data_size)
    {
        // Remove already expired request timeouts
        let now = Date.now();
        while (this.requests_array.length > 0) {
            let entry = this.requests_array[0];
            if (entry.until > now) {
                break;
            }
            this.requests_array.shift();
        }

        // Remove already expired data timeouts
        while (this.data_array.length > 0) {
            let entry = this.data_array[0];
            if (entry.until > now) {
                break;
            }
            this.data_sum -= entry.data_size;
            this.data_array.shift();
        }

        // If there is a limit on the maximum number of requests, make sure that limit is not exceeded
        if ((this.max_requests != null) && (this.requests_array.length >= this.max_requests.limit)) {
            throw new Error(this.rpc_endpoint + ": Too many outstanding requests");
        }

        // If there is a limit on the maximum amount of data, make sure that limit is not exceeded
        if ((this.max_data != null) && ((this.data_sum + data_size) > this.max_data.limit)) {
            throw new Error(this.rpc_endpoint + ": Too much request data");
        }

        // Add timeouts for some huge number we call "long enough" -- 10 years
        let future = now + (10 * 365 * 24 * 60 * 60 * 1000);
        let request_until = { until : future };
        let data_until = { until : future, data_size : data_size };

        // Since these are the most recent they definitely go at the end
        this.requests_array.push(request_until);
        this.data_array.push(data_until);
        this.data_sum += data_size;

        try {
            return await(f());
        }
        finally {
            now = Date.now();
            this.finish_request_until(now, request_until);
            this.finish_data_until(now, data_until);
        }
    }

    finish_request_until(now, until)
    {
        // Remove until
        this.requests_array.splice(this.requests_array.indexOf(until), 1);

        // If there is no limit, then there is nothing else to do
        if (this.max_requests == null) {
            return;
        }

        // Add in sorted order a new timeout that is +duration away
        until = { until : now + this.max_requests.duration };

        for (let i = 0; i < this.requests_array.length; i++) {
            if (this.requests_array[i].until > until.until) {
                this.requests_array.splice(i, 0, until);
                return;
            }
        }

        this.requests_array.push(until);
    }

    finish_data_until(now, until)
    {
        // Remove until
        this.data_array.splice(this.data_array.indexOf(until), 1);

        // If there is no limit, then there is nothing else to do, except remove the data_size since it
        // wasn't used
        if (this.max_data == null) {
            this.data_sum -= until.data_size;
            return;
        }

        // Add in sorted order a new timeout that is +duration away
        until = { until : now + this.max_data.duration, data_size : until.data_size };

        for (let i = 0; i < this.data_array.length; i++) {
            if (this.data_array[i].until > until.until) {
                this.data_array.splice(i, 0, until);
                return;
            }
        }

        this.data_array.push(until);
    }
}


// RpcConnections holds a set of endpoints connecting to a single cluster.  It provides functions for executing
// functions against a cluster in a round-robin fashion; and running a function repeatedly on the cluster, until
// stopped.  It also supports rate limits on requests so as not to exceed limits imposed by the RPC server.
class RpcConnections
{
    static create()
    {
        return new RpcConnections();
    }

    // Do not use until the successful completion of the first update() call.
    constructor()
    {
        // Map from rpc_endpoint to { rpc_connection, queued_requests }
        this.map = new Map();

        // List of rpc_connections (not set here since initialized in update)
        // this.array = [ ];

        // Next rpc_connection to use (not set here since initialized in update)
        // this.index = 0;
    }

    // new_rpcpoint_descriptors is either a single string, a single object, or an array of strings and objects.
    // The strings are endpoint URLs with no query limits.  The objects are of this form:
    // {
    //    rpc_endpoint : String,
    //    max_requests : { limit : int, duration (milliseconds) : int },
    //    max_data : { limit : int, duration (bytes) : int },
    // }
    // If max_requests is non-null, it places a maximum of limit requests per duration milliseconds.
    // If max_data is non-null, it places a maximum of limit bytes per duration milliseconds.
    // If rpc_endpoint_descriptors is null, a default is used.  Throws an error if any one of rpc_endpoint_descriptors
    // is not for the same cluster as this RpcConnections instance.
    async update(rpc_endpoint_descriptors)
    {
        // If new_rpc_endpoints is null, then use default set of rpc endpoints
        if (rpc_endpoint_descriptors == null) {
            rpc_endpoint_descriptors =
                [
                    {
                        rpc_endpoint : "https://api.mainnet-beta.solana.com",
                        max_requests : { limit : 40, duration : 10 * 1000 },
                        max_data : { limit : 100 * 1000 * 1000, duration : 30 * 1000 }
                    }
                ];
        }
        else if (!Array.isArray(rpc_endpoint_descriptors)) {
            rpc_endpoint_descriptors = [ rpc_endpoint_descriptors ];
        }

        // Create a new map and array from new_rpc_endpoints (re-using existing RPC connections)
        let new_map = new Map();
        let new_array = [ ];

        for (let descriptor of rpc_endpoint_descriptors) {
            if (typeof(descriptor) == "string") {
                // Not an object, must be a string, so make it into an object
                descriptor = {
                    rpc_endpoint : descriptor,
                    max_requests : null,
                    max_data : null
                };
            }

            let rpc_connection = this.map.get(descriptor.rpc_endpoint);

            if (rpc_connection == null) {
                rpc_connection = new RpcConnection(descriptor.rpc_endpoint,
                                                   descriptor.max_requests,
                                                   descriptor.max_data);

                // Check to make sure that the genesis hash is consistent
                let genesis_hash = await rpc_connection.get_genesis_hash();

                if (this.genesis_hash == null) {
                    this.genesis_hash = genesis_hash;
                }
                else if (genesis_hash != this.genesis_hash) {
                    throw new Error("invalid rpc_endpoint");
                }
            }
            else if ((descriptor.max_requests != null) &&
                     (descriptor.max_data != null)) {
                rpc_connection.update(descriptor.max_requests, descriptor.max_data);
            }

            new_array.push(rpc_connection);

            new_map.set(descriptor.rpc_endpoint, rpc_connection);
        }

        this.map = new_map;

        this.array = new_array;

        this.index = 0;
    }

    // Runs the async function, passing it an rpc_connection to use, and returning the result.  If the function throws
    // an error, retries it after 2 seconds, for up to 5 retries.  If the RpcConnections is shut down, throws an
    // error.  If the request cannot be run because the connection is overloaded, throws an error.
    async run(func, error_prefix)
    {
        let rpc_connection = this.get();

        let retry_count = 0;

        while (true) {
            try {
                return await func(this.get());
            }
            catch (error) {
                if (this.is_shutdown) {
                    throw new Error("shutdown");
                }

                if (++retry_count == 11) {
                    throw error;
                }

                await delay(1 * 1000);
            }
        }
    }

    // Runs the async function, passing it an rpc_connection to use, and returning the result.  If the function throws
    // an error or is shut down, throws an error.
    async run_once(func, error_prefix)
    {
        return func(this.get());
    }

    // Runs an async function at fixed intervals until the RpcConnections is shutdown.
    // - When the function throws an error, re-runs it after 1 second
    // - When the function completes successfully, re-runs it after 1 minute
    async loop(func, interval_milliseconds)
    {
        while (true) {
            // Exit the loop when the RpcConnections is shut down
            if (this.is_shutdown) {
                return;
            }

            try {
                await func();

                // On success, re-run the loop after [interval_milliseconds]
                await delay(interval_milliseconds);
            }
            catch (error) {
                // On error, re-run the loop after 1 second
                console.log("Loop error: " + error);

                await delay(1 * 1000);
            }
        }
    }

    // Shuts down the RpcConnections
    shutdown()
    {
        this.is_shutdown = true;
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Private implementation details follows -------------------------------------------------------------------------
    // ----------------------------------------------------------------------------------------------------------------

    get()
    {
        if (this.is_shutdown) {
            throw new Error("shutdown");
        }

        this.index = (this.index + 1) % this.array.length;

        return this.array[this.index];
    }
}


// CachingRpcConnections is an RpcConnections that answers reads of accounts, and the clock, from data put into it
// (such as the Shinobi Immortals web sites' published data), and everything else from RPC.  It wraps a real
// RpcConnections, and has the methods and properties of RpcConnections that the SDK uses (run, run_once, loop,
// shutdown, update, array, genesis_hash), so that it can be given to Cluster.create in its place: every read that the
// SDK makes then goes through it, and only it decides whether the answer comes from its data or from RPC.
//
// What it answers itself, in run and run_once (see CachedRpcConnection):
//   - get_account (with or without a data slice) and get_multiple_accounts, for accounts it holds.  Every account it
//     holds has the slot it was read at, and newer data wins: a record put into it replaces what it holds only if its
//     slot is higher, and so does an account that it reads from RPC.  It holds only accounts put into it (by
//     put_accounts): an account that it reads from RPC and does not hold is not kept, since nothing would keep it up
//     to date.  get_multiple_accounts answers those it holds, and reads the rest from RPC in one call.
//   - get_epoch_info and get_block_time, from the clock given to set_clock, moved forward by the time since it was
//     read (see set_clock).
// Everything else goes to a real connection: searches (getProgramAccounts, getTokenAccountsByOwner), parsed reads,
// balances, blockhashes, sending transactions, and reads of accounts it does not hold.
//
// run_fresh(func) is like run, but every read goes to RPC; what it reads of the accounts it holds still updates them.
// It is for reads that must be current, such as what a transaction depends on.
class CachingRpcConnections
{
    static create(rpc_connections)
    {
        return new CachingRpcConnections(rpc_connections);
    }

    // rpc_connections is the real RpcConnections, which must have been updated (RpcConnections.update) already
    constructor(rpc_connections)
    {
        this.rpc_connections = rpc_connections;

        // The accounts held, by address: { lamports : BigInt, data : Uint8Array, owner : string,
        // executable : boolean, slot : BigInt }
        this.accounts = new Map();

        // The clock given to set_clock, and the offset from this machine's clock to its source's, in milliseconds
        this.clock = null;
        this.clock_offset_ms = 0;

        // The slot that get_epoch_info last answered, and its time: { slot : BigInt, unix_timestamp : BigInt }, so that
        // get_block_time of that slot (which is what callers ask next) gives the time that goes with it
        this.last_answered = null;
    }

    // The real connections, for the code that looks at them (Cluster.create does)
    get array()
    {
        return this.rpc_connections.array;
    }

    get genesis_hash()
    {
        return this.rpc_connections.genesis_hash;
    }

    get is_shutdown()
    {
        return this.rpc_connections.is_shutdown;
    }

    async update(rpc_endpoint_descriptors)
    {
        return this.rpc_connections.update(rpc_endpoint_descriptors);
    }

    // As RpcConnections.run, with func given a connection that answers from the cache where it can
    async run(func, error_prefix)
    {
        return this.rpc_connections.run((c) => func(this.wrap(c, false)), error_prefix);
    }

    // As RpcConnections.run_once, with func given a connection that answers from the cache where it can
    async run_once(func, error_prefix)
    {
        return this.rpc_connections.run_once((c) => func(this.wrap(c, false)), error_prefix);
    }

    // As RpcConnections.run, with func given a connection that reads everything from RPC (updating the accounts held)
    async run_fresh(func, error_prefix)
    {
        return this.rpc_connections.run((c) => func(this.wrap(c, true)), error_prefix);
    }

    loop(func, interval_milliseconds)
    {
        return this.rpc_connections.loop(func, interval_milliseconds);
    }

    shutdown()
    {
        this.rpc_connections.shutdown();
    }

    // Puts accounts into the cache.  records is an array of { address, slot, account }: address a base58 string, slot
    // (a Number or BigInt) the slot the account was read at, and account { lamports, data, owner, executable }
    // (lamports a Number or BigInt, data a Uint8Array, owner a base58 string), or null for a removed record (the
    // account is no longer in the published data), which makes the cache forget the account.  An account replaces
    // the one held only if its slot is higher.  Returns the addresses whose accounts changed.
    put_accounts(records)
    {
        let changed = [ ];
        for (let record of records) {
            if (record.account == null) {
                if (this.accounts.delete(record.address)) {
                    changed.push(record.address);
                }
                continue;
            }
            let account = { lamports : BigInt(record.account.lamports),
                            data : record.account.data,
                            owner : record.account.owner,
                            executable : !!record.account.executable,
                            slot : BigInt(record.slot) };
            if (this.keep(record.address, account, true)) {
                changed.push(record.address);
            }
        }
        return changed;
    }

    // Makes the cache forget the accounts at addresses, so that reads of them go to RPC
    remove_accounts(addresses)
    {
        for (let address of addresses) {
            this.accounts.delete(address);
        }
    }

    // Returns the account held at address, as get_account would return it, or null if none is held
    get_held_account(address)
    {
        let account = this.accounts.get(address);
        return (account == null) ? null : copy_account(account);
    }

    // Gives the cache the clock that it answers get_epoch_info and get_block_time with, until set_clock is called
    // again: clock is { slot, unix_timestamp, epoch, slot_index, slots_in_epoch, read_ms, slot_ms } (Numbers), as the
    // published manifest's clock is: read_ms is when it was read, by its source's clock, and slot_ms the length of a
    // slot.  offset_ms is what to add to this machine's Date.now() to get its source's time (for example the Date
    // header of the response that the clock came in, less the time the response arrived), so that a wrong clock here
    // does not move the cluster's clock; 0 if not known.  null for clock goes back to reading the clock from RPC.
    set_clock(clock, offset_ms)
    {
        this.clock = clock;
        this.clock_offset_ms = offset_ms ?? 0;
        this.last_answered = null;
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Private implementation details follows -------------------------------------------------------------------------
    // ----------------------------------------------------------------------------------------------------------------

    wrap(rpc_connection, fresh)
    {
        let cached = new CachedRpcConnection(this, rpc_connection, fresh);
        // Every method that CachedRpcConnection does not have is the real connection's
        return new Proxy(cached, {
            get(target, property)
            {
                if (property in target) {
                    return target[property];
                }
                let value = rpc_connection[property];
                return (typeof(value) == "function") ? value.bind(rpc_connection) : value;
            }
        });
    }

    // Holds account (with its slot) at address if its slot is higher than that of the one held.  If always is false,
    // only an address already held is updated: accounts read from RPC are not kept unless they are of the data put in.
    // Returns whether it was kept.
    keep(address, account, always)
    {
        let held = this.accounts.get(address);
        if ((held == null) ? !always : (account.slot <= held.slot)) {
            return false;
        }
        this.accounts.set(address, account);
        return true;
    }

    // The clock moved forward to now: { epoch, absoluteSlot, slotIndex, slotsInEpoch, unix_timestamp }, BigInts
    current_clock()
    {
        let clock = this.clock;
        let elapsed_ms = Math.max(0, (Date.now() + this.clock_offset_ms) - clock.read_ms);
        let slots = Math.floor(elapsed_ms / clock.slot_ms);
        let slot_index = clock.slot_index + slots;
        let epoch = clock.epoch;
        while (slot_index >= clock.slots_in_epoch) {
            slot_index -= clock.slots_in_epoch;
            epoch += 1;
        }
        return { epoch : BigInt(epoch),
                 absoluteSlot : BigInt(clock.slot + slots),
                 slotIndex : BigInt(slot_index),
                 slotsInEpoch : BigInt(clock.slots_in_epoch),
                 unix_timestamp : BigInt(clock.unix_timestamp + Math.floor(elapsed_ms / 1000)) };
    }
}


// Returns a copy of an account held by CachingRpcConnections, with only the bytes of data_slice ({ offset, length }) if
// it is given, as RpcConnection.get_account would
function copy_account(account, data_slice)
{
    // Uint8Array's slice copies; Node's Buffer (which the data may be) has a slice that does not, so it is not used
    let data = (data_slice == null) ? Uint8Array.prototype.slice.call(account.data) :
        Uint8Array.prototype.slice.call(account.data, data_slice.offset, data_slice.offset + data_slice.length);
    return { lamports : account.lamports, data : data, owner : account.owner, executable : account.executable,
             slot : account.slot };
}


// The connection that CachingRpcConnections gives to the functions that it runs: the reads it answers from the cache
// are here, and every other method is the real connection's (see CachingRpcConnections.wrap)
class CachedRpcConnection
{
    constructor(cache, rpc_connection, fresh)
    {
        this.cache = cache;
        this.rpc_connection = rpc_connection;
        this.fresh = fresh;
    }

    async get_account(address, data_slice)
    {
        if (!this.fresh) {
            let held = this.cache.accounts.get(address);
            if (held != null) {
                return copy_account(held, data_slice);
            }
        }
        let account = await this.rpc_connection.get_account(address, data_slice);
        // Only a whole account can be kept
        if ((account != null) && (data_slice == null)) {
            this.cache.keep(address, account, false);
        }
        return account;
    }

    async get_multiple_accounts(addresses)
    {
        let results = new Array(addresses.length).fill(null);
        let missing = [ ];
        for (let i = 0; i < addresses.length; i++) {
            let held = this.fresh ? null : this.cache.accounts.get(addresses[i]);
            if (held != null) {
                results[i] = copy_account(held);
            }
            else {
                missing.push(i);
            }
        }
        if (missing.length > 0) {
            let read = await this.rpc_connection.get_multiple_accounts(missing.map((i) => addresses[i]));
            for (let j = 0; j < missing.length; j++) {
                results[missing[j]] = read[j];
                if (read[j] != null) {
                    this.cache.keep(addresses[missing[j]], read[j], false);
                }
            }
        }
        return results;
    }

    async get_epoch_info()
    {
        if (this.fresh || (this.cache.clock == null)) {
            return this.rpc_connection.get_epoch_info();
        }
        let clock = this.cache.current_clock();
        this.cache.last_answered = { slot : clock.absoluteSlot, unix_timestamp : clock.unix_timestamp };
        return { epoch : clock.epoch, absoluteSlot : clock.absoluteSlot, slotIndex : clock.slotIndex,
                 slotsInEpoch : clock.slotsInEpoch };
    }

    async get_block_time(slot)
    {
        let clock = this.cache.clock;
        if (!this.fresh && (clock != null)) {
            slot = BigInt(slot);
            let last = this.cache.last_answered;
            if ((last != null) && (last.slot == slot)) {
                return last.unix_timestamp;
            }
            if (slot == BigInt(clock.slot)) {
                return BigInt(clock.unix_timestamp);
            }
        }
        return this.rpc_connection.get_block_time(slot);
    }
}


class Cluster
{
    // If default_slot_duration_seconds is null, a default is used.  If slots_per_epoch is null, a default is used.
    //
    // shinobi_systems_vote_address is the vote account that the cluster's deployment of the program was built with as
    // Shinobi Systems.  If it is null or not given, it is the real one, which is right for mainnet only: on every other
    // cluster some other validator's vote account stands in for it, and must be given here, or else binding (and
    // everything else that needs the vote account) fails, and bound entries seem to earn no Ki.
    //
    // options, if given, is an object of:
    //   update_loops : false to not run the Cluster's own update loops: the clock every 5 seconds (update_clock) and
    //                  every block and entry every 60 seconds (update_blocks).  The Cluster is then fed from outside:
    //                  with blocks and entries by apply_block, and with the clock by calling update_clock whenever the
    //                  clock source changes (as a page that reads published data does when a new manifest arrives,
    //                  through CachingRpcConnections).  Default true.
    static create(rpc_connections, default_slot_duration_seconds, slots_per_epoch, callbacks,
                  shinobi_systems_vote_address, options)
    {
        return new Cluster(rpc_connections, default_slot_duration_seconds, slots_per_epoch, callbacks,
                           shinobi_systems_vote_address, options);
    }

    constructor(rpc_connections, default_slot_duration_seconds, slots_per_epoch, callbacks,
                shinobi_systems_vote_address, options)
    {
        this.rpc_connections = rpc_connections;

        this.shinobi_systems_vote_address = shinobi_systems_vote_address ?? g_shinobi_systems_vote_address;

        if (default_slot_duration_seconds == null) {
            if ((rpc_connections.array.length == 1) &&
                (rpc_connections.array[0].rpc_endpoint == "http://localhost:8899")) {
                default_slot_duration_seconds = 0.1;
            }
            else {
                default_slot_duration_seconds = 0.23;
            }
        }

        if (slots_per_epoch == null) {
            if ((rpc_connections.array.length == 1) &&
                (rpc_connections.array[0].rpc_endpoint == "http://localhost:8899")) {
                slots_per_epoch = 2000;
            }
            else {
                slots_per_epoch = 432000;
            }
        }

        this.default_slot_duration_seconds = default_slot_duration_seconds;

        this.slots_per_epoch = slots_per_epoch;

        this.callbacks = callbacks;

        // Map from block address to block
        this.blocks = new Map();

        // Map from entry address to entry
        this.entries = new Map();

        // In-order array of entry addresses
        this.entry_addresses = [ ];

        // Each query for an entry increments an index.  This allows background queries for entries to ignore their
        // results if a refresh occurred since the background query started.
        this.entry_query_index = new Map();

        // Keep track of validator names: { name, timeout }
        this.validator_names = new Map();

        // Validator names given by set_validator_names, by vote account: { name, ... }
        this.published_validator_names = new Map();

        if ((options == null) || (options.update_loops !== false)) {
            // Loop a clock update on the rpc_connections every 5 seconds
            this.rpc_connections.loop(() => { return this.update_clock(); }, 5 * 1000);

            // Loop an update of all entries on the rpc_connections every 60 seconds
            this.rpc_connections.loop(() => { return this.update_blocks(0, 0); }, 60 * 1000);
        }
    }

    /**
     * Shuts down a cluster
     **/
    shutdown()
    {
        this.is_shutdown = true;

        this.rpc_connections.shutdown();
    }

    /**
     * Gets the cluster default slot_duration_seconds
     **/
    get_default_slot_duration_seconds()
    {
        return this.default_slot_duration_seconds;
    }

    /**
     * Returns { confirmed_epoch, confirmed_slot, confirmed_unix_timestamp, confirmed_epoch_pct_complete,
     *           slot, unix_timestamp, epoch_pct_complete }
     *
     * or null if there is no available clock yet
     *
     * If slot_duration_seconds is provided it is used, otherwise the value provided to the constructor is
     * used.
     *
     * confirmed_epoch is the epoch at the most recently confirmed slot known to the client.
     * confirmed_slot is the most recently confirmed slot known to the client.
     * confirmed_unix_timestamp is the cluster timestamp of the most recently confirmed slot known to the client.
     * epoch_epoch_pct_complete is a floating point number from 0 to 1.
     * slot is an estimation of the current confirmed slot.
     * unix_timestamp is an estimation of the cluster timestamp of slot.
     * epoch_pct_complete is a floating point number from 0 to 1.
     *
     * slot and unix_timestamp MAY GO BACKWARDS in between subsequent calls, beware!
     **/
    get_clock(slot_duration_seconds)
    {
        if (this.confirmed_query_time == null) {
            return null;
        }

        if (slot_duration_seconds == null) {
            slot_duration_seconds = this.default_slot_duration_seconds;
        }

        let now = Date.now();

        let slots_elapsed = ((now - this.confirmed_query_time) / (slot_duration_seconds * 1000)) | 0;

        let slot = this.confirmed_slot + slots_elapsed;

        return {
            confirmed_epoch : this.confirmed_epoch,
            confirmed_slot : this.confirmed_slot,
            confirmed_unix_timestamp : this.confirmed_unix_timestamp,
            confirmed_epoch_pct_complete : (this.confirmed_slot % this.slots_per_epoch) / this.slots_per_epoch,
            slot : slot,
            unix_timestamp : this.confirmed_unix_timestamp + (((now - this.confirmed_query_time) / 1000) | 0),
            epoch_pct_complete : (slot % this.slots_per_epoch) / this.slots_per_epoch
        };
    }

    // Get the entry count
    entry_count()
    {
        return this.entry_addresses.length;
    }

    get_entry(entry_address)
    {
        return this.entries.get(entry_address);
    }

    // Get the entry at a given index
    entry_at(index)
    {
        return this.get_entry(this.entry_addresses[index]);
    }

    // Return an iterator over all entries
    entry_iter()
    {
        let index = 0;
        let stop = this.entry_count();

        return {
            value : () =>
            {
                return this.entry_at(index++);
            },

            done : () =>
            {
                return index == stop;
            }
        };
    }

    /**
     * Gets the Shinobi Systems vote account for this cluster.
     **/
    async get_shinobi_systems_vote_account()
    {
        return this.shinobi_systems_vote_address;
    }

    // Returns the stake details of a stake account.  If account is null, the stake account is looked up; else
    // the account is the parsed RPC response for the stake account and is used.
    async get_stake_account(stake_account_address, account)
    {
        if (account == null) {
            account = await this.rpc_connections.run((rpc_connection) => {
                return rpc_connection.get_parsed_account(stake_account_address);
            });
        }

        if (account == null) {
            return null;
        }

        let stake = { address : stake_account_address };

        if ((account.data.parsed.info.stake == null) ||
            (account.data.parsed.info.stake.delegation == null)) {
            stake.lamports = account.lamports;
        }
        else {
            let delegation = account.data.parsed.info.stake.delegation;
            stake.delegation = { lamports : BigInt(delegation.stake), vote_account : delegation.voter };

            // If the name of the stake account hasn't been fetched in 1 hour, fetch it now
            let validator_name = await this.get_validator_name(delegation.voter);

            if (validator_name != null) {
                stake.delegation.validator_name = validator_name;
            }
        }

        return stake;
    }

    /**
     * Fetches the program's authority account, which is where the purchase prices of veiled entries are held in escrow
     * until their entries are unveiled or refunded.  Returns null if the account does not exist or is not valid;
     * otherwise returns:
     *
     * {
     *     address : string address of the authority account,
     *     lamports : BigInt, everything that the account holds,
     *     rent_exempt_minimum_lamports : BigInt, the rent exempt minimum of the account,
     *     veiled_escrow_lamports : BigInt, the total purchase price of all veiled entries that have been bought and not
     *         yet unveiled or refunded,
     *     excess_lamports : BigInt, what the account holds beyond its rent exempt minimum and the escrow; this is
     *         what the admin could withdraw with Wallet.withdraw_excess()
     * }
     **/
    async get_authority()
    {
        let account = await this.rpc_connections.run((rpc_connection) => {
            return rpc_connection.get_account(g_program_authority_address);
        }, "get authority");

        let decoded = (account == null) ? null : decode_authority(account.data);

        if (decoded == null) {
            return null;
        }

        let rent_exempt_minimum_lamports = await this.get_rent_exempt_minimum(account.data.length);

        let authority = { address : g_program_authority_address,
                          lamports : account.lamports,
                          rent_exempt_minimum_lamports : rent_exempt_minimum_lamports,
                          veiled_escrow_lamports : decoded.veiled_escrow_lamports };

        // The account is required to hold its rent exempt minimum plus the escrow; anything beyond that is excess
        authority.excess_lamports = excess_of(authority.lamports,
                                              rent_exempt_minimum_lamports + authority.veiled_escrow_lamports);

        return authority;
    }

    // Returns as a BigInt the rent exempt minimum, in lamports, of an account with data_length bytes of data
    async get_rent_exempt_minimum(data_length)
    {
        return this.rpc_connections.run((rpc_connection) => {
            return rpc_connection.get_minimum_balance_for_rent_exemption(data_length);
        }, "get rent exempt minimum");
    }

    // Makes or updates a block, and some or all of its entries, from their account data, as the update loops do from
    // what they read: for a Cluster fed from outside (see the update_loops option of create), such as with the
    // accounts of one chunk of a block's published data.  block_data is the block account's data (a Uint8Array);
    // entries is [ { address, data } ], the addresses and data of any of its entries, in any order.  The same
    // callbacks are made as by the update loops: on_new_entry for an entry not held before, and on_entry_changed for
    // one that changed, and for every entry held of the block if the block changed.  The Cluster then holds only the
    // entries that it has been given, in the order it was given them (not in entry order).  A block whose entries have
    // not all been added is ignored, as the update loops ignore it.  Returns the Block, or null if it was ignored.
    apply_block(block_address, block_data, entries)
    {
        let block = this.blocks.get(block_address);
        let block_changed = false;

        if (block == null) {
            block = new Block(this, block_address, block_data);
            if (block.added_entries_count < block.total_entry_count) {
                return null;
            }
            this.blocks.set(block_address, block);
        }
        else {
            block_changed = block.update(block_data);
        }

        // The entries that changed, or are new, to call back about once each
        let changed = new Set();
        let added = [ ];

        for (let { address, data } of (entries ?? [ ])) {
            let entry = this.entries.get(address);
            if (entry == null) {
                entry = new Entry(block, address, data);
                this.entries.set(address, entry);
                this.entry_addresses.push(address);
                added.push(entry);
            }
            else if (entry.update(data)) {
                changed.add(entry);
            }
        }

        // A change to the block changes every entry of it (their state depends on it)
        if (block_changed) {
            for (let entry of this.entries.values()) {
                if ((entry.block == block) && !added.includes(entry)) {
                    changed.add(entry);
                }
            }
        }

        for (let entry of added) {
            this.call_back("on_new_entry", entry);
        }
        for (let entry of changed) {
            this.call_back("on_entry_changed", entry);
        }

        return block;
    }

    // Gives the Cluster published validator names: names is a Map from vote account address to { name, ... } (for
    // example also an icon URL), such as a page makes from the published validator names file.  get_validator_name
    // returns these names before it tries RPC, so that a page reading published data needs no RPC for them.  Each
    // call replaces the names of the last.
    set_validator_names(names)
    {
        this.published_validator_names = new Map(names);
    }

    // Causes an entry to be immediately refreshed, reading its block and entry accounts from RPC (never from a
    // cache: see run_fresh), as is done before and after a transaction.  If this causes the Entry to change,
    // asynchronously a callback into the callbacks' on_entry_changed function will be made.
    async refresh_entry(entry)
    {
        let block_result = await run_fresh(this.rpc_connections, (rpc_connection) => {
            return rpc_connection.get_account(entry.block.address);
        }, "refresh entry update block");

        let entry_result = await run_fresh(this.rpc_connections, (rpc_connection) => {
            return rpc_connection.get_account(entry.address);
        }, "refresh entry update entry");

        let block_updated = entry.block.update(block_result.data);
        let entry_updated = entry.update(entry_result.data);

        if (block_updated || entry_updated) {
            if ((this.callbacks != null) && (this.callbacks.on_entry_changed != null)) {
                setTimeout(() => {
                    if (!this.is_shutdown) {
                        this.callbacks.on_entry_changed(entry);
                    }
                }, 0);
            }
        }
    }

    // Private implementation follows ---------------------------------------------------------------------------------

    // Calls the callback of the given name, if there is one, with the argument, soon (not from within the caller), and
    // only if the Cluster is not shut down by then
    call_back(name, argument)
    {
        if ((this.callbacks != null) && (this.callbacks[name] != null)) {
            setTimeout(() => {
                if (!this.is_shutdown) {
                    this.callbacks[name](argument);
                }
            }, 0);
        }
    }

    async update_clock()
    {
        let epoch_info = await this.rpc_connections.run((rpc_connection) => {
            return rpc_connection.get_epoch_info();
        }, "update_clock get epoch info");

        let block_time = await this.rpc_connections.run((rpc_connection) => {
            return rpc_connection.get_block_time(epoch_info.absoluteSlot);
        }, "update_clock get block time");

        // Update the current data.  The RPC server's values are BigInts; slots, epochs, and timestamps are kept as
        // Numbers, which they always fit, so that get_clock can do arithmetic with them.
        this.confirmed_query_time = Date.now();
        this.confirmed_epoch = Number(epoch_info.epoch);
        this.confirmed_slot = Number(epoch_info.absoluteSlot);
        this.confirmed_unix_timestamp = (block_time == null) ? null : Number(block_time);
    }

    // Loads, or updates, every block from block_number on of the group group_number, and of every group after it, and
    // all of their entries.  Called with (0, 0), that is every block there is.
    //
    // The blocks of a group are numbered from 0 without gaps, so a group ends at the first block that does not exist.
    // Groups are numbered without gaps too, from SPECIAL_GROUP_NUMBER + 1, so the first of those that has no blocks is
    // the end of all blocks.  The special group is outside of that sequence: it may have no blocks, which says nothing
    // about whether the groups after it have any.
    async update_blocks(group_number, block_number)
    {
        let block_addresses = [ ];

        for (let i = 0; i < BLOCKS_AT_ONCE; i++) {
            block_addresses.push(get_block_address(group_number, block_number + i));
        }

        let results = await this.rpc_connections.run((rpc_connection) =>
            {
                return rpc_connection.get_multiple_accounts(block_addresses);
            }, "update blocks get accounts");

        let entries_promises = [ ];

        let idx;
        for (idx = 0; idx < results.length; idx += 1) {
            if (results[idx] == null) {
                break;
            }
            let block_address = block_addresses[idx];
            let block = this.blocks.get(block_address);
            let block_changed;
            if (block == null) {
                block = new Block(this, block_addresses[idx], results[idx].data);
                // Ignore blocks that are not complete
                if (block.added_entries_count < block.total_entry_count) {
                    continue;
                }
                this.blocks.set(block_address, block);
                block_changed = false;
            }
            else {
                block_changed = block.update(results[idx].data);
            }
            // Initiate an entries query for this block
            entries_promises.push(this.update_entries(block, 0, block_changed));
        }

        // Now await completion of all entry queries
        await Promise.all(entries_promises);

        if (idx == BLOCKS_AT_ONCE) {
            // All blocks were loaded, so immediately try to get more for this group
            return this.update_blocks(group_number, block_number + BLOCKS_AT_ONCE);
        }
        else if ((block_number == 0) && (idx == 0) && (group_number != SPECIAL_GROUP_NUMBER)) {
            // An empty group, other than the special group, represents the end of all blocks

            // If there is a callback registered to be told when all entries have been updated, call it
            if ((this.callbacks != null) && (this.callbacks.on_entries_update_complete != null)) {
                setTimeout(() =>  {
                    if (!this.is_shutdown) {
                        this.callbacks.on_entries_update_complete();
                    }
                }, 0);
            }
        }
        else {
            // This group is done, but the next group can immediately be queried
            return this.update_blocks(group_number + 1, 0);
        }
    }

    async update_entries(block, entry_index, block_changed)
    {
        // Compute account keys
        let entry_addresses = [ ];

        for (let i = 0; i < ENTRIES_AT_ONCE; i++) {
            entry_addresses.push(get_entry_address(get_entry_mint_address(block.address, entry_index + i)));
        }

        let results = await this.rpc_connections.run((rpc_connection) =>
            {
                return rpc_connection.get_multiple_accounts(entry_addresses);
            }, "update entries query accounts");

        let idx;
        for (idx = 0; idx < results.length; idx += 1) {
            if (results[idx] == null) {
                break;
            }
            let entry_address = entry_addresses[idx];
            let entry = this.entries.get(entry_address);
            if (entry == null) {
                entry = new Entry(block, entry_addresses[idx], results[idx].data);
                this.entries.set(entry_address, entry);
                this.entry_addresses.push(entry_address);
                if ((this.callbacks != null) && (this.callbacks.on_new_entry != null)) {
                    setTimeout(() => {
                        if (!this.is_shutdown) {
                            this.callbacks.on_new_entry(entry);
                        }
                    }, 0);
                }
            }
            else if (entry.update(results[idx].data) || block_changed) {
                if ((this.callbacks != null) && (this.callbacks.on_entry_changed != null)) {
                    setTimeout(() => {
                        if (!this.is_shutdown) {
                            this.callbacks.on_entry_changed(entry);
                        }
                    }, 0);
                }
            }
        }

        if (idx == ENTRIES_AT_ONCE) {
            // All entries were loaded, so try to get more for this block
            return this.update_entries(block, entry_index + ENTRIES_AT_ONCE, block_changed);
        }
    }

    async get_validator_name(vote_account)
    {
        // A published name, if there is one, needs no RPC
        let published = this.published_validator_names.get(vote_account);
        if ((published != null) && (published.name != null)) {
            return published.name;
        }

        let validator_name_entry = this.validator_names.get(vote_account);

        let now = Date.now();

        if ((validator_name_entry != null) && ((validator_name_entry.timeout + (60 * 60 * 1000)) >= now)) {
            return validator_name_entry.name;
        }

        // Get the validator account from the vote account
        let result;

        try {
            result = await this.rpc_connections.run((rpc_connection) => {
                return rpc_connection.get_account(vote_account, { offset : 4, length : 32 });
            });
        }
        catch (error) {
            console.log(error);
            result = null;
        }

        if ((result == null) || (result.data == null)) {
            return null;
        }

        let validator_account = buffer_address(result.data, 0);

        try {
            result = await this.rpc_connections.run((rpc_connection) => {
                // Fetch the validator info account for the vote account
                return rpc_connection.get_parsed_program_accounts(g_config_program_address, [
                    // Config program entry that is storing validator info
                    { memcmp : { offset : 1n, bytes : g_validator_info_address, encoding : "base58" } },
                    // Validator info for the vote account
                    { memcmp : { offset : 34n, bytes : validator_account, encoding : "base58" } }
                ]);
            });
        }
        catch (error) {
            console.log(error);
            result = null;
        }

        let validator_name;

        if ((result == null) ||
            (result.length != 1) ||
            (result[0].account == null) ||
            (result[0].account.data == null) ||
            (result[0].account.data.parsed == null) ||
            (result[0].account.data.parsed.info == null) ||
            (result[0].account.data.parsed.info.configData == null)) {
            validator_name = null;
        }
        else {
            validator_name = result[0].account.data.parsed.info.configData.name;
        }

        this.validator_names.set(vote_account, { name : validator_name, timeout : now });

        return validator_name;
    }
}


class Block
{
    // data is the block account's data (a Uint8Array), or its decoded fields, as decode_block or decode_summary of
    // shinobi_immortals_base.js gives them.  (entries is the Cluster that holds the block.)
    constructor(entries, address, data)
    {
        this.entries = entries;
        this.address = address;
        // Decode the block's fields (see decode_block in shinobi_immortals_base.js); block_start_timestamp is the time
        // at which the block was completed (0 until then), which is also the beginning of the life span of each of
        // its entries, over which their Ki harvests are reduced
        Object.assign(this, (data instanceof Uint8Array) ? decode_block(data) : data);
    }

    update(data)
    {
        let new_block = new Block(this.entries, this.address, data);

        // Only check for changes to fields that can change
        let changed = false;

        if (new_block.added_entries_count != this.added_entries_count) {
            this.added_entries_count = new_block.added_entries_count;
            // block_start_timestamp can only change in conjection with added_entries_count
            this.block_start_timestamp = new_block.block_start_timestamp;
            changed = true;
        }

        if (new_block.veiled_sold_count != this.veiled_sold_count) {
            this.veiled_sold_count = new_block.veiled_sold_count;
            // veiled_phase_end_timestamp can only change in conjection with veiled_sold_count
            this.veiled_phase_end_timestamp = new_block.veiled_phase_end_timestamp;
            changed = true;
        }

        return changed;
    }

    is_unveilable(clock)
    {
        if (this.veiled_sold_count == this.total_veiled_count) {
            return true;
        }

        return (clock.unix_timestamp > this.get_veiled_deadline());
    }

    // Only returns a meaningful value if the block has not yet reached its unveil criteria
    get_veiled_deadline()
    {
        return this.block_start_timestamp + this.veiled_phase_duration;
    }

    // Mirrors SI_block_veiled_phase_end_timestamp in sdk/c/src/state.c: if all veiled entries were sold,
    // the veiled phase ended when the last one was sold (veiled_phase_end_timestamp); otherwise it ends (or ended)
    // when veiled_phase_duration elapses, and veiled_phase_end_timestamp stays 0.    Only meaningful for a complete
    // block.
    get_veiled_phase_end_timestamp()
    {
        if (this.veiled_sold_count == this.total_veiled_count) {
            return this.veiled_phase_end_timestamp;
        }

        return this.get_veiled_deadline();
    }
}


// Enumeration of states that an Entry can be in
const EntryState = Object.freeze(
{
    // Entry has not been unveiled yet, and is not yet owned
    PreUnveilUnowned           : Symbol("PreUnveilUnowned"),
    // Entry is owned, but the containing block has not met its unveil criteria yet
    PreUnveilOwned             : Symbol("PreUnveilOwned"),
    // The block containing the entry has met the unveil criteria, but the entry has not been unveiled yet; it's unowned
    WaitingForUnveilUnowned    : Symbol("WaitingForUnveilUnowned"),
    // The block containing the entry has met the unveil criteria, but the entry has not been unveiled yet; it's owned
    WaitingForUnveilOwned      : Symbol("WaitingForUnveilOwned"),
    // Entry is in auction
    InAuction                  : Symbol("InAuction"),
    // Entry is past its auction and waiting to be claimed
    WaitingToBeClaimed         : Symbol("WaitingToBeClaimed"),
    // Entry is past its auction end period but is not owned
    Unowned                    : Symbol("Unowned"),
    // Entry is owned and unveiled, but not bound
    Owned                      : Symbol("Owned"),
    // Entry is owned, unveiled, and bound
    OwnedAndBound             : Symbol("OwnedAndBound"),
    // Entry's metadata has been reauthorized to another program; the entry is retired and the program will not perform
    // any further operation on it (other than letting losing bidders reclaim their bids)
    Reauthorized               : Symbol("Reauthorized")
});


class Entry
{
    // data is the entry account's data (a Uint8Array), or its decoded fields, as decode_entry or decode_summary of
    // shinobi_immortals_base.js gives them.  An Entry made from a summary's fields (from_summary is true) has only
    // the fields that the summary holds, and its current level's metadata only: get_entry_state, get_price,
    // get_auction_minimum_bid_lamports, get_auction_end_unix_timestamp and get_unveil_deadline work on it, from the
    // clock, but get_harvestable_ki, get_metaplex_metadata_uri and transactions need an Entry made from its account.
    // Its address may be null, since a summary does not hold it.
    constructor(block, address, data)
    {
        this.block = block;
        this.address = address;
        // Decode the entry's fields (see decode_entry in shinobi_immortals_base.js)
        Object.assign(this, (data instanceof Uint8Array) ? decode_entry(data) : data);
    }

    update(data)
    {
        let new_entry = new Entry(this.block, this.address, data);

        // Only check for changes to fields that can change
        let changed = false;

        if (new_entry.unveil_sha256 != this.unveil_sha256) {
            this.unveil_sha256 = new_entry.unveil_sha256;
            // unveil_timestamp can only change when unveil_sha256 changes
            this.unveil_timestamp = new_entry.unveil_timestamp;
            changed = true;
        }

        if (new_entry.purchase_price_lamports != this.purchase_price_lamports) {
            this.purchase_price_lamports = new_entry.purchase_price_lamports;
            changed = true;
        }

        // A bid placed near the end of an auction extends the auction by increasing duration
        if (new_entry.duration != this.duration) {
            this.duration = new_entry.duration;
            changed = true;
        }

        if (new_entry.refund_awarded != this.refund_awarded) {
            this.refund_awarded = new_entry.refund_awarded;
            changed = true;
        }

        if (new_entry.reauthorized != this.reauthorized) {
            this.reauthorized = new_entry.reauthorized;
            changed = true;
        }

        if (new_entry.auction_highest_bid_lamports != this.auction_highest_bid_lamports) {
            this.auction_highest_bid_lamports = new_entry.auction_highest_bid_lamports;
            changed = true;
        }

        if (new_entry.auction_winning_bid_address != this.auction_winning_bid_address) {
            this.auction_winning_bid_address = new_entry.auction_winning_bid_address;
            changed = true;
        }

        if (new_entry.owned_stake_account != this.owned_stake_account) {
            this.owned_stake_account = new_entry.owned_stake_account;
            changed = true;
        }

        if (new_entry.owned_last_ki_harvest_stake_account_lamports !=
            this.owned_last_ki_harvest_stake_account_lamports) {
            this.owned_last_ki_harvest_stake_account_lamports = new_entry.owned_last_ki_harvest_stake_account_lamports;
            changed = true;
        }

        if (new_entry.level != this.level) {
            this.level = new_entry.level;
            changed = true;
        }

        // Contributions can change progression without changing the level.
        for (const field of [ "most_recent_ki_applied_window", "ki_applied_this_window", "total_level_credits",
                              "epochs_bound", "epochs_bound_counted_to_epoch" ]) {
            if (new_entry[field] != this[field]) {
                this[field] = new_entry[field];
                changed = true;
            }
        }

        // An entry loaded while veiled receives its daily Ki reduction when its metadata is written.  It can be
        // written separately from the level metadata, so check it independently.
        if (new_entry.metadata_ki_harvest_reduction_per_day != this.metadata_ki_harvest_reduction_per_day) {
            this.metadata_ki_harvest_reduction_per_day = new_entry.metadata_ki_harvest_reduction_per_day;
            changed = true;
        }

        // An Entry made from a summary also has its stake account's delegated stake, and its current level's metadata
        // copied onto itself (see read_summary in shinobi_immortals_base.js)
        for (const field of [ "stake_lamports", "name", "title", "form", "uri_contents_sha256" ]) {
            if (new_entry[field] != this[field]) {
                this[field] = new_entry[field];
                changed = true;
            }
        }

        // Compare against the level metadata that the constructor parsed for new_entry, so that the byte offsets of the
        // level metadata are only in one place (the constructor)
        let new_level_metadata = new_entry.level_metadata;

        let level_metadata_changed = false;

        for (let i = 0; i < 9; i += 1) {
            let a = new_level_metadata[i];
            let b = this.level_metadata[i];
            // A summary's entry has only its current level's metadata, and the others are null
            if ((a == null) || (b == null)) {
                if ((a == null) != (b == null)) {
                    level_metadata_changed = true;
                }
            }
            else if ((a.form != b.form) ||
                     (a.skill != b.skill) ||
                     (a.ki_factor != b.ki_factor) ||
                     (a.name != b.name) ||
                     (a.title != b.title) ||
                     (a.uri != b.uri) ||
                     (a.uri_contents_sha256 != b.uri_contents_sha256)) {
                level_metadata_changed = true;
            }
        }

        if (level_metadata_changed) {
            this.level_metadata = new_level_metadata;
            changed = true;
        }

        return changed;
    }

    // Returns the metaplex metadata URI for the entry, as stored in the metaplex metadata of the entry
    async get_metaplex_metadata_uri(rpc_connections)
    {
        let result = await rpc_connections.run((rpc_connection) => {
            return rpc_connection.get_account(this.metaplex_metadata_address);
        }, "fetch metaplex metadata");

        let data = result.data;

        // Skip key, update_authority, mint
        let offset = 1 + 32 + 32;
        // name_len
        let len = buffer_le_u32(data, offset);
        if (len > 200) {
            // Bogus data
            throw new Error("Invalid metaplex metadata for " + this.metaplex_metadata_address);
        }
        // Skip name
        offset += 4 + len;
        // Symbol, string of at most 4 characters
        len = buffer_le_u32(data, offset);
        if (len > 10) {
            throw new Error("Invalid metaplex metadata for " + this.metaplex_metadata_address);
        }
        // Skip symbol;
        offset += 4 + len;
        // Uri, string of at most 200 characters
        len = buffer_le_u32(data, offset);
        if (len > 200) {
            throw new Error("Invalid metaplex metadata for " + this.metaplex_metadata_address);
        }

        return buffer_string(data, offset + 4, len);
    }

    // Mirrors SI_entry_state in sdk/c/src/state.c
    get_entry_state(clock)
    {
        // A reauthorized entry is retired, whatever its other fields say
        if (this.reauthorized) {
            return EntryState.Reauthorized;
        }

        if (this.unveil_sha256 == "0000000000000000000000000000000000000000000000000000000000000000") {
            if (this.purchase_price_lamports > 0) {
                if (this.owned_stake_account == g_system_program_address) {
                    return EntryState.Owned;
                }
                else {
                    return EntryState.OwnedAndBound;
                }
            }
            else {
                if (this.has_auction) {
                    // The auction is over once the cluster clock (not the local clock) reaches its end
                    if ((this.unveil_timestamp + this.duration) > clock.unix_timestamp) {
                        return EntryState.InAuction;
                    }
                    else if (this.auction_highest_bid_lamports > 0) {
                        return EntryState.WaitingToBeClaimed;
                    }
                }
                return EntryState.Unowned;
            }
        }
        else if (this.block.is_unveilable(clock)) {
            if (this.purchase_price_lamports > 0) {
                return EntryState.WaitingForUnveilOwned;
            }
            else {
                return EntryState.WaitingForUnveilUnowned;
            }
        }
        else if (this.purchase_price_lamports) {
            return EntryState.PreUnveilOwned;
        }
        else {
            return EntryState.PreUnveilUnowned;
        }
    }

    // This only returns a valid value if the entry state is PreUnveilUnowned or Unowned
    get_price(clock)
    {
        if (this.get_entry_state(clock) == EntryState.PreUnveilUnowned) {
            return compute_price(BigInt(this.block.veiled_phase_duration),
                                 this.block.veiled_start_price_lamports,
                                 this.block.minimum_price_lamports,
                                 Entry.seconds_since(clock, this.block.block_start_timestamp));
        }
        else if (this.has_auction) {
            return this.block.minimum_price_lamports;
        }
        else {
            return compute_price(BigInt(this.duration),
                                 this.non_auction_start_price_lamports,
                                 this.minimum_price_lamports,
                                 Entry.seconds_since(clock, this.unveil_timestamp));
        }
    }

    // This only returns a valid value if the entry state is InAuction
    get_auction_minimum_bid_lamports(clock)
    {
        return compute_minimum_bid(this.minimum_price_lamports, this.auction_highest_bid_lamports);
    }

    // This only returns a valid value if the entry state is InAuction.  A bid placed near the end of an auction extends
    // it by increasing duration, so this can move later after each such bid.
    get_auction_end_unix_timestamp(clock)
    {
        return this.unveil_timestamp + this.duration;
    }

    // This only returns a valid value if the entry state is WaitingForUnveilOwned
    get_unveil_deadline()
    {
        return (this.block.get_veiled_phase_end_timestamp() + this.block.unveil_period_duration);
    }

    // Returns, as a BigInt number of whole Ki, the amount of Ki that a Harvest of this entry would mint now.  This
    // mirrors harvest_ki in program/util/util_ki.c.
    async get_harvestable_ki(rpc_connections)
    {
        // If it's not unveiled yet, it couldn't be bound
        if ((this.unveil_sha256 != "0000000000000000000000000000000000000000000000000000000000000000") ||
            // If it's not purchased yet, it couldn't be bound
            (this.purchase_price_lamports == 0) ||
            // If it has no stake account, then it's not bound
            (this.owned_stake_account == g_system_program_address)) {
            return 0n;
        }

        // Fetch the stake account data up to the end of the delegation's stake.  The stake account layout is: state
        // (u32) at 0, then Meta (rent_exempt_reserve, authorities, lockup) to 124, then the delegation, which begins
        // with voter_pubkey at 124 and stake at 156.
        let result = await rpc_connections.run((rpc_connection) => {
            return rpc_connection.get_account(this.owned_stake_account, { offset : 0, length : 164 });
        }, "fetch stake account");

        if ((result == null) || (result.data == null) || (result.data.length < 164)) {
            return 0n;
        }

        // Only a stake account in the Stake state (2) and delegated to Shinobi Systems earns Ki; whether it is
        // deactivating or deactivated does not matter.  (The block's "entries" is the Cluster that it is in.)
        if ((buffer_le_u32(result.data, 0) != 2) ||
            (buffer_address(result.data, 124) != this.block.entries.shinobi_systems_vote_address)) {
            return 0n;
        }

        let stake = buffer_le_u64(result.data, 156);

        // The epoch info gives the slot whose time is used below.  Whether the stake account is still activating does
        // not matter: it can still be owed Ki for rewards that it earned before it was re-delegated.
        let epoch_info = await rpc_connections.run((rpc_connection) => {
            return rpc_connection.get_epoch_info();
        }, "fetch epoch info");

        if (epoch_info == null) {
            return 0n;
        }

        // A decrease in delegated stake is not earnings (the program resets its baseline in that case)
        if (stake < this.owned_last_ki_harvest_stake_account_lamports) {
            return 0n;
        }

        // Apply the effective stake curve to what was earned
        let earnings = stake - this.owned_last_ki_harvest_stake_account_lamports;
        let effective_earnings = compute_effective_stake_earnings(earnings, stake);

        // Reduce it to the fraction that the entry retains at the current point of its life span, which begins when
        // its block was completed, and is measured in whole days.  The cluster's current time is the block time of the
        // slot that the epoch info was fetched at, just as update_clock obtains it.
        let block_time = await rpc_connections.run((rpc_connection) => {
            return rpc_connection.get_block_time(epoch_info.absoluteSlot);
        }, "fetch block time");
        if (block_time == null) {
            return 0n;
        }
        let lifespan_seconds = BigInt(block_time) - BigInt(this.block.block_start_timestamp);
        let lifespan_days = (lifespan_seconds > 0n) ? (lifespan_seconds / 86400n) : 0n;
        let retention = compute_ki_harvest_retention(this.metadata_ki_harvest_reduction_per_day, lifespan_days);

        // Then convert the retained earnings to whole Ki at the current level's ki_factor
        return compute_retained_ki_harvest(effective_earnings, this.level_metadata[this.level].ki_factor, retention);
    }

    // Private implementation follows ---------------------------------------------------------------------------------

    // Returns as a BigInt the number of seconds from timestamp to the clock's unix_timestamp, or 0 if the clock is
    // earlier than timestamp (the client's estimate of the cluster clock can lag); a negative elapsed time would
    // otherwise produce a wrong price from compute_price.
    static seconds_since(clock, timestamp)
    {
        let elapsed = clock.unix_timestamp - timestamp;

        return BigInt((elapsed > 0) ? elapsed : 0);
    }
}


// View of a Cluster that supplies information about the contents of the wallet, and provides wallet-specific actions
// All addresss passed into and returned from Wallet are strings.
class Wallet
{
    static create(cluster, wallet_address, callbacks)
    {
        return new Wallet(cluster, wallet_address, callbacks);
    }

    // wallet_address is a base-58 string
    constructor(cluster, wallet_address, callbacks)
    {
        this.cluster = cluster;

        this.wallet_address_holder = { wallet_address : null };

        this.set_wallet_address(wallet_address);

        // While a transaction is being signed, how often to check whether its blockhash has expired, or whether the
        // nonce value that it uses has changed
        this.expiry_check_interval_ms = 5000;

        // Whether transactions are made with the wallet's nonce account, when it has one that can be used (see
        // "Durable nonce" below)
        this.use_nonce = true;
        // The compute unit price (micro-lamports) that transactions are made with, or null to make them without
        // compute budget instructions (see set_compute_unit_price)
        this.compute_unit_price = null;

        // Fetch SOL balance only twice every 5 seconds
        // this.last_balance_fetch_time = 0;
        // this.sol_balance = null;

        // Fetch wallet tokens only once every 30 seconds
        // this.last_tokens_fetch_time = 0;

        // Fetch wallet stakes only once every 30 seconds
        // this.last_stakes_fetch_time = 0;
    }

    set_wallet_address(new_wallet_address)
    {
        if (new_wallet_address == null) {
            if (this.wallet_address_holder.wallet_address == null) {
                return;
            }
        }
        else {
            if ((this.wallet_address_holder.wallet_address != null) &&
                (this.wallet_address_holder.wallet_address == new_wallet_address)) {
                return;
            }
        }

        this.wallet_address_holder = { wallet_address : new_wallet_address };

        // Reset saved state because the wallet address has changed
        this.last_balance_fetch_time = null;
        this.sol_balance = null;
        this.ki_balance = null;
        this.entry_addresses = new Set();
        this.bids_by_entry_address = new Map();
        this.bids_by_entry_mint = new Map();
        this.stakes_by_address = new Map();
        this.last_tokens_fetch_time = null;
        this.last_stakes_fetch_time = null;
    }

    // Makes the next reads of the wallet's SOL balance, tokens (Ki, Immortals and bids) and stake accounts go to RPC,
    // however recently they were read.  For after a transaction of the wallet, so that what it changed is seen at once.
    invalidate()
    {
        this.last_balance_fetch_time = null;
        this.last_tokens_fetch_time = null;
        this.last_stakes_fetch_time = null;
    }

    // Returns a string, or null
    get_wallet_address()
    {
        return (this.wallet_address_holder == null) ? null : this.wallet_address_holder.wallet_address;
    }

    // Returns the wallet's balance, in lamports, as a BigInt
    async get_sol_balance()
    {
        // Save wallet_address_holder so that we know if it changed
        let wallet_address_holder = this.wallet_address_holder;
        let wallet_address = this.wallet_address_holder.wallet_address;

        // If the wallet has been "shut down", don't query
        if (wallet_address == null) {
            return null;
        }

        let now = Date.now();

        // If never fetched balance, fetch it
        if ((this.last_balance_fetch_time == null) ||
            // If haven't fetched balance for 5 seconds, fetch it
            ((now - this.last_balance_fetch_time) > 5000)) {

            // Wait on getting SOL balance of wallet
            let sol_balance = await this.cluster.rpc_connections.run((rpc_connection) => {
                return rpc_connection.get_balance(wallet_address);
            }, "update sol balance");

            if (wallet_address_holder == this.wallet_address_holder) {
                this.sol_balance = sol_balance;
                this.last_balance_fetch_time = Date.now();
            }
        }

        return this.sol_balance;
    }

    // Returns the wallet's Ki, in whole Ki, as a BigInt
    async get_ki_balance()
    {
        await this.update_token_data();

        return this.ki_balance;
    }

    // Returns the addresses of entries owned by this
    async get_entry_addresses()
    {
        await this.update_token_data();

        return this.entry_addresses.values();
    }

    // Returns an iterator over { entry_address, bid_address, lamports }.  lamports (a BigInt) is the number of
    // lamports in the bid account, which could be more than the bid if lamports were added post-bid.
    async get_bids()
    {
        await this.update_token_data();

        return this.bids_by_entry_address.values();
    }

    // Returns an iterator over { address : string,
    //                            lamports : BigInt (only if not delegated),
    //                            delegation : null or { lamports : BigInt,
    //                                                   vote_account : string,
    //                                                   validator_name : string or null },
    //                            is_immortal_bound : true or null
    //                          }
    async get_stakes()
    {
        await this.update_stakes();

        return this.stakes_by_address.values();
    }

    // Returns null if the wallet is not withdraw authority for the stake account; otherwise returns the stake account
    // details
    async get_stake(stake_address)
    {
        await this.update_stakes();

        return this.stakes_by_address.get(stake_address);
    }

    // Returns true if the wallet owns the entry with the given string entry address, false if not
    async owns_entry(entry_address)
    {
        await this.update_token_data();

        return this.entry_addresses.has(entry_address);
    }

    // Returns undefined if the wallet has no bid for the string entry address, or the lamports of the bid if it does
    async get_bid(entry_address)
    {
        await this.update_token_data();

        return this.bids_by_entry_address.get(entry_address);
    }

    async update_token_data()
    {
        // Save wallet_address_holder so that we know if it changed
        let wallet_address_holder = this.wallet_address_holder;
        let wallet_address = this.wallet_address_holder.wallet_address;

        // If the wallet has been "shut down", don't query
        if (wallet_address == null) {
            return null;
        }

        let now = Date.now();

        // If never fetched tokens, fetch them
        if ((this.last_tokens_fetch_time == null) ||
            // If haven't fetched tokens in 30 seconds, fetch them
            ((now - this.last_tokens_fetch_time) > 30000)) {
            let results = await this.cluster.rpc_connections.run((rpc_connection) =>
                {
                    return rpc_connection.get_parsed_token_accounts_by_owner(wallet_address,
                                                                             g_spl_token_program_address);
                }, "update token data token accounts");

            let new_ki_balance = 0n;

            let new_entry_addresses = new Set();

            let new_bids_by_entry_address = new Map();

            let new_bids_by_entry_mint = new Map();

            let promises = [ ];

            for (let idx = 0; idx < results.length; idx++) {
                let account = results[idx].account;
                let address = results[idx].address;

                if ((account == null) || (account.data == null) || (account.data.parsed == null) ||
                    (account.data.parsed.info == null)) {
                    continue;
                }

                // A token account holding a bound entry's token is frozen for as long as the entry is bound (and an
                // entry's token account can also be left frozen by a Release with no_thaw, until it is thawed with
                // Thaw), so frozen token accounts are included too; otherwise bound entries, and with them their
                // stake accounts (see update_stakes), would vanish from the wallet.  Only uninitialized accounts are
                // skipped.
                if ((account.data.parsed.info.state != "initialized") &&
                    (account.data.parsed.info.state != "frozen")) {
                    continue;
                }

                if (account.data.parsed.info.tokenAmount.amount == 0) {
                    continue;
                }

                // Should never happen but just in case
                if (account.data.parsed.info.owner != wallet_address) {
                    continue;
                }

                let mint_address = account.data.parsed.info.mint;

                // If its mint is the bid mint, then it's a bid token, so add an async function to fetch the
                // details of the bid and add it to new_bids_by_entry_address
                if (mint_address == g_bid_marker_mint_address) {
                    promises.push(this.process_bid(address, new_bids_by_entry_address, new_bids_by_entry_mint));
                }
                // Else if its mint is the ki mint, then add its ki tokens to the total
                else if (mint_address == g_ki_mint_address) {
                    // Ki tokens on chain have 1 decimal place, but in UI representations, they are shown without the
                    // decimal
                    new_ki_balance += (BigInt(account.data.parsed.info.tokenAmount.amount) / 10n);
                }
                else {
                    // Add an async function to check to see if its update authority is the Shinobi Immortals program
                    // authority, and if so, add it to new_entries.
                    promises.push(this.process_mint(mint_address, new_entry_addresses));
                }
            }

            await Promise.all(promises);

            // Now rebuild this.ki_balance, this.entry_addresses, this.bids_by_entry_address, and
            // this.bids_by_entry_mint from the resulting data
            if (wallet_address_holder == this.wallet_address_holder) {
                this.ki_balance = new_ki_balance;
                this.entry_addresses = new_entry_addresses;
                this.bids_by_entry_address = new_bids_by_entry_address;
                this.bids_by_entry_mint = new_bids_by_entry_mint;

                this.last_tokens_fetch_time = Date.now();
            }
        }
    }

    async update_stakes()
    {
        // Save wallet_address_holder so that we know if it changed
        let wallet_address_holder = this.wallet_address_holder;
        let wallet_address = this.wallet_address_holder.wallet_address;

        // If the wallet has been "shut down", don't query
        if (wallet_address == null) {
            return null;
        }

        let now = Date.now();

        // If never fetched stakes, fetch them
        if ((this.last_stakes_fetch_time == null) ||
            // If haven't fetched stakes in 30 seconds, fetch them
            ((now - this.last_stakes_fetch_time) > 30000)) {
            let results = await this.cluster.rpc_connections.run((rpc_connection) =>
                {
                    // The withdraw authority of a stake account is at offset 44 of its data
                    return rpc_connection.get_parsed_program_accounts(g_stake_program_address, [
                        { memcmp : { offset : 44n, bytes : wallet_address, encoding : "base58" } }
                    ]);
                }, "update stakes stake accounts");

            if (wallet_address_holder != this.wallet_address_holder) {
                return;
            }

            // Build the new set of stake accounts separately, and only replace this.stakes_by_address once it is
            // complete, so that callers never see a partially built set
            let new_stakes_by_address = new Map();

            for (let idx = 0; idx < results.length; idx++) {
                let account = results[idx].account;
                let stake_address = results[idx].address;

                if ((account == null) || (account.data == null) || (account.data.parsed == null) ||
                    (account.data.parsed.info == null)) {
                    continue;
                }

                // Ignore stake accounts that are not initialized or delegated
                if ((account.data.parsed.type != "initialized") &&
                    (account.data.parsed.type != "delegated")) {
                    continue;
                }

                // Ignore stake accounts with lockup (which the RPC server gives in the stake account's meta)
                let lockup = account.data.parsed.info.meta.lockup;
                if (lockup && ((lockup.epoch != 0) || (lockup.unixTimestamp != 0))) {
                    continue;
                }

                let withdrawer = account.data.parsed.info.meta.authorized.withdrawer;

                if (withdrawer != wallet_address) {
                    continue;
                }

                let stake = await this.cluster.get_stake_account(stake_address, account);

                if (stake != null) {
                    new_stakes_by_address.set(stake.address, stake);
                }
            }

            // Also add in the stake accounts of all entries
            for (let entry_address of await this.get_entry_addresses()) {
                let entry = this.cluster.get_entry(entry_address);
                if ((entry == null) || (entry.owned_stake_account == g_system_program_address)) {
                    continue;
                }
                // Fetch the stake account
                let stake = await this.cluster.get_stake_account(entry.owned_stake_account);
                if (stake != null) {
                    stake.is_immortal_bound = true;
                    new_stakes_by_address.set(stake.address, stake);
                }
            }

            // Only save the results if the wallet address did not change while they were being fetched
            if (wallet_address_holder == this.wallet_address_holder) {
                this.stakes_by_address = new_stakes_by_address;

                this.last_stakes_fetch_time = Date.now();
            }
        }
    }

    async process_bid(bid_marker_token_address, bids_by_entry_address, bids_by_entry_mint)
    {
        let bid_address = get_bid_address(bid_marker_token_address);

        // Read the mint out of the bid account
        let result = await this.cluster.rpc_connections.run((rpc_connection) =>
            {
                return rpc_connection.get_account(bid_address, { offset : 4, length : 32 });
            }, "fetch bid account");

        // There may be no bid for the bid marker any more.  If someone other than the bidder settled the bidder's winning
        // bid, then the bid account was deleted, but the bid marker was left in the bidder's wallet, since only the bidder
        // can burn it.  Anyone can then transfer lamports to the bid account's address, which makes an account there that
        // does not belong to the program, and is not a bid.
        if ((result == null) || (result.owner != g_self_program_address)) {
            return;
        }

        let entry_mint_address = buffer_address(result.data, 0);

        let entry_address = get_entry_address(entry_mint_address);

        let value = { entry_address : entry_address, bid_address : bid_address, lamports : result.lamports };

        bids_by_entry_address.set(entry_address, value);

        bids_by_entry_mint.set(entry_mint_address, value);
    }

    async process_mint(mint_address, new_entry_addresses)
    {
        // Load the metaplex metadata
        let result = await this.cluster.rpc_connections.run((rpc_connection) => {
            return rpc_connection.get_account(get_metaplex_metadata_address(mint_address));
        }, "fetch metaplex metadata");

        if (result == null) {
            // No metadata at all
            return;
        }

        let update_authority = buffer_address(result.data, 1);

        if (update_authority == g_program_authority_address) {
            new_entry_addresses.add(get_entry_address(mint_address));
        }
    }

    // Returns the program state, as decoded by decode_program_state (in shinobi_immortals_base.js), or null if it
    // cannot be fetched.  Its reward_rate is the reward rate that LevelUp uses (see level_up_reward_bps in
    // shinobi_immortals_base.js).  It is read from RPC, never from a cache, since transactions depend on it (the
    // admin's address).
    async fetch_program_state()
    {
        let result = await run_fresh(this.cluster.rpc_connections, (rpc_connection) =>
            {
                return rpc_connection.get_account(g_program_state_address);
            }, "fetch program state");

        return (result == null) ? null : decode_program_state(result.data);
    }

    // Returns the admin's address as a string, or null if it cannot be determined
    async fetch_admin_address()
    {
        let program_state = await this.fetch_program_state();

        return (program_state == null) ? null : program_state.admin_address;
    }

    // Durable nonce --------------------------------------------------------------------------------------------------
    //
    // A wallet may have a durable nonce account (see "Durable nonce accounts" in shinobi_immortals_base.js), at an
    // address derived from the wallet's address, which create_nonce creates and delete_nonce closes.  While it has
    // one, the transactions of the methods under "Signing" below are made with its nonce rather than with a recent
    // blockhash, and so never expire: a person may take as long as they need to sign one.  This is for those who sign
    // offline; a wallet that signs at once (such as a browser wallet) gains nothing from it, and set_use_nonce(false)
    // turns it off.
    //
    // A transaction made with a nonce can be processed at any time until the nonce value changes, which it does when
    // any transaction made with the nonce is processed.  So a signed transaction that is never sent (for example,
    // because the person signed it, but then cancelled instead of giving back the signature) stays valid until the
    // next transaction made with the nonce is processed, which voids it.  delete_nonce voids it too.

    // A wallet may also have more nonce accounts, numbered from 1 (see "Durable nonce accounts" in
    // shinobi_immortals_base.js), for signing a batch of transactions offline in one round trip (see complete_batch):
    // each transaction of a batch is made with a nonce account of its own.  Number 0 is "the wallet's nonce account",
    // which every method below means when it is not given a number, and the only one that complete_tx uses.
    //
    // Nonce accounts are always read from RPC, never from a cache (see run_fresh), since transactions depend on them.

    // Returns the address of the wallet's nonce account number index (0 if not given), whether or not there is an
    // account there, or null if there is no wallet
    get_nonce_account_address(index)
    {
        let wallet_address = this.get_wallet_address();

        return (wallet_address == null) ? null : get_nonce_account_address(wallet_address, index);
    }

    // Returns the wallet's nonce account number index (0 if not given), or null if there is no account at its address
    // (or no wallet):
    //
    // {
    //     address : the nonce account's address,
    //     index : its number,
    //     lamports : the lamports that it holds, as a BigInt; delete_nonce returns all of them to the wallet,
    //     usable : true if transactions can be made with it: it is an initialized nonce account of the current
    //              version, whose authority is the wallet,
    //     initialized, version, authority_address, nonce, lamports_per_signature : as decode_nonce_account (in
    //              shinobi_immortals_base.js) gives them; initialized is false, and the others are absent, for an
    //              account that is not an initialized nonce account
    // }
    async fetch_nonce_account(index)
    {
        let wallet_address = this.get_wallet_address();
        if (wallet_address == null) {
            return null;
        }

        let address = get_nonce_account_address(wallet_address, index);

        let account = await run_fresh(this.cluster.rpc_connections, (rpc_connection) => {
            return rpc_connection.get_account(address);
        }, "fetch nonce account");

        return describe_nonce_account(address, account, wallet_address, index ?? 0);
    }

    // Returns every one of the wallet's nonce accounts that exists, as fetch_nonce_account gives each, in the order
    // of their numbers; with one read of all MAX_NONCE_ACCOUNTS addresses.  An empty array if there is no wallet.
    async fetch_nonce_accounts()
    {
        let wallet_address = this.get_wallet_address();
        if (wallet_address == null) {
            return [ ];
        }

        let addresses = [ ];
        for (let index = 0; index < MAX_NONCE_ACCOUNTS; index++) {
            addresses.push(get_nonce_account_address(wallet_address, index));
        }

        let accounts = await run_fresh(this.cluster.rpc_connections, (rpc_connection) => {
            return rpc_connection.get_multiple_accounts(addresses);
        }, "fetch nonce accounts");

        return accounts.map((account, index) => describe_nonce_account(addresses[index], account, wallet_address, index))
            .filter((nonce_account) => nonce_account != null);
    }

    // Sets whether transactions are made with the wallet's nonce accounts when it has usable ones (the default), or
    // always with a recent blockhash.  A wallet that signs at once, such as a browser wallet, gains nothing from a
    // nonce, and should not tie one up.
    set_use_nonce(use_nonce)
    {
        this.use_nonce = !!use_nonce;
    }

    // Returns whether transactions are made with the wallet's nonce accounts when it has usable ones
    get_use_nonce()
    {
        return this.use_nonce;
    }

    // Sets the compute unit price, in micro-lamports (a BigInt or number), that transactions are made with, as
    // SetComputeUnitLimit and SetComputeUnitPrice instructions before their own (Base.make_compute_budget_instructions
    // gives them, and the priority fee that they cost); or null (the default) to make transactions without them.  A
    // browser wallet such as Phantom adds these instructions itself to a transaction that has none, changing the
    // transaction that the person reviewed, which complete_batch then refuses to send; with them, it leaves the
    // transaction alone.  Offline signing (and the Discord bot) has no need of them.
    set_compute_unit_price(unit_price_micro_lamports)
    {
        this.compute_unit_price = (unit_price_micro_lamports == null) ? null : BigInt(unit_price_micro_lamports);
    }

    // Returns the compute unit price that transactions are made with, or null
    get_compute_unit_price()
    {
        return this.compute_unit_price;
    }

    // Creates the wallet's nonce account number index (0 if not given), with the wallet as its authority, paying the
    // account's rent exempt minimum (which delete_nonce returns).  See make_create_nonce_instructions, which this
    // signs and sends.  This transaction is always made with a recent blockhash.
    async create_nonce(signer, index)
    {
        let { instructions } = await this.make_create_nonce_instructions(index);

        return this.complete_tx(() => instructions, signer, { allow_nonce : false });
    }

    // Returns what a transaction that creates the wallet's nonce account number index (0 if not given) holds, from a
    // fresh reading of its address:
    //
    // {
    //     address : the nonce account's address,
    //     index : its number,
    //     lamports : what the wallet pays into it (the rest of its rent exempt minimum, which delete_nonce returns),
    //     instructions : the instructions, for complete_tx or complete_batch (with allow_nonce false)
    // }
    //
    // This is the system program's CreateAccountWithSeed and InitializeNonceAccount.  Anybody may send lamports to any
    // address, including that of the nonce account before it is created, which would make CreateAccountWithSeed fail;
    // in that case the account is instead given the rest of its rent exempt minimum (if it needs any), and then its
    // data (with AllocateWithSeed, which the wallet must sign), and initialized.  The lamports that were sent are the
    // wallet's once it closes the nonce account.  Throws an error if the account already exists as a nonce account,
    // or holds something else.
    async make_create_nonce_instructions(index)
    {
        let wallet_address = this.get_wallet_address();
        if (wallet_address == null) {
            throw new Error("No wallet");
        }

        let seed = get_nonce_account_seed(index);
        let address = get_nonce_account_address(wallet_address, index);

        let account = await run_fresh(this.cluster.rpc_connections, (rpc_connection) => {
            return rpc_connection.get_account(address);
        }, "fetch nonce account");

        let rent_exempt_minimum = await this.cluster.rpc_connections.run((rpc_connection) => {
            return rpc_connection.get_minimum_balance_for_rent_exemption(NONCE_ACCOUNT_SIZE);
        }, "get rent exempt minimum");

        let instructions = [ ];
        let lamports = rent_exempt_minimum;

        if ((account == null) || (account.lamports == 0n)) {
            // The usual case: there is no account, so create it
            instructions.push(make_create_account_with_seed_instruction(wallet_address, wallet_address, seed,
                                                                        rent_exempt_minimum, NONCE_ACCOUNT_SIZE,
                                                                        g_system_program_address));
        }
        else {
            if (account.owner != g_system_program_address) {
                throw new Error("The nonce account's address " + address + " holds an account of another program");
            }
            let nonce_account = decode_nonce_account(account.data);
            if ((nonce_account != null) && nonce_account.initialized) {
                throw new Error("The wallet already has this nonce account: " + address);
            }
            if ((account.data.length != 0) && (nonce_account == null)) {
                throw new Error("The nonce account's address " + address + " holds an account that is not a " +
                                "nonce account");
            }
            // Lamports were sent to the address: top it up to its rent exempt minimum, and give it its data unless it
            // already has it (which only the wallet could have done)
            lamports = 0n;
            if (account.lamports < rent_exempt_minimum) {
                lamports = rent_exempt_minimum - account.lamports;
                instructions.push(make_transfer_instruction(wallet_address, address, lamports));
            }
            if (account.data.length == 0) {
                instructions.push(make_allocate_with_seed_instruction(wallet_address, seed, NONCE_ACCOUNT_SIZE,
                                                                      g_system_program_address));
            }
        }

        instructions.push(make_initialize_nonce_account_instruction(address, wallet_address));

        return { address : address, index : index ?? 0, lamports : lamports, instructions : instructions };
    }

    // Closes the wallet's nonce account number index (0 if not given), returning all of its lamports to the wallet.
    // See make_delete_nonce_instructions, which this signs and sends.  This transaction is always made with a recent
    // blockhash.
    async delete_nonce(signer, index)
    {
        let { instructions } = await this.make_delete_nonce_instructions(index);

        return this.complete_tx(() => instructions, signer, { allow_nonce : false });
    }

    // Returns what a transaction that closes the wallet's nonce account number index (0 if not given) holds, from a
    // fresh reading of it: { address, index, lamports (all that it holds, which go back to the wallet), instructions
    // (for complete_tx or complete_batch, with allow_nonce false) }.  This is the system program's
    // WithdrawNonceAccount.  After it, the wallet's transactions no longer use this nonce account, and any signed
    // transaction made with it that was not processed can no longer be.  Throws an error if the wallet has no such
    // nonce account, or one that it cannot close, or if a transaction of this process that uses the nonce is waiting
    // to be signed.  The system program refuses to close a nonce account in the same slot as a transaction that used
    // it; if that happens, try again a moment later.
    async make_delete_nonce_instructions(index)
    {
        let nonce_account = await this.fetch_nonce_account(index);

        if (nonce_account == null) {
            throw new Error("The wallet has no nonce account at " + this.get_nonce_account_address(index));
        }

        if (!nonce_account.initialized || (nonce_account.authority_address != this.get_wallet_address())) {
            throw new Error("The account at the wallet's nonce account address " + nonce_account.address +
                            " is not a nonce account of the wallet, so it cannot be closed");
        }

        if (g_nonce_accounts_in_use.has(nonce_account.address)) {
            throw new Error("A transaction that uses the nonce account is waiting to be signed");
        }

        let wallet_address = this.get_wallet_address();

        return { address : nonce_account.address, index : nonce_account.index, lamports : nonce_account.lamports,
                 instructions : [ make_withdraw_nonce_account_instruction(nonce_account.address, wallet_address,
                                                                          wallet_address, nonce_account.lamports) ] };
    }

    // Signing --------------------------------------------------------------------------------------------------------
    //
    // Each of the following builds a transaction holding one instruction of the program, has it signed by signer,
    // and sends it, returning its signature (the transaction id, as a base58 string).  Each throws an error on any
    // failure, including the signer's refusal to sign.
    //
    // signer is a @solana/kit transaction signer whose address is the wallet's address: a TransactionPartialSigner
    // (such as a KeyPairSigner, or a signer made by create_callback_signer), or a TransactionModifyingSigner.  The
    // wallet pays the transaction's fee.
    //
    // The signed transaction is only sent if it is exactly the transaction that was built (a modifying signer may
    // not change it), and if every signature in it is valid.  So what is sent is always exactly what the signer was
    // shown, and was signed by the signer's key.
    //
    // A transaction made with a recent blockhash can only be processed until its blockhash expires, 150 blocks after
    // it (about 35 seconds at current block times).  If the blockhash expires before the transaction is signed,
    // signing is aborted (the signer is given an AbortSignal, which is then aborted), and the transaction is built
    // again with a new blockhash and given to the signer again.  A signer that takes a long time to sign (such as one
    // that waits for a person) should stop waiting when its AbortSignal is aborted.
    //
    // If the wallet has a usable nonce account (see "Durable nonce" above), the transaction is instead made with its
    // nonce, and has the system program's AdvanceNonceAccount before the program's instruction.  It does not expire,
    // so signing is only aborted (and the transaction built again, with the new nonce value) if the nonce value
    // changes before it is signed, as it does if another transaction made with the nonce is processed first.  The
    // nonce value is checked again just before the transaction is sent.  A transaction is made with a recent blockhash
    // after all if set_use_nonce(false) was called, if another transaction of this process is using the nonce, or if
    // the nonce's instruction would make the transaction too large.
    //
    // A signer can tell which kind of transaction it was given from the transaction's lifetimeConstraint (which
    // create_callback_signer passes on to its callback): { blockhash, lastValidBlockHeight }, or { nonce,
    // nonceAccountAddress }.

    async buy_entry(entry, maximum_price_lamports, signer)
    {
        let admin_address = await this.fetch_admin_address_or_throw();

        return this.complete_tx((wallet_address) => {
            return make_buy_instruction(entry, maximum_price_lamports, wallet_address, admin_address);
        }, signer);
    }

    async refund_entry(entry, signer)
    {
        return this.complete_tx((wallet_address) => {
            return make_refund_instruction(entry, wallet_address);
        }, signer);
    }

    // If the wallet's bid is already the highest bid on the entry, this fails unless raise_own_bid is true, so that a
    // bid submitted twice by mistake is not raised.
    async bid_on_entry(entry, minimum_bid_lamports, maximum_bid_lamports, signer, raise_own_bid)
    {
        return this.complete_tx((wallet_address) => {
            return make_bid_instruction(entry, minimum_bid_lamports, maximum_bid_lamports, wallet_address,
                                        raise_own_bid);
        }, signer);
    }

    // Claims the entry if won is true (the wallet won its auction), or reclaims the wallet's losing bid on it if not
    async claim_entry(entry, won, signer)
    {
        if (won) {
            let admin_address = await this.fetch_admin_address_or_throw();

            // Claiming a winning bid is settling it, with the wallet as both the funding account and the bidder
            return this.complete_tx((wallet_address) => {
                return make_settle_winning_bid_instruction(entry, wallet_address, admin_address, wallet_address);
            }, signer);
        }

        return this.complete_tx((wallet_address) => {
            return make_claim_losing_instruction(entry, wallet_address);
        }, signer);
    }

    // Binds the entry, which the wallet must own, to stake_account, whose withdraw authority must be the wallet.  The
    // stake account is delegated to Shinobi Systems (the only vote account that Bind accepts), and the token account
    // holding the entry's token is frozen until the entry is released.  A stake account that holds too little is refused by
    // the cluster; use get_bind_stake_shortfall first to find that out before anything is signed.  So is an entry whose
    // token account was left frozen by a release with no_thaw (error 1050, TokenAccountFrozen); use thaw_entry first.
    async bind_entry(entry, stake_account, signer)
    {
        return this.complete_tx((wallet_address) => {
            return make_bind_instruction(entry, stake_account, wallet_address,
                                          this.cluster.shinobi_systems_vote_address);
        }, signer);
    }

    // Returns, as a BigInt number of lamports, how much must be transferred to the stake account at stake_address before
    // bind_entry could bind it, or 0 if it already holds enough, from fresh readings.  See compute_bind_stake_shortfall
    // in shinobi_immortals_base.js.  Throws an error if there is no initialized or delegated stake account there.
    async get_bind_stake_shortfall(stake_address)
    {
        let [ account, minimum_delegation ] = await Promise.all([
            run_fresh(this.cluster.rpc_connections, (rpc_connection) => {
                return rpc_connection.get_account(stake_address);
            }, "fetch stake account"),
            this.cluster.rpc_connections.run((rpc_connection) => {
                return rpc_connection.get_stake_minimum_delegation();
            }, "get stake minimum delegation")
        ]);

        // The stake account layout is: state (u32) at 0, 1 being Initialized and 2 Stake; rent_exempt_reserve (u64) at
        // 4; and, only in the Stake state, the delegation's voter_pubkey at 124 and deactivation_epoch (u64) at 172.
        let state = ((account != null) && (account.owner == g_stake_program_address) &&
                     (account.data.length >= STAKE_ACCOUNT_SIZE)) ? buffer_le_u32(account.data, 0) : null;
        if ((state != 1) && (state != 2)) {
            throw new Error("Not an initialized or delegated stake account: " + stake_address);
        }

        return compute_bind_stake_shortfall({
            lamports : account.lamports,
            rent_exempt_reserve : buffer_le_u64(account.data, 4),
            delegated_vote_address : (state == 2) ? buffer_address(account.data, 124) : null,
            deactivation_epoch : (state == 2) ? buffer_le_u64(account.data, 172) : null
        }, minimum_delegation, this.cluster.shinobi_systems_vote_address);
    }

    // Binds the entry, which the wallet must own, to a new stake account made from the wallet's SOL, delegating
    // stake_lamports (a BigInt, number, or decimal string) to Shinobi Systems.  The wallet pays stake_lamports plus the
    // stake account's rent exempt minimum, which the stake program keeps back from the delegation and returns when the
    // account is closed.  See make_bind_with_sol_instructions, which this signs and sends.
    async bind_entry_with_sol(entry, stake_lamports, signer)
    {
        let { instructions } = await this.make_bind_with_sol_instructions(entry, stake_lamports);

        return this.complete_tx(() => instructions, signer);
    }

    // Returns what a transaction that binds the entry to a new stake account made from the wallet's SOL holds, from
    // fresh readings (see "Stake accounts made from SOL" in shinobi_immortals_base.js):
    //
    // {
    //     stake_address : the new stake account's address,
    //     index : its number,
    //     stake_lamports : what is delegated (stake_lamports as given, as a BigInt),
    //     rent_exempt_minimum : what the stake account holds beyond that, kept back from the delegation,
    //     total_lamports : what the wallet pays into the stake account (the two together), besides the fee,
    //     minimum_delegation : the least that the stake program allows to be delegated,
    //     instructions : the system program's CreateAccountWithSeed, the stake program's Initialize, and Bind, for
    //                    complete_tx or complete_batch
    // }
    //
    // Throws an error if stake_lamports is less than the stake program's minimum delegation (Bind delegates the account,
    // which would fail), or if the wallet does not hold total_lamports.  The entry's state is not checked here: Bind
    // refuses an entry that the wallet does not own, or that is bound already.
    async make_bind_with_sol_instructions(entry, stake_lamports)
    {
        let wallet_address = this.get_wallet_address();
        if (wallet_address == null) {
            throw new Error("No wallet");
        }

        stake_lamports = BigInt(stake_lamports);

        let terms = await this.get_bind_with_sol_terms();

        if (stake_lamports < terms.minimum_delegation) {
            throw new Error("The least that can be staked is " + lamports_to_sol_string(terms.minimum_delegation) +
                            " SOL");
        }

        let total_lamports = stake_lamports + terms.rent_exempt_minimum;
        if (terms.balance < total_lamports) {
            throw new Error("The wallet holds " + lamports_to_sol_string(terms.balance) + " SOL, and binding with " +
                            lamports_to_sol_string(stake_lamports) + " SOL takes " +
                            lamports_to_sol_string(total_lamports) + " SOL (with the stake account's rent exempt " +
                            "minimum), besides the fee");
        }

        let instructions = [
            ...make_create_stake_account_instructions(wallet_address, terms.index, stake_lamports,
                                                      terms.rent_exempt_minimum),
            make_bind_instruction(entry, terms.stake_address, wallet_address, this.cluster.shinobi_systems_vote_address)
        ];

        return {
            stake_address : terms.stake_address,
            index : terms.index,
            stake_lamports,
            rent_exempt_minimum : terms.rent_exempt_minimum,
            total_lamports,
            minimum_delegation : terms.minimum_delegation,
            instructions
        };
    }

    // Returns what binding with SOL depends on, apart from the amount, all read fresh, so that a caller that lets the
    // amount change (such as the web site's review, as it is typed) can build the instructions for each amount without
    // reading again (with make_create_stake_account_instructions and make_bind_instruction):
    //
    // {
    //     stake_address : the address of the stake account that would be made: that of the lowest number whose
    //                     address holds no account (see "Stake accounts made from SOL" in shinobi_immortals_base.js),
    //     index : its number,
    //     rent_exempt_minimum : the rent exempt minimum of a stake account, which it holds beyond its delegation,
    //     minimum_delegation : the least that the stake program allows to be delegated,
    //     balance : the wallet's SOL balance, in lamports
    // }
    //
    // An address that holds lamports, but no account, is passed over too: anybody may send lamports to any address,
    // and CreateAccountWithSeed refuses one that holds any.
    async get_bind_with_sol_terms()
    {
        let wallet_address = this.get_wallet_address();
        if (wallet_address == null) {
            throw new Error("No wallet");
        }

        let found = null;
        for (let first = 0; (found == null) && (first < STAKE_ACCOUNTS_SEARCHED); first += STAKE_ACCOUNTS_AT_ONCE) {
            let indexes = Array.from({ length : STAKE_ACCOUNTS_AT_ONCE }, (_, i) => first + i);
            let addresses = indexes.map((index) => get_stake_account_address(wallet_address, index));
            let accounts = await run_fresh(this.cluster.rpc_connections, (rpc_connection) => {
                return rpc_connection.get_multiple_accounts(addresses);
            }, "fetch stake account addresses");
            let i = accounts.findIndex((account) => (account == null) || (account.lamports == 0n));
            if (i >= 0) {
                found = { index : indexes[i], stake_address : addresses[i] };
            }
        }
        if (found == null) {
            throw new Error("Every one of the first " + STAKE_ACCOUNTS_SEARCHED + " addresses for a stake account " +
                            "made from SOL is in use; close some of the wallet's stake accounts");
        }

        let [ rent_exempt_minimum, minimum_delegation, balance ] = await Promise.all([
            this.cluster.rpc_connections.run((rpc_connection) => {
                return rpc_connection.get_minimum_balance_for_rent_exemption(STAKE_ACCOUNT_SIZE);
            }, "get rent exempt minimum"),
            this.cluster.rpc_connections.run((rpc_connection) => {
                return rpc_connection.get_stake_minimum_delegation();
            }, "get stake minimum delegation"),
            run_fresh(this.cluster.rpc_connections, (rpc_connection) => {
                return rpc_connection.get_balance(wallet_address);
            }, "get SOL balance")
        ]);

        return { ...found, rent_exempt_minimum : BigInt(rent_exempt_minimum),
                 minimum_delegation : BigInt(minimum_delegation), balance : BigInt(balance) };
    }

    // Release normally harvests the Ki that the entry has earned before it returns the stake account.  If
    // no_ki_harvest is true, then no Ki is harvested, and any Ki that the entry had earned and not yet harvested is
    // forfeited.  This exists so that the stake account can still be recovered if harvesting Ki were ever to fail;
    // there is no other reason to use it, and it should normally be omitted.
    //
    // Release also normally thaws the entry's token account, which was frozen when the entry was bound.  If no_thaw
    // is true, then the token account is left frozen, and must be thawed with thaw_entry() before the token can be
    // transferred or the entry bound again.  This exists so that the stake account can still be recovered if
    // thawing the token account were ever to fail; there is no other reason to use it, and it should normally be
    // omitted.
    async release_entry(entry, signer, no_ki_harvest, no_thaw)
    {
        return this.complete_tx((wallet_address) => {
            return make_release_instruction(entry, wallet_address, no_ki_harvest, no_thaw);
        }, signer);
    }

    // Thaws the entry's token account, held by the wallet, when it was left frozen by a release with no_thaw.  This
    // only succeeds if the entry is not bound and its token account is frozen.
    async thaw_entry(entry, signer)
    {
        return this.complete_tx((wallet_address) => {
            return make_thaw_instruction(entry, wallet_address);
        }, signer);
    }

    async harvest_entry(entry, signer)
    {
        return this.complete_tx((wallet_address) => {
            return make_harvest_instruction(entry, wallet_address);
        }, signer);
    }

    // ki_to_apply is whole Ki; use a decimal string for large integer amounts.  minimum_credits is the least level
    // credits to accept for it, in tenths of a credit (see make_level_up_instruction and compute_level_up); if the Ki
    // would earn fewer, this fails and no Ki is burned.  If not given, any amount is accepted.
    async level_up_entry(entry, ki_to_apply, signer, minimum_credits)
    {
        return this.complete_tx((wallet_address) => {
            return make_level_up_instruction(entry, ki_to_apply, wallet_address, minimum_credits);
        }, signer);
    }

    // Settles the winning bid of an auction that has ended, on behalf of its bidder: the entry's token goes to the
    // associated token account of bidder_address, the winning bid goes to the admin, and the entry becomes owned.
    // Any wallet may do this, but only once 30 days have passed since the end of the auction; until then only the
    // winner may settle, which the winner does with claim_entry(entry, true, signer).  The wallet pays the
    // transaction fee, and for the creation of the bidder's associated token account if it does not exist yet.
    // bidder_address must be the address of the bidder who won the auction.
    async settle_winning_bid(entry, bidder_address, signer)
    {
        let admin_address = await this.fetch_admin_address_or_throw();

        return this.complete_tx((wallet_address) => {
            return make_settle_winning_bid_instruction(entry, bidder_address, admin_address, wallet_address);
        }, signer);
    }

    // Delegates the stake account of a bound entry to Shinobi Systems.  This succeeds only if the stake account is
    // not actively delegated, which is the case when it was bound to the entry while undelegated or delegated to
    // another validator (Bind deactivates it in the latter case; the delegation then succeeds once it has cooled
    // down).  Any wallet may do this; the wallet only pays the transaction fee.
    async delegate(entry, signer)
    {
        return this.complete_tx((wallet_address) => {
            return make_delegate_instruction(entry, this.cluster.shinobi_systems_vote_address);
        }, signer);
    }

    // Brings the entry's epochs_bound up to date, so that it is exact as of the current epoch.  If the entry is not
    // bound, this does nothing, since its epochs_bound is already exact.  Any wallet may do this; the wallet only
    // pays the transaction fee.  A game that needs an exact epochs_bound would normally not use this, but would
    // instead include the instruction returned by make_update_epochs_bound_instruction (in
    // shinobi_immortals_base.js) in its own transaction, before its own instruction.
    async update_epochs_bound(entry, signer)
    {
        return this.complete_tx((wallet_address) => {
            return make_update_epochs_bound_instruction(entry);
        }, signer);
    }

    // Measures the reward rate that a delegator to Shinobi Systems earns, and records it for LevelUp to use; at most
    // once per level credit window (see make_measure_reward_rate_instruction in shinobi_immortals_base.js).  If
    // require_measured is true, the transaction fails if the rate has not been measured in the current window and
    // cannot be measured now.  Any wallet may do this; the wallet only pays the transaction fee.  A wallet that levels
    // up would normally include the instruction returned by make_measure_reward_rate_instruction in the same
    // transaction as LevelUp, before it, rather than use this.
    async measure_reward_rate(require_measured, signer)
    {
        return this.complete_tx((wallet_address) => {
            return make_measure_reward_rate_instruction(require_measured,
                                                        this.cluster.shinobi_systems_vote_address);
        }, signer);
    }

    // Withdraws to the wallet the excess lamports of an account that the program controls: everything that the
    // account holds beyond what it is required to hold.  The program computes the amount, and fails the transaction
    // if there is no excess.  This only succeeds if the wallet is the admin.
    //
    // account_type is one of the WithdrawExcessAccountType values.  account identifies the account to withdraw from:
    // - for ProgramState and Authority, it is ignored
    // - for Block and Whitelist, it is the Block (or the string address of the block account)
    // - for Entry, it is the Entry (or the string address of the entry account)
    async withdraw_excess(account_type, account, signer)
    {
        return this.complete_tx((wallet_address) => {
            return make_withdraw_excess_instruction(account_type, account, wallet_address);
        }, signer);
    }


    // Batches --------------------------------------------------------------------------------------------------------
    //
    // complete_batch builds several transactions, has signer sign them all with one call (one approval in a browser
    // wallet, or one copy out and one paste back for a person who signs offline), and sends them.  Each transaction
    // is made, signed, sent and judged on its own: one failing does not stop the others.
    //
    // A transaction made with a durable nonce can be outstanding (signed and not yet processed) only while no other
    // transaction is made with the same nonce value, so each transaction of a batch that is made with a nonce gets a
    // nonce account of its own (see "Durable nonce" above: the wallet's nonce accounts are numbered).  With fewer
    // usable nonce accounts than transactions, the batch is signed in rounds of as many transactions as there are
    // nonce accounts, and each round is prepared only once the nonces of the round before have advanced (that is,
    // its transactions were processed).  So with one nonce account, every transaction is a round of its own.  Without
    // a usable nonce account (or with set_use_nonce(false)), every transaction of the batch is made with one recent
    // blockhash, in one round; they then all expire together, about 35 seconds after they are built.
    //
    // A round is built again (with a new blockhash, or the nonce values of the moment) if any of its blockhashes
    // expires, or any of its nonce values changes, before it is signed, as complete_tx does for one transaction; and
    // also whenever signer throws a RegenerateRequested (see "Offline signing" below), which is how a person asks for
    // a new copy of transactions that they have not signed yet.
    //
    // items is an array of { instructions, allow_nonce }: the instruction or array of instructions of each
    // transaction (from the make_*_instruction functions of shinobi_immortals_base.js, or such methods as
    // make_create_nonce_instructions), and whether it may be made with a nonce (default true; false for those that
    // create or close nonce accounts).  signer must be a TransactionPartialSigner (such as create_callback_signer's,
    // create_batch_callback_signer's, or a browser wallet's) whose address is the wallet's.
    //
    // options, if given, is { on_sent, on_progress, nonce_wait_ms }:
    //   on_sent(index, result)   called as each transaction is sent, or found not to be sendable, with its result
    //   on_progress(text)        called with a short description of what is being waited for, between rounds
    //   nonce_wait_ms            how long to wait for the nonces of a round to advance before giving up on the rest
    //                            of the batch (default 90 seconds)
    //
    // Returns an array of results, one for each item, in the same order:
    //   { signature, lifetime, transaction, sent : true }
    //       It was sent.  signature is its id; lifetime is as create_callback_signer describes it; transaction is the
    //       signed transaction (base64), for resend.  Whether it was processed is for transaction_status to say.
    //   { signature, lifetime, sent : false, error }
    //       It was signed but certainly not processed: the RPC server's simulation of it failed (error says why,
    //       with its programs' logs).
    //   { signature, lifetime, transaction, sent : null, error }
    //       It was signed, but sending it failed in a way that leaves unknown whether it reached the cluster; it may
    //       yet be processed.  transaction_status tells, and resend may send it again.
    //   { sent : false, error, not_attempted : true }
    //       It was not signed, or not sent, because the batch stopped before it (error says why).
    // If the signing of the first round fails (for example the person declines, or cancels), nothing has been sent,
    // and complete_batch throws that error instead.
    async complete_batch(items, signer, options)
    {
        let wallet_address_holder = this.wallet_address_holder;
        let wallet_address = wallet_address_holder.wallet_address;
        if (wallet_address == null) {
            throw new Error("No wallet");
        }

        check_signer(signer, wallet_address);

        if (!isTransactionPartialSigner(signer)) {
            throw new Error("A batch must be signed by a @solana/kit TransactionPartialSigner");
        }

        options = options ?? { };

        let instructions = items.map((item) => [ ].concat(item.instructions));
        let allow_nonce = items.map((item) => item.allow_nonce !== false);
        let results = new Array(items.length).fill(null);

        // Claim as many of the wallet's usable nonce accounts as there are transactions that may use one, so that no
        // other transaction of this process uses them meanwhile
        let nonce_addresses = [ ];
        let wanted = allow_nonce.filter((allowed) => allowed).length;
        if (this.use_nonce && (wanted > 0)) {
            for (let nonce_account of await this.fetch_nonce_accounts()) {
                if ((nonce_addresses.length < wanted) && nonce_account.usable &&
                    !g_nonce_accounts_in_use.has(nonce_account.address)) {
                    g_nonce_accounts_in_use.add(nonce_account.address);
                    nonce_addresses.push(nonce_account.address);
                }
            }
        }

        // Marks every item not yet given a result as not attempted, because of error
        let abandon = (error) => {
            for (let i = 0; i < results.length; i++) {
                if (results[i] == null) {
                    results[i] = { sent : false, error : error, not_attempted : true };
                    options.on_sent?.(i, results[i]);
                }
            }
        };

        try {
            let pending = items.map((item, i) => i);

            while (pending.length > 0) {
                // A round holds as many transactions as there are nonce accounts, or all of them if there are none
                let round = pending.splice(0, (nonce_addresses.length == 0) ? pending.length : nonce_addresses.length);

                let signed;
                try {
                    signed = await this.sign_round(round.map((i) => instructions[i]), round.map((i) => allow_nonce[i]),
                                                   nonce_addresses, signer, wallet_address, wallet_address_holder);
                }
                catch (error) {
                    if (results.every((result) => result == null)) {
                        throw error;
                    }
                    abandon(error);
                    return results;
                }

                // Send each transaction of the round
                for (let k = 0; k < round.length; k++) {
                    let { transaction, lifetime } = signed[k];
                    let wire = getBase64EncodedWireTransaction(transaction);
                    let result = { signature : base58_encode(transaction.signatures[wallet_address]),
                                   lifetime : lifetime, transaction : wire };
                    try {
                        await this.send_transaction(wire);
                        result.sent = true;
                    }
                    catch (error) {
                        result.error = error;
                        // A failed simulation means that the server did not pass the transaction on
                        result.sent = (error.cause != null) &&
                            isSolanaError(error.cause, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE) ?
                            false : null;
                    }
                    results[round[k]] = result;
                    options.on_sent?.(round[k], result);
                }

                if (pending.length == 0) {
                    break;
                }

                // Before the next round, wait for the nonces of this one to advance: until then they cannot be used
                // again.  A nonce whose transaction was certainly not sent has not been used.
                let used = signed.map((item, k) => ((item.lifetime?.kind == "nonce") &&
                                                    (results[round[k]].sent !== false)) ? item.lifetime : null)
                    .filter((lifetime) => lifetime != null);
                if (used.length > 0) {
                    options.on_progress?.("Waiting for the cluster to process " +
                                          ((used.length == 1) ? "the transaction" : (used.length + " transactions")) +
                                          " before preparing the next");
                    if (!(await this.wait_for_nonces_to_advance(used, options.nonce_wait_ms ?? (90 * 1000)))) {
                        abandon(new Error("The earlier transactions of the batch were not processed in time, so the " +
                                          "rest were not prepared"));
                        return results;
                    }
                }
            }

            return results;
        }
        finally {
            for (let address of nonce_addresses) {
                g_nonce_accounts_in_use.delete(address);
            }
        }
    }

    // Sends again a transaction that complete_batch sent (its result's transaction, base64), while transaction_status
    // says it is pending.  RPC servers and leaders drop transactions under load, and a dropped transaction is only
    // processed if it is sent again before it expires.  This is always safe: a transaction is processed at most once,
    // however many times it is sent, so a copy of one already processed is simply refused.  The send skips the
    // server's simulation (which would refuse a copy of a transaction already processed) and is not retried; any
    // error is ignored, since the transaction's status, not this, says what became of it.
    async resend(transaction_base64)
    {
        try {
            await this.cluster.rpc_connections.run_once((rpc_connection) => {
                return rpc_connection.resend_transaction(transaction_base64);
            }, "resend transaction");
        }
        catch (error) {
            // Its status will tell
        }
    }

    // Says whether a transaction that was sent has been processed.  signature is its id (a base58 string) and
    // lifetime is as create_callback_signer describes it (null if not known, in which case it is never judged
    // expired).  Returns one of:
    //   { state : "confirmed", slot }        it was processed, succeeded, and is confirmed (or finalized)
    //   { state : "failed", slot, error }    it was processed and failed (error is the cluster's description), so
    //                                        nothing of it took effect but its fee
    //   { state : "pending" }                the cluster does not know of it yet, but it can still be processed (or it
    //                                        was processed and is not yet confirmed)
    //   { state : "expired" }                the cluster does not know of it, and it can no longer be processed: its
    //                                        blockhash has expired, or its nonce value has been used
    // Throws if the cluster cannot be asked.  Asking again later is always safe.
    async transaction_status(signature, lifetime)
    {
        let status = async () => {
            let [ status ] = await this.cluster.rpc_connections.run((rpc_connection) => {
                return rpc_connection.get_signature_statuses([ signature ]);
            }, "get signature status");
            if (status == null) {
                return null;
            }
            if (status.err != null) {
                return { state : "failed", slot : status.slot, error : status.err };
            }
            if ((status.confirmation_status == "confirmed") || (status.confirmation_status == "finalized")) {
                return { state : "confirmed", slot : status.slot };
            }
            return { state : "pending" };
        };

        let known = await status();
        if ((known != null) || (lifetime == null)) {
            return known ?? { state : "pending" };
        }

        let over;
        if (lifetime.kind == "blockhash") {
            let block_height = await this.cluster.rpc_connections.run((rpc_connection) => {
                return rpc_connection.get_block_height();
            }, "get block height");
            over = BigInt(block_height) > BigInt(lifetime.last_valid_block_height);
        }
        else {
            let account = await run_fresh(this.cluster.rpc_connections, (rpc_connection) => {
                return rpc_connection.get_account(lifetime.nonce_account_address);
            }, "fetch nonce account");
            let nonce_account = (account == null) ? null : decode_nonce_account(account.data);
            over = (nonce_account == null) || !nonce_account.initialized || (nonce_account.nonce != lifetime.nonce);
        }

        if (!over) {
            return { state : "pending" };
        }

        // The transaction itself may be what used its nonce (or it may have been processed just before its blockhash
        // expired), and only now become known: ask once more before calling it expired
        return (await status()) ?? { state : "expired" };
    }

    // Private implementation follows ---------------------------------------------------------------------------------

    // Returns the admin's address as a string, throwing an error if it cannot be determined
    async fetch_admin_address_or_throw()
    {
        let admin_address = await this.fetch_admin_address();

        if (admin_address == null) {
            throw new Error("Admin address could not be determined");
        }

        return admin_address;
    }

    // Builds a transaction holding the instruction (or array of instructions) returned by
    // instruction_maker_func(wallet_address), has signer sign it, and sends it, returning its signature.  See
    // "Signing" above.  options, if given, is { allow_nonce }: if allow_nonce is false, the transaction is made with a
    // recent blockhash even if the wallet has a usable nonce account (as those that create and close the nonce account
    // must be).
    async complete_tx(instruction_maker_func, signer, options)
    {
        let wallet_address_holder = this.wallet_address_holder;
        let wallet_address = wallet_address_holder.wallet_address;
        if (wallet_address == null) {
            throw new Error("No wallet");
        }

        check_signer(signer, wallet_address);

        let allow_nonce = (options == null) || (options.allow_nonce !== false);

        let instructions = [ ].concat(await instruction_maker_func(wallet_address));

        // Claim the wallet's nonce account for this transaction, unless the nonce is not to be used, or another
        // transaction of this process already has it.  Whether the account exists, and can be used, is found out
        // below, each time the transaction is built.
        let nonce_address = null;
        if (allow_nonce && this.use_nonce) {
            let address = get_nonce_account_address(wallet_address);
            if (!g_nonce_accounts_in_use.has(address)) {
                g_nonce_accounts_in_use.add(address);
                nonce_address = address;
            }
        }

        try {
            // Build, sign, and send the transaction; repeated with a new blockhash (or nonce value) whenever the
            // blockhash expires (or the nonce value changes) before the transaction is signed
            while (true) {
                let built = await this.build_tx(instructions, signer, wallet_address, nonce_address);

                if (wallet_address_holder != this.wallet_address_holder) {
                    throw new Error("Wallet change");
                }

                // The bytes that are signed; the signed transaction must hold exactly these
                let message_bytes = compileTransaction(built.message).messageBytes;

                // Have the transaction signed, aborting the signing if the blockhash expires, or the nonce value
                // changes, first
                let watcher = (built.nonce == null) ? this.watch_for_expiry(built.last_valid_block_height) :
                    this.watch_for_nonce_change(nonce_address, built.nonce);
                let signed;
                try {
                    signed = await signTransactionMessageWithSigners(built.message,
                                                                     { abortSignal : watcher.signal });
                }
                catch (error) {
                    if (watcher.expired) {
                        continue;
                    }
                    throw error;
                }
                finally {
                    watcher.stop();
                }

                // A signer that does not stop when aborted may still sign after the blockhash has expired (or the
                // nonce value has changed); such a transaction would be rejected, so build it again
                if (watcher.expired) {
                    continue;
                }

                if (wallet_address_holder != this.wallet_address_holder) {
                    throw new Error("Wallet change");
                }

                if (!bytes_equal(signed.messageBytes, message_bytes)) {
                    throw new Error("The signer changed the transaction; it was not sent");
                }

                verify_transaction_signatures(signed);

                // The nonce value may have changed since it was last checked, for example by a transaction made with
                // the nonce somewhere else; the transaction would then be rejected, so build it again
                if (built.nonce != null) {
                    let nonce_account = await this.fetch_nonce_account_of(wallet_address, nonce_address);
                    if ((nonce_account == null) || !nonce_account.usable || (nonce_account.nonce != built.nonce)) {
                        continue;
                    }
                }

                return await this.send_transaction(getBase64EncodedWireTransaction(signed));
            }
        }
        finally {
            if (nonce_address != null) {
                g_nonce_accounts_in_use.delete(nonce_address);
            }
        }
    }

    // Returns { message, nonce, last_valid_block_height }: message is a @solana/kit transaction message holding
    // instructions, with the wallet's signer as fee payer.  If nonce_address is not null, and the nonce account there
    // is usable, the message is made with its nonce (with AdvanceNonceAccount as its first instruction), and nonce is
    // its nonce value; otherwise, or if the nonce's instruction would make the transaction too large, the message is
    // made with a recent blockhash, nonce is null, and last_valid_block_height is the last block height at which the
    // transaction can be processed.  get_blockhash, if given, is an async function returning the recent blockhash to
    // use ({ blockhash, lastValidBlockHeight }), so that the transactions of a batch can share one.
    async build_tx(instructions, signer, wallet_address, nonce_address, get_blockhash)
    {
        // The compute budget instructions go first (after AdvanceNonceAccount, which kit puts first), if any are set
        if (this.compute_unit_price != null) {
            instructions = [ ...make_compute_budget_instructions(instructions.length, this.compute_unit_price).instructions,
                             ...instructions ];
        }

        // A legacy transaction, which every tool can decode, with the wallet's signer as fee payer
        let make_message = (set_lifetime) => pipe(
            createTransactionMessage({ version : "legacy" }),
            (m) => setTransactionMessageFeePayerSigner(signer, m),
            (m) => set_lifetime(m),
            (m) => instructions.reduce((message, instruction) => appendTransactionMessageInstruction(instruction,
                                                                                                     message), m));

        if (nonce_address != null) {
            let nonce_account = await this.fetch_nonce_account_of(wallet_address, nonce_address);

            if ((nonce_account != null) && nonce_account.usable) {
                let message = make_message((m) => setTransactionMessageLifetimeUsingDurableNonce(
                    { nonce : nonce_account.nonce,
                      nonceAccountAddress : to_kit_address(nonce_address),
                      nonceAuthorityAddress : to_kit_address(wallet_address) }, m));

                if (transaction_size(compileTransaction(message)) <= MAX_TRANSACTION_SIZE) {
                    return { message : message, nonce : nonce_account.nonce, last_valid_block_height : null };
                }
            }
        }

        let lifetime = (get_blockhash != null) ? await get_blockhash() :
            await this.cluster.rpc_connections.run((rpc_connection) => {
                return rpc_connection.get_latest_blockhash();
            }, "fetch latest blockhash");

        return { message : make_message((m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m)),
                 nonce : null,
                 last_valid_block_height : lifetime.lastValidBlockHeight };
    }


    // Builds, and has signer sign, the transactions of one round of complete_batch: instruction_lists[k] are the
    // instructions of the k-th, and allow_nonce[k] whether it may be made with a nonce.  The nonce accounts at
    // nonce_addresses are given out in order to those that may use one.  Returns [ { transaction, lifetime } ]: the
    // signed @solana/kit Transactions, with every signature checked, and their lifetimes as create_callback_signer
    // describes them.  Builds the round again whenever one of its lifetimes ends before it is signed, or signer
    // throws a RegenerateRequested; throws whatever else signer throws.
    async sign_round(instruction_lists, allow_nonce, nonce_addresses, signer, wallet_address, wallet_address_holder)
    {
        while (true) {
            // One recent blockhash for every transaction of the round that is not made with a nonce
            let blockhash = null;
            let get_blockhash = async () => {
                if (blockhash == null) {
                    blockhash = await this.cluster.rpc_connections.run((rpc_connection) => {
                        return rpc_connection.get_latest_blockhash();
                    }, "fetch latest blockhash");
                }
                return blockhash;
            };

            let built = [ ];
            let next_nonce = 0;
            for (let k = 0; k < instruction_lists.length; k++) {
                let nonce_address = (allow_nonce[k] && (next_nonce < nonce_addresses.length)) ?
                    nonce_addresses[next_nonce] : null;
                let item = await this.build_tx(instruction_lists[k], signer, wallet_address, nonce_address,
                                               get_blockhash);
                // A nonce account that could not be used for this one (it became unusable, or made the transaction
                // too large) is offered to the next
                if (item.nonce != null) {
                    item.nonce_address = nonce_address;
                    next_nonce += 1;
                }
                built.push(item);
            }

            if (wallet_address_holder != this.wallet_address_holder) {
                throw new Error("Wallet change");
            }

            let transactions = built.map((item) => compileTransaction(item.message));

            // Have them signed, aborting the signing if any lifetime ends first
            let watcher = this.watch_round(built);
            let signature_dictionaries;
            try {
                signature_dictionaries = await signer.signTransactions(transactions, { abortSignal : watcher.signal });
            }
            catch (error) {
                if (watcher.expired || (error instanceof RegenerateRequested)) {
                    continue;
                }
                throw error;
            }
            finally {
                watcher.stop();
            }

            if (watcher.expired) {
                continue;
            }

            if (wallet_address_holder != this.wallet_address_holder) {
                throw new Error("Wallet change");
            }

            if (!Array.isArray(signature_dictionaries) || (signature_dictionaries.length != transactions.length)) {
                throw new Error("The signer did not sign every transaction of the batch");
            }

            let signed = transactions.map((transaction, k) => Object.freeze({
                ...transaction,
                signatures : Object.freeze({ ...transaction.signatures, ...signature_dictionaries[k] })
            }));
            for (let transaction of signed) {
                verify_transaction_signatures(transaction);
            }

            // The nonce values may have changed since they were last checked, for example by a transaction made with a
            // nonce somewhere else; such a transaction would be rejected, so build the round again
            let nonce_items = built.filter((item) => item.nonce != null);
            if (nonce_items.length > 0) {
                let accounts = await run_fresh(this.cluster.rpc_connections, (rpc_connection) => {
                    return rpc_connection.get_multiple_accounts(nonce_items.map((item) => item.nonce_address));
                }, "fetch nonce accounts");
                let changed = nonce_items.some((item, j) => {
                    let nonce_account = describe_nonce_account(item.nonce_address, accounts[j], wallet_address);
                    return (nonce_account == null) || !nonce_account.usable || (nonce_account.nonce != item.nonce);
                });
                if (changed) {
                    continue;
                }
            }

            return signed.map((transaction, k) => ({ transaction : transaction,
                                                     lifetime : describe_lifetime(transactions[k]) }));
        }
    }

    // Returns { signal, expired, stop }, as watch does, which is aborted once the blockhash of any transaction of a
    // round (as sign_round builds them) expires, or the nonce value of any changes
    watch_round(built)
    {
        let heights = built.filter((item) => item.nonce == null).map((item) => BigInt(item.last_valid_block_height));
        let nonce_items = built.filter((item) => item.nonce != null);

        return this.watch(async (rpc_connection) => {
            if (heights.length > 0) {
                let block_height = await rpc_connection.get_block_height();
                if (heights.some((height) => block_height > height)) {
                    return true;
                }
            }
            if (nonce_items.length > 0) {
                let accounts = await rpc_connection.get_multiple_accounts(nonce_items.map((item) => item.nonce_address));
                return nonce_items.some((item, j) => {
                    let nonce_account = (accounts[j] == null) ? null : decode_nonce_account(accounts[j].data);
                    return (nonce_account == null) || !nonce_account.initialized || (nonce_account.nonce != item.nonce);
                });
            }
            return false;
        }, "A transaction's lifetime ended before the batch was signed");
    }

    // Waits for the nonce accounts of lifetimes (nonce lifetimes, as create_callback_signer describes them) to hold
    // other nonce values than those, which they do once the transactions made with them are processed.  Returns true
    // once every one has, or false if they have not all within timeout_ms.
    async wait_for_nonces_to_advance(lifetimes, timeout_ms)
    {
        let deadline = Date.now() + timeout_ms;
        while (true) {
            try {
                let accounts = await run_fresh(this.cluster.rpc_connections, (rpc_connection) => {
                    return rpc_connection.get_multiple_accounts(lifetimes.map((l) => l.nonce_account_address));
                }, "fetch nonce accounts");
                let advanced = lifetimes.every((lifetime, j) => {
                    let nonce_account = (accounts[j] == null) ? null : decode_nonce_account(accounts[j].data);
                    return (nonce_account == null) || !nonce_account.initialized ||
                        (nonce_account.nonce != lifetime.nonce);
                });
                if (advanced) {
                    return true;
                }
            }
            catch (error) {
                // Ask again below
            }
            if (Date.now() >= deadline) {
                return false;
            }
            await delay(2000);
        }
    }

    // Returns the nonce account at nonce_address of the wallet at wallet_address, as fetch_nonce_account does (read
    // from RPC, never from a cache)
    async fetch_nonce_account_of(wallet_address, nonce_address)
    {
        let account = await run_fresh(this.cluster.rpc_connections, (rpc_connection) => {
            return rpc_connection.get_account(nonce_address);
        }, "fetch nonce account");

        return describe_nonce_account(nonce_address, account, wallet_address);
    }

    // Returns { signal, expired, stop }: signal is an AbortSignal that is aborted, and expired becomes true, once the
    // cluster's block height passes last_valid_block_height (when a transaction using the blockhash that it belongs
    // to can no longer be processed).  The block height is checked every expiry_check_interval_ms milliseconds;
    // stop() stops checking.
    watch_for_expiry(last_valid_block_height)
    {
        return this.watch(async (rpc_connection) => {
            let block_height = await rpc_connection.get_block_height();
            return block_height > BigInt(last_valid_block_height);
        }, "The transaction's blockhash expired before it was signed");
    }

    // Returns { signal, expired, stop }, as watch_for_expiry does, but which is aborted once the nonce account at
    // nonce_address no longer holds the nonce value nonce (when a transaction made with that value can no longer be
    // processed)
    watch_for_nonce_change(nonce_address, nonce)
    {
        return this.watch(async (rpc_connection) => {
            let account = await rpc_connection.get_account(nonce_address);
            let nonce_account = (account == null) ? null : decode_nonce_account(account.data);
            return (nonce_account == null) || !nonce_account.initialized || (nonce_account.nonce != nonce);
        }, "The nonce account's nonce value changed before the transaction was signed");
    }

    // Returns { signal, expired, stop }: signal is an AbortSignal that is aborted (with an Error of abort_message),
    // and expired becomes true, once is_expired(rpc_connection) returns true.  It is called every
    // expiry_check_interval_ms milliseconds; a call that throws is ignored (it is called again at the next interval).
    // stop() stops calling it.
    watch(is_expired, abort_message)
    {
        let controller = new AbortController();
        let watcher = { signal : controller.signal, expired : false };

        let timer = setInterval(async () => {
            try {
                let expired = await this.cluster.rpc_connections.run_once(is_expired, "check transaction lifetime");
                if (expired && !watcher.expired) {
                    watcher.expired = true;
                    controller.abort(new Error(abort_message));
                }
            }
            catch (error) {
                // Check again at the next interval
            }
        }, this.expiry_check_interval_ms);

        watcher.stop = () => clearInterval(timer);

        return watcher;
    }

    // Sends a signed transaction (as a base64 encoded wire transaction), returning its signature
    async send_transaction(wire_transaction_base64)
    {
        // Retry up to 4 times with a 1 second delay in between each retry
        let retry_count = 0;
        while (true) {
            try {
                return await this.cluster.rpc_connections.run_once((rpc_connection) => {
                    return rpc_connection.send_transaction(wire_transaction_base64);
                }, "send transaction");
            }
            catch (error) {
                // A transaction that failed when the RPC server simulated it would fail again; report why, with its
                // programs' logs, at once
                const PREFLIGHT_FAILURE = SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE;
                if (isSolanaError(error, PREFLIGHT_FAILURE)) {
                    let reason = ((error.cause != null) && error.cause.message) ? error.cause.message : error.message;
                    let logs = ((error.context != null) && Array.isArray(error.context.logs)) ?
                        ("\n" + error.context.logs.join("\n")) : "";
                    throw new Error("The transaction failed: " + reason + logs, { cause : error });
                }
                // Otherwise the transaction may not have reached the server; try again
                if (retry_count++ == 4) {
                    throw new Error("Failed to send transaction: " + error.message, { cause : error });
                }
                await delay(1000);
            }
        }
    }
}


// Signers ------------------------------------------------------------------------------------------------------------


// Throws an error unless signer is a @solana/kit signer that can be used to sign a transaction for the wallet at
// wallet_address: a TransactionPartialSigner or TransactionModifyingSigner, whose address is wallet_address
function check_signer(signer, wallet_address)
{
    if ((signer == null) || (typeof(signer) != "object")) {
        throw new Error("A signer is required");
    }

    if (signer.address != wallet_address) {
        throw new Error("The signer's address " + signer.address + " is not the wallet's address " + wallet_address);
    }

    if (!isTransactionPartialSigner(signer) && !isTransactionModifyingSigner(signer)) {
        throw new Error("The signer must be a @solana/kit TransactionPartialSigner or TransactionModifyingSigner");
    }
}


// Returns the wallet's nonce account at address as Wallet's fetch_nonce_account describes it, given the account there
// (as RpcConnection's get_account returns it, or null if there is none), the wallet's address, and the nonce account's
// number (0 if not given)
function describe_nonce_account(address, account, wallet_address, index)
{
    if (account == null) {
        return null;
    }

    let decoded = (account.owner == g_system_program_address) ? decode_nonce_account(account.data) : null;

    let nonce_account = { address : address, index : index ?? 0, lamports : account.lamports, initialized : false };

    if (decoded != null) {
        Object.assign(nonce_account, decoded);
    }

    nonce_account.usable = nonce_account.initialized && (nonce_account.version == NONCE_VERSION_CURRENT) &&
        (nonce_account.authority_address == wallet_address);

    return nonce_account;
}


// Returns the size in bytes of a @solana/kit Transaction on the wire: the number of signatures (a compact u16, which
// is one byte for fewer than 128), the signatures (64 bytes each), and the message
function transaction_size(transaction)
{
    let signature_count = Object.keys(transaction.signatures).length;

    return ((signature_count < 128) ? 1 : 2) + (64 * signature_count) + transaction.messageBytes.length;
}


// Returns true if the two arrays of bytes are equal
function bytes_equal(a, b)
{
    if (a.length != b.length) {
        return false;
    }
    for (let i = 0; i < a.length; i++) {
        if (a[i] != b[i]) {
            return false;
        }
    }
    return true;
}


// Returns true if signature (64 bytes) is a valid signature by the key of address of message_bytes, as the Solana
// runtime would judge it.  This uses the ed25519 verification of shinobi_immortals_base.js rather than @solana/kit's
// verifySignature, because the latter needs Ed25519 support in the Javascript runtime's WebCrypto (crypto.subtle),
// which not every runtime has; with this, nothing in this file needs WebCrypto.
function verify_signature(address, signature, message_bytes)
{
    return ed25519_verify(address_to_bytes(address), signature, message_bytes);
}


// Throws an error unless every signature of a @solana/kit Transaction is present and valid
function verify_transaction_signatures(transaction)
{
    for (let [ address, signature ] of Object.entries(transaction.signatures)) {
        if (signature == null) {
            throw new Error("The transaction is not signed by " + address);
        }
        if (!verify_signature(address, signature, transaction.messageBytes)) {
            throw new Error("The signature of " + address + " is not valid for the transaction");
        }
    }
}


// Returns the lifetime of a @solana/kit Transaction, in the form that create_callback_signer gives its callback
function describe_lifetime(transaction)
{
    let constraint = transaction.lifetimeConstraint;

    if (constraint == null) {
        return null;
    }

    if (constraint.nonce != null) {
        return Object.freeze({ kind : "nonce", nonce : constraint.nonce,
                               nonce_account_address : constraint.nonceAccountAddress });
    }

    return Object.freeze({ kind : "blockhash", blockhash : constraint.blockhash,
                           last_valid_block_height : BigInt(constraint.lastValidBlockHeight) });
}


// Returns a @solana/kit TransactionPartialSigner for address, which obtains each signature from callback, which may
// obtain it in any way: for example, by showing the transaction to a person, who checks it and signs it with their
// own tools, and then gives back its signature.  callback is called once for each transaction to be signed as:
//
//     async callback(transaction_base64, abort_signal, lifetime)
//
// transaction_base64 is the transaction, as a base64 encoded wire transaction, with an empty (all zero) signature
// for each of its signers.  Any tool that decodes Solana transactions can show it; for example, with solxact
// (https://github.com/bji/solxact), the following shows it, and then signs it and prints the signature:
//
//     echo <transaction_base64> | base64 -d | solxact decode
//     echo <transaction_base64> | base64 -d | solxact sign <key file> | solxact signature
//
// abort_signal is an AbortSignal (or undefined) which is aborted if the signature is no longer wanted, for example
// because the transaction expired before it was signed.  The callback should then stop waiting, and throw (such as
// abort_signal.reason).
//
// lifetime says how long the transaction can be processed, so that the callback can tell the person whether they
// must hurry.  It is one of:
//
//     { kind : "blockhash", blockhash, last_valid_block_height }
//         The transaction is made with a recent blockhash (a base58 string), and can only be processed until the
//         cluster's block height passes last_valid_block_height (a BigInt): about 35 seconds after it was built, at
//         current block times.
//
//     { kind : "nonce", nonce, nonce_account_address }
//         The transaction is made with the nonce value nonce (a base58 string) of the durable nonce account at
//         nonce_account_address, and has no time limit: it can be processed until that account's nonce value
//         changes.
//
//     null
//         The transaction's lifetime is not known (it was not made by @solana/kit's compileTransaction, which
//         Wallet always uses).
//
// callback returns the signature by address of the transaction: a base58 string (as "solxact signature" prints it),
// or 64 bytes.  To decline to sign, it throws.  The signature is checked, and an invalid one throws an error.
function create_callback_signer(address, callback)
{
    let signer_address = to_kit_address(address);

    return Object.freeze({
        address : signer_address,

        async signTransactions(transactions, config)
        {
            let abort_signal = (config == null) ? undefined : config.abortSignal;

            let signature_dictionaries = [ ];

            for (let transaction of transactions) {
                if (abort_signal != null) {
                    abort_signal.throwIfAborted();
                }

                let returned = await callback(getBase64EncodedWireTransaction(transaction), abort_signal,
                                              describe_lifetime(transaction));

                let signature = (typeof(returned) == "string") ? base58_decode(returned.trim()) :
                    Uint8Array.from(returned);

                if (signature.length != 64) {
                    throw new Error("A signature must be 64 bytes, not " + signature.length);
                }

                if (!verify_signature(signer_address, signature, transaction.messageBytes)) {
                    throw new Error("The signature is not " + signer_address + "'s signature of the transaction");
                }

                signature_dictionaries.push(Object.freeze({ [signer_address] : signature }));
            }

            return signature_dictionaries;
        }
    });
}


// Offline signing ----------------------------------------------------------------------------------------------------
//
// A person who signs offline is shown a transaction (as base64), examines it with their own tools (such as solxact or
// solsign), signs it, and gives back the signature.  Examining it can take longer than a transaction made with a recent
// blockhash lasts (about 35 seconds), so they may ask for it to be made again (regenerated) once they are ready to
// sign, and sign that.  They should check that the new one differs from the one they examined only in its blockhash
// (or the nonce value that takes its place), and so does the client, with compare_transaction_messages, which warns
// them if anything else differs.  These are shared by every client that does this (the Discord bot, the web site).
//
// For a batch (Wallet.complete_batch, with create_batch_callback_signer), every transaction is shown at once,
// separated by blank lines, which solsign accepts as one batch; it prints every signature, in order, and the person
// pastes them all back together.  find_signatures takes the signatures out of whatever was pasted, and
// match_signatures matches each to the transaction that it signs, so that pasting them out of order works, and a
// signature of the wrong transaction is refused before anything is sent.

// The error that a signer throws to have its transactions built again, with a new blockhash (or the nonce values of
// the moment), and given to it again: when a person asks for a new copy of a transaction that has expired, or is about
// to.  Wallet.complete_batch does this itself; a client using complete_tx catches it and calls complete_tx again.
class RegenerateRequested extends Error
{
}


// Returns the message of a transaction (a base64 encoded wire transaction), which is what is signed, as a Uint8Array
function transaction_message_bytes(transaction_base64)
{
    return getTransactionDecoder().decode(getBase64Encoder().encode(transaction_base64)).messageBytes;
}


// Compares the message of a regenerated transaction (new_message_bytes) with that of the one that the person examined
// (reviewed_message_bytes), both as transaction_message_bytes gives them.  Returns:
//   "identical"   they are the same, byte for byte (as a nonce transaction regenerated before its nonce is used is)
//   "lifetime"    they differ only in their recent blockhash, or the nonce value that takes its place
//   "different"   they differ in anything else: the person must examine the new one in full again.  A nonce
//                 transaction always differs from a blockhash one in this way, as it has an extra instruction
//                 (AdvanceNonceAccount).
function compare_transaction_messages(reviewed_message_bytes, new_message_bytes)
{
    if (bytes_equal(reviewed_message_bytes, new_message_bytes)) {
        return "identical";
    }

    // The bytes of a message with those of its blockhash zeroed, or null for a message of a form that this does not
    // know, which then compares as different.  The blockhash is found by its place in the message: a legacy message,
    // which is the only kind that the SDK makes, is a header of 3 bytes, the number of addresses (one byte, if less
    // than 128), the addresses (32 bytes each), the blockhash (32 bytes), and then the instructions.
    let without_blockhash = (message_bytes) => {
        let message;
        try {
            message = getCompiledTransactionMessageDecoder().decode(message_bytes);
        }
        catch (error) {
            return null;
        }
        if ((message.version != "legacy") || (message.staticAccounts.length >= 128)) {
            return null;
        }
        let bytes = Uint8Array.from(message_bytes);
        let blockhash_start = 3 + 1 + (32 * message.staticAccounts.length);
        bytes.fill(0, blockhash_start, blockhash_start + 32);
        return bytes;
    };

    let a = without_blockhash(reviewed_message_bytes);
    let b = without_blockhash(new_message_bytes);

    return ((a != null) && (b != null) && bytes_equal(a, b)) ? "lifetime" : "different";
}


// Returns true if s is a base58 string of 64 bytes, which is the form of a signature
function is_signature_string(s)
{
    try {
        return base58_decode(s).length == 64;
    }
    catch (error) {
        return false;
    }
}


// Returns the signatures in text, in the order in which they appear, without repeats: every word of it that is a
// base58 string of 64 bytes.  Everything else is ignored, so that the whole output of solsign (which also prints the
// signed transactions, in base64) can be pasted, as well as the signatures alone.
function find_signatures(text)
{
    let found = [ ];
    for (let word of String(text).split(/[\s,;"'\[\]]+/)) {
        if ((word.length >= 64) && (word.length <= 88) && is_signature_string(word) && !found.includes(word)) {
            found.push(word);
        }
    }
    return found;
}


// Matches signatures (base58 strings, as find_signatures gives them) to the messages that they sign, as signatures by
// address (the signing wallet's address) of the transaction messages messages_bytes (as transaction_message_bytes
// gives them).  Returns { matched, unused }: matched[k] is the signature of messages_bytes[k], or null if none of
// signatures is; unused are the signatures that sign none of them (of another transaction, or by another key).  The
// signature in the same place is tried first, so that signatures pasted in order are matched quickly.
function match_signatures(address, messages_bytes, signatures)
{
    let matched = new Array(messages_bytes.length).fill(null);
    let used = new Set();

    let signs = (signature, k) => {
        try {
            return verify_signature(address, base58_decode(signature), messages_bytes[k]);
        }
        catch (error) {
            return false;
        }
    };

    for (let k = 0; k < messages_bytes.length; k++) {
        if ((k < signatures.length) && signs(signatures[k], k)) {
            matched[k] = signatures[k];
            used.add(k);
        }
    }
    for (let k = 0; k < messages_bytes.length; k++) {
        if (matched[k] != null) {
            continue;
        }
        for (let j = 0; j < signatures.length; j++) {
            if (!used.has(j) && signs(signatures[j], k)) {
                matched[k] = signatures[j];
                used.add(j);
                break;
            }
        }
    }

    return { matched : matched, unused : signatures.filter((signature, j) => !used.has(j)) };
}


// Returns a @solana/kit TransactionPartialSigner for address, as create_callback_signer does, but which obtains every
// signature of a batch with one call of callback, for Wallet.complete_batch:
//
//     async callback(transactions_base64, abort_signal, lifetimes)
//
// transactions_base64 and lifetimes are arrays, one element for each transaction, as create_callback_signer gives
// them to its callback; callback returns an array of signatures in the same order (base58 strings, or 64 bytes each).
// It may throw a RegenerateRequested to have the batch built again and given to it again.  Every signature is checked.
function create_batch_callback_signer(address, callback)
{
    let signer_address = to_kit_address(address);

    return Object.freeze({
        address : signer_address,

        async signTransactions(transactions, config)
        {
            let abort_signal = (config == null) ? undefined : config.abortSignal;

            if (abort_signal != null) {
                abort_signal.throwIfAborted();
            }

            let returned = await callback(transactions.map((transaction) => getBase64EncodedWireTransaction(transaction)),
                                          abort_signal, transactions.map((transaction) => describe_lifetime(transaction)));

            if (!Array.isArray(returned) || (returned.length != transactions.length)) {
                throw new Error("A signature is needed for each of the " + transactions.length + " transactions");
            }

            return transactions.map((transaction, k) => {
                let signature = (typeof(returned[k]) == "string") ? base58_decode(returned[k].trim()) :
                    Uint8Array.from(returned[k]);

                if (signature.length != 64) {
                    throw new Error("A signature must be 64 bytes, not " + signature.length);
                }

                if (!verify_signature(signer_address, signature, transaction.messageBytes)) {
                    throw new Error("The signature is not " + signer_address + "'s signature of transaction " +
                                    (k + 1));
                }

                return Object.freeze({ [signer_address] : signature });
            });
        }
    });
}


export {
    SPECIAL_GROUP_NUMBER,
    RpcConnections,
    CachingRpcConnections,
    Cluster,
    Block,
    EntryState,
    Entry,
    Wallet,
    WithdrawExcessAccountType,
    RpcConnection,
    create_callback_signer,
    create_batch_callback_signer,
    RegenerateRequested,
    transaction_message_bytes,
    compare_transaction_messages,
    is_signature_string,
    find_signatures,
    match_signatures,
    describe_lifetime
};

// Everything in shinobi_immortals_base.js is also available here, as Base
export * as Base from "./shinobi_immortals_base.js";
