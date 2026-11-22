// The implementation of shinobi_immortals/id.h, which documents each of its functions

#include "shinobi_immortals/id.h"
#include "shinobi_immortals/state.h"


bool SI_is_program_id(const SolPubkey *address)
{
    const SolPubkey program_id = { SI_SELF_PROGRAM_PUBKEY_ARRAY };

    return SI_pubkey_same(address, &program_id);
}
