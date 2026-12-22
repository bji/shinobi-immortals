#pragma once

#include "shinobi_immortals/block.h"
#include "inc/constants.h"
#include "shinobi_immortals/entry.h"
#include "util/util_rent.c"


// A cross-program invocation either succeeds or aborts the entire transaction with the invoked program's error;
// control never returns to this program on failure.  So functions here that do nothing but cross-program invocations
// return void, and functions that also do their own checks return only the errors of those checks.


// This is the type of data stored in a Solana token program mint account
typedef struct __attribute__((packed))
{
    /// Optional authority used to mint new tokens. The mint authority may only be provided during
    /// mint creation. If no mint authority is present then the mint has a fixed supply and no
    /// further tokens may be minted.
    uint32_t has_mint_authority;
    SolPubkey mint_authority;

    /// Total supply of tokens.
    uint64_t supply;

    /// Number of base 10 digits to the right of the decimal place.
    uint8_t decimals;

    /// Is `true` if this structure has been initialized
    bool is_initialized;

    /// Optional authority to freeze token accounts.
    uint32_t has_freeze_authority;
    SolPubkey freeze_authority;

} SolanaMintAccountData;


typedef enum
{
    SolanaTokenAccountState_Uninitialized  = 0,
    SolanaTokenAccountState_Initialized    = 1,
    SolanaTokenAccountState_Frozen         = 2
} SolanaTokenAccountState;

// This is the type of data stored in a Solana token program token account
typedef struct __attribute__((packed))
{
    /// The mint associated with this account
    SolPubkey mint;

    /// The owner of this account.
    SolPubkey owner;

    /// The amount of tokens this account holds.
    uint64_t amount;

    /// If `delegate` is `Some` then `delegated_amount` represents
    /// the amount authorized by the delegate
    uint32_t has_delegate;
    SolPubkey delegate;

    /// The account's state (one of the SolanaTokenAccountState values)
    uint8_t account_state;

    /// If has_is_native, this is a native token, and the value logs the rent-exempt reserve. An
    /// Account is required to be rent-exempt, so the value is used by the Processor to ensure that
    /// wrapped SOL accounts do not drop below this threshold.
    uint32_t has_is_native;
    uint64_t is_native;

    /// The amount delegated
    uint64_t delegated_amount;

    /// Optional authority to close the account.
    uint32_t has_close_authority;
    SolPubkey close_authority;

} SolanaTokenProgramTokenData;


typedef struct __attribute__((packed))
{
    uint8_t instruction_code; // 20 for InitializeMint2

    uint8_t decimals;

    SolPubkey mint_authority;

    uint8_t has_freeze_authority;
    SolPubkey freeze_authority;

} util_InitializeMint2Data;


typedef struct __attribute__((packed))
{
    uint8_t instruction_code; // 18 for InitializeAccount3

    SolPubkey owner;

} util_InitializeAccount3Data;


typedef struct __attribute__((packed))
{
    uint8_t instruction_code; // 7 for MintTo

    uint64_t amount;

} util_MintToData;


typedef struct __attribute__((packed))
{
    uint8_t instruction_code; // 6 for SetAuthority

    // 0 for MintTokens, 1 for FreezeAccount.  The SPL Token program encodes this as a single byte, and the optional
    // new authority that follows it as a single byte tag followed by the pubkey.
    uint8_t authority_type;

    uint8_t has_new_authority;
    SolPubkey new_authority;

} util_SetAuthorityData;


typedef struct __attribute__((packed))
{
    uint8_t instruction_code; // 3 for Transfer

    uint64_t amount;
} util_TransferData;


typedef struct __attribute__((packed))
{
    uint8_t instruction_code; // 8 for Burn

    uint64_t amount;
} util_BurnData;


// Returns true only if [token_account] is a token account of the mint [mint_pubkey] that has at least [minimum_amount]
// of tokens.  The token account must be in the Initialized state; if [allow_frozen] is true, then it may also be in
// the Frozen state.  The only token account that is ever frozen is one that holds the token of an entry that is bound
// (see freeze_token_account), or that was released with the no_thaw flag set and has not been thawed since (see
// user_thaw.c).  So only checks of an entry's token account that must accept one of those pass true for [allow_frozen].
static bool is_token_account(const SolAccountInfo *token_account, const SolPubkey *mint_pubkey, uint64_t minimum_amount,
                             bool allow_frozen)
{
    // token_account must be owned by the SPL-Token program
    if (!is_spl_token_program(token_account->owner)) {
        return false;
    }

    // token_account must be an SPL-token token account
    if (token_account->data_len != sizeof(SolanaTokenProgramTokenData)) {
        return false;
    }

    const SolanaTokenProgramTokenData *data = (SolanaTokenProgramTokenData *) token_account->data;

    // token_account must be for the correct mint
    if (!SolPubkey_same(&(data->mint), mint_pubkey)) {
        return false;
    }

    // token_account must have [minimum_amount] tokens
    if (data->amount < minimum_amount) {
        return false;
    }

    // token_account must be in the Initialized state, or the Frozen state if that is allowed
    return ((data->account_state == SolanaTokenAccountState_Initialized) ||
            (allow_frozen && (data->account_state == SolanaTokenAccountState_Frozen)));
}


// Returns true if [token_account], which must already have been verified by is_token_account or is_token_owner, is
// in the Frozen state
static bool is_token_account_frozen(const SolAccountInfo *token_account)
{
    return (((SolanaTokenProgramTokenData *) token_account->data)->account_state == SolanaTokenAccountState_Frozen);
}


// Returns true only if [token_account] is a token account of the mint [mint_pubkey] owned by [token_owner_key] and
// has at least [minimum_amount] of tokens.  See is_token_account for the meaning of [allow_frozen].
static bool is_token_owner(const SolAccountInfo *token_account, const SolPubkey *token_owner_key,
                           const SolPubkey *mint_pubkey, uint64_t minimum_amount, bool allow_frozen)
{
    // token_account must be a token account for the mint
    if (!is_token_account(token_account, mint_pubkey, minimum_amount, allow_frozen)) {
        return false;
    }

    // token_account must be owned by token_owner_account
    return SolPubkey_same(&(((SolanaTokenProgramTokenData *) token_account->data)->owner), token_owner_key);
}


// Creates a token mint with [authority_key] as its mint authority.  If [freeze_authority_key] is non-null, then it
// is the mint's freeze authority; otherwise the mint has no freeze authority, and so token accounts of the mint can
// never be frozen.
static uint64_t create_token_mint(SolAccountInfo *mint_account, const SolSignerSeed *mint_account_seeds,
                                  uint8_t mint_account_seed_count, const SolPubkey *authority_key,
                                  const SolPubkey *freeze_authority_key, const SolPubkey *funding_key,
                                  uint8_t decimals, const SolAccountInfo *transaction_accounts,
                                  int transaction_accounts_len)
{
    // First create the mint account, with owner as SPL-token program
    uint64_t funding_lamports = get_rent_exempt_minimum(sizeof(SolanaMintAccountData));

    uint64_t result = create_pda(mint_account, mint_account_seeds, mint_account_seed_count, funding_key,
                                 &(Constants.spl_token_program_pubkey), funding_lamports,
                                 sizeof(SolanaMintAccountData), transaction_accounts, transaction_accounts_len);
    if (result) {
        return result;
    }

    // Now initialize the mint account
    SolInstruction instruction;

    instruction.program_id = &(Constants.spl_token_program_pubkey);

    SolAccountMeta account_metas[] =
        // Only account to pass to InitializeMint2 is the mint account to initialize
        { { /* pubkey */ mint_account->key, /* is_writable */ true, /* is_signer */ false } };

    instruction.accounts = account_metas;
    instruction.account_len = ARRAY_LEN(account_metas);

    util_InitializeMint2Data data = {
        /* instruction_code */ 20,
        /* decimals */ decimals,
        /* mint_authority */ *authority_key,
        /* has_freeze_authority */ false
    };
    // The freeze authority is all zeroes from the initializer above unless one was provided
    if (freeze_authority_key) {
        data.has_freeze_authority = true;
        data.freeze_authority = *freeze_authority_key;
    }

    instruction.data = (uint8_t *) &data;
    instruction.data_len = sizeof(data);

    sol_invoke(&instruction, transaction_accounts, transaction_accounts_len);

    return 0;
}


// When this returns, the given token account will exist for the given mint with the given owner.  If that can't be
// made to happen, the Associated Token Account program's failure aborts the transaction.
static void create_associated_token_account_idempotent(const SolAccountInfo *token_account,
                                                       const SolPubkey *mint_key, const SolPubkey *owner_key,
                                                       const SolPubkey *funding_key,
                                                       const SolAccountInfo *transaction_accounts,
                                                       int transaction_accounts_len)
{
    // If it's already a token account for this user, then there's nothing more to do
    if ((*(token_account->lamports) > 0) &&
        !is_system_program(token_account->owner) &&
        is_token_owner(token_account, owner_key, mint_key, 0, false)) {
        return;
    }
    // Else, proceed to either creating it as a new account, or re-appropriating it from the system program

    // Otherwise the account didn't exist, or was owned by the system program, so create it using the Associated Token
    // Account program to create the token account
    SolInstruction instruction;

    instruction.program_id = &(Constants.spl_associated_token_account_program_pubkey);

    SolAccountMeta account_metas[] =
          ///   0. `[writeable,signer]` Funding account (must be a system account)
        { { /* pubkey */ (SolPubkey *) funding_key, /* is_writable */ true, /* is_signer */ true },
          ///   1. `[writeable]` Associated token account address to be created
          { /* pubkey */ (SolPubkey *) token_account->key, /* is_writable */ true, /* is_signer */ false },
          ///   2. `[]` Wallet address for the new associated token account
          { /* pubkey */ (SolPubkey *) owner_key, /* is_writable */ false, /* is_signer */ false },
          ///   3. `[]` The token mint for the new associated token account
          { /* pubkey */ (SolPubkey *) mint_key, /* is_writable */ false, /* is_signer */ false },
          ///   4. `[]` System program
          { /* pubkey */ &(Constants.system_program_pubkey), /* is_writable */ false, /* is_signer */ false },
          ///   5. `[]` SPL Token program
          { /* pubkey */ &(Constants.spl_token_program_pubkey), /* is_writable */ false, /* is_signer */ false } };

    instruction.accounts = account_metas;
    instruction.account_len = ARRAY_LEN(account_metas);

    // CreateIdempotent instruction
    uint8_t one = 1;
    instruction.data = &one;
    instruction.data_len = sizeof(one);

    sol_invoke(&instruction, transaction_accounts, transaction_accounts_len);
}


static uint64_t create_pda_token_account_idempotent(SolAccountInfo *token_account, const SolPubkey *mint_key,
                                                    const SolPubkey *owner_key, const SolPubkey *funding_key,
                                                    const SolSignerSeed *seeds, int seeds_count,
                                                    const SolAccountInfo *transaction_accounts,
                                                    int transaction_accounts_len)
{
    // If it's already a token account for this user, then there's nothing more to do
    if ((*(token_account->lamports) > 0) &&
        !is_system_program(token_account->owner) &&
        is_token_owner(token_account, owner_key, mint_key, 0, false)) {
        return 0;
    }
    // Else, proceed to either creating it as a new account, or re-appropriating it from the system program

    // Create PDA
    uint64_t ret = create_pda(token_account, seeds, seeds_count, funding_key, &(Constants.spl_token_program_pubkey),
                              get_rent_exempt_minimum(sizeof(SolanaTokenProgramTokenData)),
                              sizeof(SolanaTokenProgramTokenData), transaction_accounts, transaction_accounts_len);
    if (ret) {
        return ret;
    }

    SolInstruction instruction;

    instruction.program_id = &(Constants.spl_token_program_pubkey);

    SolAccountMeta account_metas[] =
          ///   0. `[writable]`  The account to initialize.
        { { /* pubkey */ token_account->key, /* is_writable */ true, /* is_signer */ false },
          ///   1. `[]` The mint this account will be associated with.
          { /* pubkey */ (SolPubkey *) mint_key, /* is_writable */ false, /* is_signer */ false } };

    instruction.accounts = account_metas;
    instruction.account_len = ARRAY_LEN(account_metas);

    util_InitializeAccount3Data data =
        {
            18, // instruction_code, 18 for InitializeAccount3
            *owner_key, // owner.  The funding account only pays for the account; it does not own it.
        };

    instruction.data = (uint8_t *) &data;
    instruction.data_len = sizeof(data);

    sol_invoke(&instruction, transaction_accounts, transaction_accounts_len);

    return 0;
}


static void mint_tokens(const SolPubkey *mint_key, const SolPubkey *token_key, uint64_t amount,
                        const SolAccountInfo *transaction_accounts, int transaction_accounts_len)
{
    SolInstruction instruction;

    instruction.program_id = &(Constants.spl_token_program_pubkey);

    SolAccountMeta account_metas[] =
          ///   0. `[writable]` The mint.
        { { /* pubkey */ (SolPubkey *) mint_key, /* is_writable */ true, /* is_signer */ false },
          ///   1. `[writable]` The account to mint tokens to.
          { /* pubkey */ (SolPubkey *) token_key, /* is_writable */ true, /* is_signer */ false },
          ///   2. `[signer]` The mint's minting authority.
          { /* pubkey */ &(Constants.authority_pubkey), /* is_writable */ false, /* is_signer */ true } };

    instruction.accounts = account_metas;
    instruction.account_len = ARRAY_LEN(account_metas);

    util_MintToData data = {
        /* instruction_code */ 7,
        /* amount */ amount
    };

    instruction.data = (uint8_t *) &data;
    instruction.data_len = sizeof(data);

    // Must invoke with signed authority account
    const uint8_t *seed_bytes = (uint8_t *) Constants.authority_seed_bytes;
    SolSignerSeed seed = { seed_bytes, sizeof(Constants.authority_seed_bytes) };
    SolSignerSeeds signer_seeds = { &seed, 1 };

    sol_invoke_signed(&instruction, transaction_accounts, transaction_accounts_len, &signer_seeds, 1);
}


static void revoke_mint_authority(const SolPubkey *mint_key, const SolPubkey *authority_key,
                                  const SolAccountInfo *transaction_accounts, int transaction_accounts_len)
{

    SolInstruction instruction;
    instruction.program_id = &(Constants.spl_token_program_pubkey);

    SolAccountMeta account_metas[] =
          ///   0. `[writable]` The mint or account to change the authority of.
        { { /* pubkey */ (SolPubkey *) mint_key, /* is_writable */ true, /* is_signer */ false },
          ///   1. `[signer]` The current authority of the mint or account.
          { /* pubkey */ (SolPubkey *) authority_key, /* is_writable */ false, /* is_signer */ true } };

    instruction.accounts = account_metas;
    instruction.account_len = ARRAY_LEN(account_metas);

    util_SetAuthorityData data = {
        /* instruction_code */ 6,
        /* authority_type */ 0, // MintTokens
        /* has_new_authority */ false,
        /* new_authority */ Constants.system_program_pubkey
    };

    instruction.data = (uint8_t *) &data;
    instruction.data_len = sizeof(data);

    // Must invoke with signed authority account
    const uint8_t *seed_bytes = Constants.authority_seed_bytes;
    SolSignerSeed seed = { seed_bytes, sizeof(Constants.authority_seed_bytes) };
    SolSignerSeeds signer_seeds = { &seed, 1 };

    sol_invoke_signed(&instruction, transaction_accounts, transaction_accounts_len, &signer_seeds, 1);
}


// Freezes (if [freeze] is true) or thaws (if it is false) the token account [token_key] of the mint [mint_key], using
// the program authority, which must be the freeze authority of the mint.  The SPL Token program fails, aborting the
// transaction, if the token account is already in the requested state.
static void freeze_or_thaw_token_account(const SolPubkey *token_key, const SolPubkey *mint_key, bool freeze,
                                         const SolAccountInfo *transaction_accounts, int transaction_accounts_len)
{
    SolInstruction instruction;

    instruction.program_id = &(Constants.spl_token_program_pubkey);

    SolAccountMeta account_metas[] =
          ///   0. `[writable]` The account to freeze or thaw.
        { { /* pubkey */ (SolPubkey *) token_key, /* is_writable */ true, /* is_signer */ false },
          ///   1. `[]` The token mint.
          { /* pubkey */ (SolPubkey *) mint_key, /* is_writable */ false, /* is_signer */ false },
          ///   2. `[signer]` The mint freeze authority.
          { /* pubkey */ &(Constants.authority_pubkey), /* is_writable */ false, /* is_signer */ true } };

    instruction.accounts = account_metas;
    instruction.account_len = ARRAY_LEN(account_metas);

    // FreezeAccount is 10, ThawAccount is 11; neither takes any other data
    uint8_t data = freeze ? 10 : 11;

    instruction.data = &data;
    instruction.data_len = sizeof(data);

    // Must invoke with signed authority account
    const uint8_t *seed_bytes = Constants.authority_seed_bytes;
    SolSignerSeed seed = { seed_bytes, sizeof(Constants.authority_seed_bytes) };
    SolSignerSeeds signer_seeds = { &seed, 1 };

    sol_invoke_signed(&instruction, transaction_accounts, transaction_accounts_len, &signer_seeds, 1);
}


// Freezes the token account that holds an entry's token.  This is done for as long as a stake account is bound to
// the entry (i.e. for as long as this program holds the authorities of a stake account on behalf of the token's
// owner).  A frozen token account cannot have its tokens transferred or burned, cannot be closed, and cannot have
// its owner changed, by its owner or by any delegate.  This ensures that:
// - The token cannot be burned, or sent somewhere that nobody can sign for, while a stake account is held for it,
//   either of which would leave the stake account locked in this program forever; and
// - The token cannot be sold or given away with a stake account attached to it.  An entry must be released, which
//   returns the stake account to the token's current owner, before its token can change hands.
static void freeze_token_account(const SolPubkey *token_key, const SolPubkey *mint_key,
                                 const SolAccountInfo *transaction_accounts, int transaction_accounts_len)
{
    freeze_or_thaw_token_account(token_key, mint_key, true, transaction_accounts, transaction_accounts_len);
}


// Thaws a token account that was frozen by freeze_token_account, which is done when the entry's stake account is
// returned to the token's owner
static void thaw_token_account(const SolPubkey *token_key, const SolPubkey *mint_key,
                               const SolAccountInfo *transaction_accounts, int transaction_accounts_len)
{
    freeze_or_thaw_token_account(token_key, mint_key, false, transaction_accounts, transaction_accounts_len);
}


// Passes the freeze authority of the mint [mint_key] from the program authority to [new_authority_key].  After this,
// this program can no longer freeze or thaw token accounts of the mint.
static void set_mint_freeze_authority(const SolPubkey *mint_key, const SolPubkey *new_authority_key,
                                      const SolAccountInfo *transaction_accounts, int transaction_accounts_len)
{
    SolInstruction instruction;

    instruction.program_id = &(Constants.spl_token_program_pubkey);

    SolAccountMeta account_metas[] =
          ///   0. `[writable]` The mint or account to change the authority of.
        { { /* pubkey */ (SolPubkey *) mint_key, /* is_writable */ true, /* is_signer */ false },
          ///   1. `[signer]` The current authority of the mint or account.
          { /* pubkey */ &(Constants.authority_pubkey), /* is_writable */ false, /* is_signer */ true } };

    instruction.accounts = account_metas;
    instruction.account_len = ARRAY_LEN(account_metas);

    util_SetAuthorityData data = {
        /* instruction_code */ 6,
        /* authority_type */ 1, // FreezeAccount
        /* has_new_authority */ true,
        /* new_authority */ *new_authority_key
    };

    instruction.data = (uint8_t *) &data;
    instruction.data_len = sizeof(data);

    // Must invoke with signed authority account
    const uint8_t *seed_bytes = Constants.authority_seed_bytes;
    SolSignerSeed seed = { seed_bytes, sizeof(Constants.authority_seed_bytes) };
    SolSignerSeeds signer_seeds = { &seed, 1 };

    sol_invoke_signed(&instruction, transaction_accounts, transaction_accounts_len, &signer_seeds, 1);
}


// Transfers entry token account to a destination
static void transfer_entry_token(const SI_Entry *entry, const SolAccountInfo *token_destination,
                                 const SolAccountInfo *transaction_accounts, int transaction_accounts_len)
{
    SolInstruction instruction;

    instruction.program_id = &(Constants.spl_token_program_pubkey);

    SolAccountMeta account_metas[] =
          ///   0. `[writable]` The source account.
        { { (SolPubkey *) &(entry->token_pubkey), true, false },
          ///   1. `[writable]` The destination account.
          { (SolPubkey *) token_destination->key, /* is_writable */ true, /* is_signer */ false },
          ///   2. `[signer]` The source account's owner/delegate, which since this is a token owned by the
          //                  entry, the owner is the authority account
          { &(Constants.authority_pubkey), /* is_writable */ false, /* is_signer */ true } };

    instruction.accounts = account_metas;
    instruction.account_len = ARRAY_LEN(account_metas);

    util_TransferData data = {
        /* instruction_code */ 3,
        /* amount */ 1
    };

    instruction.data = (uint8_t *) &data;
    instruction.data_len = sizeof(data);

    // Must invoke with signed authority account
    const uint8_t *seed_bytes = Constants.authority_seed_bytes;
    SolSignerSeed seed = { seed_bytes, sizeof(Constants.authority_seed_bytes) };
    SolSignerSeeds signer_seeds = { &seed, 1 };

    sol_invoke_signed(&instruction, transaction_accounts, transaction_accounts_len, &signer_seeds, 1);
}


static void close_token_account(const SolPubkey *token_pubkey, const SolPubkey *owner_pubkey,
                                const SolPubkey *lamports_destination_key,
                                const SolAccountInfo *transaction_accounts, int transaction_accounts_len)
{
    SolInstruction instruction;

    instruction.program_id = &(Constants.spl_token_program_pubkey);

    SolAccountMeta account_metas[] =
          ///   0. `[writable]` The account to close.
        { { (SolPubkey *) token_pubkey, /* is_writable */ true, /* is_signer */ false },
          ///   1. `[writable]` The destination account.
          { (SolPubkey *) lamports_destination_key, /* is_writable */ true, /* is_signer */ false },
          ///   2. `[signer]` The owner/delegate of the account to close, which since this is a token owned by the
          //                  entry, the owner is the authority account
          { (SolPubkey *) owner_pubkey, /* is_writable */ false, /* is_signer */ true } };

    instruction.accounts = account_metas;
    instruction.account_len = ARRAY_LEN(account_metas);

    uint8_t data = 9; // CloseAccount

    instruction.data = &data;
    instruction.data_len = sizeof(data);

    // Must invoke with signed authority account
    const uint8_t *seed_bytes = Constants.authority_seed_bytes;
    SolSignerSeed seed = { seed_bytes, sizeof(Constants.authority_seed_bytes) };
    SolSignerSeeds signer_seeds = { &seed, 1 };

    sol_invoke_signed(&instruction, transaction_accounts, transaction_accounts_len, &signer_seeds, 1);
}


// Closes an empty token account and transfers the lamports to a destination account
static void close_entry_token(const SI_Entry *entry, const SolPubkey *lamports_destination_key,
                              const SolAccountInfo *transaction_accounts, int transaction_accounts_len)
{
    close_token_account(&(entry->token_pubkey), &(Constants.authority_pubkey), lamports_destination_key,
                        transaction_accounts, transaction_accounts_len);
}


// Burns tokens
static void burn_tokens(const SolPubkey *token_account_key, const SolPubkey *token_owner_account_key,
                        const SolPubkey *mint_key, uint64_t to_burn,
                        const SolAccountInfo *transaction_accounts, int transaction_accounts_len)
{
    SolInstruction instruction;

    instruction.program_id = &(Constants.spl_token_program_pubkey);

    SolAccountMeta account_metas[] =
          ///   0. `[writable]` The account to burn from.
        { { (SolPubkey *) token_account_key, /* is_writable */ true, /* is_signer */ false },
          ///   1. `[writable]` The token mint.
          { (SolPubkey *) mint_key, /* is_writable */ true, /* is_signer */ false },
          ///   2. `[signer]` The account's owner/delegate.
          { (SolPubkey *) token_owner_account_key, /* is_writable */ false, /* is_signer */ true } };

    instruction.accounts = account_metas;
    instruction.account_len = ARRAY_LEN(account_metas);

    util_BurnData data = {
        /* instruction code */ 8,
        /* amount */ to_burn
    };

    instruction.data = (uint8_t *) &data;
    instruction.data_len = sizeof(data);

    sol_invoke(&instruction, transaction_accounts, transaction_accounts_len);
}
