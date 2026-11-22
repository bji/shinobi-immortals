#pragma once


static uint64_t user_claim_losing(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,   bidding_account,                  ReadWrite,  Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(1,   entry_account,                    ReadOnly,   NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(2,   bid_account,                      ReadWrite,  NotSigner,  KnownAccount_NotKnown);
    }

    // If there are more than 3 accounts, then the optional reclaiming of bid marker is requested
    bool reclaim_bid_marker = (params->ka_num > 3);

    // If reclaiming bid marker, there must be 7 accounts, else there must be 3
    if (reclaim_bid_marker) {
        DECLARE_ACCOUNTS_NUMBER(7);
    }
    else {
        DECLARE_ACCOUNTS_NUMBER(3);
    }

    // This instruction takes no data beyond the instruction code byte, so ensure that no data was supplied
    if (params->data_len != 1) {
        return SI_Error_InvalidDataSize;
    }

    // Get the validated entry account data
    const SI_Entry *entry = SI_checked_cast_entry_account(entry_account, 0);
    if (!entry) {
        return SI_Error_InvalidAccount_First + 1;
    }

    // Get the clock sysvar, needed below
    Clock clock;
    if (sol_get_clock_sysvar(&clock)) {
        return SI_Error_FailedToGetClock;
    }

    // Ensure that the entry is in the correct state for a losing bid claim to even be possible
    switch (SI_entry_state(entry, 0, clock.unix_timestamp)) {
        // For the following, states, it's not possible for a bid to ever have been made
    case SI_EntryState_PreReveal:
    case SI_EntryState_PreRevealUnowned:
    case SI_EntryState_PreRevealOwned:
    case SI_EntryState_WaitingForRevealUnowned:
    case SI_EntryState_WaitingForRevealOwned:
    case SI_EntryState_Unowned:
        return SI_Error_CannotClaimBid;

        // If the entry is in auction, then clearly there could have been losing bids
    case SI_EntryState_InAuction:
        break;

        // For the following states, it is possible that there was an auction that this bidder bid on
    case SI_EntryState_WaitingToBeClaimed:
    case SI_EntryState_Owned:
    case SI_EntryState_OwnedAndStaked:
        // A reauthorized entry is retired from this program, but a losing bidder's lamports are still held in their
        // bid account and must always be reclaimable, so it is treated here exactly as an owned entry is
    case SI_EntryState_Reauthorized:
        // If the entry has no auction, then it's not possible that this bidder bid on it
        if (!entry->has_auction) {
            return SI_Error_CannotClaimBid;
        }
        break;
    }

    // Get the validated bid account data: the SDK checks the owner, the account type, the size, and the alignment (the
    // reason for a failure is not needed)
    const SI_Bid *bid = SI_checked_cast_bid_account(bid_account, 0);
    if (!bid) {
        return SI_Error_InvalidAccount_First + 2;
    }

    // If the bidder pubkey written into the bid is not the same as the bidder that was provided in this transaction,
    // then this is an invalid attempt to claim a bid
    if (!SolPubkey_same(bidding_account->key, &(bid->bidder_pubkey))) {
        return SI_Error_InvalidAccount_First;
    }

    // If the mint written into the bid is not the same as that of the entry that was bid on, then the tx has
    // supplied a mismatched bid + entry combination
    if (!SolPubkey_same(&(bid->mint_pubkey), &(entry->mint_pubkey))) {
        return SI_Error_InvalidAccount_First + 2;
    }

    // If this is the winning bid, then can't claim it as a losing bid
    if (SolPubkey_same(bid_account->key, &(entry->auction.winning_bid_pubkey))) {
        return SI_Error_BidWon;
    }

    // If the accounts were provided that would allow the bid marker token account to be reclaimed, do so
    if (reclaim_bid_marker) {
        {
            DECLARE_ACCOUNT(3,   bid_marker_mint_account,        ReadWrite,  NotSigner,  KnownAccount_NotKnown);
            DECLARE_ACCOUNT(4,   bid_marker_token_account,       ReadWrite,  NotSigner,  KnownAccount_NotKnown);
            DECLARE_ACCOUNT(5,   authority_account,              ReadOnly,   NotSigner,  KnownAccount_Authority);
            DECLARE_ACCOUNT(6,   spl_token_program_account,      ReadOnly,   NotSigner,  KnownAccount_SPLTokenProgram);
        }

        // Burn the bid marker tokens
        uint64_t ret = reclaim_bid_marker_token(&(entry->mint_pubkey), bidding_account, bid_marker_mint_account,
                                                bid_marker_token_account, params->ka, params->ka_num);
        if (ret) {
            return ret;
        }
    }

    // Delete the bid account, returning its lamports to the bidding account
    delete_account(bid_account, bidding_account);

    return 0;
}
