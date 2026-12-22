#pragma once

#include "block.h"
#include "entry.h"
#include "types.h"


// The instructions of the Shinobi Immortals program, and the data that each takes.
//
// The first byte of every instruction's data is its instruction code.  An instruction that takes no data beyond its
// code has no data structure here.  Each structure has C layout, including any padding that alignment requires,
// which clients must reproduce exactly (zero filled).

// The code of each instruction of the program, which is the first byte of its data
typedef enum
{
    // Super user functions: only the super user may perform these actions ---------------------------------------------
    // Initialize configuration
    SI_Instruction_Initialize                    =  0,
    // Set admin
    SI_Instruction_SetAdmin                      =  1,

    // Admin functions: only the admin may perform these actions -------------------------------------------------------
    // Create a new block.  If the block uses a whitelist (whitelist_duration > 0), its whitelist must already exist and
    // be non-empty (see AddWhitelistEntries, which can only add to a block's whitelist before the block is created).
    SI_Instruction_CreateBlock                   =  2,
    // Add entries to a newly created block.  Is called multiple times in sequence until the block has had all of its
    // entries added.  When the last entry is added, the block becomes live
    SI_Instruction_AddEntriesToBlock             =  3,
    // Set bytes of metadata in an entry.  This can only be done after the entry's block has reached its unveil
    // criteria.
    SI_Instruction_SetMetadataBytes              =  4,
    // Unveil entries that have not been unveiled yet.  This can only be done after the block has reached its unveil
    // criteria, and the entries have had their metadata set.
    SI_Instruction_UnveilEntries                 =  5,
    // Add entries to a block whitelist.  This can only be done before the block is created.
    SI_Instruction_AddWhitelistEntries           =  6,
    // Delete a whitelist after it is no longer needed.  Once its block exists, a non-empty whitelist can only be
    // deleted after the block's whitelist period is over (see whitelist_duration in shinobi_immortals/block.h).
    SI_Instruction_DeleteWhitelist               =  7,
    // Withdraws to the admin the excess lamports of an account that the program controls: the
    // program state account, the authority account, or a block, entry or whitelist account.  The excess is whatever
    // the account holds beyond what it is required to hold; for the authority account it excludes the purchase prices
    // of veiled entries that it holds in escrow.  This recovers lamports that someone transferred to such an account,
    // which no other instruction can take out again.
    SI_Instruction_WithdrawExcess                =  8,

    // User functions: end users may perform these actions -------------------------------------------------------------
    // Buy, either during veiled period, or after end of auction, or during a "final sale"
    SI_Instruction_Buy                           =  9,
    // Request a refund of an entry that was purchased before unveiling, and was not unveiled before the unveil grace
    // period completed
    SI_Instruction_Refund                        = 10,
    // Bid on an entry that is in normal auction.  Every bid after the first must exceed the current highest bid by at
    // least SI_MINIMUM_BID_INCREMENT_BPS; a bid placed near the end of the auction extends it by up to
    // AUCTION_EXTENSION_SECONDS.  The bidder whose bid is already the highest can only raise it if the instruction data
    // says that this is intended, so that a bid submitted twice by mistake is not raised.
    SI_Instruction_Bid                           = 11,
    // Claim a losing bid
    SI_Instruction_ClaimLosing                   = 12,
    // Bind the entry to a stake account that the user provides.  The stake account becomes owned by the
    // program.  The token account holding the entry's token is frozen for as long as the entry is bound, so that
    // the token cannot be transferred or burned while the program holds a stake account for it.
    SI_Instruction_Bind                         = 13,
    // Release the entry, returning the stake account of the entry, and thawing the token account holding the entry's
    // token.  Ki that the entry has earned is harvested first, unless the instruction data says not to, which makes
    // it possible to recover the stake account even if Ki could not be harvested.  The thaw can be skipped in the same
    // way, which makes it possible to recover the stake account even if the token account could not be thawed; the
    // token account is then left frozen until Thaw thaws it.
    SI_Instruction_Release                       = 14,
    // Thaw the token account holding the entry's token, if it was left frozen by a Release that skipped the thaw.
    // Only the token's owner may do this, and only while the entry is not bound.
    SI_Instruction_Thaw                          = 15,
    // Harvest Ki
    SI_Instruction_Harvest                       = 16,
    // Level up an entry.  This requires as input an amount of Ki, which is the most that will be burned; only as much
    // of it as actually earns level credits is burned (see user_level_up.c).  If the entry is bound, the Ki
    // that it has earned is harvested first, so that it is paid at the ki_factor of the level at which it was earned.
    // The instruction data also gives the least level credits to accept for the Ki; if it would earn fewer, the
    // instruction fails and nothing is burned.
    SI_Instruction_LevelUp                       = 17,

    // Anyone functions: anyone may perform these actions --------------------------------------------------------------
    // Settle the winning bid of an auction that has ended: the entry's token goes to the winning bidder's associated
    // token account, and the winning bid goes to the admin.  The winning bidder may do this at any time; anyone else
    // may do it once 30 days have passed since the end of the auction, so that an auction which was won can always
    // be completed, even if the bidder never returns.
    SI_Instruction_SettleWinningBid              = 18,
    // If the entry is bound and the stake account is not actively delegated, this delegates the stake account to
    // Shinobi Systems so that it can start earning Ki.
    SI_Instruction_Delegate                      = 19,
    // Bring an entry's epochs_bound up to date, so that it is exact as of the current epoch.  Another program (for
    // example, a game) can then rely on epochs_bound by reading only the entry, if this instruction is executed
    // earlier in the same transaction.  If the entry is not bound, its epochs_bound is already exact, and this does
    // nothing.
    SI_Instruction_UpdateEpochsBound            = 20,
    // Measure the reward rate that a delegator to Shinobi Systems earns, using the reference stake account, and record
    // it for LevelUp to use.  At most one measurement is made per level credit window.  The caller chooses whether it
    // fails if it does not measure.
    SI_Instruction_MeasureRewardRate             = 21,

    // Special functions -----------------------------------------------------------------------------------------------
    // This is a special function that can only be called on an entry that is in the Owned or OwnedAndBound state.  The
    // transaction must be signed by both the admin and the user who owns the entry. This instruction will reset the
    // metadata update authority to a new authority, and if the entry is bound, will also return the stake account to
    // the user who owns the entry (without harvesting Ki), leaving the entry not bound.  The goal of this is to allow
    // a safety valve in case of bugs or problems with this program; or a need to upgrade the program to handle new
    // conditions. The program can't be upgraded but a new program can be made and then given authority over all user
    // owned entries via this instruction (but only if both the user and admin agree to do so).  The instruction data
    // includes a flag that says whether or not to reauthorize the metadata; if it is false, the Metaplex Metadata
    // program is not invoked, so that a problem with that program cannot prevent a stake account from being returned.
    SI_Instruction_ReAuthorize                   = 22

} SI_InstructionCode;


#define SI_MAX_WHITELIST_ADD_ENTRIES 28


// Data passed to this program for Initialize function
typedef struct
{
    uint8_t instruction_code;

    SolPubkey admin_pubkey;

    // The annual reward rate, in basis points, that LevelUp uses until MeasureRewardRate has measured one (see
    // reward_rate in shinobi_immortals/program_state.h): the superuser's estimate of the rate that a delegator to
    // Shinobi Systems earns.  It must be within SI_REWARD_RATE_MIN_BPS and SI_REWARD_RATE_MAX_BPS.  Measurements then
    // move the rate from it gradually (see SI_compute_updated_reward_rate), by at most 1.25% per level credit window,
    // so it should be a good estimate.  It is set before any Immortal exists, so it gives the superuser no influence
    // over how hard any existing Immortal is to level.
    uint32_t initial_reward_bps;

} SI_InitializeData;


// Data passed to this program for UpdateAdmin function
typedef struct
{
    uint8_t instruction_code;

    SolPubkey admin_pubkey;

} SI_SetAdminData;


// instruction data type for CreateBlock instruction.
typedef struct
{
    // This is the instruction code for CreateBlock
    uint8_t instruction_code;

    // The actual configuration of the block is provided
    SI_BlockConfiguration config;

} SI_CreateBlockData;


typedef struct
{
    // This is the instruction code for SI_AddEntriesToBlockData
    uint8_t instruction_code;

    // This is the initial uri to use as the uri member of the metaplex metadata.  Its maximum length is 200, the
    // Metaplex maximum; it is padded with zero bytes, and a 200 byte uri has no terminating zero.
    uint8_t metaplex_metadata_uri[200];

    // This is the additional creator pubkey to add to the meteplex metadata, or all zeroes to add no second
    // creator.  The Shinobi Systems vote pubkey is always included as the first creator.
    SolPubkey second_metaplex_metadata_creator;

    // Index of first entry included here
    uint16_t first_entry;

    // Each account to be computed requires as ha256 of the metadata + salt to copy into the entry as unveil_sha256,
    // which will ensure that when the unveiling of the entry occurs, it will unveil metadata which was already
    // determined at the time that the entry was added
    SI_sha256_t entry_sha256s[0];

} SI_AddEntriesToBlockData;


typedef struct
{
    // This is the instruction code for SetMetadataBytes
    uint8_t instruction_code;

    // Index of the first byte of metadata to set
    uint16_t start_index;

    // Number of bytes of metadata to set
    uint16_t bytes_count;

    // The bytes of metadata to copy in
    uint8_t bytes[];

} SI_SetMetadataBytesData;


typedef struct
{
    // This is the instruction code for SI_UnveilEntriesData
    uint8_t instruction_code;

    // Index within the block account of the first entry included here
    uint16_t first_entry;

    // These are the salt values that were used to compute the SHA-256 hash of each entry
    SI_salt_t entry_salt[0];

} SI_UnveilEntriesData;


// Instruction data type for AddWhitelistEntries instruction.
typedef struct
{
    // This is the instruction code for AddWhitelistEntries
    uint8_t instruction_code;

    // This is the number of whitelist entries to add
    uint16_t count;

    // These are the whitelist entries to add, up to SI_MAX_WHITELIST_ADD_ENTRIES of them
    SolPubkey entries[];

} SI_AddWhitelistEntriesData;


// instruction data type for DeleteWhitelist instruction.
typedef struct
{
    // This is the instruction code for DeleteWhitelist
    uint8_t instruction_code;

} SI_DeleteWhitelistData;


// The types of account that excess lamports may be withdrawn from
typedef enum
{
    SI_WithdrawExcessAccountType_ProgramState  = 0,
    SI_WithdrawExcessAccountType_Authority     = 1,
    SI_WithdrawExcessAccountType_Block         = 2,
    SI_WithdrawExcessAccountType_Entry         = 3,
    SI_WithdrawExcessAccountType_Whitelist     = 4
} SI_WithdrawExcessAccountType;


typedef struct
{
    // This is the instruction code for WithdrawExcess
    uint8_t instruction_code;

    // The type of the account to withdraw from; a SI_WithdrawExcessAccountType value
    uint8_t account_type;

} SI_WithdrawExcessData;


typedef struct
{
    // This is the instruction code for Buy
    uint8_t instruction_code;

    // Maximum price to pay in lamports.  Needed because the user may otherwise be shown a buy price that is less
    // than the actual price if their queries of chain state show a later block height than the actual block
    // height.  That would be rare, but users should be protected.
    uint64_t maximum_price_lamports;

} SI_BuyData;


typedef struct
{
    // This is the instruction code for Bid
    uint8_t instruction_code;

    // If this is 0, then the bid fails with SI_Error_AlreadyHighestBidder if the bidder's bid is already the highest
    // bid on the entry.  If this is 1, then the bidder may raise their own highest bid.  No other value is allowed.
    //
    // The purpose of this flag is to protect a bidder who submits a bid again because it seemed to have failed, when it
    // had not.  Without it, the second bid would raise the first, and the bidder would pay more for the entry although
    // nobody had bid against them.
    uint8_t raise_own_bid;

    // Minimum bid in lamports
    uint64_t minimum_bid_lamports;

    // Maximum bid in lamports
    uint64_t maximum_bid_lamports;

} SI_BidData;


typedef struct
{
    // This is the instruction code for Release
    uint8_t instruction_code;

    // If this is 0, then the Ki that the entry has earned is harvested before the stake account is returned, as the
    // Harvest instruction would do.  If this is 1, then no Ki is harvested; whatever Ki the entry had earned and not
    // yet harvested is forfeited.  No other value is allowed.
    //
    // The purpose of this flag is to make sure that a stake account can always be recovered by its owner.  Harvesting
    // Ki requires the Associated Token Account and SPL Token programs to create the Ki destination account and mint
    // Ki to it, and if either were ever to fail, a Release that harvests would fail with it.  With this flag set,
    // Release does nothing with Ki at all: the Ki destination, Ki mint and Associated Token Account program accounts
    // are neither checked nor used, and may be any accounts.  Skipping the harvest costs only the token owner, and only
    // their own unharvested Ki.
    uint8_t no_ki_harvest;

    // If this is 0, then the token account that holds the entry's token, which was frozen by Bind, is thawed once the
    // stake account has been returned.  If this is 1, then the token account is not thawed, and is left frozen; the
    // token owner can thaw it afterwards with the Thaw instruction (see user_thaw.c), and must do so before the entry
    // can be bound again.  No other value is allowed.
    //
    // The purpose of this flag is, like no_ki_harvest, to make sure that a stake account can always be recovered by its
    // owner.  Thawing requires the SPL Token program, and if its thaw were ever to fail, a Release that thaws would
    // fail with it.  With this flag set, the token account is not modified at all: it need not be writable, and the
    // entry mint account is neither checked nor used, and may be any account.  The stake account is still returned
    // and the entry is still no longer bound.  Leaving the token account frozen costs only the token owner, who
    // cannot transfer or burn the token until it is thawed.
    uint8_t no_thaw;

} SI_ReleaseData;


typedef struct
{
    uint8_t instruction_code;

    // The most whole Ki to apply.  Only as much of it as earns level credits is burned: it is reduced to what is
    // needed to reach level 9, and to the least that earns the same level credits (see below).
    uint64_t ki_to_apply;

    // The least level credits to accept for the Ki, in tenths of a credit (the unit of SI_Entry's
    // total_level_credits).  If the Ki would earn fewer, then LevelUp fails with SI_Error_TooFewLevelCredits and burns
    // nothing.  0 means that any amount is accepted.
    //
    // Needed because the credits that Ki earns diminish with how much has already been applied to the entry in the
    // current level credit window, and depend on the reward rate, either of which can change between when the user is
    // shown what their Ki will earn and when the instruction runs.  In particular, a LevelUp submitted a second time,
    // because the first seemed to have failed but had not, could burn just as much Ki for far fewer credits.
    uint64_t minimum_credits;
} SI_LevelUpData;


typedef struct
{
    // This is the instruction code for MeasureRewardRate
    uint8_t instruction_code;

    // If this is 0, then the instruction succeeds even if the reward rate has not been measured in the current level
    // credit window and cannot be measured now; it then does whatever else it can (taking a snapshot, or delegating
    // the reference stake account again), and the reward rate is left as it was.  If this is 1, then in that case the
    // instruction fails with SI_Error_RewardRateNotMeasured, which fails the whole transaction, including anything else
    // that it does.  Either way, it succeeds if the rate has already been measured in the current window.  No other
    // value is allowed.
    //
    // Note that with this set, a failure also discards a snapshot or delegation that the instruction would otherwise
    // have made, so it is not suitable for keeping the rate up to date on its own.
    uint8_t require_measured;

} SI_MeasureRewardRateData;


typedef struct
{
    // This is the instruction code for Reauthorize
    uint8_t instruction_code;

    // If true, the Metaplex metadata update authority of the entry is set to new_metadata_authority.  If false, the
    // Metaplex Metadata program is not invoked at all, and the only thing done is to return the entry's stake account
    // to the token owner; this requires that the entry be bound, since otherwise there would be nothing to do.
    //
    // This exists so that a failure of the Metaplex Metadata program (which this program does not control) can never
    // prevent a stake account from being returned to its owner.  In that situation the entry's metadata remains
    // under the control of this program, but the stake account, which is by far the more valuable asset, is still
    // recovered.  The metadata can be reauthorized later, by a second ReAuthorize with this value set to true, if
    // the Metaplex Metadata program becomes usable again.
    //
    // Must be 0 (false) or 1 (true).
    uint8_t reauthorize_metadata;

    // If reauthorize_metadata is true, this is the new update authority of the entry's Metaplex metadata, which would
    // normally be the authority of a newer version of this program.  It is ignored if reauthorize_metadata is false.
    //
    // Note that this is NOT given any authority over the entry's stake account.  If the entry is bound, its stake
    // account is always returned to the token owner (who must sign this transaction), exactly as Release would
    // return it, except that Ki is not harvested.  There is deliberately no way to
    // send the stake account anywhere else: no mistaken address can lose it, and the program that takes over the
    // entry never holds a stake account that it has no record of.  The owner can bind it to the entry again using
    // that program's own bind instruction, in the same transaction if desired; the stake account remains delegated
    // throughout, so no rewards are missed.
    //
    // Because Ki is not harvested here, this instruction succeeds even if Ki cannot be harvested.  A transaction can
    // include a Harvest instruction before this one; the user, who must sign, can decline to sign a transaction that
    // omits it.
    SolPubkey new_metadata_authority;

} SI_ReauthorizeData;


// Building instructions -----------------------------------------------------------------------------------------------

// A builder for each instruction of the Shinobi Immortals program, for clients that build transactions, and for
// programs that invoke the program.
//
// Each builds an SI_Instruction holding exactly the accounts (with their permissions) and data that the program
// expects: the same as the corresponding script in scripts/ makes, which the tests check, account by account and byte
// by byte.  The builders are in the order of the instructions' codes.  The data of each is its SI_...Data structure of
// instruction.h, copied byte for byte (with its padding zeroed), so that it is laid out exactly as the program reads
// it; this needs a little-endian target, as Solana and every host that it runs on are.
//
// An SI_Instruction holds its accounts and data itself, with room for those of any instruction of the program, so a
// caller need not know how many accounts or how much data an instruction has.  Each builder initializes the whole of
// the SI_Instruction that it is given (whatever it held before), so one can be declared and passed to a builder as it
// is, or reused for another instruction; and it owns nothing, so it needs no cleanup.
//
// Instructions about an entry take the entry itself (as read from its account), from which they take the addresses
// that they need.  Addresses that must be derived (the entry's own address, associated token accounts, and so on) are
// derived with pda.h, which costs a little time off chain, and a lot of compute units on chain.
//
// Each builder returns SI_BuildError_None, or the reason that the instruction could not be built.

#if defined(__BYTE_ORDER__) && (__BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__)
#error "The Shinobi Immortals SDK's instruction builders need a little-endian target"
#endif


// An account of an instruction
typedef struct
{
    SolPubkey pubkey;

    bool is_signer;

    bool is_writable;

} SI_AccountMeta;


// The ways in which building an instruction can fail
typedef enum
{
    // Not a failure
    SI_BuildError_None                   = 0,
    // The Metaplex metadata URI is longer than SI_MAX_URI_LENGTH bytes
    SI_BuildError_UriTooLong             = 1,
    // The number of whitelist addresses is not from 1 to SI_MAX_WHITELIST_ADD_ENTRIES
    SI_BuildError_InvalidWhitelistCount  = 2,
    // More metadata bytes than fit in the instruction's 16 bit count
    SI_BuildError_TooManyBytes           = 3,
    // More entries than the program can add or unveil in one instruction (SI_MAX_ADD_ENTRIES or
    // SI_MAX_UNVEIL_ENTRIES)
    SI_BuildError_TooManyEntries         = 4,
    // The instruction would have more than SI_MAX_INSTRUCTION_ACCOUNTS accounts (which the builders' own limits
    // prevent, so this does not happen)
    SI_BuildError_AccountsFull           = 5,
    // The instruction would have more than SI_MAX_INSTRUCTION_DATA bytes of data, more than any transaction can hold
    SI_BuildError_DataFull               = 6,
    // An address that the instruction needs could not be derived (which does not happen for the program's seeds)
    SI_BuildError_NoAddress              = 7
} SI_BuildError;


// The most accounts that any instruction of the program takes: the program accepts no more than this (its entrypoint
// reads at most this many accounts)
#define SI_MAX_INSTRUCTION_ACCOUNTS 21

// The most data that any instruction can have: the size of a whole transaction, which also holds its signatures, its
// accounts' addresses, and more, so the data of an instruction in a transaction is always less than this
#define SI_MAX_INSTRUCTION_DATA 1232

// The most entries that AddEntriesToBlock can add (9 accounts and 4 per entry) and UnveilEntries can unveil (6
// accounts and 2 per entry) in one instruction, within SI_MAX_INSTRUCTION_ACCOUNTS
#define SI_MAX_ADD_ENTRIES ((SI_MAX_INSTRUCTION_ACCOUNTS - 9) / 4)
#define SI_MAX_UNVEIL_ENTRIES ((SI_MAX_INSTRUCTION_ACCOUNTS - 6) / 2)

// The longest Metaplex metadata URI, in bytes (the Metaplex maximum, and the size of the field in
// SI_AddEntriesToBlockData)
#define SI_MAX_URI_LENGTH 200


// An instruction of the program, as built by the builders below, holding its accounts and data.  It is about 2 KB, of
// the 4 KB stack frame of the function that declares it on chain.
typedef struct
{
    // The program to invoke: the Shinobi Immortals program
    SolPubkey program_id;

    // The instruction's accounts: the first account_count of these
    SI_AccountMeta accounts[SI_MAX_INSTRUCTION_ACCOUNTS];

    // The instruction's data: the first data_len bytes of this
    uint8_t data[SI_MAX_INSTRUCTION_DATA];

    // The number of accounts in accounts
    uint32_t account_count;

    // The number of bytes of data in data
    uint32_t data_len;

    // The first error that building the instruction met (which the builder also returns)
    SI_BuildError error;

} SI_Instruction;


#ifndef SI_OFF_CHAIN

// On chain: invokes the Shinobi Immortals program with [instruction], as sol_invoke does, passing it the
// [account_infos_len] accounts at [account_infos], which must include every account of the instruction (normally,
// those that the calling program was given).  Returns the result of the invocation; or, without invoking anything,
// ERROR_INVALID_ARGUMENT if [instruction] was not built successfully (its error is not SI_BuildError_None).
uint64_t SI_invoke(const SI_Instruction *instruction, const SolAccountInfo *account_infos, int account_infos_len);


// SI_invoke, signing for the program derived addresses (of the calling program) of the [signers_seeds_len] sets of
// seeds at [signers_seeds], as sol_invoke_signed does
uint64_t SI_invoke_signed(const SI_Instruction *instruction, const SolAccountInfo *account_infos,
                          int account_infos_len, const SolSignerSeeds *signers_seeds, int signers_seeds_len);

#endif


// Building blocks
// ------------------------------------------------------------------------------------------------------


// Superuser instructions
// -----------------------------------------------------------------------------------------------
//
// These can only be performed by the superuser, whose address is compiled into the program.

// Initialize: initializes the program, creating its program state account (recording [admin] as the admin), its
// authority account, the Ki and bid marker mints and their metadata, and the reference stake account (funded with 2
// SOL beyond its rent exempt reserve, and delegated to Shinobi Systems), all paid for by the superuser.  This can be
// done only once.  [initial_reward_bps] is the annual reward rate, in basis points (from 100 to 2000), that a delegator
// to Shinobi Systems is estimated to earn; LevelUp uses it until MeasureRewardRate measures the real rate, which moves
// the rate from it gradually.  (scripts/super_initialize_tx.sh)
SI_BuildError SI_build_initialize(SI_Instruction *instruction, const SolPubkey *superuser,
                                  const SolPubkey *admin, uint32_t initial_reward_bps);


// SetAdmin: changes the admin to [new_admin].  (scripts/super_set_admin_tx.sh)
SI_BuildError SI_build_set_admin(SI_Instruction *instruction, const SolPubkey *superuser,
                                 const SolPubkey *new_admin);


// Admin instructions
// ---------------------------------------------------------------------------------------------------
//
// These can only be performed by the admin, whose address is held in the program state account.  Where a [funding]
// account is taken, it pays for the accounts that are created, and must also sign; if it is 0 (null), the admin pays.

// CreateBlock: creates the block config->block_number of group config->group_number, with the configuration [config].
// If its whitelist_duration is nonzero, the block's whitelist must already exist and not be empty; and if
// its auction_duration is also nonzero, the whitelist period must end by the end of the veiled phase, and
// the whitelist must have no more entries than total_veiled_count (see whitelist_duration in block.h).
// (scripts/admin_create_block_tx.sh)
SI_BuildError SI_build_create_block(SI_Instruction *instruction, const SolPubkey *admin,
                                    const SI_BlockConfiguration *config, const SolPubkey *funding);


// AddEntriesToBlock: adds entries to the block [block_number] of group [group_number], starting at index
// [first_entry_index], one for each of the [entry_count] SHA-256s at [entry_sha256s], each of which is the SHA-256 of
// the entry's metadata and salt (see SI_compute_entry_sha256; it is checked when the entry is unveiled).
// [metaplex_metadata_uri] is the initial URI of each entry's Metaplex metadata, at most SI_MAX_URI_LENGTH bytes,
// terminated by a zero byte; [second_creator] is an additional creator for each entry's Metaplex metadata, or 0
// (null) for none.  At most SI_MAX_ADD_ENTRIES entries can be added at once, since each adds 4 accounts.  An entry that
// has already been added is ignored if its SHA-256 is the same, and refused (SI_Error_EntryAlreadyAdded) if not.
// (scripts/admin_add_entries_to_block_tx.sh)
SI_BuildError SI_build_add_entries_to_block(SI_Instruction *instruction, const SolPubkey *admin,
                                            uint32_t group_number, uint32_t block_number,
                                            const char *metaplex_metadata_uri,
                                            const SolPubkey *second_creator, uint16_t first_entry_index,
                                            const SI_sha256_t *entry_sha256s, uint32_t entry_count,
                                            const SolPubkey *funding);


// SetMetadataBytes: sets the [bytes_count] bytes at [bytes] of the metadata (SI_EntryMetadata) of entry [entry_index]
// of the block [block_number] of group [group_number], starting at byte [start_index] of the metadata.  This is
// possible only before the entry is unveiled.  [bytes_count] is limited only by the size of the transaction: the
// builder refuses more than fit in SI_MAX_INSTRUCTION_DATA, but the transaction that holds the instruction holds less.
// (scripts/admin_set_metadata_bytes_tx.sh)
SI_BuildError SI_build_set_metadata_bytes(SI_Instruction *instruction, const SolPubkey *admin,
                                          uint32_t group_number, uint32_t block_number,
                                          uint16_t entry_index, uint16_t start_index,
                                          const uint8_t *bytes, uint64_t bytes_count);


// UnveilEntries: unveils entries of the block [block_number] of group [group_number], starting at index
// [first_entry_index], one for each of the [salt_count] salts at [salts], each of which is the salt that was hashed
// with the entry's metadata to make the SHA-256 that the entry was added with.  The purchase prices of those
// bought while veiled, held in escrow until now, go to the admin.  At most SI_MAX_UNVEIL_ENTRIES entries can be
// unveiled at once, since each adds 2 accounts.  (scripts/admin_unveil_entries_tx.sh)
SI_BuildError SI_build_unveil_entries(SI_Instruction *instruction, const SolPubkey *admin,
                                      uint32_t group_number, uint32_t block_number,
                                      uint16_t first_entry_index, const SI_salt_t *salts,
                                      uint32_t salt_count);


// AddWhitelistEntries: adds the [address_count] addresses at [addresses] (from 1 to SI_MAX_WHITELIST_ADD_ENTRIES of
// them) to the whitelist of the block [block_number] of group [group_number], creating the whitelist if it does not
// exist yet.  This is possible only before the block is created.  An address that appears more than once may buy
// that many entries.  (scripts/admin_add_whitelist_entries_tx.sh)
SI_BuildError SI_build_add_whitelist_entries(SI_Instruction *instruction, const SolPubkey *admin,
                                             uint32_t group_number, uint32_t block_number,
                                             const SolPubkey *addresses, uint32_t address_count,
                                             const SolPubkey *funding);


// DeleteWhitelist: deletes the whitelist of the block [block_number] of group [group_number], returning its lamports
// to the admin (see whitelist_duration in block.h for when this is allowed).  (scripts/admin_delete_whitelist_tx.sh)
SI_BuildError SI_build_delete_whitelist(SI_Instruction *instruction, const SolPubkey *admin,
                                        uint32_t group_number, uint32_t block_number);


// WithdrawExcess: withdraws to the admin the lamports that an account holds beyond what it must hold (its rent exempt
// minimum, and for the authority, the escrow).  [account_type] is the type of the account; [address] is the address
// of the block or entry to withdraw from, or for a whitelist, of its block, and is not used for the program state or
// the authority.  (scripts/admin_withdraw_excess_tx.sh)
SI_BuildError SI_build_withdraw_excess(SI_Instruction *instruction, const SolPubkey *admin,
                                       SI_WithdrawExcessAccountType account_type,
                                       const SolPubkey *address);


// User instructions
// ----------------------------------------------------------------------------------------------------
//
// These are performed by users: buyers and bidders, and the owners of entries.  The [wallet] is the user, who signs.

// Buy: buys [entry] for at most [maximum_price_lamports], paid by [wallet], whose associated token account for the
// entry's mint receives the token (and is created if need be).  [admin] is the admin's address, from the program
// state account.  (scripts/user_buy_tx.sh)
SI_BuildError SI_build_buy(SI_Instruction *instruction, const SI_Entry *entry,
                           uint64_t maximum_price_lamports, const SolPubkey *wallet,
                           const SolPubkey *admin);


// Refund: refunds the purchase price of [entry], bought as a veiled entry and not unveiled within its block's unveil
// period, to [wallet], which owns the token (held in [token], or if it is 0 (null), in [wallet]'s associated token
// account for the entry's mint).  The token is kept.  (scripts/user_refund_tx.sh)
SI_BuildError SI_build_refund(SI_Instruction *instruction, const SI_Entry *entry, const SolPubkey *wallet,
                              const SolPubkey *token);


// Bid: bids on [entry], in auction, from [wallet]: at least [minimum_bid_lamports] (a bid that would be less fails,
// rather than being raised), and as much as needed to be the highest bid, up to [maximum_bid_lamports].  If [wallet]'s
// bid is already the highest, the bid fails (SI_Error_AlreadyHighestBidder) unless [raise_own_bid]; set that only if
// the user has said that they want to raise their own bid, so that a bid submitted twice by mistake is not raised.
// (scripts/user_bid_tx.sh)
SI_BuildError SI_build_bid(SI_Instruction *instruction, const SI_Entry *entry,
                           uint64_t minimum_bid_lamports, uint64_t maximum_bid_lamports,
                           const SolPubkey *wallet, bool raise_own_bid);


// ClaimLosing: returns [wallet]'s losing bid on [entry].  This is possible as soon as the bid is no longer the highest,
// even while the auction is still going on, and at any time after that.  The bid marker is reclaimed too (its tokens
// burned and its token account closed), unless [keep_bid_marker], which is needed only if the bidder has already burned
// or closed it.  (scripts/user_claim_losing_tx.sh)
SI_BuildError SI_build_claim_losing(SI_Instruction *instruction, const SI_Entry *entry,
                                    const SolPubkey *wallet, bool keep_bid_marker);


// Bind: binds [entry] to the stake account [stake_account], which is delegated to Shinobi Systems and whose
// authorities pass to the program.  [wallet] must own the entry's token, in its associated token account (which is
// frozen while the entry is bound), and be the stake account's withdraw authority.  A stake account that is delegated
// to another validator is refused (SI_Error_StakeTooSmall) if it holds less than the stake program's minimum delegation
// beyond its rent exempt reserve, since it could not be delegated again.  An entry whose token account was left frozen
// by a Release with no_thaw is refused (SI_Error_TokenAccountFrozen) until it is thawed with Thaw.
// (scripts/user_bind_tx.sh)
SI_BuildError SI_build_bind(SI_Instruction *instruction, const SI_Entry *entry,
                             const SolPubkey *stake_account, const SolPubkey *wallet);


// Release: returns the stake account of [entry] to [wallet], which owns the entry's token, harvesting its Ki (unless
// [no_ki_harvest]) and thawing its token account (unless [no_thaw]).  The flags exist so that a stake account can
// always be recovered, even if harvesting or thawing were ever to fail.  (scripts/user_release_tx.sh)
SI_BuildError SI_build_release(SI_Instruction *instruction, const SI_Entry *entry, const SolPubkey *wallet,
                               bool no_ki_harvest, bool no_thaw);


// Thaw: thaws [wallet]'s token account for [entry], if it was left frozen by a Release with no_thaw.  Only possible
// while the entry is not bound.  (scripts/user_thaw_tx.sh)
SI_BuildError SI_build_thaw(SI_Instruction *instruction, const SI_Entry *entry, const SolPubkey *wallet);


// Harvest: harvests the Ki earned by the stake account of [entry] into [wallet]'s associated Ki token account (created
// if need be).  [wallet] must own the entry's token.  (scripts/user_harvest_tx.sh)
SI_BuildError SI_build_harvest(SI_Instruction *instruction, const SI_Entry *entry, const SolPubkey *wallet);


// LevelUp: applies up to [ki_to_apply] whole Ki from [wallet]'s associated Ki token account (only as much as earns
// level credits is burned) to [entry], levelling it up as far as its level credits allow.  If the Ki would earn fewer
// than [minimum_credits] level credits, in tenths of a credit, nothing is burned and the instruction fails
// (SI_Error_TooFewLevelCredits); 0 accepts any amount.  [wallet] must own the entry's token.
// (scripts/user_level_up_tx.sh)
SI_BuildError SI_build_level_up(SI_Instruction *instruction, const SI_Entry *entry, uint64_t ki_to_apply,
                                uint64_t minimum_credits, const SolPubkey *wallet);


// Anyone instructions
// --------------------------------------------------------------------------------------------------
//
// These can be performed by anyone (SettleWinningBid only by the winning bidder until 30 days after the auction).

// SettleWinningBid: settles the winning bid, by [bidder], of [entry], whose auction is over: the bid goes to [admin]
// (from the program state account), and the token to [bidder]'s associated token account.  [wallet] pays for that
// token account if it must be created.  If [wallet] is the bidder, the bid marker is reclaimed too, unless
// [keep_bid_marker].  (scripts/anyone_settle_winning_bid_tx.sh)
SI_BuildError SI_build_settle_winning_bid(SI_Instruction *instruction, const SI_Entry *entry,
                                          const SolPubkey *bidder, const SolPubkey *admin,
                                          const SolPubkey *wallet, bool keep_bid_marker);


// Delegate: delegates the stake account of [entry] to Shinobi Systems again, if it has been deactivated (or delegated
// elsewhere).  (scripts/anyone_delegate_tx.sh)
SI_BuildError SI_build_delegate(SI_Instruction *instruction, const SI_Entry *entry);


// UpdateEpochsBound: brings the epochs_bound of [entry] up to date.  A transaction can include this before another
// program's instruction (a game's, say), after which that program can rely on epochs_bound being exact (see
// SI_entry_epochs_bound_is_current).  (scripts/anyone_update_epochs_bound_tx.sh)
SI_BuildError SI_build_update_epochs_bound(SI_Instruction *instruction, const SI_Entry *entry);


// MeasureRewardRate: measures the reward rate that a delegator to Shinobi Systems earns, using the reference stake
// account, and records it in the program state for LevelUp to use, at most once per level credit window; and delegates
// the reference stake account to Shinobi Systems again if it has been deactivated and can be.  Anyone may run it; a
// wallet that levels up has reason to include it before LevelUp in the same transaction.  If [require_measured], it
// fails (with SI_Error_RewardRateNotMeasured), failing the whole transaction, if the rate has not been measured in the
// current window and cannot be measured now; otherwise it then succeeds, doing whatever else it can.
// (scripts/anyone_measure_reward_rate_tx.sh)
SI_BuildError SI_build_measure_reward_rate(SI_Instruction *instruction, bool require_measured);


// Special instructions
// -------------------------------------------------------------------------------------------------

// ReAuthorize: moves [entry] to being managed by another program, which needs the signatures of both [admin] and
// [token_owner] (who owns the entry's token, held in [token], or if it is 0 (null), in their associated token
// account).
//
// If the entry is bound, its stake account is returned to [token_owner], and its token account thawed, as Release
// would (but without harvesting Ki; a Harvest instruction may come first).  If [new_metadata_authority] is given, the
// entry's Metaplex metadata update authority and its mint's freeze authority pass to it, and the entry is retired from
// this program.  If it is 0 (null), only the stake account is returned (so the entry must be bound); this exists so
// that a stake account can be recovered even if the Metaplex program were ever to fail.
// (scripts/special_reauthorize_tx.sh)
SI_BuildError SI_build_reauthorize(SI_Instruction *instruction, const SI_Entry *entry,
                                   const SolPubkey *admin, const SolPubkey *token_owner,
                                   const SolPubkey *new_metadata_authority, const SolPubkey *token);

