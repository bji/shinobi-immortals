'use strict';

// Tests that the calculations of sdk/js/shinobi_immortals_base.js, which mirror those of
// sdk/c/src/calc.c, give the same results as the program.  It uses the same reference vectors that
// test/program/calculation_vectors.sh generates for the program's calculation tests (test/program/unit_tests.c),
// whose expected values that script computes independently, with dc.
//
// Only the operations that the SDK mirrors are checked.  The checked arithmetic helpers (operations 0, 1, and 8) have no
// Javascript counterparts.
//
// compute_level_up, which mirrors the LevelUp instruction rather than a calculation of calc.c, and
// compute_levelling_forecast, which is an estimate that the program has no counterpart of, have no vectors, and are checked
// separately at the end.

const path = require("path");
const { execFileSync } = require("child_process");
const { SOURCE_ROOT, Base, Results, require_tools } = require("./common.js");

const results = new Results("calculations");

require_tools(results.name, [ "bash", "dc" ]);


// The level credit operations pack two operands into the first: level_1_credits in the low 32 bits, and the reward rate in
// basis points in the high 32 bits
const low_u32 = (value) => value & 0xFFFFFFFFn;
const high_u32 = (value) => value >> 32n;


// Each operation that the SDK mirrors, by its number in test/program/unit_tests.c: its name, and a function of the
// vector's four operands (BigInts) that computes the result with the SDK
const OPERATIONS = {
    2 : [ "compute_price", (a, b, c, d) => Base.compute_price(a, b, c, d) ],
    3 : [ "compute_minimum_bid", (a, b) => Base.compute_minimum_bid(a, b) ],
    4 : [ "compute_effective_stake_earnings", (a, b) => Base.compute_effective_stake_earnings(a, b) ],
    // A last operand of 0 selects the program's own windows per year, or window length.  The SDK returns null where the
    // program reports overflow.
    6 : [ "compute_level_credits", (a, b, c, d) =>
          Base.compute_level_credits(low_u32(a), b, high_u32(a), c, d || Base.LEVEL_CREDIT_WINDOWS_PER_YEAR) ],
    7 : [ "compute_level_requirement", (a, b) => Base.compute_level_requirement(a, b) ],
    9 : [ "compute_level_credit_window", (a, b, c) =>
          Base.compute_level_credit_window(a, b, c || Base.LEVEL_CREDIT_WINDOW_SECONDS) ],
    // The program gives UINT64_MAX where the SDK returns null
    10 : [ "compute_level_credits_ki_needed", (a, b, c, d) =>
           Base.compute_level_credits_ki_needed(low_u32(a), b, high_u32(a), c,
                                                d || Base.LEVEL_CREDIT_WINDOWS_PER_YEAR) ?? 18446744073709551615n ],
    16 : [ "compute_ki_harvest", (a, b) => Base.compute_ki_harvest(a, b) ],
    17 : [ "compute_ki_harvest of compute_effective_stake_earnings",
           (a, b, c) => Base.compute_ki_harvest(Base.compute_effective_stake_earnings(a, b), c) ],
    18 : [ "compute_ki_harvest_retention", (a, b) => Base.compute_ki_harvest_retention(a, b) ],
    19 : [ "compute_retained_ki_harvest", (a, b, c) => Base.compute_retained_ki_harvest(a, b, c) ],
    20 : [ "compute_measured_reward_rate", (a, b, c) => Base.compute_measured_reward_rate(a, b, c) ],
    21 : [ "compute_updated_reward_rate", (a, b) => Base.compute_updated_reward_rate(a, b) ],
    22 : [ "compute_reward_rate_bps", (a) => Base.compute_reward_rate_bps(a) ]
};


// The vectors are pipe-delimited lines: name, known defect, operation, initial overflow, expected failure, expected
// overflow, the four operands, and the expected result
let lines = execFileSync("bash", [ path.join(SOURCE_ROOT, "test", "program", "calculation_vectors.sh") ],
                         { maxBuffer : 1 << 26 }).toString().trim().split("\n");

let counts = { };
for (let line of lines) {
    let [ name, defect, operation, initial_overflow, expected_failure, expected_overflow, a, b, c, d, expected ] = line.split("|");

    if (!(operation in OPERATIONS)) {
        continue;
    }

    // The program's calculations can be given an overflow flag that is already set by an earlier one; the SDK has no such
    // flag
    if (initial_overflow == "1") {
        continue;
    }

    let [ function_name, compute ] = OPERATIONS[operation];
    counts[function_name] = (counts[function_name] || 0) + 1;

    // A vector of a known defect of the program expects the correct result, which the program does not give; the
    // SDK mirrors the program, so these are not checked.  There are none for these operations at present.
    if (defect || (expected_failure == "1")) {
        results.check(name + " is not a known defect", false, "known defect " + defect + "; update this test");
        continue;
    }

    let actual;
    try {
        actual = compute(BigInt(a), BigInt(b), BigInt(c), BigInt(d));
    }
    catch (error) {
        actual = "threw " + error.message;
    }
    if ((operation == "6") && (expected_overflow == "1")) {
        expected = "null";
    }
    results.check(name + " (" + function_name + ")", String(actual) == expected,
                  "got " + actual + ", expected " + expected + " for " + [ a, b, c, d ].join(", "));
}

// Make sure that every operation was actually exercised, so that a change to the vectors can't silently skip one
for (let [ function_name ] of Object.values(OPERATIONS)) {
    results.check("vectors exercise " + function_name, (counts[function_name] || 0) > 0);
}

// compute_level_up, on entries that hold only what it uses, checking what user_level_up.c promises
{
    const PROGRAM_STATE = { reward_rate : (Base.REWARD_RATE_ONE * 6n) / 100n };
    const WINDOW = 4000n;
    const NOW = Number(WINDOW * Base.LEVEL_CREDIT_WINDOW_SECONDS) + 1000;
    const requirement = (level) => Base.compute_level_requirement(Base.LEVEL_1_CREDITS, level);

    let make_entry = (fields) => ({ level : 0, total_level_credits : 0n, most_recent_ki_applied_window : 0n,
                                    ki_applied_this_window : 0n, level_metadata : [ { ki_factor : 1000 } ], ...fields });
    let level_up = (entry, ki, now) => Base.compute_level_up(entry, PROGRAM_STATE, now ?? NOW, ki);
    let is_nothing = (result, level) => (result.ki_burned == 0n) && (result.credits == 0n) && (result.level == level);

    let fresh = make_entry({ });

    for (let ki of [ 1n, 7n, 100n, 1000n, 100000n, 10n ** 12n ]) {
        let { ki_burned, credits, level } = level_up(fresh, ki);
        results.check("level up with " + ki + " burns no more than was given", (ki_burned > 0n) && (ki_burned <= ki));
        results.check("level up with " + ki + " burns the least that earns its credits",
                      (level_up(fresh, ki_burned).credits == credits) &&
                      (level_up(fresh, ki_burned - 1n).credits < credits));
        results.check("level up with " + ki + " reaches the right level",
                      (credits >= requirement(level)) && (credits < requirement(level + 1)));
    }

    // Splitting a contribution within a window gains nothing; a new window starts the curve afresh
    let first = level_up(fresh, 100n);
    let applied = make_entry({ level : first.level, total_level_credits : first.credits,
                               most_recent_ki_applied_window : WINDOW, ki_applied_this_window : first.ki_burned });
    let rest = level_up(applied, 1000n - first.ki_burned);
    results.check("splitting a contribution earns the same",
                  (first.credits + rest.credits) == level_up(fresh, 1000n).credits);
    results.check("a new window starts the curve afresh",
                  level_up(applied, 100n, NOW + Number(Base.LEVEL_CREDIT_WINDOW_SECONDS)).credits == first.credits);
    results.check("a clock that steps backwards stays in the recorded window",
                  level_up(applied, 100n, NOW - 2000).credits == level_up(applied, 100n).credits);

    // Reaching the highest level burns only what that takes
    let nearly = make_entry({ level : 7, total_level_credits : requirement(8) - 300n });
    let last = level_up(nearly, 1000000n);
    results.check("the highest level is reached with the least Ki",
                  (last.level == 8) && (last.credits >= 300n) && (level_up(nearly, last.ki_burned - 1n).level == 7));

    results.check("no Ki does nothing", is_nothing(level_up(fresh, 0n), 0));
    results.check("the highest level cannot be levelled up",
                  is_nothing(level_up(make_entry({ level : 8, total_level_credits : requirement(8) }), 100n), 8));
    results.check("an exhausted window earns nothing",
                  is_nothing(level_up(make_entry({ most_recent_ki_applied_window : WINDOW,
                                                   ki_applied_this_window : 10n ** 12n }), 1n), 0));

    // compute_levelling_forecast
    let forecast = (entry, sol, options) => Base.compute_levelling_forecast(
        { metadata_ki_harvest_reduction_per_day : 0, ...entry,
          level_metadata : new Array(9).fill({ ki_factor : 10000 }) }, PROGRAM_STATE,
        { unix_timestamp : NOW, block_start_timestamp : NOW, stake_lamports : BigInt(sol) * 1000000000n, max_windows : 2000,
          ...options });
    let days = (steps) => (steps[steps.length - 1].unix_timestamp - NOW) / 86400;

    let steps = forecast(fresh, 50);

    results.check("a forecast starts with the entry as it is", (steps[0].unix_timestamp == NOW) && (steps[0].level == 0));
    results.check("a forecast ends at the highest level", steps[steps.length - 1].level == 8);
    results.check("a forecast's credits never fall and match its levels", steps.every(
        (step, i) => ((i == 0) || (step.total_level_credits >= steps[i - 1].total_level_credits)) &&
            (step.total_level_credits >= requirement(step.level)) &&
            ((step.level == 8) || (step.total_level_credits < requirement(step.level + 1)))));
    results.check("a forecast burns no more Ki than is supplied",
                  steps.reduce((sum, step) => sum + step.ki_harvested + step.ki_extra - step.ki_burned, 0n) >= 0n);
    results.check("a forecast has each window's Ki applied in that window", steps.slice(1).every(
        (step, i) => Math.floor(step.unix_timestamp / Number(Base.LEVEL_CREDIT_WINDOW_SECONDS)) == (Number(WINDOW) + i)));
    // calc.h says that a stake of 50 SOL levels an entry fully in about a year; that allows for a ki_factor that grows with
    // level, which this entry's does not
    results.check("50 SOL takes about a year", (days(steps) > 330) && (days(steps) < 420), days(steps) + " days");
    results.check("more stake is faster", days(forecast(fresh, 100)) < days(steps));
    results.check("extra Ki is faster", days(forecast(fresh, 50, { extra_percent : 50 })) < days(steps));
    results.check("extra Ki is the percentage of what is harvested", forecast(fresh, 50, { extra_percent : 50 }).every(
        (step) => step.ki_extra == (step.ki_harvested / 2n)));
    results.check("Ki harvested already is applied first",
                  forecast(fresh, 50, { initial_ki : 1000n })[1].ki_harvested == (steps[1].ki_harvested + 1000n));
    results.check("a reduction of harvests is slower",
                  days(forecast({ ...fresh, metadata_ki_harvest_reduction_per_day : 6035000 }, 50)) > days(steps));
    results.check("no stake earns nothing", forecast(fresh, 0, { max_windows : 5 }).length == 6);
    results.check("a forecast does not change the entry", (fresh.level == 0) && (fresh.total_level_credits == 0n));
}

if (process.env.VERBOSE) {
    console.log("Vectors checked: " + JSON.stringify(counts));
}


results.finish();
