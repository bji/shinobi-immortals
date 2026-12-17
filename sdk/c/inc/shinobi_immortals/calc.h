#pragma once

// Pure calculations shared by the on-chain handlers and BPF calculation tests.

// Level credits are earned on a curve that resets at the start of each level credit window.  Windows are fixed spans
// of wall-clock time (Clock.unix_timestamp), numbered from the Unix epoch, so every entry's window starts and ends
// at the same moment.  The window length is a build-time constant so that it can never be supplied or altered at
// run time.  Production builds use the default of 5 days, in seconds (note: seconds, not slots, despite also
// equalling the number of slots in a nominal Solana epoch).  Only the tests define a different (much shorter) value,
// so that window rollover can be tested in real time; the reproducible build of the published program uses the
// default.
#ifndef SI_LEVEL_CREDIT_WINDOW_SECONDS
#define SI_LEVEL_CREDIT_WINDOW_SECONDS (5ul * 24ul * 60ul * 60ul)
#endif

// A day, in seconds
#define SI_SECONDS_PER_DAY (24ul * 60ul * 60ul)

// A 365 day year, in seconds
#define SI_SECONDS_PER_YEAR (365ul * SI_SECONDS_PER_DAY)

// The number of windows per year, N (73 for the default 5 day window), must be at least 3:
// - N must be non-zero, since every level credit calculation depends upon it.
// - With SI_LEVEL_CREDIT_SCALE*N >= 10, the credit calculation's check that SI_LEVEL_CREDIT_SCALE*N*(window Ki total)
//   does not overflow also guarantees that converting the applied whole Ki to deciKi (x10) for burning cannot overflow.
static_assert((SI_LEVEL_CREDIT_WINDOW_SECONDS > 0) && ((SI_SECONDS_PER_YEAR / SI_LEVEL_CREDIT_WINDOW_SECONDS) >= 3),
              "LEVEL_CREDIT_WINDOW_SECONDS must be non-zero and give at least 3 level credit windows per year");
#define SI_LEVEL_CREDIT_WINDOWS_PER_YEAR (SI_SECONDS_PER_YEAR / SI_LEVEL_CREDIT_WINDOW_SECONDS)

// K, the effective stake ceiling, in whole SOL.  A stake account's earnings earn Ki as if the stake account held its
// effective stake,
//   effective(x) = (K * x) / (K + x)
// for a stake of x, which approaches K as x grows.  With K = 230 SOL, a stake of 50 SOL counts as about 41 SOL (82% of
// it), 1,000 SOL as about 187 SOL, and 10,000 SOL as about 225 SOL.  So a larger stake always earns more Ki, but an
// entry bound to 10,000 SOL of stake earns only about 20% more than one with 1,000 SOL, and about 5.5 times as much as one
// with 50 SOL.
//
// It must be small enough that K in lamports fits easily in a uint64_t (see SI_compute_effective_stake_earnings), and
// that K whole SOL of effective earnings, at the largest possible ki_factor, fit in a uint64_t as Ki token base units
// (ten per whole Ki).  1000 SOL is far within both limits.
#define SI_EFFECTIVE_STAKE_CEILING_SOL 230ul
static_assert((SI_EFFECTIVE_STAKE_CEILING_SOL > 0) && (SI_EFFECTIVE_STAKE_CEILING_SOL <= 1000),
              "EFFECTIVE_STAKE_CEILING_SOL must be non-zero and at most 1000");

// S, which sets the pace of levelling, as the factor that turns the level credit curve into exact integer form (see
// SI_compute_level_credits).  Contributing the Ki that G effective SOL produces in a window, every window, levels an
// entry fully in one year, where
//   G = 10000 / (5 * S),
// which is about 42.6 effective SOL for S = 47.  That was chosen so that a stake of 50 SOL (about 41 effective SOL),
// contributing all of the Ki that it earns in every window, levels an entry fully in about 12 months, allowing for the
// small increases of ki_factor with level that entries are expected to have.  A larger S levels faster.
//
// This is deliberately independent of SI_EFFECTIVE_STAKE_CEILING_SOL: the ceiling sets how much Ki large stakes earn,
// and this sets how much Ki levelling takes.  It must be non-zero, and at most 200, which the overflow bounds of the
// level credit calculations assume.
#define SI_LEVEL_CREDIT_SCALE 47ul
static_assert((SI_LEVEL_CREDIT_SCALE > 0) && (SI_LEVEL_CREDIT_SCALE <= 200),
              "LEVEL_CREDIT_SCALE must be non-zero and at most 200");

// The whole level credits needed to reach level index 1 (displayed level 2); each later level needs 50% more than the
// one before.  This is the same for every entry, so that every entry's level credits mean the same thing.  It does not
// affect how much Ki or time levelling takes: the level credit curve is scaled by the total requirement (see
// SI_compute_level_credits), so it only sets the unit in which credits are counted, and how finely they are rounded.
// 1024 is large enough that rounding to tenths of a credit is negligible, and as a multiple of 2^7 it makes every
// level's requirement (1024 * 1.5^n for n up to 7) a whole number of credits; level 9 requires 50,440 credits.  It
// must be non-zero and fit in a uint32_t, which is what the level credit calculations take.  Like
// SI_LEVEL_CREDIT_WINDOW_SECONDS, only the program tests define a different value, to suit their much shorter window;
// the reproducible build of the published program uses the default.
#ifndef SI_LEVEL_1_CREDITS
#define SI_LEVEL_1_CREDITS 1024ul
#endif
static_assert((SI_LEVEL_1_CREDITS > 0) && (SI_LEVEL_1_CREDITS <= UINT32_MAX),
              "LEVEL_1_CREDITS must be non-zero and fit in a uint32_t");

//   floor((value * numerator) / denominator),
// with
//   (numerator <= denominator)
// and
//   (denominator > 0).
// Reduce after each addition rather than forming a potentially overflowing product.
uint64_t SI_multiply_fraction(uint64_t value, uint64_t numerator, uint64_t denominator);

// The steepness k of the sale price curve (see SI_compute_price), whose shape is
//   y = 1/(kx + 1) - 1/(k + 1),
// x being the fraction of the sale elapsed.  1069 makes the price fall to 1/10 of the way from the minimum to the
// start price after 1/120 of the sale: 2 hours of a 10 day sale, or 1 hour of a 5 day sale.  (k is the larger root of
// k^2 - 1069k + 120 = 0, which is 1068.9.)  After that the price keeps falling, more and more slowly, through the
// rest of the sale, down to the minimum at its end.  An earlier version of this program used k = 100.
#define SI_PRICE_CURVE_STEEPNESS 1069ul

// Returns the price at seconds_elapsed into a price curve that falls from start_price to end_price over
// total_seconds, which requires
//   start_price >= end_price.
// With
//   T = total_seconds, t = seconds_elapsed,
//   x = t / T, and
//   k = SI_PRICE_CURVE_STEEPNESS,
// the curve is
//   y = 1/(kx + 1) - 1/(k + 1) = k(T - t) / ((kt + T)(k + 1)),
// which runs from k / (k + 1), just below 1, at t = 0, down to 0 at t = T, always falling.  The price is
//   end_price + (start_price - end_price) * y,
// computed in whole lamports as
//   end_price + floor(floor((start_price - end_price) * T / (kt + T)) * k(T - t) / ((k + 1)T)).
// Since each of the two factors is at most 1, the price is never below end_price and never above start_price.  Each
// step is computed with SI_multiply_fraction(), and kt + T, k(T - t) and (k + 1)T are all far below 2^64 for any
// duration that a block can have (durations are uint32_t), so no intermediate value can overflow.
uint64_t SI_compute_price(uint64_t total_seconds, uint64_t start_price, uint64_t end_price,
                          uint64_t seconds_elapsed);

// The smallest amount, in basis points of the current highest bid, by which a new auction bid must exceed it: 500 is
// 5%.  Every bid after the first must be at least the current highest bid plus this fraction of it (rounded up, and
// never less than 1 lamport).  Late bids are not made more expensive; instead a bid near the end of an auction
// extends it (see AUCTION_EXTENSION_SECONDS in constants.h), so that there is no advantage in bidding at the last
// moment.
#define SI_MINIMUM_BID_INCREMENT_BPS 500ul

// Returns the smallest bid that may be placed on an auction whose current highest bid is current_max_bid (0 if there
// have been no bids), and whose first bid must be at least initial_minimum_bid.  Returns 0 if no bid is possible
// because the highest bid is already the largest possible.
uint64_t SI_compute_minimum_bid(uint64_t initial_minimum_bid, uint64_t current_max_bid);

// Scale actual stake earnings in lamports by effective stake / actual stake,
// returning effective stake earnings in lamports.
// For a stake of x and K = SI_EFFECTIVE_STAKE_CEILING_SOL,
//   effective(x) = (K * x) / (K + x).
// Cancelling x gives the multiplier
//   K / (K + x),
// also defined at zero.  The result is rounded down to a whole lamport.
uint64_t SI_compute_effective_stake_earnings(uint64_t earnings_lamports, uint64_t stake_lamports);

// Convert bounded effective stake earnings to whole Ki, rounding only after multiplying fractional SOL by the
// factor. The caller supplies earnings from SI_compute_effective_stake_earnings with actual earnings <= current stake.
// The curve limits the effective earnings of every valid uint64_t stake balance to no more than K
// (SI_EFFECTIVE_STAKE_CEILING_SOL, 230 SOL).
uint64_t SI_compute_ki_harvest(uint64_t effective_earnings_lamports, uint32_t ki_factor);

// The unit in which Ki harvest reductions and retentions are expressed: each is a fraction of UINT32_MAX, so this
// value is one (all of a harvest)
#define SI_KI_HARVEST_RETENTION_ONE ((uint64_t) UINT32_MAX)

// Returns the fraction, as a fraction of UINT32_MAX, of a Ki harvest that is retained by an entry whose life span is
// lifespan_days whole days and whose Ki harvests are reduced by reduction_per_day (a fraction of UINT32_MAX) per day.
// With
//   q = (UINT32_MAX - reduction_per_day),
// the fraction retained in each day, it is approximately
//   UINT32_MAX * (q / UINT32_MAX)^lifespan_days.
// A reduction of UINT32_MAX retains nothing after the first day.  The power is computed by repeated squaring, with
// each multiplication of two such fractions rounded down to a whole fraction of UINT32_MAX:
//   result = UINT32_MAX, base = q
//   for each bit of lifespan_days, starting from the least significant:
//     if the bit is set, result = floor((result * base) / UINT32_MAX)
//     base = floor((base * base) / UINT32_MAX)
// Every value is at most one, so each multiplication passes on no more than the sum of its inputs' errors, and each
// rounding adds less than one unit (1 / UINT32_MAX).  So the k'th base is low by less than 2^k units, and the result,
// which is the product of the bases for the set bits, is never above the exact value and is low by less than
// lifespan_days + 1 units: about 0.0009% after a century.  All values are at most UINT32_MAX, so every product is less
// than 2^64 and cannot overflow.
uint64_t SI_compute_ki_harvest_retention(uint32_t reduction_per_day, uint64_t lifespan_days);

// Returns the whole Ki earned by effective_earnings_lamports of effective stake earnings, at ki_factor Ki per SOL,
// after reduction to retention (a fraction of UINT32_MAX, as returned by SI_compute_ki_harvest_retention).  The
// reduction is applied to the earnings before they are converted to Ki, so that only the final result is rounded to
// whole Ki.
uint64_t SI_compute_retained_ki_harvest(uint64_t effective_earnings_lamports, uint32_t ki_factor,
                                        uint64_t retention);

// Returns the level credit window to use for a contribution made at unix_timestamp, given the window most recently
// recorded for the entry.  Normally this is just unix_timestamp / window_seconds.  However, the cluster's
// Clock.unix_timestamp is a stake-weighted estimate rather than a strictly monotonic value, so in principle it could
// step backwards across a window boundary.  If the computed window were simply compared for equality with the
// recorded one, such a step would look like a new window and grant a fresh credit curve (and stepping forward again
// would grant yet another).  To prevent that, a window earlier than the recorded one is clamped to the recorded
// window, so that the contribution continues on that window's curve.  Windows can therefore only ever move forward
// for an entry.  window_seconds is a parameter, rather than SI_LEVEL_CREDIT_WINDOW_SECONDS being used directly, so that
// the unit tests can exercise both the production and the test window lengths; it must be non-zero.
uint64_t SI_compute_level_credit_window(uint64_t unix_timestamp, uint64_t most_recent_window,
                                        uint64_t window_seconds);

// Cumulative level requirement in tenths of a credit. There are eight upgrades from displayed level 1 (index 0) to
// displayed level 9 (index 8).  The program always passes SI_LEVEL_1_CREDITS as level_1_credits; it is a parameter of
// this and of the level credit calculations below, as windows_per_year is, so that the calculation tests can check them
// across a range of values.
uint64_t SI_compute_level_requirement(uint32_t level_1_credits, uint8_t upgrades);

//   P(k) = (6 * L * k) / (N * ((5 * B) + k)),
// in tenths of a level credit.  L is the lifetime requirement, N windows per year, k the Ki contributed this window,
// and B the Ki produced in one window by a stake account of G effective SOL, where G is the stake that levelling is
// calibrated against (about 42.6 SOL; see SI_LEVEL_CREDIT_SCALE):
//   B = ki_factor * G * (R / N),
// where R = (reward_bps / 10000) is the expected annual reward rate.  Contributing B every window earns L/N per
// window, i.e. levels fully in one year; the most that can be earned in a window, however much Ki is contributed, is
//   ((6 * L) / N)
// (a minimum of N / 6 windows, about two months, to level fully).
//
// Substituting B gives
//   (5 * B) = (ki_factor * reward_bps) / (S * N),
// where
//   S = 10000 / (5 * G)
// is SI_LEVEL_CREDIT_SCALE (47), and multiplying through by S * N gives an exact integer form with a single rounding:
//   P(k) = (6 * S * L * k) / (ki_factor * reward_bps + (S * N * k))
// windows_per_year is a parameter, rather than SI_LEVEL_CREDIT_WINDOWS_PER_YEAR being used directly, so that the
// calculation tests can check the formula across a range of values.
uint64_t SI_compute_level_credits(uint32_t level_1_credits, uint32_t ki_factor, uint32_t reward_bps,
                                  uint64_t window_ki, uint64_t windows_per_year, bool *overflow);

// Returns the smallest window Ki total k for which
//   SI_compute_level_credits(k) >= target_credits,
// i.e. the least Ki that the window must have received in total for its curve to reach target_credits.  Returns
// UINT64_MAX if no window Ki total can reach the target (the curve approaches, but never reaches, 6*L/N), or if the
// answer does not fit.
//
// With
//   A = (6 * S * L),
//   C = ki_factor * reward_bps, and
//   D = (S * N),
// where S is SI_LEVEL_CREDIT_SCALE, the curve is
//   P(k) = floor((A * k) / (C + (D * k))).
// Because the target T is an integer, P(k) >= T exactly when
//   (A * k) >= (T * (C + (D * k))),
// i.e. when
//   (k * (A - (T * D))) >= (T * C).
// So the target is unreachable when
//   A <= (T * D),
// and otherwise the answer is
//   ceil((T * C) / (A - (T * D))).
// (T * C) can exceed 64 bits, so with
//   E = A - (T * D)
// it is computed as
//   T * (C / E) + (T * (C % E) / E),
// the second term by SI_multiply_fraction since (C % E) < E.  The floor computed that way is then checked against
// SI_compute_level_credits itself and stepped up by one if it falls short, so the result agrees exactly with the
// credits that will actually be awarded.
// windows_per_year is a parameter for the same reason as for SI_compute_level_credits.
uint64_t SI_compute_level_credits_ki_needed(uint32_t level_1_credits, uint32_t ki_factor,
                                            uint32_t reward_bps, uint64_t target_credits,
                                            uint64_t windows_per_year);

// The reward rate that MeasureRewardRate measures, and LevelUp uses, is an annual rate held as a binary fraction: a
// value of r is the rate r / 2^32 per year.  It is kept in a uint32_t, and so must be below 1 (100% per year); it is
// always kept between SI_REWARD_RATE_MIN and SI_REWARD_RATE_MAX.  This much precision (about 0.000002 basis points) is
// used so that the smoothing of measurements (see SI_compute_updated_reward_rate), which rounds down, cannot noticeably
// bias the rate downwards.
#define SI_REWARD_RATE_ONE (1ul << 32)

// The bounds of the reward rate, in basis points, and as reward rates.  The rate that Initialize is given must be
// within them too.  A measurement outside of these is taken to be
// these: 1% is safely below the yield that staking is ever expected to fall to (inflation is scheduled to fall to 1.5%,
// and yield is that divided by the fraction of SOL staked), and 20% is far above any yield since inflation began.  The
// lower bound is the one that matters most, since a lower rate makes levelling easier.
#define SI_REWARD_RATE_MIN_BPS 100ul
#define SI_REWARD_RATE_MAX_BPS 2000ul
#define SI_REWARD_RATE_MIN ((SI_REWARD_RATE_MIN_BPS * SI_REWARD_RATE_ONE) / 10000ul)
#define SI_REWARD_RATE_MAX ((SI_REWARD_RATE_MAX_BPS * SI_REWARD_RATE_ONE) / 10000ul)
static_assert((SI_REWARD_RATE_MIN > 0) && (SI_REWARD_RATE_MIN < SI_REWARD_RATE_MAX) &&
              (SI_REWARD_RATE_MAX <= UINT32_MAX),
              "The reward rate bounds must be ordered, non-zero, and fit in a uint32_t");

// The most, in percent, by which a single measurement may move the reward rate before smoothing.  Real reward rates
// move by about 0.2% per level credit window, so this lets the rate follow them easily, while limiting the effect of
// a single unusual measurement (for example, one covering an epoch in which Shinobi Systems was briefly delinquent).
#define SI_REWARD_RATE_MAX_CHANGE_PERCENT 5ul

// The smoothing of measurements: each new rate is (SI_REWARD_RATE_SMOOTHING - 1) parts the previous rate to 1 part the
// (limited) measurement.  With the limit above, the rate moves by at most 5%/4 = 1.25% per measurement.
#define SI_REWARD_RATE_SMOOTHING 4ul

// Returns the annual reward rate (see SI_REWARD_RATE_ONE) of a stake account whose delegated stake grew from
// [snapshot_stake] to [current_stake] in [seconds]:
//   ((current_stake - snapshot_stake) / snapshot_stake) * (SI_SECONDS_PER_YEAR / seconds) * 2^32,
// which is the simple (not compounded) annual rate, matching the way that the level credit curve uses the rate (the
// rate per window is the annual rate divided by the windows per year).  Rounds down.  Returns UINT64_MAX, which is
// above any rate that is kept, if the stake more than doubled, and 0 for invalid inputs (no snapshot stake, no time,
// or a decrease in stake), none of which the caller passes.
uint64_t SI_compute_measured_reward_rate(uint64_t snapshot_stake, uint64_t current_stake, uint64_t seconds);

// Returns the new reward rate, given the previous rate [previous_rate] (the rate that Initialize set, or the result of
// the previous measurement, so always a kept rate) and a new measurement [measured_rate] (see
// SI_compute_measured_reward_rate):  - The measurement is first limited to within SI_REWARD_RATE_MAX_CHANGE_PERCENT of
// the previous rate.
// - It is then smoothed: the new rate is ((SI_REWARD_RATE_SMOOTHING - 1) * previous + limited) /
//   SI_REWARD_RATE_SMOOTHING.
// - The result is then kept between SI_REWARD_RATE_MIN and SI_REWARD_RATE_MAX.
// Every measurement, including the first, is treated this way, so that no single measurement can move the rate by more
// than 1.25%.  All values are far below 2^64 at every step: rates are below 2^32.
uint32_t SI_compute_updated_reward_rate(uint32_t previous_rate, uint64_t measured_rate);

// Returns a reward rate (see SI_REWARD_RATE_ONE) in basis points, rounded to the nearest basis point (halves round up).
// This is the form that the level credit curve takes (see SI_compute_level_credits).  Kept rates are at least 100 basis
// points, so the result is never zero for them.
uint32_t SI_compute_reward_rate_bps(uint32_t rate);
