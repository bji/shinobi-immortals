// The implementation of shinobi_immortals/calc.h, which documents each of its functions

#include "shinobi_immortals/calc.h"
#include "checked_math.h"


// Pure calculations shared by the on-chain handlers and BPF calculation tests.

// Level credits are earned on a curve that resets at the start of each level credit window.  Windows are fixed spans
// of wall-clock time (Clock.unix_timestamp), numbered from the Unix epoch, so every entry's window starts and ends
// at the same moment.  The window length is a build-time constant so that it can never be supplied or altered at
// run time.  Production builds use the default of 5 days, in seconds (note: seconds, not slots, despite also
// equalling the number of slots in a nominal Solana epoch).  Only the tests define a different (much shorter) value,
// so that window rollover can be tested in real time; the reproducible build of the published program uses the
// default.


uint64_t SI_multiply_fraction(uint64_t value, uint64_t numerator, uint64_t denominator)
{
    uint64_t remainder = 0;
    uint64_t result = 0;
    for (unsigned bit = 64; bit > 0; --bit) {
        uint64_t digit = 0;
        // Double the remainder modulo denominator without overflowing.
        if (remainder >= denominator - remainder) {
            remainder -= denominator - remainder;
            digit = 1;
        }
        else {
            remainder += remainder;
        }
        if ((value >> (bit - 1)) & 1) {
            if (remainder >= denominator - numerator) {
                remainder -= denominator - numerator;
                digit++;
            }
            else {
                remainder += numerator;
            }
        }
        result = (result << 1) + digit;
    }
    return result;
}


uint64_t SI_compute_price(uint64_t total_seconds, uint64_t start_price, uint64_t end_price,
                          uint64_t seconds_elapsed)
{
    // Once the elapsed seconds hits the total seconds, the result is always end_price
    if (seconds_elapsed >= total_seconds) {
        return end_price;
    }

    // Keep track of overflow, and if it occurs, use the end price
    bool overflow = false;

    // The amount by which the price falls over the whole curve
    uint64_t delta = start_price - end_price;

    // The numerators and denominators of the two factors of the curve.  T - t cannot underflow because of the early
    // return above.
    //   kt + T
    uint64_t first_denominator =
        SI_checked_add(SI_checked_multiply(SI_PRICE_CURVE_STEEPNESS, seconds_elapsed, &overflow), total_seconds,
                       &overflow);
    //   k(T - t)
    uint64_t second_numerator = SI_checked_multiply(SI_PRICE_CURVE_STEEPNESS, total_seconds - seconds_elapsed,
                                                    &overflow);
    //   (k + 1)T
    uint64_t second_denominator = SI_checked_multiply(SI_PRICE_CURVE_STEEPNESS + 1, total_seconds, &overflow);

    // Defensive fallback only; no duration that a block can have can overflow
    if (overflow) {
        return end_price;
    }

    // First factor: delta * T / (kt + T).  SI_multiply_fraction() requires T <= kt + T, which is always true, and
    // kt + T > 0, which is true since T > 0 (T > t >= 0, from the early return above).
    uint64_t added = SI_multiply_fraction(delta, total_seconds, first_denominator);

    // Second factor: * k(T - t) / ((k + 1)T).  SI_multiply_fraction() requires k(T - t) <= (k + 1)T, which is always
    // true since T - t <= T.
    added = SI_multiply_fraction(added, second_numerator, second_denominator);

    // The added term is at most delta, so the sum is at most start_price and cannot overflow
    return end_price + added;
}


uint64_t SI_compute_minimum_bid(uint64_t initial_minimum_bid, uint64_t current_max_bid)
{
    // If the maximum possible bid has been achieved, return 0
    if (current_max_bid == UINT64_MAX) {
        return 0;
    }

    // If there have been no bids yet, then use the initial minimum.  Only once the first bid is cast, does the
    // minimum bid increment come into play.
    if (current_max_bid < initial_minimum_bid) {
        return initial_minimum_bid;
    }

    // The increment is current_max_bid * SI_MINIMUM_BID_INCREMENT_BPS / 10000, rounded up.  The product can overflow,
    // so it is never formed: with current_max_bid = 10000q + r, the increment is q * BPS plus r * BPS / 10000 rounded
    // up.  q * BPS cannot overflow since q <= UINT64_MAX / 10000 and BPS <= 10000, and r * BPS is below 10^8.
    uint64_t q = current_max_bid / 10000ul;
    uint64_t r = current_max_bid % 10000ul;
    uint64_t increment = (q * SI_MINIMUM_BID_INCREMENT_BPS) + (((r * SI_MINIMUM_BID_INCREMENT_BPS) + 9999ul) / 10000ul);

    // A bid must always be strictly higher than the current highest bid, even if the increment rounds to nothing
    if (increment == 0) {
        increment = 1;
    }

    // The sum can overflow only for bids within a few percent of UINT64_MAX lamports; in that case the only bid that
    // can still exceed the current one is the largest possible
    bool overflow = false;
    uint64_t result = SI_checked_add(current_max_bid, increment, &overflow);
    if (overflow) {
        result = UINT64_MAX;
    }

    return result;
}

uint64_t SI_compute_effective_stake_earnings(uint64_t earnings_lamports, uint64_t stake_lamports)
{
    // The multiplier depends only on the ratio x / K, so x and K may be in any unit, as long as both use the same
    // one.  Use the finest unit in which the calculation below cannot overflow, so that rounding x down to a whole
    // number of units has no meaningful effect.  Start with units of 100 lamports, in which K (50 SOL) is
    // 500,000,000 units; then, for as long as x is more than 2,000,000,000 units, use units ten times larger for both.
    // - Stakes of up to 200 SOL use units of 100 lamports, so x is rounded down by less than 0.0000001 SOL.
    // - Larger stakes are rounded down by less than one unit out of at least 200,000,000, so by less than one part in
    //   200 million.
    // - Even UINT64_MAX lamports needs only 8 changes of unit, ending in units of 10 SOL, in which K is 5 units, so K
    //   is always exact (SI_EFFECTIVE_STAKE_CEILING_SOL is a multiple of 10).
    uint64_t stake_units = stake_lamports / 100ul;
    uint64_t ceiling_units = SI_EFFECTIVE_STAKE_CEILING_SOL * (1000000000ul / 100ul);
    while (stake_units > 2000000000ul) {
        stake_units /= 10;
        ceiling_units /= 10;
    }

    // With x <= 2,000,000,000 and K <= 500,000,000 units, the numerator is at most 1.25 * 10^18 and the denominator
    // at most 5.25 * 10^18.  The division below forms values up to (2 * denominator) + numerator, which is at most
    // 1.175 * 10^19, below 2^64 (about 1.845 * 10^19).
    uint64_t numerator = ceiling_units * (ceiling_units + stake_units);
    uint64_t denominator = numerator + (stake_units * stake_units);

    // Compute
    //   floor((earnings_lamports * numerator) / denominator)
    // without forming the product, which could overflow even though the final answer fits in uint64_t.  Process one
    // input bit at a time. The remainder stays below denominator; each step is below ((2 * denominator) + numerator)
    // and requires at most two subtractions.  Because numerator <= denominator, the final result fits in uint64_t.
    uint64_t remainder = 0;
    uint64_t result = 0;
    for (unsigned bit = 64; bit > 0; --bit) {
        remainder = (remainder << 1) + (((earnings_lamports >> (bit - 1)) & 1) ? numerator : 0);
        uint64_t digit = 0;
        if (remainder >= denominator) {
            remainder -= denominator;
            digit = 1;
            if (remainder >= denominator) {
                remainder -= denominator;
                digit = 2;
            }
        }
        result = (result << 1) + digit;
    }

    return result;
}

uint64_t SI_compute_ki_harvest(uint64_t effective_earnings_lamports, uint32_t ki_factor)
{
    // Avoid forming
    //   (effective_earnings_lamports * ki_factor):
    // that product can overflow even for 50 SOL of earnings and a large uint32_t factor.  The whole-SOL product is
    // below (60 * UINT32_MAX); the fractional product is below 1,000,000,000*UINT32_MAX. Both, and their sum after
    // division, fit.
    uint64_t whole_sol = effective_earnings_lamports / 1000000000ul;
    uint64_t remaining_lamports = effective_earnings_lamports % 1000000000ul;
    return (whole_sol * ki_factor) + ((remaining_lamports * ki_factor) / 1000000000ul);
}


uint64_t SI_compute_ki_harvest_retention(uint32_t reduction_per_day, uint64_t lifespan_days)
{
    // The fraction retained in each day; nothing at all if the reduction is everything
    uint64_t base = SI_KI_HARVEST_RETENTION_ONE - reduction_per_day;

    // Raise base to the power lifespan_days, one bit of the exponent at a time
    uint64_t result = SI_KI_HARVEST_RETENTION_ONE;
    while (lifespan_days) {
        if (lifespan_days & 1) {
            result = (result * base) / SI_KI_HARVEST_RETENTION_ONE;
        }
        // Once nothing is retained, nothing ever will be; stop early (the result would be the same)
        if (!result) {
            break;
        }
        base = (base * base) / SI_KI_HARVEST_RETENTION_ONE;
        lifespan_days >>= 1;
    }

    return result;
}

uint64_t SI_compute_retained_ki_harvest(uint64_t effective_earnings_lamports, uint32_t ki_factor,
                                        uint64_t retention)
{
    // SI_compute_ki_harvest_retention never returns more than SI_KI_HARVEST_RETENTION_ONE; but be certain, since
    // SI_multiply_fraction requires that the numerator be no more than the denominator
    if (retention > SI_KI_HARVEST_RETENTION_ONE) {
        retention = SI_KI_HARVEST_RETENTION_ONE;
    }

    // The retained earnings are no more than the effective earnings, so SI_compute_ki_harvest's bounds still hold
    uint64_t retained_earnings_lamports =
        SI_multiply_fraction(effective_earnings_lamports, retention, SI_KI_HARVEST_RETENTION_ONE);

    return SI_compute_ki_harvest(retained_earnings_lamports, ki_factor);
}

uint64_t SI_compute_level_credit_window(uint64_t unix_timestamp, uint64_t most_recent_window,
                                        uint64_t window_seconds)
{
    // The window that the timestamp falls in, numbered from the Unix epoch
    uint64_t window = unix_timestamp / window_seconds;

    // Never move backwards relative to the window already recorded for the entry
    return (window < most_recent_window) ? most_recent_window : window;
}

uint64_t SI_compute_level_requirement(uint32_t level_1_credits, uint8_t upgrades)
{
    uint64_t cost = ((uint64_t) level_1_credits * 10);
    uint64_t total = 0;
    for (uint8_t i = 0; i < upgrades; ++i) {
        total += cost;
        cost += cost >> 1;
    }
    return total;
}

uint64_t SI_compute_level_credits(uint32_t level_1_credits, uint32_t ki_factor, uint32_t reward_bps,
                                  uint64_t window_ki, uint64_t windows_per_year, bool *overflow)
{
    if (!level_1_credits || !ki_factor || !reward_bps || !windows_per_year) {
        *overflow = true;
        return 0;
    }
    // ki_factor*reward_bps is a product of two uint32_t values and so fits uint64_t
    uint64_t rate_term = (uint64_t) ki_factor * reward_bps;
    uint64_t snk = SI_checked_multiply(SI_checked_multiply(windows_per_year, SI_LEVEL_CREDIT_SCALE, overflow),
                                       window_ki, overflow);
    uint64_t denominator = SI_checked_add(rate_term, snk, overflow);
    if (*overflow) {
        return 0;
    }
    // A uint32_t first-level cost gives L < 2^42; with S <= 200 (K >= 10 SOL), (6 * S * L) < 2^53 also fits uint64_t.
    uint64_t scaled_total = 6 * SI_LEVEL_CREDIT_SCALE * SI_compute_level_requirement(level_1_credits, 8);
    // window_ki <= (S * N * window_ki) < denominator (N >= 1 and rate_term > 0), as SI_multiply_fraction requires.
    return SI_multiply_fraction(scaled_total, window_ki, denominator);
}

uint64_t SI_compute_level_credits_ki_needed(uint32_t level_1_credits, uint32_t ki_factor,
                                            uint32_t reward_bps, uint64_t target_credits,
                                            uint64_t windows_per_year)
{
    // A zero target needs no Ki at all
    if (!target_credits) {
        return 0;
    }
    // Invalid inputs earn no credits, so no amount of Ki can reach the target
    if (!level_1_credits || !ki_factor || !reward_bps || !windows_per_year) {
        return UINT64_MAX;
    }

    bool overflow = false;
    // A = 6*S*L fits uint64_t (see SI_compute_level_credits); C is a product of two uint32_t values
    uint64_t a = 6 * SI_LEVEL_CREDIT_SCALE * SI_compute_level_requirement(level_1_credits, 8);
    uint64_t c = (uint64_t) ki_factor * reward_bps;
    // T*D, where D = S*N.  If this overflows it certainly exceeds A, so the target is unreachable.
    uint64_t td = SI_checked_multiply(SI_checked_multiply(windows_per_year, SI_LEVEL_CREDIT_SCALE, &overflow),
                                      target_credits, &overflow);
    if (overflow || (td >= a)) {
        return UINT64_MAX;
    }
    uint64_t e = a - td;

    // floor((T * C) / E) = (T * (C / E)) + floor((T * (C % E)) / E)
    uint64_t k = SI_checked_add(SI_checked_multiply(target_credits, c / e, &overflow),
                                SI_multiply_fraction(target_credits, c % e, e), &overflow);
    if (overflow) {
        return UINT64_MAX;
    }

    // The exact answer is either the floor or one more than it.  Confirm with the real credit calculation, which
    // also covers any case where the inverse above and the forward calculation might disagree.
    uint64_t credits = SI_compute_level_credits(level_1_credits, ki_factor, reward_bps, k, windows_per_year, &overflow);
    if (!overflow && (credits >= target_credits)) {
        return k;
    }
    if (k == UINT64_MAX) {
        return UINT64_MAX;
    }
    overflow = false;
    credits = SI_compute_level_credits(level_1_credits, ki_factor, reward_bps, k + 1, windows_per_year, &overflow);
    if (!overflow && (credits >= target_credits)) {
        return k + 1;
    }
    // Not expected to happen; report the target as unreachable so that the caller applies no limit
    return UINT64_MAX;
}


uint64_t SI_compute_measured_reward_rate(uint64_t snapshot_stake, uint64_t current_stake, uint64_t seconds)
{
    if (!snapshot_stake || !seconds || (current_stake < snapshot_stake)) {
        return 0;
    }

    uint64_t growth = current_stake - snapshot_stake;

    // SI_multiply_fraction requires growth <= snapshot_stake; a rate that high is far above SI_REWARD_RATE_MAX anyway
    if (growth > snapshot_stake) {
        return UINT64_MAX;
    }

    // 2^32 * SI_SECONDS_PER_YEAR is about 1.35e17, so it fits a uint64_t; the fraction of it is computed without
    // overflow, and is no more than it
    return SI_multiply_fraction(SI_REWARD_RATE_ONE * SI_SECONDS_PER_YEAR, growth, snapshot_stake) / seconds;
}

uint32_t SI_compute_updated_reward_rate(uint32_t previous_rate, uint64_t measured_rate)
{
    uint64_t previous = previous_rate;
    uint64_t lowest = (previous * (100ul - SI_REWARD_RATE_MAX_CHANGE_PERCENT)) / 100ul;
    uint64_t highest = (previous * (100ul + SI_REWARD_RATE_MAX_CHANGE_PERCENT)) / 100ul;
    uint64_t limited = (measured_rate < lowest) ? lowest : ((measured_rate > highest) ? highest : measured_rate);
    uint64_t rate = ((previous * (SI_REWARD_RATE_SMOOTHING - 1)) + limited) / SI_REWARD_RATE_SMOOTHING;

    if (rate < SI_REWARD_RATE_MIN) {
        rate = SI_REWARD_RATE_MIN;
    }
    else if (rate > SI_REWARD_RATE_MAX) {
        rate = SI_REWARD_RATE_MAX;
    }

    return (uint32_t) rate;
}

uint32_t SI_compute_reward_rate_bps(uint32_t rate)
{
    return (uint32_t) ((((uint64_t) rate * 10000ul) + (SI_REWARD_RATE_ONE / 2)) / SI_REWARD_RATE_ONE);
}
