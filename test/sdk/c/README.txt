Tests of the Shinobi Immortals C SDK (sdk/c)
--------------------------------------------

Run them all with:

    test/sdk/c/run_tests.sh

or with "make test-sdk-c".  They take about a minute, most of it generating the calculation vectors and comparing
instructions.

They need a C compiler (cc; gcc and clang are each used if installed), bash, jq, od, base64, and solxact
(https://github.com/bji/solxact), all of which the program tests (test/program) need too, and the program's own build
tools (build_tools/sdk), with which the example game is built for the Solana target.

run_tests.sh checks that:

  - Each file of the SDK compiles on its own, without warnings (-Wall -Wextra -Werror), with each compiler, given
    only off_chain.h (which a host build of the SDK includes first, in place of the Solana C SDK), so that each
    includes everything else that it needs.

  - The test program, test_sdk.c, builds with each compiler, and the example game, example_game.c, builds for the
    Solana target.  The example verifies a player's Immortal as a game should, and has the program bring its
    epochs_staked up to date by invoking it; it is an example for game authors as much as a test.

  - test_sdk's self tests pass, with each compiler's build: SHA-256 against the published test vectors of FIPS 180-4
    (and two more, of exactly one block and of a whole block of padding, whose hashes are those that Python's hashlib
    gives); the tests' own base58 (base58.c, with which test_sdk reads and prints addresses, and which is not part of
    the SDK) of known addresses, and its refusal of strings that are not addresses; the curve check of points on
    the curve and off it; checked casts of every account type, and verification of Immortals, with genuine accounts
    and with each kind of forged or unsuitable account (owned by another program, of another data type, of the wrong
    size, misaligned, reauthorized, or with a token account that is forged, of another mint or wallet, empty, or not a
    token account); every state of an entry, and the mystery phase of a block; and the builders' refusal of invalid
    inputs and of more entries or data than the program accepts, and the reuse of an instruction for another.

  - The SDK cannot be built without the addresses of the program's deployment: id.h refuses a build without any one
    of them, naming it.  The tests define them all, in a header that run_tests.sh makes from build_program.sh and
    includes first in every build (with -include); test_sdk reports those that it was built with, which are those
    that build_program.sh compiles into the program, and each of the program's fixed accounts is the program derived
    address of its seed.

  - The calculations give the results of the reference vectors that test/program/calculation_vectors.sh generates for
    the program's own calculation tests, computed independently with dc.  The SDK's tests and the program's run each
    vector through the same code (test/program/calculation_cases.h), on the host and on chain respectively.

  - Base58 encoding agrees with solxact, and every program derived address (each derivation function, and arbitrary
    seeds, of arbitrary programs) agrees with "solxact pda".  Many first bump seeds give points on the curve, so this
    checks the curve check too.

  - Every instruction builder, with its options, makes exactly the instruction that the corresponding script in
    scripts/ makes, decoded by "solxact decode": the program, every account and its permissions, and the data; and
    every instruction is covered.

The inputs are random on each run; a failure prints the inputs that failed.
