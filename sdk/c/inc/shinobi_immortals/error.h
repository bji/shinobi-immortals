#pragma once

// This is all error codes that can be returned by this program
typedef enum
{
    // Returned when the instruction data is malformed and cannot be deserialized.  This should never happen as it
    // would imply that the validator provided malformed data structures to the program.
    SI_Error_InvalidData                                  = 1000,

    // Returned when the data that is supplied in the instruction is less than or more than required
    SI_Error_InvalidDataSize                              = 1001,

    // The transaction specified an incorrect number of accounts for the instruction
    SI_Error_IncorrectNumberOfAccounts                    = 1002,

    // Returned when the instruction code that is in the first byte of the instruction data does not represent a valid
    // instruction
    SI_Error_UnknownInstruction                           = 1003,

    // An admin function was invoked by a transaction that was not signed by the admin user
    SI_Error_PermissionDenied                             = 1004,

    // The address of an account to be created is not the expected program derived address
    SI_Error_CreateAccountFailed                          = 1005,

    // Failed to fetch the clock sysvar
    SI_Error_FailedToGetClock                             = 1006,

    // Attempted an action that requires a completed block, but the block was not complete
    SI_Error_BlockNotComplete                             = 1007,

    // Attempt to perform an operation that requires a block to have met its unveil criteria, on a block which hasn't
    SI_Error_BlockNotUnveilable                           = 1008,

    // Attempt to unveil an entry which was already unveiled
    SI_Error_AlreadyUnveiled                              = 1009,

    // The mint account that was passed in was not correct
    SI_Error_InvalidMintAccount                           = 1010,

    // The token account that was passed in was not correct
    SI_Error_InvalidTokenAccount                          = 1011,

    // The metaplex metadata account that was passed in was not correct
    SI_Error_InvalidMetadataAccount                       = 1012,

    // Attempt to perform an operation that requires an unveilable Entry, for an Entry which is not unveilable
    SI_Error_EntryNotUnveilable                           = 1013,

    // Attempted to unveil an entry using a token account that does not hash to the correct entry hash
    SI_Error_InvalidHash                                  = 1014,

    // Attempt to purchase an entry which is already owned
    SI_Error_AlreadyOwned                                 = 1015,

    // Attempt to buy an entry in a block that is beyond its veiled phase, but the entry has not been unveiled yet
    SI_Error_EntryWaitingForUnveil                        = 1016,

    // Attempt to buy an entry during an auction
    SI_Error_EntryInAuction                               = 1017,

    // Attempt to buy an entry which was already won in auction
    SI_Error_EntryWaitingToBeClaimed                      = 1018,

    // Insufficient funds provided for requested operation
    SI_Error_InsufficientFunds                            = 1019,

    // Attempt to refund an entry that was already refunded
    SI_Error_AlreadyRefunded                              = 1020,

    // Attempt to bid on an entry which is not in auction
    SI_Error_EntryNotInAuction                            = 1021,

    // User attempted a bid that was too low
    SI_Error_BidTooLow                                    = 1022,

    // Can't claim bid
    SI_Error_CannotClaimBid                               = 1023,

    // Attempt to claim a winning bid as a losing bid
    SI_Error_BidWon                                       = 1024,

    // Can't reclaim bid marker otken
    SI_Error_FailedToReclaimBidMarkerToken                = 1025,

    // Attempt to bind when an entry is not in a bindable state
    SI_Error_NotBindable                                 = 1026,

    // Attempted an operation that requires a bound entry (Release, Harvest, Delegate, stake-only ReAuthorize)
    // on an entry that is not bound
    SI_Error_NotBound                                    = 1027,

    // Attempt to level up, or thaw the token account of, an entry that is not owned
    SI_Error_NotOwned                                     = 1028,

    // Attempt to level up an entry that is already at max level
    SI_Error_AlreadyAtMaxLevel                            = 1029,

    // Invalid metaplex metadata in metadata account
    SI_Error_InvalidMetadataValues                        = 1030,

    // User requested a buy but privided a maximum allowed price that is lower than the actual price
    SI_Error_PriceTooHigh                                 = 1031,

    // Not the correct whitelist account
    SI_Error_NotWhitelistAccount                          = 1032,

    // Cannot add entries to a whitelist when the block is already created
    SI_Error_BlockAlreadyExists                           = 1033,

    // Attempted to add more whitelist entries than are supported by a whitelist
    SI_Error_TooManyWhitelistEntries                      = 1034,

    // Cannot delete a whitelist for a block in progress
    SI_Error_WhitelistBlockInProgress                     = 1035,

    // Buy attempt failed because the fee payer was not in the whitelist
    SI_Error_FailedWhitelistCheck                         = 1036,

    // Attempt to add entries to an already complete block
    SI_Error_BlockAlreadyComplete                         = 1037,

    // Invalid attempt to resize an account
    SI_Error_InvalidResize                                = 1038,

    // Attempt to level up with an amount of Ki that would not earn even one tenth of a level credit; no Ki is burned
    SI_Error_NoLevelCreditsEarned                         = 1039,

    // Attempt to delegate an entry's stake account when it is already actively delegated
    SI_Error_AlreadyDelegated                             = 1040,

    // Attempt to withdraw excess lamports from an account that holds nothing beyond what it is required to hold
    SI_Error_NothingToWithdraw                            = 1041,

    // Attempt by someone other than the winning bidder to settle a winning bid before
    // SETTLE_WINNING_BID_DELAY_SECONDS have passed since the end of the auction
    SI_Error_OnlyBidderCanSettleYet                       = 1042,

    // Attempt to thaw the token account of an entry that is bound; it stays frozen for as long as the entry is bound
    SI_Error_EntryBound                                  = 1043,

    // Attempt to thaw a token account that is not frozen
    SI_Error_TokenAccountNotFrozen                        = 1044,

    // Attempt to create a block that uses a whitelist (whitelist_duration > 0) when its whitelist does not exist, or
    // is empty; a block's whitelist must be created, with its entries, before the block
    SI_Error_WhitelistRequired                            = 1045,

    // MeasureRewardRate was asked to fail if the reward rate had not been measured in the current level credit window,
    // and it had not been, and could not be measured then
    SI_Error_RewardRateNotMeasured                        = 1046,

    // Attempt to bid on an entry by the bidder whose bid is already the highest, without saying (with the raise_own_bid
    // flag) that raising their own bid is intended
    SI_Error_AlreadyHighestBidder                         = 1047,

    // Attempt to level up with an amount of Ki that would earn fewer level credits than the minimum that the
    // instruction data asked for.  No Ki is burned.
    SI_Error_TooFewLevelCredits                           = 1048,

    // Attempt to bind an entry to a stake account that is delegated to another validator, and that holds too little
    // to be delegated again: its balance, less its rent exempt reserve, is less than the stake program's minimum
    // delegation.  Bind would have to deactivate it, and it could then not be delegated to Shinobi Systems, or to any
    // other validator.  It can be bound after enough lamports are transferred to it to make up the difference.
    SI_Error_StakeTooSmall                                = 1049,

    // Attempt to bind an entry whose token account is frozen.  The entry is not bound, so its token account was left
    // frozen by a Release with the no_thaw flag set.  It can be bound after its token account is thawed with Thaw.
    SI_Error_TokenAccountFrozen                           = 1050,

    // Attempt to add an entry that has already been added to its block, with a different SHA-256 than it was added
    // with.  The SHA-256 that it was added with is unchanged, and is the one that it must be unveiled with.  (Adding an
    // entry again with the same SHA-256 is not an error, and does nothing.)
    SI_Error_EntryAlreadyAdded                            = 1051,

    // Errors SI_Error_InvalidAccount_First through SI_Error_InvalidAccount_Last are used to indicate an error in input
    // account, where the specific input field that was faulty is the offset from SI_Error_InvalidAccount_First
    SI_Error_InvalidAccount_First                         = 1100,
    SI_Error_InvalidAccount_Last                          = 1199,

    // Errors SI_Error_InvalidAccountPermissions_First through SI_Error_InvalidAccountPermissions_Last are used to
    // indicate an error in input account, where the specific input field that was faulty is the offset from
    // SI_Error_InvalidAccountPermissions_First
    SI_Error_InvalidAccountPermissions_First              = 1200,
    SI_Error_InvalidAccountPermissions_Last               = 1299,

    // Errors SI_Error_InvalidData_First through SI_Error_InvalidData_Last are used to indicate an error in input data,
    // where the specific input field that was faulty is the offset from SI_Error_InvalidData_First
    SI_Error_InvalidData_First                            = 1300,
    SI_Error_InvalidData_Last                             = 1399,

    // Internal programming error
    SI_Error_InternalProgrammingError                     = 2000
} SI_Error;
