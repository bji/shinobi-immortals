#pragma once


// The type of each of the program's accounts.  This value is the first field (account_type) of every account, and
// allows a sanity check on the type of data in the account.
typedef enum
{
    // This type is never used for valid data, because it's the same value that would be present in an uninitialized
    // account
    SI_AccountType_Invalid       = 0,

    // Program state
    SI_AccountType_ProgramState  = 1,

    // Block
    SI_AccountType_Block         = 2,

    // Entry
    SI_AccountType_Entry         = 3,

    // Bid
    SI_AccountType_Bid           = 4,

    // Whitelist
    SI_AccountType_Whitelist     = 5,

    // Authority
    SI_AccountType_Authority     = 6

} SI_AccountType;
