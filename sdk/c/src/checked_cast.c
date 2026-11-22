// The implementation of shinobi_immortals/checked_cast.h, which documents each of its functions

#include "shinobi_immortals/checked_cast.h"
#include "shinobi_immortals/id.h"
#include "shinobi_immortals/state.h"


// Checked casts of the program's accounts' data to their account types, and verification of Immortals.
//
// Only the program that owns an account can change its data.  So an account that is owned by the Shinobi Immortals
// program, and whose account type (its first field) is that of an entry, was written as an entry by the program itself,
// and only the program creates entries, each at its own program derived address.  That is all that is needed to trust
// an entry: checking its address as well would cost a program derived address derivation, and add nothing.  The
// SI_checked_cast_ functions check exactly the owner, the account type, and the size of the data (which must be exactly
// that of the account type, as the program requires), and its alignment.
//
// Each takes the parts of an account (its owner, and its data and the length of its data), so that it can be used on
// chain or off.  On chain, the SI_checked_cast_..._account functions take a SolAccountInfo instead.  Each returns the
// account's data, in place (nothing is copied), as a pointer to the account type; or returns 0 (null) if the account
// is not one.  Each sets [*error] to SI_CheckedCastError_None, or to the reason that the account is not one; [error]
// can be 0 (null) if the reason is not needed.  The data must be aligned for the account type, as account data passed
// to a program always is (a client that has fetched an account's data must keep it suitably aligned).


// Copies [length] bytes from [source] to [destination], which must not overlap
static void copy_bytes(void *destination, const void *source, uint64_t length)
{
    uint8_t *d = (uint8_t *) destination;
    const uint8_t *s = (const uint8_t *) source;

    while (length--) {
        *d++ = *s++;
    }
}


// Checks the data of an account that is to be an account of the type [account_type], whose data is [size] bytes long,
// aligned to [align].  Every account begins with its 4 byte account type.
static SI_CheckedCastError check_account_data(const uint8_t *data, uint64_t data_len, uint64_t size, uint64_t align,
                                              SI_AccountType account_type)
{
    if (data_len != size) {
        return SI_CheckedCastError_WrongSize;
    }
    uint32_t type = ((uint32_t) data[0]) | (((uint32_t) data[1]) << 8) | (((uint32_t) data[2]) << 16) |
        (((uint32_t) data[3]) << 24);
    if (type != (uint32_t) account_type) {
        return SI_CheckedCastError_WrongAccountType;
    }
    if (((uint64_t) (size_t) data) % align) {
        return SI_CheckedCastError_Misaligned;
    }
    return SI_CheckedCastError_None;
}


// Sets [*error] to [result], if [error] is not 0, and returns [data] if [result] is SI_CheckedCastError_None, or 0 if
// not
static const void *cast_result(SI_CheckedCastError result, const uint8_t *data, SI_CheckedCastError *error)
{
    if (error) {
        *error = result;
    }

    return (result == SI_CheckedCastError_None) ? data : 0;
}


// Defines the checked cast of one account type, SI_checked_cast_<name>, which checks the account's owner, and its data
// and the length of its data, and returns the data as the account type.  Each account type but the block is of a
// fixed size; a block is followed by its entries_added_bitmap, whose size depends on the block's number of entries.
#define SI_DEFINE_CHECKED_CAST(name, type, account_type, size_expression)                                             \
    const type *SI_checked_cast_##name(const SolPubkey *owner, const uint8_t *data, uint64_t data_len,                \
                                       SI_CheckedCastError *error)                                                    \
    {                                                                                                                 \
        SI_CheckedCastError result;                                                                                   \
        if (!SI_is_program_id(owner)) {                                                                               \
            result = SI_CheckedCastError_WrongOwner;                                                                  \
        }                                                                                                             \
        else if (data_len < sizeof(type)) {                                                                           \
            result = SI_CheckedCastError_WrongSize;                                                                   \
        }                                                                                                             \
        else {                                                                                                        \
            result = check_account_data(data, data_len, (size_expression), _Alignof(type), (account_type));           \
        }                                                                                                             \
        return (const type *) cast_result(result, data, error);                                                       \
    }

SI_DEFINE_CHECKED_CAST(program_state, SI_ProgramState, SI_AccountType_ProgramState, sizeof(SI_ProgramState))
SI_DEFINE_CHECKED_CAST(authority, SI_Authority, SI_AccountType_Authority, sizeof(SI_Authority))
SI_DEFINE_CHECKED_CAST(block, SI_Block, SI_AccountType_Block,
                       SI_compute_block_size(((const SI_Block *) data)->config.total_entry_count))
SI_DEFINE_CHECKED_CAST(entry, SI_Entry, SI_AccountType_Entry, sizeof(SI_Entry))
SI_DEFINE_CHECKED_CAST(bid, SI_Bid, SI_AccountType_Bid, sizeof(SI_Bid))
SI_DEFINE_CHECKED_CAST(whitelist, SI_Whitelist, SI_AccountType_Whitelist, sizeof(SI_Whitelist))


// Token accounts ------------------------------------------------------------------------------------------------------
//
// Verification reads the token account that holds an Immortal's token, which is an account of the SPL Token program,
// not of the Shinobi Immortals program.  This reads just the fields that verification needs, so that the SDK needs no
// SPL Token library.

// The size of an SPL Token account's data
#define TOKEN_ACCOUNT_LEN 165

// The fields of an SPL Token account that verification needs
typedef struct
{
    // The mint of the tokens that the account holds
    SolPubkey mint;

    // The wallet that owns the account
    SolPubkey owner;

    // The number of tokens held
    uint64_t amount;

} TokenAccount;


// Reads the fields of an SPL Token account into [result], after checking that it is owned by the SPL Token program
// ([owner] is the account's owner) and is an initialized token account (frozen or not).  The layout is that of the
// SPL Token program's Account: the mint (bytes 0 to 31), the owner (32 to 63), the amount (64 to 71, little-endian), a
// delegate (72 to 107), and the state (byte 108: 0 uninitialized, 1 initialized, 2 frozen), in 165 bytes in all.
static SI_CheckedCastError read_token_account(const SolPubkey *owner, const uint8_t *data, uint64_t data_len,
                                              TokenAccount *result)
{
    const SolPubkey spl_token_program = { SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY };

    if (!SI_pubkey_same(owner, &spl_token_program)) {
        return SI_CheckedCastError_WrongOwner;
    }

    // A token account is exactly this size; a mint (82 bytes) or a multisig (355 bytes) is not
    if (data_len != TOKEN_ACCOUNT_LEN) {
        return SI_CheckedCastError_NotTokenAccount;
    }

    uint8_t state = data[108];
    if ((state != 1) && (state != 2)) {
        return SI_CheckedCastError_NotTokenAccount;
    }

    copy_bytes(&(result->mint), &(data[0]), sizeof(SolPubkey));
    copy_bytes(&(result->owner), &(data[32]), sizeof(SolPubkey));
    result->amount = 0;
    for (unsigned i = 0; i < 8; i++) {
        result->amount |= ((uint64_t) data[64 + i]) << (8 * i);
    }

    return SI_CheckedCastError_None;
}


// Verification --------------------------------------------------------------------------------------------------------

SI_CheckedCastError SI_check_immortal(const SI_Entry *entry, const SolPubkey *token_owner,
                                      const uint8_t *token_data, uint64_t token_data_len,
                                      const SolPubkey *wallet)
{
    if (entry->reauthorized) {
        return SI_CheckedCastError_Reauthorized;
    }

    TokenAccount token;
    SI_CheckedCastError error = read_token_account(token_owner, token_data, token_data_len, &token);
    if (error != SI_CheckedCastError_None) {
        return error;
    }

    if (!SI_pubkey_same(&(token.mint), &(entry->mint_pubkey))) {
        return SI_CheckedCastError_WrongMint;
    }
    if (!SI_pubkey_same(&(token.owner), wallet)) {
        return SI_CheckedCastError_WrongTokenOwner;
    }
    if (token.amount != 1) {
        return SI_CheckedCastError_TokenNotHeld;
    }

    return SI_CheckedCastError_None;
}


SI_CheckedCastError SI_verify_immortal(const SolPubkey *entry_owner, const uint8_t *entry_data,
                                       uint64_t entry_data_len, const SolPubkey *token_owner,
                                       const uint8_t *token_data, uint64_t token_data_len,
                                       const SolPubkey *wallet, const SI_Entry **entry)
{
    SI_CheckedCastError error;
    const SI_Entry *cast_entry = SI_checked_cast_entry(entry_owner, entry_data, entry_data_len, &error);
    if (!cast_entry) {
        return error;
    }

    error = SI_check_immortal(cast_entry, token_owner, token_data, token_data_len, wallet);
    if (error == SI_CheckedCastError_None) {
        *entry = cast_entry;
    }
    return error;
}


const SI_Entry *SI_checked_cast_entry_of_block(const SolPubkey *block_address, const SolPubkey *entry_owner,
                                               const uint8_t *entry_data, uint64_t entry_data_len,
                                               SI_CheckedCastError *error)
{
    const SI_Entry *entry = SI_checked_cast_entry(entry_owner, entry_data, entry_data_len, error);
    if (!entry) {
        return 0;
    }

    if (!SI_pubkey_same(&(entry->block_pubkey), block_address)) {
        return (const SI_Entry *) cast_result(SI_CheckedCastError_WrongBlock, entry_data, error);
    }

    return entry;
}


const SI_Block *SI_checked_cast_block_of_entry(const SI_Entry *entry, const SolPubkey *block_address,
                                               const SolPubkey *block_owner, const uint8_t *block_data,
                                               uint64_t block_data_len, SI_CheckedCastError *error)
{
    if (!SI_pubkey_same(block_address, &(entry->block_pubkey))) {
        return (const SI_Block *) cast_result(SI_CheckedCastError_WrongBlock, block_data, error);
    }

    return SI_checked_cast_block(block_owner, block_data, block_data_len, error);
}


// On chain: the same, for the SolAccountInfo of each account ---------------------------------------------------------

#ifndef SI_OFF_CHAIN

#define SI_DEFINE_CHECKED_CAST_ACCOUNT(name, type)                                                                    \
    const type *SI_checked_cast_##name##_account(const SolAccountInfo *account, SI_CheckedCastError *error)           \
    {                                                                                                                 \
        return SI_checked_cast_##name(account->owner, account->data, account->data_len, error);                       \
    }

SI_DEFINE_CHECKED_CAST_ACCOUNT(program_state, SI_ProgramState)
SI_DEFINE_CHECKED_CAST_ACCOUNT(authority, SI_Authority)
SI_DEFINE_CHECKED_CAST_ACCOUNT(block, SI_Block)
SI_DEFINE_CHECKED_CAST_ACCOUNT(entry, SI_Entry)
SI_DEFINE_CHECKED_CAST_ACCOUNT(bid, SI_Bid)
SI_DEFINE_CHECKED_CAST_ACCOUNT(whitelist, SI_Whitelist)


SI_CheckedCastError SI_verify_immortal_accounts(const SolAccountInfo *entry_account,
                                                const SolAccountInfo *token_account, const SolPubkey *wallet,
                                                const SI_Entry **entry)
{
    return SI_verify_immortal(entry_account->owner, entry_account->data, entry_account->data_len,
                              token_account->owner, token_account->data, token_account->data_len, wallet, entry);
}


const SI_Entry *SI_checked_cast_entry_of_block_account(const SolPubkey *block_address,
                                                       const SolAccountInfo *entry_account,
                                                       SI_CheckedCastError *error)
{
    return SI_checked_cast_entry_of_block(block_address, entry_account->owner, entry_account->data,
                                          entry_account->data_len, error);
}


const SI_Block *SI_checked_cast_block_of_entry_account(const SI_Entry *entry, const SolAccountInfo *block_account,
                                                       SI_CheckedCastError *error)
{
    return SI_checked_cast_block_of_entry(entry, block_account->key, block_account->owner, block_account->data,
                                          block_account->data_len, error);
}

#endif
