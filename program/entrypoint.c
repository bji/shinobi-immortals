
// Include solana SDK
#include "solana_sdk.h"

// Include constants
#include "inc/constants.h"

// Include definition of all errors
#include "shinobi_immortals/error.h"

// Include the instruction codes
#include "shinobi_immortals/instruction.h"

// The C SDK's source files that the program uses, each included once; the program's own files include only the SDK's
// headers, which declare these.  The program is built as a single translation unit (this file, which includes all of
// the others), and build_tools/sdk/build.sh has the linker discard whatever of the SDK the program does not use.
#include "state.c"
#include "sha256.c"
#include "derive.c"
#include "pda.c"
#include "calc.c"
#include "id.c"
#include "checked_cast.c"


// The actual instruction processing functions have been split up into separate files for ease of use
#include "super/super_initialize.c"
#include "super/super_set_admin.c"

#include "admin/admin_create_block.c"
#include "admin/admin_add_entries_to_block.c"
#include "admin/admin_set_metadata_bytes.c"
#include "admin/admin_unveil_entries.c"
#include "admin/admin_add_whitelist_entries.c"
#include "admin/admin_delete_whitelist.c"
#include "admin/admin_withdraw_excess.c"

#include "user/user_buy.c"
#include "user/user_refund.c"
#include "user/user_bid.c"
#include "user/user_claim_losing.c"
#include "user/user_stake.c"
#include "user/user_destake.c"
#include "user/user_thaw.c"
#include "user/user_harvest.c"
#include "user/user_level_up.c"

#include "anyone/anyone_settle_winning_bid.c"
#include "anyone/anyone_delegate.c"
#include "anyone/anyone_update_epochs_staked.c"
#include "anyone/anyone_measure_reward_rate.c"

#include "special/special_reauthorize.c"


// Program entrypoint
uint64_t entrypoint(const uint8_t *input)
{
    SolParameters params;

    // At most SI_MAX_INSTRUCTION_ACCOUNTS (21) accounts are supported for any command.  This is enough for 3 entries in
    // the "add entries to block" instruction.  sol_deserialize reads no more than this many accounts, and sets
    // params.ka_num to at most this, ignoring any beyond.
    SolAccountInfo account_info[SI_MAX_INSTRUCTION_ACCOUNTS];
    params.ka = account_info;

    // Deserialize parameters.  Must succeed.  If there are extra accounts in the instruction beyond
    // SI_MAX_INSTRUCTION_ACCOUNTS, they are silently ignored by sol_deserialize.
    if (!sol_deserialize(input, &params, ARRAY_LEN(account_info))) {
        return SI_Error_InvalidData;
    }

    // If there isn't even an instruction index, the instruction is invalid.
    if (params.data_len < 1) {
        return SI_Error_InvalidDataSize;
    }

    // The instruction index is the first byte of data.  For each instruction code, call the appropriate function to
    // handle that instruction, and return its result.
    switch (params.data[0]) {
    case SI_Instruction_Initialize:
        return super_initialize(&params);

    case SI_Instruction_SetAdmin:
        return super_set_admin(&params);

    case SI_Instruction_CreateBlock:
        return admin_create_block(&params);

    case SI_Instruction_AddEntriesToBlock:
        return admin_add_entries_to_block(&params);

    case SI_Instruction_SetMetadataBytes:
        return admin_set_metadata_bytes(&params);

    case SI_Instruction_UnveilEntries:
        return admin_unveil_entries(&params);

    case SI_Instruction_AddWhitelistEntries:
        return admin_add_whitelist_entries(&params);

    case SI_Instruction_DeleteWhitelist:
        return admin_delete_whitelist(&params);

    case SI_Instruction_WithdrawExcess:
        return admin_withdraw_excess(&params);

    case SI_Instruction_Buy:
        return user_buy(&params);

    case SI_Instruction_Refund:
        return user_refund(&params);

    case SI_Instruction_Bid:
        return user_bid(&params);

    case SI_Instruction_ClaimLosing:
        return user_claim_losing(&params);

    case SI_Instruction_Stake:
        return user_stake(&params);

    case SI_Instruction_Destake:
        return user_destake(&params);

    case SI_Instruction_Thaw:
        return user_thaw(&params);

    case SI_Instruction_Harvest:
        return user_harvest(&params);

    case SI_Instruction_LevelUp:
        return user_level_up(&params);

    case SI_Instruction_SettleWinningBid:
        return anyone_settle_winning_bid(&params);

    case SI_Instruction_Delegate:
        return anyone_delegate(&params);

    case SI_Instruction_UpdateEpochsStaked:
        return anyone_update_epochs_staked(&params);

    case SI_Instruction_MeasureRewardRate:
        return anyone_measure_reward_rate(&params);

    case SI_Instruction_ReAuthorize:
        return special_reauthorize(&params);

    default:
        return SI_Error_UnknownInstruction;
    }
}


// Provide a memcpy implementation; this allows structure assignments that the compiler will turn into memcpy which is
// safer than calling memcpy directly
void *memcpy(void *dst, const void *src, int len)
{
    (void) sol_memcpy(dst, src, len);
    return dst;
}
