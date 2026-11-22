#pragma once

#include "authority.h"
#include "bid.h"
#include "block.h"
#include "account_type.h"
#include "entry.h"
#include "program_state.h"
#include "whitelist.h"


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


// The ways in which loading or verification can fail
typedef enum
{
    // Not a failure
    SI_CheckedCastError_None             = 0,
    // The account is not owned by the program that it must be owned by (the Shinobi Immortals program, or for a token
    // account, the SPL Token program)
    SI_CheckedCastError_WrongOwner       = 1,
    // The account's data is not the size of the account type
    SI_CheckedCastError_WrongSize        = 2,
    // The account's data is not of the expected account type: its account_type is not that of the account type
    SI_CheckedCastError_WrongAccountType = 3,
    // The account's data is not aligned for the account type, so it cannot be used in place
    SI_CheckedCastError_Misaligned       = 4,
    // The entry has been reauthorized to another program, and is no longer managed by this one
    SI_CheckedCastError_Reauthorized     = 5,
    // The entry is not of the block (the block account is not the entry's block)
    SI_CheckedCastError_WrongBlock       = 6,
    // The token account is not an initialized SPL Token account
    SI_CheckedCastError_NotTokenAccount  = 7,
    // The token account is not for the entry's mint
    SI_CheckedCastError_WrongMint        = 8,
    // The token account is not owned by the expected wallet
    SI_CheckedCastError_WrongTokenOwner  = 9,
    // The token account does not hold the entry's token
    SI_CheckedCastError_TokenNotHeld     = 10
} SI_CheckedCastError;


// Casting the program's accounts -------------------------------------------------------------------------------------
//
// For each account type, SI_checked_cast_<name> checks the account's owner (which must be the Shinobi Immortals
// program), its account type, its size, and its alignment, and returns its data as the account type.  Each account type
// but the block is of a fixed size; a block is followed by its entries_added_bitmap, whose size depends on the block's
// number of entries.

const SI_ProgramState *SI_checked_cast_program_state(const SolPubkey *owner, const uint8_t *data, uint64_t data_len,
                                                     SI_CheckedCastError *error);

const SI_Authority *SI_checked_cast_authority(const SolPubkey *owner, const uint8_t *data, uint64_t data_len,
                                              SI_CheckedCastError *error);

const SI_Block *SI_checked_cast_block(const SolPubkey *owner, const uint8_t *data, uint64_t data_len,
                                      SI_CheckedCastError *error);

const SI_Entry *SI_checked_cast_entry(const SolPubkey *owner, const uint8_t *data, uint64_t data_len,
                                      SI_CheckedCastError *error);

const SI_Bid *SI_checked_cast_bid(const SolPubkey *owner, const uint8_t *data, uint64_t data_len,
                                  SI_CheckedCastError *error);

const SI_Whitelist *SI_checked_cast_whitelist(const SolPubkey *owner, const uint8_t *data, uint64_t data_len,
                                              SI_CheckedCastError *error);


// Verification --------------------------------------------------------------------------------------------------------

// The checks of SI_verify_immortal once the entry has been cast: that [entry] has not been reauthorized, and that the
// token account (whose owner and data are [token_owner] and [token_data]) holds its token and is owned by [wallet]
SI_CheckedCastError SI_check_immortal(const SI_Entry *entry, const SolPubkey *token_owner,
                                      const uint8_t *token_data, uint64_t token_data_len,
                                      const SolPubkey *wallet);


// Verifies that an entry account is a genuine Shinobi Immortal, which has not been reauthorized to another program,
// and that [wallet] owns it, and sets [*entry] to the entry.
//
// - [entry_owner], [entry_data] and [entry_data_len] are the owner and data of the entry account
// - [token_owner], [token_data] and [token_data_len] are the owner and data of the token account that holds the
//   Immortal's token
// - [wallet] is the wallet that must own the Immortal
//
// The entry is checked as SI_checked_cast_entry checks it.  The token account must be an SPL Token account for the
// entry's mint, owned by [wallet], holding the token.  Each Immortal's mint has exactly one token, ever, so the account
// that holds it is the only one that can.  A staked Immortal's token account is frozen, and is accepted.
//
// This does not check that [wallet] signed the transaction; a program that needs that must check it itself.
SI_CheckedCastError SI_verify_immortal(const SolPubkey *entry_owner, const uint8_t *entry_data,
                                       uint64_t entry_data_len, const SolPubkey *token_owner,
                                       const uint8_t *token_data, uint64_t token_data_len,
                                       const SolPubkey *wallet, const SI_Entry **entry);


// Returns the entry of the entry account whose owner and data are [entry_owner], [entry_data] and [entry_data_len],
// after casting its data as SI_checked_cast_entry does, and checking that it is an entry of the block whose address
// is [block_address]; or returns 0 (null), setting [*error] (if [error] is not 0) as SI_checked_cast_entry does, or to
// SI_CheckedCastError_WrongBlock if the entry is of another block.
const SI_Entry *SI_checked_cast_entry_of_block(const SolPubkey *block_address, const SolPubkey *entry_owner,
                                               const uint8_t *entry_data, uint64_t entry_data_len,
                                               SI_CheckedCastError *error);


// Returns the block of [entry] (which must itself be trusted, as from SI_checked_cast_entry or SI_verify_immortal),
// after checking that the block account is the entry's block, and casting its data as SI_checked_cast_block does; or
// returns 0 (null), setting [*error] (if [error] is not 0) as SI_checked_cast_block does.  [block_address],
// [block_owner], [block_data] and [block_data_len] are the block account's address, owner, and data.
const SI_Block *SI_checked_cast_block_of_entry(const SI_Entry *entry, const SolPubkey *block_address,
                                               const SolPubkey *block_owner, const uint8_t *block_data,
                                               uint64_t block_data_len, SI_CheckedCastError *error);


// On chain: the same, for the SolAccountInfo of each account ---------------------------------------------------------

#ifndef SI_OFF_CHAIN

// SI_checked_cast_<name>, for the account [account]
const SI_ProgramState *SI_checked_cast_program_state_account(const SolAccountInfo *account, SI_CheckedCastError *error);
const SI_Authority *SI_checked_cast_authority_account(const SolAccountInfo *account, SI_CheckedCastError *error);
const SI_Block *SI_checked_cast_block_account(const SolAccountInfo *account, SI_CheckedCastError *error);
const SI_Entry *SI_checked_cast_entry_account(const SolAccountInfo *account, SI_CheckedCastError *error);
const SI_Bid *SI_checked_cast_bid_account(const SolAccountInfo *account, SI_CheckedCastError *error);
const SI_Whitelist *SI_checked_cast_whitelist_account(const SolAccountInfo *account, SI_CheckedCastError *error);


// SI_verify_immortal, for the entry account [entry_account] and the token account [token_account]
SI_CheckedCastError SI_verify_immortal_accounts(const SolAccountInfo *entry_account,
                                                const SolAccountInfo *token_account, const SolPubkey *wallet,
                                                const SI_Entry **entry);


// SI_checked_cast_entry_of_block, for the entry account [entry_account]
const SI_Entry *SI_checked_cast_entry_of_block_account(const SolPubkey *block_address,
                                                       const SolAccountInfo *entry_account,
                                                       SI_CheckedCastError *error);


// SI_checked_cast_block_of_entry, for the block account [block_account]
const SI_Block *SI_checked_cast_block_of_entry_account(const SI_Entry *entry, const SolAccountInfo *block_account,
                                                       SI_CheckedCastError *error);

#endif
