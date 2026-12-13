/* An example of a game program, in C, that uses Shinobi Immortals as game pieces, using the Shinobi Immortals C SDK.
 * The tests build it for the Solana target (see run_tests.sh), which checks that the SDK builds on chain; and it is an
 * example for game authors as much as a test.
 *
 * Its one instruction lets a player enter an Immortal into the game.  It takes four accounts:
 *   0. the Immortal's entry account
 *   1. the token account that holds the Immortal's token
 *   2. the player, who must sign
 *   3. the Shinobi Immortals program, which it invokes
 *
 * It verifies that the entry is a genuine Shinobi Immortal, not reauthorized to another program, and that the player
 * owns it (which is all that a game needs to trust it), and reads its level and current form.  It then has the
 * Shinobi Immortals program bring the Immortal's epochs_staked up to date, by invoking UpdateEpochsStaked, as a game
 * that rewards Immortals for time staked would; the entry account must then be writable, and if the Immortal is staked,
 * its stake account must be passed too (as account 4).
 *
 * The Solana build compiles a single source file, so this is built as a single translation unit: it includes the C
 * SDK's headers as any user of the SDK does, and then includes, once, each of the SDK's source files whose functions
 * it uses (directly or through other SDK functions).  The build (build_tools/sdk/build.sh) has the linker discard the
 * functions of those files that it does not use.
 *
 * Build: build_tools/sdk/build.sh test/sdk/c/example_game.c example_game.so -I sdk/c/inc -I sdk/c/src -include IDS
 * where IDS is a header that defines the addresses of the Shinobi Immortals program's deployment, as id.h requires
 * (run_tests.sh makes one from build_program.sh); or define them with -D arguments instead.
 */

#include "solana_sdk.h"

#include "shinobi_immortals/checked_cast.h"
#include "shinobi_immortals/instruction.h"
#include "shinobi_immortals/state.h"

// The C SDK's source files: those of the functions above, and of the functions that they use (verification checks
// the program's address, and the builders derive addresses, which uses SHA-256)
#include "checked_cast.c"
#include "derive.c"
#include "id.c"
#include "instruction.c"
#include "pda.c"
#include "sha256.c"
#include "state.c"


// The errors of this example
#define ERROR_ACCOUNTS 1
#define ERROR_NOT_SIGNED 2
#define ERROR_NOT_AN_IMMORTAL 3
#define ERROR_NOT_UNVEILED 4
#define ERROR_BUILD 5


uint64_t entrypoint(const uint8_t *input)
{
    SolAccountInfo accounts[5];
    SolParameters params = { .ka = accounts };
    if (!sol_deserialize(input, &params, sizeof(accounts) / sizeof(accounts[0])) || (params.ka_num < 4)) {
        return ERROR_ACCOUNTS;
    }
    const SolAccountInfo *entry_account = &(accounts[0]);
    const SolAccountInfo *token_account = &(accounts[1]);
    const SolAccountInfo *player = &(accounts[2]);

    // The player must sign, so that no one can enter another's Immortal
    if (!player->is_signer) {
        return ERROR_NOT_SIGNED;
    }

    // The entry must be a genuine Immortal, which the player owns
    const SI_Entry *entry;
    if (SI_verify_immortal_accounts(entry_account, token_account, player->key, &entry) != SI_CheckedCastError_None) {
        return ERROR_NOT_AN_IMMORTAL;
    }

    // A game uses the Immortal's metadata, which is final once it has been unveiled
    const SI_LevelMetadata *level = SI_entry_current_level_metadata(entry);
    if (!level) {
        return ERROR_NOT_UNVEILED;
    }
    sol_log_64(entry->level, level->form, SI_level_attack(level), SI_level_defense(level), entry->epochs_staked);

    // Bring its epochs_staked up to date, by invoking the Shinobi Immortals program.  An SI_Instruction has room for
    // any instruction of the program (it takes about 2 KB of this function's 4 KB stack frame), and the builder
    // initializes it.  The accounts passed to this program include all of those that the instruction needs.
    SI_Instruction update;
    if (SI_build_update_epochs_staked(&update, entry) != SI_BuildError_None) {
        return ERROR_BUILD;
    }

    return SI_invoke(&update, params.ka, params.ka_num);
}
