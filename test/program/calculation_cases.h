#pragma once

/* The calculation of each operation of the calculation vectors (see calculation_vectors.sh), shared by the program's
 * calculation tests (unit_tests.c, built for BPF and run on chain) and the C SDK's tests (test/sdk/c, built for the
 * host), so that the vectors check the C SDK's calculations (sdk/c/src/calc.c) on both.
 *
 * Computes operation [operation] of the operands [a], [b], [c] and [d] into [*actual_result], with [*overflow] as the
 * checked arithmetic's overflow flag (which starts as the vector's initial overflow, and is sticky).  Returns 0, or 4
 * if the operands are not valid for the operation, or 5 if there is no such operation.
 */

#include "shinobi_immortals/calc.h"
#include "checked_math.h"

static unsigned run_calculation(uint8_t operation, uint64_t a, uint64_t b, uint64_t c, uint64_t d,
                                uint64_t *actual_result_pointer, bool *overflow_pointer)
{
    uint64_t actual_result = 0;
    bool overflow = *overflow_pointer;

    switch (operation) {
    case 0:
        actual_result = SI_checked_add(a, b, &overflow);
        break;

    case 1:
        actual_result = SI_checked_multiply(a, b, &overflow);
        break;

    case 2:
        if (a && (b < c)) {
            return 4;
        }
        actual_result = SI_compute_price(a, b, c, d);
        break;

    case 3:
        // a is the initial minimum bid, b the current highest bid
        actual_result = SI_compute_minimum_bid(a, b);
        break;

    case 4:
        actual_result = SI_compute_effective_stake_earnings(a, b);
        break;

    case 6:
        // a packs two uint32_t inputs: level_1_credits in the low 32 bits and the reward rate in basis points in
        // the high 32 bits, because each case carries only four operands
        if (b > UINT32_MAX) {
            return 4;
        }
        actual_result = SI_compute_level_credits((uint32_t) a, b, (uint32_t) (a >> 32), c,
                                                 d ? d : SI_LEVEL_CREDIT_WINDOWS_PER_YEAR, &overflow);
        break;

    case 7:
        if ((a > UINT32_MAX) || (b > 8)) {
            return 4;
        }
        actual_result = SI_compute_level_requirement(a, b);
        break;

    case 8:
        if (!c || (b > c)) {
            return 4;
        }
        actual_result = SI_multiply_fraction(a, b, c);
        break;

    case 9:
        // a is the timestamp, b the recorded window, c the window length (0 selects the built-in length)
        actual_result = SI_compute_level_credit_window(a, b, c ? c : SI_LEVEL_CREDIT_WINDOW_SECONDS);
        break;

    case 10:
        // a packs level_1_credits (low 32 bits) and the reward rate in basis points (high 32 bits) as for case 6;
        // b is ki_factor, c the target credits, d the windows per year (0 selects the built-in value)
        if (b > UINT32_MAX) {
            return 4;
        }
        actual_result = SI_compute_level_credits_ki_needed((uint32_t) a, b, (uint32_t) (a >> 32), c,
                                                           d ? d : SI_LEVEL_CREDIT_WINDOWS_PER_YEAR);
        break;

    case 16:
        if ((a > 230000000000ul) || (b > UINT32_MAX)) {
            return 4;
        }
        actual_result = SI_compute_ki_harvest(a, b);
        break;

    case 17:
        if ((a > b) || (c > UINT32_MAX)) {
            return 4;
        }
        actual_result = SI_compute_ki_harvest(SI_compute_effective_stake_earnings(a, b), c);
        break;

    case 18:
        // a is the per-day reduction as a fraction of UINT32_MAX, b the life span in whole days
        if (a > UINT32_MAX) {
            return 4;
        }
        actual_result = SI_compute_ki_harvest_retention((uint32_t) a, b);
        break;

    case 19:
        // a is effective earnings in lamports, b the ki_factor, c the retention as a fraction of UINT32_MAX
        if ((a > 230000000000ul) || (b > UINT32_MAX)) {
            return 4;
        }
        actual_result = SI_compute_retained_ki_harvest(a, (uint32_t) b, c);
        break;

    case 20:
        // a is the snapshot stake, b the current stake, c the seconds between them
        actual_result = SI_compute_measured_reward_rate(a, b, c);
        break;

    case 21:
        // a is the previous reward rate (a uint32_t), b the measured rate
        if (a > UINT32_MAX) {
            return 4;
        }
        actual_result = SI_compute_updated_reward_rate((uint32_t) a, b);
        break;

    case 22:
        // a is a reward rate (a uint32_t)
        if (a > UINT32_MAX) {
            return 4;
        }
        actual_result = SI_compute_reward_rate_bps((uint32_t) a);
        break;

    default:
        return 5;
    }

    *actual_result_pointer = actual_result;
    *overflow_pointer = overflow;
    return 0;
}
