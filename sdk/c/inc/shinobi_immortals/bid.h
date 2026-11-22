#pragma once

#include "account_type.h"


typedef struct
{
    // This is an indicator that the data is a Bid
    SI_AccountType account_type;

    // The mint of the token that was bid on
    SolPubkey mint_pubkey;

    // The bidder account
    SolPubkey bidder_pubkey;

} SI_Bid;
