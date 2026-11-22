#pragma once

// The whole of the Shinobi Immortals C SDK (see README.md): every one of its headers.  A program that needs only some
// of it can include just those headers instead; each includes whatever it needs.  The SDK's functions are defined in
// its source files (src/*.c), which are compiled and linked with the program, or which a program built as a single
// translation unit includes once (see README.md).  On chain, solana_sdk.h must be included first; off chain,
// shinobi_immortals/off_chain.h must be (see that file).

#include "shinobi_immortals/types.h"

#include "shinobi_immortals/id.h"
#include "shinobi_immortals/error.h"

#include "shinobi_immortals/account_type.h"
#include "shinobi_immortals/program_state.h"
#include "shinobi_immortals/authority.h"
#include "shinobi_immortals/block.h"
#include "shinobi_immortals/entry.h"
#include "shinobi_immortals/bid.h"
#include "shinobi_immortals/whitelist.h"
#include "shinobi_immortals/instruction.h"

#include "shinobi_immortals/calc.h"
#include "shinobi_immortals/state.h"
#include "shinobi_immortals/checked_cast.h"
#include "shinobi_immortals/pda.h"
