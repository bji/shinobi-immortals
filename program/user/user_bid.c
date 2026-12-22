#pragma once

#include "shinobi_immortals/instruction.h"
#include "util/util_accounts.c"
#include "util/util_bid.c"
#include "shinobi_immortals/calc.h"
#include "shinobi_immortals/checked_cast.h"


static uint64_t user_bid(const SolParameters *params)
{
    // Declare accounts, which checks the permissions and identity of all accounts
    DECLARE_ACCOUNTS {
        DECLARE_ACCOUNT(0,  bidding_account,               ReadWrite,  Signer,     KnownAccount_NotKnown);
        DECLARE_ACCOUNT(1,  entry_account,                 ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(2,  bid_marker_mint_account,       ReadWrite,  NotSigner,  KnownAccount_BidMarkerMint);
        DECLARE_ACCOUNT(3,  bid_marker_token_account,      ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(4,  bid_account,                   ReadWrite,  NotSigner,  KnownAccount_NotKnown);
        DECLARE_ACCOUNT(5,  authority_account,             ReadOnly,   NotSigner,  KnownAccount_Authority);
        DECLARE_ACCOUNT(6,  system_program_account,        ReadOnly,   NotSigner,  KnownAccount_SystemProgram);
        DECLARE_ACCOUNT(7,  self_program_account,          ReadOnly,   NotSigner,  KnownAccount_SelfProgram);
        DECLARE_ACCOUNT(8,  spl_token_program_account,     ReadOnly,   NotSigner,  KnownAccount_SPLTokenProgram);
    }
    DECLARE_ACCOUNTS_NUMBER(9);

    // Make sure that the input data is the correct size
    if (params->data_len != sizeof(SI_BidData)) {
        return SI_Error_InvalidDataSize;
    }

    // Cast to instruction data
    const SI_BidData *data = (SI_BidData *) params->data;

    // Check to make sure data is sane
    if (data->minimum_bid_lamports > data->maximum_bid_lamports) {
        return SI_Error_InvalidData_First;
    }

    // The raise_own_bid flag must be exactly 0 or 1
    if (data->raise_own_bid > 1) {
        return SI_Error_InvalidData_First + 2;
    }

    // This is the entry data
    SI_Entry *entry = (SI_Entry *) SI_checked_cast_entry_account(entry_account, 0);
    if (!entry) {
        return SI_Error_InvalidAccount_First + 1;
    }

    // Get the clock sysvar, needed below
    Clock clock;
    if (sol_get_clock_sysvar(&clock)) {
        return SI_Error_FailedToGetClock;
    }

    // Check to make sure that the entry is in an auction
    if (SI_entry_state(entry, 0, clock.unix_timestamp) != SI_EntryState_InAuction) {
        return SI_Error_EntryNotInAuction;
    }

    // If the bidder's own bid is already the highest bid, then another bid would only make them pay more for what they
    // are already winning.  That is rarely intended: it is what happens when a bid is submitted a second time because
    // the first one seemed to have failed, but had not.  So refuse it unless the bidder has said that they mean to
    // raise their own bid.  This is checked before the amount of the bid, so that such a second submission always fails
    // with this error, which tells the bidder that their first bid was placed.  The bid account is not known to be the
    // bidder's until create_entry_bid_account checks it below; any other account fails there, if not here.
    if (!data->raise_own_bid && entry->auction.highest_bid_lamports &&
        SolPubkey_same(&(entry->auction.winning_bid_pubkey), bid_account->key)) {
        return SI_Error_AlreadyHighestBidder;
    }

    // Compute the minimum auction bid price for the entry
    uint64_t minimum_bid = SI_compute_minimum_bid(entry->minimum_price_lamports, entry->auction.highest_bid_lamports);

    // If the minimum bid is 0, then no bid is possible
    if (minimum_bid == 0) {
        return SI_Error_BidTooLow;
    }

    // If the minimum bid is greater than the maximum range of this bid, then the bid is not large enough
    if (minimum_bid > data->maximum_bid_lamports) {
        return SI_Error_BidTooLow;
    }

    // Update minimum_bid to hold the minimum bid allowed by the range of this bid
    if (minimum_bid < data->minimum_bid_lamports) {
        minimum_bid = data->minimum_bid_lamports;
    }

    // Now minimum_bid is the actual bid

    // If one doesn't already exist for this bid, mint a "bid marker" token that will allow user interfaces to
    // recognize that the user has an outstanding bid.  If the user loses this bid marker token, they can still claim
    // their bid but they have to know the mint address of the entry that was bid on, and from that compute the bid
    // marker token account, and from that compute the bid account.
    uint64_t ret = mint_bid_marker_token_idempotent(bid_marker_token_account, &(entry->mint_pubkey),
                                                    bidding_account->key, params->ka, params->ka_num);
    if (ret) {
        return ret;
    }

    // Create the bid account itself, which will hold the bid lamports in escrow and be returned by ClaimLosing if
    // the bid loses, or paid to the admin by SettleWinningBid if it wins
    ret = create_entry_bid_account(bid_account, bid_marker_token_account->key, &(entry->mint_pubkey),
                                   bidding_account->key, minimum_bid, params->ka, params->ka_num);
    if (ret) {
        return ret;
    }

    // Update the entry's auction details
    entry->auction.highest_bid_lamports = minimum_bid;

    // Save the pubkey of the winning bid account, so that when bid claims are made after the end of auction, this one
    // will claim the entry.  All others will reclaim the SOL in the bid account.
    entry->auction.winning_bid_pubkey = *(bid_account->key);

    // If this bid was placed with fewer than AUCTION_EXTENSION_SECONDS left in the auction, extend the auction so that
    // it ends AUCTION_EXTENSION_SECONDS after this bid.  The auction's end is unveil_timestamp + duration everywhere
    // that it is used, so extending it is only a matter of increasing duration; the auction is never shortened.  The
    // entry is in auction (checked above), so the current time is before the current end.  The sums are computed in
    // int64_t from values far below its limits: unix timestamps, a uint32_t duration, and a small constant.
    int64_t auction_end = entry->unveil_timestamp + ((int64_t) entry->duration);
    int64_t extended_end = clock.unix_timestamp + ((int64_t) AUCTION_EXTENSION_SECONDS);
    if (extended_end > auction_end) {
        int64_t extended_duration = extended_end - entry->unveil_timestamp;
        // duration is a uint32_t, so an auction can last at most UINT32_MAX seconds (over 136 years).  Rather than
        // let the duration wrap, which would move the end backwards, extend it only as far as that limit; the auction
        // then ends at the latest time an entry can record.  Each extension requires a bid at least
        // SI_MINIMUM_BID_INCREMENT_BPS higher than the last, so this cannot happen in practice.
        if (extended_duration > ((int64_t) UINT32_MAX)) {
            extended_duration = (int64_t) UINT32_MAX;
        }
        entry->duration = (uint32_t) extended_duration;
    }

    return 0;
}
