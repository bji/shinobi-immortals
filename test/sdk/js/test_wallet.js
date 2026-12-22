'use strict';

// Tests the transactions of sdk/js/shinobi_immortals.js, against a mock RPC server (see make_mock_rpc in common.js):
//
// - Each transaction method of Wallet sends a transaction holding exactly the instruction that the corresponding
//   builder of shinobi_immortals_base.js makes, with the wallet as fee payer, validly signed by the wallet's signer
// - create_callback_signer: a signature obtained by a callback is used, including one made by solxact from the base64
//   transaction given to the callback, just as a person would with their own tools; and an invalid signature, or a
//   callback that declines to sign, sends nothing
// - A blockhash that expires before the transaction is signed aborts the signing, and the transaction is built and
//   signed again with a new blockhash
// - A signer that changes the transaction, or a signer that is not the wallet's, sends nothing
// - Without WebCrypto, a transaction signed through a callback signer is still verified and sent
// - Durable nonce: fetch_nonce_account decodes the wallet's nonce account; create_nonce and delete_nonce send exactly
//   the system program instructions of their builders; a wallet with a usable nonce account has its transactions made
//   with its nonce (AdvanceNonceAccount first, the nonce value in place of a blockhash), and the callback is told so;
//   otherwise (no account, an unusable one, set_use_nonce(false), the nonce in use by another transaction, or a
//   transaction that would be too large) with a recent blockhash; a nonce value that changes before the transaction
//   is signed, or before it is sent, has it built and signed again with the new value
// - Binding with SOL: bind_entry_with_sol sends CreateAccountWithSeed and Initialize of the wallet's lowest free stake
//   account address, then Bind of it, signed by the wallet alone; and refuses too little stake, or too little SOL
// - get_bind_stake_shortfall gives what a stake account lacks to be bound, for every kind of delegation
//
// This needs @solana/kit from npm (see package.json), and solxact; it is skipped if @solana/kit is not installed.

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { SDK_DIR, Base, Results, random_bytes, random_address, require_tools, use_packages, transaction_permissions,
        make_mock_rpc, make_mock_rpc_connections, make_key_pair, to_json } = require("./common.js");

const results = new Results("wallet");

if (!use_packages(results.name)) {
    process.exit(0);
}

require_tools(results.name, [ "sh", "base64", "solxact" ]);

const Kit = require("@solana/kit");
const SDK = require(path.join(SDK_DIR, "shinobi_immortals.js"));


// The mock cluster ---------------------------------------------------------------------------------------------------

// The admin, whose address the mock cluster's program state account holds
const ADMIN = random_address();

// The rent exempt minimum that the mock cluster gives for any account size
const RENT_EXEMPT_MINIMUM = 1447680;

// The stake program's minimum delegation that the mock cluster gives
const MINIMUM_DELEGATION = 1000000000;

// Returns a mock cluster, as { cluster, sent, blockhashes, set_block_height, accounts }: sent records each transaction
// sent (as its wire bytes), blockhashes each blockhash given out, set_block_height sets the cluster's block height,
// and accounts maps each address to the account there ({ lamports, data, owner }), which a test may change; there is
// no account at any other address.  Each blockhash given out is valid through block height 100.  If send_error is
// given, sending a transaction fails with that JSON-RPC error (after it is recorded in sent).
function make_cluster(send_error)
{
    let sent = [ ];
    let blockhashes = [ ];
    let block_height = 50;

    // The program state account: its account type, then the admin's address, and no measured reward rate or snapshot
    let program_state = new Uint8Array(72);
    program_state[0] = 1;
    program_state.set(Base.address_to_bytes(ADMIN), 4);

    let accounts = new Map([ [ Base.g_program_state_address,
                               { lamports : 1000000, data : program_state, owner : Base.g_self_program_address } ] ]);

    let { rpc } = make_mock_rpc({
        getLatestBlockhash : () => {
            let blockhash = random_address();
            blockhashes.push(blockhash);
            return { context : { slot : 1 }, value : { blockhash : blockhash, lastValidBlockHeight : 100 } };
        },
        getBlockHeight : () => block_height,
        getAccountInfo : ([ address ]) => {
            let account = accounts.get(address);
            if (account == null) {
                return { context : { slot : 1 }, value : null };
            }
            return { context : { slot : 1 },
                     value : { data : [ Buffer.from(account.data).toString("base64"), "base64" ], executable : false,
                               lamports : account.lamports, owner : account.owner, rentEpoch : 0,
                               space : account.data.length } };
        },
        getMultipleAccounts : ([ addresses ]) => {
            return { context : { slot : 1 },
                     value : addresses.map((address) => {
                         let account = accounts.get(address);
                         return (account == null) ? null :
                             { data : [ Buffer.from(account.data).toString("base64"), "base64" ], executable : false,
                               lamports : account.lamports, owner : account.owner, rentEpoch : 0,
                               space : account.data.length };
                     }) };
        },
        getBalance : ([ address ]) => ({ context : { slot : 1 }, value : accounts.get(address)?.lamports ?? 0 }),
        getMinimumBalanceForRentExemption : () => RENT_EXEMPT_MINIMUM,
        getStakeMinimumDelegation : () => ({ context : { slot : 1 }, value : MINIMUM_DELEGATION }),
        sendTransaction : ([ wire_base64 ]) => {
            let wire = Buffer.from(wire_base64, "base64");
            sent.push(wire);
            if (send_error != null) {
                throw { rpc_error : send_error };
            }
            // The signature of a transaction is its fee payer's (first) signature, after the signature count byte
            return Base.base58_encode(wire.subarray(1, 65));
        }
    });

    return {
        cluster : { rpc_connections : make_mock_rpc_connections(SDK, rpc) },
        sent : sent,
        blockhashes : blockhashes,
        set_block_height : (height) => { block_height = height; },
        accounts : accounts
    };
}


// Returns a Wallet of a mock cluster for wallet_address, which checks for an expired blockhash often, so that the
// tests of expiry are quick
function make_wallet(mock, wallet_address)
{
    let wallet = SDK.Wallet.create(mock.cluster, wallet_address);
    wallet.expiry_check_interval_ms = 10;
    return wallet;
}


// Returns { fee_payer, instruction, signatures_valid, signature } of a wire transaction: its fee payer, its single
// instruction (in the form that transaction_permissions gives), whether all of its signatures are valid, and its
// signature
async function decode_sent(wire)
{
    let transaction = Kit.getTransactionDecoder().decode(wire);
    let message = Kit.decompileTransactionMessage(
        Kit.getCompiledTransactionMessageDecoder().decode(transaction.messageBytes));
    results.check("a sent transaction holds one instruction", message.instructions.length == 1);
    let instruction = message.instructions[0];

    let signatures_valid = true;
    for (let [ address, signature ] of Object.entries(transaction.signatures)) {
        signatures_valid = signatures_valid && (signature != null) &&
            await Kit.verifySignature(await Kit.getPublicKeyFromAddress(address), signature, transaction.messageBytes);
    }

    return {
        fee_payer : message.feePayer.address,
        instruction : {
            program : instruction.programAddress,
            accounts : instruction.accounts.map((a) => [ a.address, (a.role & 2) != 0, (a.role & 1) != 0 ]),
            data : Base.bytes_to_hex(instruction.data)
        },
        signatures_valid : signatures_valid,
        signature : Kit.getSignatureFromTransaction(transaction)
    };
}


// Returns an instruction in the form that decode_sent gives, with the permissions that a transaction with fee_payer
// gives its accounts
function expected_instruction(instruction, fee_payer)
{
    return {
        program : instruction.programAddress,
        accounts : transaction_permissions(instruction, fee_payer),
        data : Base.bytes_to_hex(instruction.data)
    };
}


// Returns { fee_payer, instructions, lifetime_token, signatures_valid } of a wire transaction: its fee payer, all of
// its instructions (each in the form that decode_sent gives), the blockhash or nonce value that it is made with, and
// whether all of its signatures are valid
async function decode_sent_message(wire)
{
    let transaction = Kit.getTransactionDecoder().decode(wire);
    let compiled = Kit.getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
    let message = Kit.decompileTransactionMessage(compiled);

    let signatures_valid = true;
    for (let [ address, signature ] of Object.entries(transaction.signatures)) {
        signatures_valid = signatures_valid && (signature != null) &&
            await Kit.verifySignature(await Kit.getPublicKeyFromAddress(address), signature, transaction.messageBytes);
    }

    return {
        fee_payer : message.feePayer.address,
        instructions : message.instructions.map((instruction) => ({
            program : instruction.programAddress,
            // @solana/kit leaves out the accounts and data of an instruction that has none
            accounts : (instruction.accounts || [ ]).map((a) => [ a.address, (a.role & 2) != 0, (a.role & 1) != 0 ]),
            data : Base.bytes_to_hex(instruction.data || [ ])
        })),
        lifetime_token : compiled.lifetimeToken,
        signatures_valid : signatures_valid
    };
}


// Returns instructions in the form that decode_sent_message gives, with the permissions that a transaction holding
// all of them, with fee_payer, gives their accounts
function expected_instructions(instructions, fee_payer)
{
    let roles = new Map([ [ fee_payer, Base.AccountRole.WRITABLE_SIGNER ] ]);
    for (let instruction of instructions) {
        for (let account of instruction.accounts) {
            roles.set(account.address, (roles.get(account.address) || 0) | account.role);
        }
    }
    return instructions.map((instruction) => ({
        program : instruction.programAddress,
        accounts : instruction.accounts.map((a) => [ a.address, (roles.get(a.address) & 2) != 0,
                                                     (roles.get(a.address) & 1) != 0 ]),
        data : Base.bytes_to_hex(instruction.data)
    }));
}


// Returns the data of a nonce account: version (1, the current version, if not given), initialized (true if not
// given), and for an initialized account, its authority's address and nonce value
function nonce_account_data(authority_address, nonce, version, initialized)
{
    let data = new Uint8Array(Base.NONCE_ACCOUNT_SIZE);
    data.set(Base.u32_to_le_bytes((version == null) ? 1 : version), 0);
    if (initialized !== false) {
        data.set(Base.u32_to_le_bytes(1), 4);
        data.set(Base.address_to_bytes(authority_address), 8);
        data.set(Base.address_to_bytes(nonce), 40);
        data.set(Base.u64_to_le_bytes(5000), 72);
    }
    return data;
}


// Puts a nonce account at the nonce account address of wallet_address in mock, with authority_address as authority
// (wallet_address if not given) and a new random nonce value, which it returns
function set_nonce_account(mock, wallet_address, authority_address, version)
{
    let nonce = random_address();
    mock.accounts.set(Base.get_nonce_account_address(wallet_address),
                      { lamports : RENT_EXEMPT_MINIMUM, owner : Base.g_system_program_address,
                        data : nonce_account_data(authority_address || wallet_address, nonce, version) });
    return nonce;
}


// Returns a callback signer for user_signer's address, which records in calls the arguments that its callback is
// given, and signs with user_signer
function recording_signer(user_signer, calls)
{
    return SDK.create_callback_signer(user_signer.address, async (transaction_base64, abort_signal, lifetime) => {
        calls.push({ transaction_base64, abort_signal, lifetime });
        let transaction = Kit.getTransactionDecoder().decode(Buffer.from(transaction_base64, "base64"));
        return (await user_signer.signTransactions([ transaction ]))[0][user_signer.address];
    });
}


// Returns the result of promise, or throws if it takes more than 10 seconds (as it would if, for example, a signer
// were left waiting by an expiry that was never noticed)
function within_time_limit(description, promise)
{
    let timer;
    let timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(description + " did not finish within 10 seconds")), 10000);
    });
    return Promise.race([ promise, timeout ]).finally(() => clearTimeout(timer));
}


// Expects call to throw an error including message_part, having sent nothing on mock
async function check_rejects(description, mock, call, message_part)
{
    try {
        await call();
        results.check(description, false, "did not throw");
    }
    catch (error) {
        results.check(description, error.message.includes(message_part),
                      "threw \"" + error.message + "\", expected a message including \"" + message_part + "\"");
    }
    results.check(description + ": nothing is sent", mock.sent.length == 0);
}


// Expects call to throw an error including message_part (without checking what was sent, for when another
// transaction is in progress)
async function check_rejects_pending(description, call, message_part)
{
    try {
        await call();
        results.check(description, false, "did not throw");
    }
    catch (error) {
        results.check(description, error.message.includes(message_part),
                      "threw \"" + error.message + "\", expected a message including \"" + message_part + "\"");
    }
}


async function main()
{
    // A block and an entry, decoded by the Block and Entry classes from random account data, which also checks
    // that the classes decode as the base decoders do
    let block_data = random_bytes(96);
    let entry_data = random_bytes(3264);
    entry_data[304] = 3;
    let block = new SDK.Block(null, random_address(), block_data);
    let entry = new SDK.Entry(block, random_address(), entry_data);
    let decoded_block = Base.decode_block(block_data);
    let decoded_entry = Base.decode_entry(entry_data);
    results.check("Block holds the fields of decode_block",
                  Object.keys(decoded_block).every((k) => to_json(block[k]) == to_json(decoded_block[k])));
    results.check("Entry holds the fields of decode_entry",
                  Object.keys(decoded_entry).every((k) => to_json(entry[k]) == to_json(decoded_entry[k])));

    // The wallets' key pairs, with @solana/kit signers for them
    let user_key_pair = make_key_pair();
    let other_key_pair = make_key_pair();
    let admin_signer = await Kit.generateKeyPairSigner();
    let user_signer = await Kit.createKeyPairSignerFromBytes(user_key_pair.bytes);
    let other_signer = await Kit.createKeyPairSignerFromBytes(other_key_pair.bytes);
    results.check("a key pair's @solana/kit signer has its address", user_signer.address == user_key_pair.address);
    let user = user_signer.address;
    let other = other_signer.address;
    let stake = random_address();
    const T = Base.WithdrawExcessAccountType;


    // Each transaction method ----------------------------------------------------------------------------------------

    // [ description, signer, call(wallet, signer), the builder's instruction ]; the withdraw_excess methods are the
    // admin's, so their signer is the admin's, whose address the mock program state must hold
    let admin_mock_address = admin_signer.address;
    let methods = [
        [ "buy_entry", user_signer, (w, s) => w.buy_entry(entry, 123456789n, s),
          Base.make_buy_instruction(entry, 123456789n, user, ADMIN) ],
        [ "refund_entry", user_signer, (w, s) => w.refund_entry(entry, s), Base.make_refund_instruction(entry, user) ],
        [ "bid_on_entry", user_signer, (w, s) => w.bid_on_entry(entry, 1000n, 2000n, s),
          Base.make_bid_instruction(entry, 1000n, 2000n, user) ],
        [ "bid_on_entry (raise_own_bid)", user_signer, (w, s) => w.bid_on_entry(entry, 1000n, 2000n, s, true),
          Base.make_bid_instruction(entry, 1000n, 2000n, user, true) ],
        [ "claim_entry (won)", user_signer, (w, s) => w.claim_entry(entry, true, s),
          Base.make_settle_winning_bid_instruction(entry, user, ADMIN, user) ],
        [ "claim_entry (lost)", user_signer, (w, s) => w.claim_entry(entry, false, s),
          Base.make_claim_losing_instruction(entry, user) ],
        [ "bind_entry", user_signer, (w, s) => w.bind_entry(entry, stake, s),
          Base.make_bind_instruction(entry, stake, user) ],
        [ "release_entry", user_signer, (w, s) => w.release_entry(entry, s),
          Base.make_release_instruction(entry, user, false, false) ],
        [ "release_entry (no_ki_harvest)", user_signer, (w, s) => w.release_entry(entry, s, true, false),
          Base.make_release_instruction(entry, user, true, false) ],
        [ "release_entry (no_thaw)", user_signer, (w, s) => w.release_entry(entry, s, false, true),
          Base.make_release_instruction(entry, user, false, true) ],
        [ "thaw_entry", user_signer, (w, s) => w.thaw_entry(entry, s), Base.make_thaw_instruction(entry, user) ],
        [ "harvest_entry", user_signer, (w, s) => w.harvest_entry(entry, s),
          Base.make_harvest_instruction(entry, user) ],
        [ "level_up_entry", user_signer, (w, s) => w.level_up_entry(entry, "18446744073709551615", s),
          Base.make_level_up_instruction(entry, "18446744073709551615", user) ],
        [ "level_up_entry (minimum credits)", user_signer, (w, s) => w.level_up_entry(entry, 1000n, s, 25n),
          Base.make_level_up_instruction(entry, 1000n, user, 25n) ],
        [ "settle_winning_bid", other_signer, (w, s) => w.settle_winning_bid(entry, user, s),
          Base.make_settle_winning_bid_instruction(entry, user, ADMIN, other) ],
        [ "delegate", other_signer, (w, s) => w.delegate(entry, s), Base.make_delegate_instruction(entry) ],
        [ "update_epochs_bound", other_signer, (w, s) => w.update_epochs_bound(entry, s),
          Base.make_update_epochs_bound_instruction(entry) ],
        [ "measure_reward_rate", other_signer, (w, s) => w.measure_reward_rate(false, s),
          Base.make_measure_reward_rate_instruction(false) ],
        [ "measure_reward_rate (require measured)", other_signer, (w, s) => w.measure_reward_rate(true, s),
          Base.make_measure_reward_rate_instruction(true) ],
        [ "withdraw_excess (program state)", admin_signer, (w, s) => w.withdraw_excess(T.ProgramState, null, s),
          Base.make_withdraw_excess_instruction(T.ProgramState, null, admin_mock_address) ],
        [ "withdraw_excess (authority)", admin_signer, (w, s) => w.withdraw_excess(T.Authority, null, s),
          Base.make_withdraw_excess_instruction(T.Authority, null, admin_mock_address) ],
        [ "withdraw_excess (block)", admin_signer, (w, s) => w.withdraw_excess(T.Block, block, s),
          Base.make_withdraw_excess_instruction(T.Block, block, admin_mock_address) ],
        [ "withdraw_excess (entry)", admin_signer, (w, s) => w.withdraw_excess(T.Entry, entry, s),
          Base.make_withdraw_excess_instruction(T.Entry, entry, admin_mock_address) ],
        [ "withdraw_excess (whitelist)", admin_signer, (w, s) => w.withdraw_excess(T.Whitelist, block, s),
          Base.make_withdraw_excess_instruction(T.Whitelist, block, admin_mock_address) ]
    ];

    // The methods whose instructions have the Shinobi Systems vote account, on a cluster where another stands in for it
    const VOTE = random_address();
    methods.push(
        [ "bind_entry (other vote account)", user_signer, (w, s) => w.bind_entry(entry, stake, s),
          Base.make_bind_instruction(entry, stake, user, VOTE), VOTE ],
        [ "delegate (other vote account)", other_signer, (w, s) => w.delegate(entry, s),
          Base.make_delegate_instruction(entry, VOTE), VOTE ],
        [ "measure_reward_rate (other vote account)", other_signer, (w, s) => w.measure_reward_rate(true, s),
          Base.make_measure_reward_rate_instruction(true, VOTE), VOTE ]);

    for (let [ description, signer, call, instruction, vote_address ] of methods) {
        let mock = make_cluster();
        if (vote_address != null) {
            mock.cluster.shinobi_systems_vote_address = vote_address;
        }
        let signature;
        try {
            signature = await call(make_wallet(mock, signer.address), signer);
        }
        catch (error) {
            results.check(description, false, "threw " + error.message);
            continue;
        }
        if (!results.check(description + ": one transaction is sent", mock.sent.length == 1)) {
            continue;
        }
        let decoded = await decode_sent(mock.sent[0]);
        results.check(description + ": the wallet pays the fee", decoded.fee_payer == signer.address);
        results.check(description + ": the instruction is the builder's",
                      to_json(decoded.instruction) == to_json(expected_instruction(instruction, signer.address)),
                      "sent " + to_json(decoded.instruction).substring(0, 300));
        results.check(description + ": the signatures are valid", decoded.signatures_valid);
        results.check(description + ": the transaction's signature is returned", signature == decoded.signature);
    }


    // create_callback_signer -----------------------------------------------------------------------------------------

    // A key file for solxact, for the user's key pair
    let key_dir = fs.mkdtempSync(path.join(os.tmpdir(), "shinobi-sdk-js-wallet-"));
    let key_file = path.join(key_dir, "user.json");
    fs.writeFileSync(key_file, JSON.stringify([ ...user_key_pair.bytes ]));

    try {
        // The callback gets the transaction as base64, which a person would decode and sign with their own tools;
        // here, solxact signs it, and prints its signature (base58), which the callback returns
        let mock = make_cluster();
        let offered = [ ];
        let solxact_signer = SDK.create_callback_signer(user, async (transaction_base64, abort_signal) => {
            offered.push(transaction_base64);
            return execFileSync("sh", [ "-c", "base64 -d | solxact sign \"$0\" | solxact signature", key_file ],
                                { input : transaction_base64 }).toString();
        });
        let signature = await make_wallet(mock, user).thaw_entry(entry, solxact_signer);
        results.check("callback signer: the callback is given the transaction once", offered.length == 1);
        if (mock.sent.length == 1) {
            let decoded = await decode_sent(mock.sent[0]);
            results.check("callback signer: a signature made by solxact is used", decoded.signatures_valid &&
                          (signature == decoded.signature));
            results.check("callback signer: the transaction is the builder's",
                          to_json(decoded.instruction) ==
                          to_json(expected_instruction(Base.make_thaw_instruction(entry, user), user)));
            // What solxact decodes from the base64 given to the callback is that transaction
            let solxact_view = JSON.parse(execFileSync("sh", [ "-c", "base64 -d | solxact decode" ],
                                                       { input : offered[0] }).toString());
            results.check("callback signer: solxact decodes the transaction given to the callback",
                          (solxact_view.instructions.length == 1) &&
                          (Base.bytes_to_hex(solxact_view.instructions[0].data) == decoded.instruction.data) &&
                          (solxact_view.addresses.find((a) => a.fee_payer).address == user));
        }
        else {
            results.check("callback signer: one transaction is sent", false, mock.sent.length + " sent");
        }

        // A callback may return the signature as bytes
        mock = make_cluster();
        let bytes_signer = SDK.create_callback_signer(user, async (transaction_base64) => {
            let transaction = Kit.getTransactionDecoder().decode(Buffer.from(transaction_base64, "base64"));
            return (await user_signer.signTransactions([ transaction ]))[0][user];
        });
        await make_wallet(mock, user).thaw_entry(entry, bytes_signer);
        results.check("callback signer: a signature returned as bytes is used",
                      (mock.sent.length == 1) && (await decode_sent(mock.sent[0])).signatures_valid);

        // A signature by another key is rejected
        mock = make_cluster();
        let wrong_signer = SDK.create_callback_signer(user, async (transaction_base64) => {
            let transaction = Kit.getTransactionDecoder().decode(Buffer.from(transaction_base64, "base64"));
            let signature = await Kit.signBytes(other_signer.keyPair.privateKey, transaction.messageBytes);
            return Base.base58_encode(signature);
        });
        await check_rejects("callback signer: a signature by another key is rejected", mock,
                            () => make_wallet(mock, user).thaw_entry(entry, wrong_signer), "is not");

        // ... and does so itself, when used directly with @solana/kit, without Wallet
        let direct_message = Kit.pipe(
            Kit.createTransactionMessage({ version : "legacy" }),
            (m) => Kit.setTransactionMessageFeePayer(Kit.address(user), m),
            (m) => Kit.setTransactionMessageLifetimeUsingBlockhash({ blockhash : Kit.blockhash(random_address()),
                                                                     lastValidBlockHeight : 100n }, m),
            (m) => Kit.appendTransactionMessageInstruction(Base.make_thaw_instruction(entry, user), m));
        try {
            await wrong_signer.signTransactions([ Kit.compileTransaction(direct_message) ]);
            results.check("callback signer: rejects a signature by another key by itself", false, "did not throw");
        }
        catch (error) {
            results.check("callback signer: rejects a signature by another key by itself",
                          error.message.includes("is not " + user + "'s signature"), error.message);
        }

        // A signature of another transaction is rejected
        mock = make_cluster();
        let other_transaction_signer = SDK.create_callback_signer(user, async () => {
            return Base.base58_encode(await Kit.signBytes(user_signer.keyPair.privateKey, random_bytes(100)));
        });
        await check_rejects("callback signer: a signature of something else is rejected", mock,
                            () => make_wallet(mock, user).thaw_entry(entry, other_transaction_signer), "is not");

        // Something that is not a signature is rejected
        mock = make_cluster();
        let short_signer = SDK.create_callback_signer(user, async () => Base.base58_encode(random_bytes(63)));
        await check_rejects("callback signer: a 63 byte signature is rejected", mock,
                            () => make_wallet(mock, user).thaw_entry(entry, short_signer), "must be 64 bytes");

        // A callback declines to sign by throwing
        mock = make_cluster();
        let declining_signer = SDK.create_callback_signer(user, async () => {
            throw new Error("declined by the user");
        });
        await check_rejects("callback signer: declining to sign sends nothing", mock,
                            () => make_wallet(mock, user).thaw_entry(entry, declining_signer), "declined by the user");
    }
    finally {
        fs.rmSync(key_dir, { recursive : true, force : true });
    }


    // Expiry ---------------------------------------------------------------------------------------------------------

    // The first request for a signature waits until it is aborted, which happens when the block height passes the
    // blockhash's last valid block height; the transaction is then built again, with a new blockhash, and signed
    {
        let mock = make_cluster();
        let calls = [ ];
        let signer = SDK.create_callback_signer(user, async (transaction_base64, abort_signal) => {
            calls.push({ transaction_base64, abort_signal });
            if (calls.length == 1) {
                // The blockhash expires while this waits for a person to sign
                mock.set_block_height(101);
                return new Promise((resolve, reject) => {
                    abort_signal.addEventListener("abort", () => reject(abort_signal.reason));
                });
            }
            mock.set_block_height(60);
            let transaction = Kit.getTransactionDecoder().decode(Buffer.from(transaction_base64, "base64"));
            return (await user_signer.signTransactions([ transaction ]))[0][user];
        });
        try {
            await within_time_limit("signing after an expiry", make_wallet(mock, user).thaw_entry(entry, signer));
        }
        catch (error) {
            results.check("expiry: signing finishes", false, error.message);
        }
        results.check("expiry: the signer is asked again after its blockhash expires", calls.length == 2);
        results.check("expiry: the first request is aborted", (calls.length == 2) && calls[0].abort_signal.aborted);
        results.check("expiry: the second request has a new blockhash",
                      (mock.blockhashes.length == 2) && (mock.blockhashes[0] != mock.blockhashes[1]) &&
                      (calls.length == 2) && (calls[0].transaction_base64 != calls[1].transaction_base64));
        results.check("expiry: only the transaction with the new blockhash is sent",
                      (mock.sent.length == 1) &&
                      (Kit.getCompiledTransactionMessageDecoder().decode(
                          Kit.getTransactionDecoder().decode(mock.sent[0]).messageBytes).lifetimeToken ==
                       mock.blockhashes[1]));
    }

    // A signer that ignores the abort, and signs after the blockhash has expired, is asked again too
    {
        let mock = make_cluster();
        let count = 0;
        let signer = SDK.create_callback_signer(user, async (transaction_base64) => {
            count += 1;
            if (count == 1) {
                mock.set_block_height(101);
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            else {
                mock.set_block_height(60);
            }
            let transaction = Kit.getTransactionDecoder().decode(Buffer.from(transaction_base64, "base64"));
            return (await user_signer.signTransactions([ transaction ]))[0][user];
        });
        await make_wallet(mock, user).thaw_entry(entry, signer);
        results.check("expiry: a signature made after the blockhash expired is not sent",
                      (count == 2) && (mock.sent.length == 1) &&
                      (Kit.getCompiledTransactionMessageDecoder().decode(
                          Kit.getTransactionDecoder().decode(mock.sent[0]).messageBytes).lifetimeToken ==
                       mock.blockhashes[1]));
    }


    // Binding with SOL -----------------------------------------------------------------------------------------------

    // bind_entry_with_sol sends CreateAccountWithSeed and Initialize of the wallet's lowest free stake account number,
    // then Bind of that stake account, passing over an address that holds an account and one that holds only lamports
    // sent to it, and across the first group of addresses read at once (100)
    for (let [ description, taken, expected_index ] of [
        [ "with no stake account made from SOL yet", [ ], 0 ],
        [ "passing over an account, and lamports sent to an address", [ 0, 1 ], 2 ],
        [ "passing over the first 100 addresses", Array.from({ length : 100 }, (_, i) => i), 100 ]
    ]) {
        let mock = make_cluster();
        mock.accounts.set(user, { lamports : 5 * 1000000000, owner : Base.g_system_program_address,
                                  data : new Uint8Array(0) });
        for (let index of taken) {
            mock.accounts.set(Base.get_stake_account_address(user, index),
                              (index == 1) ? { lamports : 1, owner : Base.g_system_program_address,
                                               data : new Uint8Array(0) } :
                              { lamports : RENT_EXEMPT_MINIMUM, owner : Base.g_stake_program_address,
                                data : new Uint8Array(200) });
        }
        let wallet = make_wallet(mock, user);
        let made = await wallet.make_bind_with_sol_instructions(entry, 2 * 1000000000);
        let stake_address = Base.get_stake_account_address(user, expected_index);
        let expected = [ ...Base.make_create_stake_account_instructions(user, expected_index, 2000000000n,
                                                                        RENT_EXEMPT_MINIMUM),
                         Base.make_bind_instruction(entry, stake_address, user) ];
        results.check("make_bind_with_sol_instructions " + description + ": the terms",
                      (made.index == expected_index) && (made.stake_address == stake_address) &&
                      (made.stake_lamports == 2000000000n) &&
                      (made.rent_exempt_minimum == BigInt(RENT_EXEMPT_MINIMUM)) &&
                      (made.total_lamports == 2000000000n + BigInt(RENT_EXEMPT_MINIMUM)) &&
                      (made.minimum_delegation == BigInt(MINIMUM_DELEGATION)), to_json({ ...made, instructions : 0 }));
        let signature = await wallet.bind_entry_with_sol(entry, 2 * 1000000000, user_signer);
        let decoded = (mock.sent.length == 1) ? await decode_sent_message(mock.sent[0]) : null;
        results.check("bind_entry_with_sol " + description + ": sends the builders' instructions",
                      (decoded != null) &&
                      (to_json(decoded.instructions) == to_json(expected_instructions(expected, user))),
                      (decoded == null) ? "not sent" : to_json(decoded.instructions).substring(0, 400));
        results.check("bind_entry_with_sol " + description + ": the wallet alone signs, validly",
                      (decoded != null) && (decoded.fee_payer == user) && decoded.signatures_valid &&
                      (Kit.getTransactionDecoder().decode(mock.sent[0]).signatures[user] != null) &&
                      (Object.keys(Kit.getTransactionDecoder().decode(mock.sent[0]).signatures).length == 1) &&
                      (signature == Base.base58_encode(mock.sent[0].subarray(1, 65))));
    }
    {
        let mock = make_cluster();
        mock.accounts.set(user, { lamports : 5 * 1000000000, owner : Base.g_system_program_address,
                                  data : new Uint8Array(0) });
        await check_rejects("bind_entry_with_sol below the minimum delegation is refused", mock,
                            () => make_wallet(mock, user).bind_entry_with_sol(entry, MINIMUM_DELEGATION - 1,
                                                                              user_signer),
                            "The least that can be staked is 1 SOL");
        // Exactly the stake and the rent exempt minimum is enough (the fee is left to the cluster to refuse)
        await check_rejects("bind_entry_with_sol of more than the wallet holds is refused", mock,
                            () => make_wallet(mock, user).bind_entry_with_sol(entry, 5 * 1000000000 -
                                                                              RENT_EXEMPT_MINIMUM + 1, user_signer),
                            "The wallet holds 5 SOL");
        let made = await make_wallet(mock, user).make_bind_with_sol_instructions(entry, 5 * 1000000000 -
                                                                                 RENT_EXEMPT_MINIMUM);
        results.check("make_bind_with_sol_instructions of all that the wallet holds",
                      made.total_lamports == 5000000000n);
    }


    // How much a stake account lacks to be bound ---------------------------------------------------------------------

    {
        let mock = make_cluster();
        let wallet = make_wallet(mock, user);
        let stake_address = random_address();
        const ACTIVE = 0xffffffffffffffffn;
        // The least that a stake account must hold, except one that is active at Shinobi Systems.  Its own rent exempt
        // reserve counts, which here is not the current rent exempt minimum.
        const RESERVE = RENT_EXEMPT_MINIMUM + 1000;
        const NEEDED = RESERVE + MINIMUM_DELEGATION;

        // Puts a stake account in the mock cluster, in the layout of the stake program's StakeStateV2
        let set_stake = (state, lamports, voter, deactivation_epoch, owner = Base.g_stake_program_address) => {
            let data = Buffer.alloc(200);
            data.writeUInt32LE(state, 0);
            data.writeBigUInt64LE(BigInt(RESERVE), 4);
            if (voter != null) {
                Buffer.from(Base.base58_decode(voter)).copy(data, 124);
                data.writeBigUInt64LE(deactivation_epoch, 172);
            }
            mock.accounts.set(stake_address, { lamports, owner, data });
        };

        let shinobi = Base.g_shinobi_systems_vote_address;
        for (let [ description, state, lamports, voter, deactivation_epoch, expected ] of [
            [ "undelegated, exactly enough", 1, NEEDED, null, null, 0n ],
            [ "undelegated, one lamport short", 1, NEEDED - 1, null, null, 1n ],
            [ "active elsewhere, exactly enough", 2, NEEDED, other, ACTIVE, 0n ],
            [ "active elsewhere, short", 2, NEEDED - 500000000, other, ACTIVE, 500000000n ],
            [ "active at Shinobi Systems, any amount", 2, RESERVE + 1, shinobi, ACTIVE, 0n ],
            [ "deactivated at Shinobi Systems, short", 2, NEEDED - 7, shinobi, 5n, 7n ],
            [ "deactivated elsewhere, short", 2, NEEDED - 7, other, 5n, 7n ] ]) {
            set_stake(state, lamports, voter, deactivation_epoch);
            let shortfall = await wallet.get_bind_stake_shortfall(stake_address);
            results.check("get_bind_stake_shortfall: " + description, shortfall === expected, String(shortfall));
        }

        set_stake(0, NEEDED, null, null);
        await check_rejects("get_bind_stake_shortfall: uninitialized", mock,
                            () => wallet.get_bind_stake_shortfall(stake_address), "Not an initialized or delegated");
        set_stake(1, NEEDED, null, null, Base.g_system_program_address);
        await check_rejects("get_bind_stake_shortfall: not the stake program's", mock,
                            () => wallet.get_bind_stake_shortfall(stake_address), "Not an initialized or delegated");
        await check_rejects("get_bind_stake_shortfall: no account", mock,
                            () => wallet.get_bind_stake_shortfall(random_address()), "Not an initialized or delegated");
    }


    // Durable nonce --------------------------------------------------------------------------------------------------

    const SYSTEM = Base.g_system_program_address;
    const NONCE_ADDRESS = Base.get_nonce_account_address(user);
    const ADVANCE = Base.make_advance_nonce_account_instruction(NONCE_ADDRESS, user);
    const THAW = Base.make_thaw_instruction(entry, user);

    // fetch_nonce_account
    {
        let mock = make_cluster();
        let wallet = make_wallet(mock, user);
        results.check("fetch_nonce_account: the address is derived from the wallet's",
                      wallet.get_nonce_account_address() == NONCE_ADDRESS);
        results.check("fetch_nonce_account: null when there is no account",
                      (await wallet.fetch_nonce_account()) == null);

        let nonce = set_nonce_account(mock, user);
        let account = await wallet.fetch_nonce_account();
        results.check("fetch_nonce_account: decodes the wallet's nonce account",
                      (account != null) && (account.address == NONCE_ADDRESS) && account.usable &&
                      account.initialized && (account.version == Base.NONCE_VERSION_CURRENT) &&
                      (account.authority_address == user) && (account.nonce == nonce) &&
                      (account.lamports == BigInt(RENT_EXEMPT_MINIMUM)) && (account.lamports_per_signature == 5000n),
                      to_json(account));

        set_nonce_account(mock, user, other);
        account = await wallet.fetch_nonce_account();
        results.check("fetch_nonce_account: one with another authority is not usable",
                      (account != null) && account.initialized && !account.usable &&
                      (account.authority_address == other));

        set_nonce_account(mock, user, user, Base.NONCE_VERSION_LEGACY);
        account = await wallet.fetch_nonce_account();
        results.check("fetch_nonce_account: one of the legacy version is not usable",
                      (account != null) && !account.usable);

        mock.accounts.set(NONCE_ADDRESS, { lamports : 1000, owner : SYSTEM, data : new Uint8Array(0) });
        account = await wallet.fetch_nonce_account();
        results.check("fetch_nonce_account: an account that is not a nonce account is not usable",
                      (account != null) && !account.initialized && !account.usable && (account.lamports == 1000n));

        mock.accounts.set(NONCE_ADDRESS, { lamports : 1000, owner : random_address(),
                                           data : nonce_account_data(user, random_address()) });
        account = await wallet.fetch_nonce_account();
        results.check("fetch_nonce_account: an account of another program is not usable",
                      (account != null) && !account.initialized && !account.usable);
    }

    // A transaction of a wallet with a usable nonce account is made with the nonce, and needs no blockhash
    {
        let mock = make_cluster();
        let nonce = set_nonce_account(mock, user);
        let calls = [ ];
        let signature = await make_wallet(mock, user).thaw_entry(entry, recording_signer(user_signer, calls));
        results.check("nonce: the callback is told the transaction is made with the nonce",
                      (calls.length == 1) && (calls[0].lifetime != null) && (calls[0].lifetime.kind == "nonce") &&
                      (calls[0].lifetime.nonce == nonce) && (calls[0].lifetime.nonce_account_address == NONCE_ADDRESS),
                      (calls.length == 1) ? to_json(calls[0].lifetime) : (calls.length + " calls"));
        results.check("nonce: no blockhash is fetched", mock.blockhashes.length == 0);
        if (results.check("nonce: one transaction is sent", mock.sent.length == 1)) {
            let decoded = await decode_sent_message(mock.sent[0]);
            results.check("nonce: the transaction is made with the nonce value", decoded.lifetime_token == nonce);
            results.check("nonce: AdvanceNonceAccount, then the program's instruction",
                          to_json(decoded.instructions) == to_json(expected_instructions([ ADVANCE, THAW ], user)),
                          to_json(decoded.instructions).substring(0, 400));
            results.check("nonce: the wallet pays the fee", decoded.fee_payer == user);
            results.check("nonce: the signatures are valid", decoded.signatures_valid);
            results.check("nonce: the transaction's signature is returned",
                          signature == Base.base58_encode(mock.sent[0].subarray(1, 65)));
        }
    }

    // ... and solxact signs it as given, as a person signing offline would
    {
        let key_dir = fs.mkdtempSync(path.join(os.tmpdir(), "shinobi-sdk-js-wallet-"));
        let key_file = path.join(key_dir, "user.json");
        fs.writeFileSync(key_file, JSON.stringify([ ...user_key_pair.bytes ]));
        try {
            let mock = make_cluster();
            let nonce = set_nonce_account(mock, user);
            let solxact_signer = SDK.create_callback_signer(user, async (transaction_base64) => {
                return execFileSync("sh", [ "-c", "base64 -d | solxact sign \"$0\" | solxact signature", key_file ],
                                    { input : transaction_base64 }).toString();
            });
            await make_wallet(mock, user).thaw_entry(entry, solxact_signer);
            let decoded = (mock.sent.length == 1) ? await decode_sent_message(mock.sent[0]) : null;
            results.check("nonce: a signature made by solxact is used",
                          (decoded != null) && decoded.signatures_valid && (decoded.lifetime_token == nonce));
        }
        finally {
            fs.rmSync(key_dir, { recursive : true, force : true });
        }
    }

    // Without a usable nonce account, the callback is told the transaction is made with a blockhash, and when it
    // expires
    {
        let mock = make_cluster();
        let calls = [ ];
        await make_wallet(mock, user).thaw_entry(entry, recording_signer(user_signer, calls));
        results.check("nonce: without a nonce account, the callback is told of the blockhash and its expiry",
                      (calls.length == 1) && (calls[0].lifetime != null) && (calls[0].lifetime.kind == "blockhash") &&
                      (calls[0].lifetime.blockhash == mock.blockhashes[0]) &&
                      (calls[0].lifetime.last_valid_block_height === 100n),
                      (calls.length == 1) ? to_json(calls[0].lifetime) : (calls.length + " calls"));
    }

    // Each case in which the transaction is made with a blockhash despite a nonce account: [ description, setup of
    // the mock and wallet ]
    for (let [ description, setup ] of [
        [ "set_use_nonce(false)", (mock, wallet) => { set_nonce_account(mock, user); wallet.set_use_nonce(false); } ],
        [ "a nonce account with another authority", (mock) => set_nonce_account(mock, user, other) ],
        [ "a nonce account of the legacy version",
          (mock) => set_nonce_account(mock, user, user, Base.NONCE_VERSION_LEGACY) ],
        [ "an uninitialized nonce account",
          (mock) => mock.accounts.set(NONCE_ADDRESS, { lamports : RENT_EXEMPT_MINIMUM, owner : SYSTEM,
                                                       data : nonce_account_data(user, null, 1, false) }) ]
    ]) {
        let mock = make_cluster();
        let wallet = make_wallet(mock, user);
        setup(mock, wallet);
        await wallet.thaw_entry(entry, user_signer);
        let decoded = (mock.sent.length == 1) ? await decode_sent_message(mock.sent[0]) : null;
        results.check("nonce: with " + description + ", a blockhash is used",
                      (decoded != null) && (mock.blockhashes.length == 1) &&
                      (decoded.lifetime_token == mock.blockhashes[0]) &&
                      (to_json(decoded.instructions) == to_json(expected_instructions([ THAW ], user))));
    }
    results.check("nonce: set_use_nonce sets get_use_nonce",
                  (() => { let w = make_wallet(make_cluster(), user); w.set_use_nonce(false);
                           let off = w.get_use_nonce(); w.set_use_nonce(true); return !off && w.get_use_nonce(); })());

    // While one transaction waits to be signed with the nonce, another of the same wallet (even through another Wallet)
    // is made with a blockhash; once the first is sent, the nonce is used again
    {
        let mock = make_cluster();
        let nonce = set_nonce_account(mock, user);
        let release;
        let released = new Promise((resolve) => { release = resolve; });
        let first_calls = [ ];
        let waiting_signer = SDK.create_callback_signer(user, async (transaction_base64, abort_signal, lifetime) => {
            first_calls.push(lifetime);
            await released;
            let transaction = Kit.getTransactionDecoder().decode(Buffer.from(transaction_base64, "base64"));
            return (await user_signer.signTransactions([ transaction ]))[0][user];
        });
        let first = make_wallet(mock, user).thaw_entry(entry, waiting_signer);
        // Let the first transaction be built and given to its signer
        while (first_calls.length == 0) {
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        let second_calls = [ ];
        await make_wallet(mock, user).thaw_entry(entry, recording_signer(user_signer, second_calls));
        results.check("nonce: a second transaction while the nonce is in use is made with a blockhash",
                      (second_calls.length == 1) && (second_calls[0].lifetime.kind == "blockhash") &&
                      (mock.sent.length == 1));
        await check_rejects_pending("nonce: delete_nonce is refused while a transaction uses the nonce",
                                    () => make_wallet(mock, user).delete_nonce(user_signer), "waiting to be signed");
        release();
        await within_time_limit("the first transaction", first);
        results.check("nonce: the first transaction is made with the nonce",
                      (first_calls[0].kind == "nonce") && (mock.sent.length == 2) &&
                      ((await decode_sent_message(mock.sent[1])).lifetime_token == nonce));
        let third_calls = [ ];
        await make_wallet(mock, user).thaw_entry(entry, recording_signer(user_signer, third_calls));
        results.check("nonce: once the first is sent, the nonce is used again",
                      (third_calls.length == 1) && (third_calls[0].lifetime.kind == "nonce"));
    }

    // A nonce value that changes while the transaction waits to be signed aborts the signing, and the transaction is
    // built again with the new value
    {
        let mock = make_cluster();
        set_nonce_account(mock, user);
        let calls = [ ];
        let new_nonce;
        let signer = SDK.create_callback_signer(user, async (transaction_base64, abort_signal, lifetime) => {
            calls.push({ abort_signal, lifetime });
            if (calls.length == 1) {
                // Another transaction made with the nonce is processed while this waits for a person to sign
                new_nonce = set_nonce_account(mock, user);
                return new Promise((resolve, reject) => {
                    abort_signal.addEventListener("abort", () => reject(abort_signal.reason));
                });
            }
            let transaction = Kit.getTransactionDecoder().decode(Buffer.from(transaction_base64, "base64"));
            return (await user_signer.signTransactions([ transaction ]))[0][user];
        });
        try {
            await within_time_limit("signing after a nonce change", make_wallet(mock, user).thaw_entry(entry, signer));
        }
        catch (error) {
            results.check("nonce change: signing finishes", false, error.message);
        }
        results.check("nonce change: the first request is aborted",
                      (calls.length == 2) && calls[0].abort_signal.aborted);
        results.check("nonce change: the second request has the new nonce value",
                      (calls.length == 2) && (calls[1].lifetime.nonce == new_nonce));
        results.check("nonce change: only the transaction with the new nonce value is sent",
                      (mock.sent.length == 1) &&
                      ((await decode_sent_message(mock.sent[0])).lifetime_token == new_nonce));
    }

    // A nonce value that changes after the transaction is signed, but before it is sent, has it built and signed again
    {
        let mock = make_cluster();
        set_nonce_account(mock, user);
        let calls = [ ];
        let new_nonce;
        let signer = SDK.create_callback_signer(user, async (transaction_base64, abort_signal, lifetime) => {
            calls.push(lifetime);
            if (calls.length == 1) {
                new_nonce = set_nonce_account(mock, user);
            }
            let transaction = Kit.getTransactionDecoder().decode(Buffer.from(transaction_base64, "base64"));
            return (await user_signer.signTransactions([ transaction ]))[0][user];
        });
        let wallet = make_wallet(mock, user);
        // So that the change is not noticed while signing
        wallet.expiry_check_interval_ms = 1000000;
        await within_time_limit("signing after a late nonce change", wallet.thaw_entry(entry, signer));
        results.check("nonce change before sending: the transaction is signed again with the new nonce value",
                      (calls.length == 2) && (calls[1].nonce == new_nonce) && (mock.sent.length == 1) &&
                      ((await decode_sent_message(mock.sent[0])).lifetime_token == new_nonce));
    }

    // A transaction that fits with a blockhash, but would not with the nonce's instruction, is made with a blockhash
    {
        let mock = make_cluster();
        set_nonce_account(mock, user);
        let wallet = make_wallet(mock, user);
        let large = { programAddress : random_address(), accounts : [ ], data : random_bytes(1000) };
        await wallet.complete_tx(() => large, user_signer);
        let decoded = (mock.sent.length == 1) ? await decode_sent_message(mock.sent[0]) : null;
        results.check("nonce: a transaction too large with the nonce is made with a blockhash",
                      (decoded != null) && (decoded.lifetime_token == mock.blockhashes[0]) &&
                      (decoded.instructions.length == 1) && (mock.sent[0].length <= 1232) &&
                      (mock.sent[0].length + 100 > 1232), (mock.sent.length == 1) ? mock.sent[0].length : "not sent");
    }

    // create_nonce
    for (let [ description, existing, instructions ] of [
        [ "with no account", null,
          [ Base.make_create_account_with_seed_instruction(user, user, Base.NONCE_ACCOUNT_SEED, RENT_EXEMPT_MINIMUM,
                                                           Base.NONCE_ACCOUNT_SIZE, SYSTEM),
            Base.make_initialize_nonce_account_instruction(NONCE_ADDRESS, user) ] ],
        [ "with lamports sent to its address", { lamports : 1000, owner : SYSTEM, data : new Uint8Array(0) },
          [ Base.make_transfer_instruction(user, NONCE_ADDRESS, RENT_EXEMPT_MINIMUM - 1000),
            Base.make_allocate_with_seed_instruction(user, Base.NONCE_ACCOUNT_SEED, Base.NONCE_ACCOUNT_SIZE, SYSTEM),
            Base.make_initialize_nonce_account_instruction(NONCE_ADDRESS, user) ] ],
        [ "with more than its rent exempt minimum sent to its address",
          { lamports : RENT_EXEMPT_MINIMUM + 1, owner : SYSTEM, data : new Uint8Array(0) },
          [ Base.make_allocate_with_seed_instruction(user, Base.NONCE_ACCOUNT_SEED, Base.NONCE_ACCOUNT_SIZE, SYSTEM),
            Base.make_initialize_nonce_account_instruction(NONCE_ADDRESS, user) ] ],
        [ "with an uninitialized nonce account",
          { lamports : RENT_EXEMPT_MINIMUM, owner : SYSTEM, data : nonce_account_data(user, null, 1, false) },
          [ Base.make_initialize_nonce_account_instruction(NONCE_ADDRESS, user) ] ]
    ]) {
        let mock = make_cluster();
        if (existing != null) {
            mock.accounts.set(NONCE_ADDRESS, existing);
        }
        let signature = await make_wallet(mock, user).create_nonce(user_signer);
        let decoded = (mock.sent.length == 1) ? await decode_sent_message(mock.sent[0]) : null;
        results.check("create_nonce " + description + ": sends the builders' instructions",
                      (decoded != null) &&
                      (to_json(decoded.instructions) == to_json(expected_instructions(instructions, user))),
                      (decoded == null) ? "not sent" : to_json(decoded.instructions).substring(0, 400));
        results.check("create_nonce " + description + ": is made with a blockhash, validly signed",
                      (decoded != null) && (decoded.lifetime_token == mock.blockhashes[0]) &&
                      decoded.signatures_valid &&
                      (signature == Base.base58_encode(mock.sent[0].subarray(1, 65))));
    }
    {
        let mock = make_cluster();
        set_nonce_account(mock, user);
        await check_rejects("create_nonce when there is a nonce account is refused", mock,
                            () => make_wallet(mock, user).create_nonce(user_signer), "already has this nonce account");
        mock = make_cluster();
        mock.accounts.set(NONCE_ADDRESS, { lamports : 1000, owner : random_address(), data : new Uint8Array(10) });
        await check_rejects("create_nonce when another program's account is there is refused", mock,
                            () => make_wallet(mock, user).create_nonce(user_signer), "another program");
        mock = make_cluster();
        mock.accounts.set(NONCE_ADDRESS, { lamports : 1000, owner : SYSTEM, data : new Uint8Array(10) });
        await check_rejects("create_nonce when a system account with other data is there is refused", mock,
                            () => make_wallet(mock, user).create_nonce(user_signer), "not a nonce account");
    }

    // delete_nonce returns all of the nonce account's lamports to the wallet, in a transaction made with a blockhash
    // (a nonce cannot be used to close its own account)
    {
        let mock = make_cluster();
        set_nonce_account(mock, user);
        mock.accounts.get(NONCE_ADDRESS).lamports = RENT_EXEMPT_MINIMUM + 777;
        await make_wallet(mock, user).delete_nonce(user_signer);
        let decoded = (mock.sent.length == 1) ? await decode_sent_message(mock.sent[0]) : null;
        let withdraw = Base.make_withdraw_nonce_account_instruction(NONCE_ADDRESS, user, user,
                                                                    RENT_EXEMPT_MINIMUM + 777);
        results.check("delete_nonce: withdraws all of the nonce account's lamports to the wallet",
                      (decoded != null) && (to_json(decoded.instructions) == to_json(expected_instructions([ withdraw ],
                                                                                                           user))),
                      (decoded == null) ? "not sent" : to_json(decoded.instructions));
        results.check("delete_nonce: is made with a blockhash, validly signed",
                      (decoded != null) && (decoded.lifetime_token == mock.blockhashes[0]) && decoded.signatures_valid);

        mock = make_cluster();
        await check_rejects("delete_nonce with no nonce account is refused", mock,
                            () => make_wallet(mock, user).delete_nonce(user_signer), "no nonce account");
        mock = make_cluster();
        set_nonce_account(mock, user, other);
        await check_rejects("delete_nonce of a nonce account with another authority is refused", mock,
                            () => make_wallet(mock, user).delete_nonce(user_signer), "cannot be closed");
    }


    // Signers that cannot be used ------------------------------------------------------------------------------------

    // A modifying signer may sign, but not change, the transaction
    {
        let mock = make_cluster();
        let unchanged_signer = Object.freeze({
            address : user_signer.address,
            async modifyAndSignTransactions(transactions) {
                return Promise.all(transactions.map(async (t) => {
                    let signature = (await user_signer.signTransactions([ t ]))[0];
                    return Object.freeze({ ...t, signatures : Object.freeze({ ...t.signatures, ...signature }) });
                }));
            }
        });
        await make_wallet(mock, user).thaw_entry(entry, unchanged_signer);
        results.check("a modifying signer that does not change the transaction may sign it", mock.sent.length == 1);

        mock = make_cluster();
        let changing_signer = Object.freeze({
            address : user_signer.address,
            async modifyAndSignTransactions(transactions) {
                return Promise.all(transactions.map(async (t) => {
                    // Change the last byte of the message (the instruction data), and sign the changed message
                    let changed = Uint8Array.from(t.messageBytes);
                    changed[changed.length - 1] ^= 1;
                    let signature = await Kit.signBytes(user_signer.keyPair.privateKey, changed);
                    return Object.freeze({ messageBytes : changed,
                                           signatures : Object.freeze({ [user] : signature }) });
                }));
            }
        });
        await check_rejects("a signer that changes the transaction is refused", mock,
                            () => make_wallet(mock, user).thaw_entry(entry, changing_signer),
                            "changed the transaction");
    }

    {
        let mock = make_cluster();
        let invalid_signer = Object.freeze({
            address : user,
            async signTransactions(transactions) {
                return transactions.map(() => Object.freeze({ [user] : random_bytes(64) }));
            }
        });
        await check_rejects("a signer that returns an invalid signature is refused", mock,
                            () => make_wallet(mock, user).thaw_entry(entry, invalid_signer), "is not valid");
    }

    {
        let mock = make_cluster();
        await check_rejects("a signer that is not the wallet's is refused", mock,
                            () => make_wallet(mock, user).thaw_entry(entry, other_signer),
                            "is not the wallet's address");
        await check_rejects("no signer is refused", mock, () => make_wallet(mock, user).thaw_entry(entry, null),
                            "A signer is required");
        let sending_signer = Object.freeze({ address : user, async signAndSendTransactions() { return [ ]; } });
        await check_rejects("a sending signer is refused", mock,
                            () => make_wallet(mock, user).thaw_entry(entry, sending_signer),
                            "TransactionPartialSigner");
    }

    // A transaction that the RPC server's simulation rejects is reported with the reason and the programs' logs, and
    // not sent again.  This is the error that an RPC server gives, as a real one gave it for a transfer that left an
    // account with too little for rent.
    {
        let mock = make_cluster({
            code : -32002,
            message : "Transaction simulation failed: Transaction results in an account (1) with insufficient funds " +
                "for rent",
            data : { accounts : null, err : { InsufficientFundsForRent : { account_index : 1 } },
                     innerInstructions : null,
                     logs : [ "Program 11111111111111111111111111111111 invoke [1]",
                              "Program 11111111111111111111111111111111 success" ],
                     replacementBlockhash : null, returnData : null, unitsConsumed : 150 }
        });
        try {
            await make_wallet(mock, user).thaw_entry(entry, user_signer);
            results.check("a failed simulation is reported", false, "did not throw");
        }
        catch (error) {
            results.check("a failed simulation is reported with its reason",
                          error.message.includes("insufficient funds for rent"), error.message);
            results.check("a failed simulation is reported with the programs' logs",
                          error.message.includes("Program 11111111111111111111111111111111 success"), error.message);
        }
        results.check("a failed simulation is not retried", mock.sent.length == 1, mock.sent.length + " sends");
    }

    // The wallet's address changing while a transaction is being signed abandons it
    {
        let mock = make_cluster();
        let wallet = make_wallet(mock, user);
        let changing_wallet_signer = SDK.create_callback_signer(user, async (transaction_base64) => {
            wallet.set_wallet_address(other);
            let transaction = Kit.getTransactionDecoder().decode(Buffer.from(transaction_base64, "base64"));
            return (await user_signer.signTransactions([ transaction ]))[0][user];
        });
        await check_rejects("a change of the wallet's address while signing abandons the transaction", mock,
                            () => wallet.thaw_entry(entry, changing_wallet_signer), "Wallet change");
    }

    // Without WebCrypto -----------------------------------------------------------------------------------------------

    // shinobi_immortals.js verifies signatures itself (with ed25519_verify of shinobi_immortals_base.js), so that it
    // does not need Ed25519 support in the Javascript runtime's WebCrypto.  With every WebCrypto operation made to
    // fail, a transaction signed by solxact through a callback signer must still be checked and sent, and an invalid
    // signature must still be caught.  This is done last, as the other tests use @solana/kit's key pair signers,
    // which do need WebCrypto.
    {
        let subtle = globalThis.crypto.subtle;
        let disabled = [ ];
        for (let name of [ "importKey", "exportKey", "generateKey", "sign", "verify", "digest" ]) {
            let original = subtle[name];
            subtle[name] = () => { throw new Error("WebCrypto is disabled by this test"); };
            disabled.push([ name, original ]);
        }

        // Make sure that WebCrypto really is unusable: @solana/kit itself cannot verify a signature
        let kit_failed = false;
        try {
            await Kit.getPublicKeyFromAddress(user);
        }
        catch (error) {
            kit_failed = true;
        }
        results.check("without WebCrypto: @solana/kit cannot use WebCrypto", kit_failed);

        let key_dir = fs.mkdtempSync(path.join(os.tmpdir(), "shinobi-sdk-js-wallet-"));
        let key_file = path.join(key_dir, "user.json");
        fs.writeFileSync(key_file, JSON.stringify([ ...user_key_pair.bytes ]));
        try {
            let mock = make_cluster();
            let solxact_signer = SDK.create_callback_signer(user, async (transaction_base64) => {
                return execFileSync("sh", [ "-c", "base64 -d | solxact sign \"$0\" | solxact signature", key_file ],
                                    { input : transaction_base64 }).toString();
            });
            let signature;
            try {
                signature = await make_wallet(mock, user).thaw_entry(entry, solxact_signer);
            }
            catch (error) {
                results.check("without WebCrypto: thaw_entry succeeds", false, "threw \"" + error.message + "\"");
            }
            let sent_signature = (mock.sent.length == 1) ? Base.base58_encode(mock.sent[0].subarray(1, 65)) : null;
            results.check("without WebCrypto: a transaction signed by solxact is sent",
                          (mock.sent.length == 1) && (signature == sent_signature), mock.sent.length + " sent");
            // The signature that was sent is valid (checked with Node's own ed25519, which is not WebCrypto)
            if (mock.sent.length == 1) {
                let transaction = Kit.getTransactionDecoder().decode(mock.sent[0]);
                results.check("without WebCrypto: the signature sent is valid",
                              crypto.verify(null, Buffer.from(transaction.messageBytes),
                                            crypto.createPublicKey({
                                                key : Buffer.concat([ Buffer.from("302a300506032b6570032100", "hex"),
                                                                      Buffer.from(Base.address_to_bytes(user)) ]),
                                                format : "der", type : "spki" }),
                                            Buffer.from(transaction.signatures[user])));
            }

            // An invalid signature is still caught
            mock = make_cluster();
            let bad_signer = SDK.create_callback_signer(user, async () => Base.base58_encode(random_bytes(64)));
            await check_rejects("without WebCrypto: an invalid signature is rejected", mock,
                                () => make_wallet(mock, user).thaw_entry(entry, bad_signer), "not " + user);
        }
        finally {
            fs.rmSync(key_dir, { recursive : true, force : true });
            for (let [ name, original ] of disabled) {
                subtle[name] = original;
            }
        }
    }

    results.finish();
}


main().then(() => process.exit(0)).catch((error) => {
    console.log("FAIL: " + results.name + ": " + error.stack);
    process.exit(1);
});
