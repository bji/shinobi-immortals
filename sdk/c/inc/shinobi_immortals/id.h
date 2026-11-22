#pragma once

// The addresses that the Shinobi Immortals program uses: its own address, the addresses of the accounts that it
// keeps at fixed program derived addresses (with their bump seeds), and the addresses of the programs and sysvars that
// it uses.  Each is given as the bytes of the address, in the form of an initializer of a SolPubkey (for example,
// "SolPubkey state = { SI_STATE_PUBKEY_ARRAY };").
//
// The SDK has no default for any of them: whoever builds code with the SDK must define every one, for the deployment
// of the program that the code is for, and the build fails if any is not defined.  They can be defined with -D
// arguments to the compiler, as build_program.sh does when it builds the program (see make_build_program.sh), or in a
// header that is included before this one (such as with the compiler's -include argument), as the C SDK's tests do.
// Each fixed account's address must be the program derived address of its seed for the program's own address, with
// its bump seed.

// The Shinobi Immortals program
#ifndef SI_SELF_PROGRAM_PUBKEY_ARRAY
#error "SI_SELF_PROGRAM_PUBKEY_ARRAY must be defined"
#endif

// The program state account (seed [1])
#ifndef SI_STATE_PUBKEY_ARRAY
#error "SI_STATE_PUBKEY_ARRAY must be defined"
#endif

// The bump seed of the address above
#ifndef SI_STATE_BUMP_SEED
#error "SI_STATE_BUMP_SEED must be defined"
#endif

// The program authority account (seed [2])
#ifndef SI_AUTHORITY_PUBKEY_ARRAY
#error "SI_AUTHORITY_PUBKEY_ARRAY must be defined"
#endif

// The bump seed of the address above
#ifndef SI_AUTHORITY_BUMP_SEED
#error "SI_AUTHORITY_BUMP_SEED must be defined"
#endif

// The Ki mint (seed [3])
#ifndef SI_KI_MINT_PUBKEY_ARRAY
#error "SI_KI_MINT_PUBKEY_ARRAY must be defined"
#endif

// The bump seed of the address above
#ifndef SI_KI_MINT_BUMP_SEED
#error "SI_KI_MINT_BUMP_SEED must be defined"
#endif

// The Metaplex metadata of the Ki mint
#ifndef SI_KI_METADATA_PUBKEY_ARRAY
#error "SI_KI_METADATA_PUBKEY_ARRAY must be defined"
#endif

// The bid marker mint (seed [7])
#ifndef SI_BID_MARKER_MINT_PUBKEY_ARRAY
#error "SI_BID_MARKER_MINT_PUBKEY_ARRAY must be defined"
#endif

// The bump seed of the address above
#ifndef SI_BID_MARKER_MINT_BUMP_SEED
#error "SI_BID_MARKER_MINT_BUMP_SEED must be defined"
#endif

// The Metaplex metadata of the bid marker mint
#ifndef SI_BID_MARKER_METADATA_PUBKEY_ARRAY
#error "SI_BID_MARKER_METADATA_PUBKEY_ARRAY must be defined"
#endif

// The reference stake account (seed [12])
#ifndef SI_REFERENCE_STAKE_PUBKEY_ARRAY
#error "SI_REFERENCE_STAKE_PUBKEY_ARRAY must be defined"
#endif

// The bump seed of the address above
#ifndef SI_REFERENCE_STAKE_BUMP_SEED
#error "SI_REFERENCE_STAKE_BUMP_SEED must be defined"
#endif

// The vote account of the Shinobi Systems validator
#ifndef SI_SHINOBI_SYSTEMS_VOTE_PUBKEY_ARRAY
#error "SI_SHINOBI_SYSTEMS_VOTE_PUBKEY_ARRAY must be defined"
#endif

// The system program
#ifndef SI_SYSTEM_PROGRAM_PUBKEY_ARRAY
#error "SI_SYSTEM_PROGRAM_PUBKEY_ARRAY must be defined"
#endif

// The Metaplex Token Metadata program
#ifndef SI_METAPLEX_PROGRAM_PUBKEY_ARRAY
#error "SI_METAPLEX_PROGRAM_PUBKEY_ARRAY must be defined"
#endif

// The SPL Token program
#ifndef SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY
#error "SI_SPL_TOKEN_PROGRAM_PUBKEY_ARRAY must be defined"
#endif

// The SPL Associated Token Account program
#ifndef SI_SPL_ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_PUBKEY_ARRAY
#error "SI_SPL_ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_PUBKEY_ARRAY must be defined"
#endif

// The stake program
#ifndef SI_STAKE_PROGRAM_PUBKEY_ARRAY
#error "SI_STAKE_PROGRAM_PUBKEY_ARRAY must be defined"
#endif

// The clock sysvar
#ifndef SI_CLOCK_SYSVAR_PUBKEY_ARRAY
#error "SI_CLOCK_SYSVAR_PUBKEY_ARRAY must be defined"
#endif

// The rent sysvar
#ifndef SI_RENT_SYSVAR_PUBKEY_ARRAY
#error "SI_RENT_SYSVAR_PUBKEY_ARRAY must be defined"
#endif

// The stake history sysvar
#ifndef SI_STAKE_HISTORY_SYSVAR_PUBKEY_ARRAY
#error "SI_STAKE_HISTORY_SYSVAR_PUBKEY_ARRAY must be defined"
#endif

// The stake config account
#ifndef SI_STAKE_CONFIG_SYSVAR_PUBKEY_ARRAY
#error "SI_STAKE_CONFIG_SYSVAR_PUBKEY_ARRAY must be defined"
#endif

// The epoch rewards sysvar
#ifndef SI_EPOCH_REWARDS_SYSVAR_PUBKEY_ARRAY
#error "SI_EPOCH_REWARDS_SYSVAR_PUBKEY_ARRAY must be defined"
#endif


// Returns true if [address] is the address of the Shinobi Immortals program (SI_SELF_PROGRAM_PUBKEY_ARRAY): for
// example, whether an account is owned by the program
bool SI_is_program_id(const SolPubkey *address);


// Each different PDA type has its own unique prefix, to ensure that even if other seed values between different PDA
// account types would result in overlapping addresses, the addresses in fact never overlap
typedef enum
{
    SI_PDA_Account_Seed_Prefix_State = 1,

    SI_PDA_Account_Seed_Prefix_Authority = 2,

    SI_PDA_Account_Seed_Prefix_Ki_Mint = 3,

    SI_PDA_Account_Seed_Prefix_Mint = 4,

    SI_PDA_Account_Seed_Prefix_Token = 5,

    SI_PDA_Account_Seed_Prefix_Bid = 6,

    SI_PDA_Account_Seed_Prefix_Bid_Marker_Mint = 7,

    SI_PDA_Account_Seed_Prefix_Bid_Marker_Token = 8,

    SI_PDA_Account_Seed_Prefix_Whitelist = 9,

    SI_PDA_Account_Seed_Prefix_Block = 10,

    SI_PDA_Account_Seed_Prefix_Entry = 11,

    SI_PDA_Account_Seed_Prefix_Reference_Stake = 12

} SI_PDA_Account_Seed_Prefix;
