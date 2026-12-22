# The Shinobi Immortals C SDK

The C SDK is the definition of the Shinobi Immortals program's interface, and the program itself is built from it:
the program's account structures, its instructions and the data that each takes, its errors, its addresses, and its
calculations are all here, and the program includes them.  So the SDK cannot disagree with the program.  The
Javascript and Rust SDKs (sdk/js and sdk/rust) are checked against it by their tests.

It has no dependencies, and works both on chain and off:

- On chain, for programs (such as games) that use Immortals as game pieces: it loads and verifies the program's
  accounts, and builds instructions to invoke the program with.
- Off chain, for clients and tools, built for the host: it builds the program's instructions, and derives the
  program's addresses.

Every public name begins with `SI_`.


## Using it

The SDK's headers are in `sdk/c/inc`, and its source files in `sdk/c/src`.  Add `sdk/c/inc` to the include path, and
include `shinobi_immortals.h`, which declares the whole SDK, or just those of its headers that are needed (each is in
`inc/shinobi_immortals`, and is included by that name, such as `"shinobi_immortals/checked_cast.h"`, so that the SDK's
names cannot collide with a program's own).

The SDK uses the Solana C SDK's types (such as `SolPubkey`) and the standard types (such as `bool` and `uint64_t`),
but includes neither itself: whoever builds with it provides them, before anything of the SDK.

- **On chain**, a program includes the Solana C SDK first, as the Shinobi Immortals program's `entrypoint.c` does:

  ```c
  #include "solana_sdk.h"
  #include "shinobi_immortals.h"
  ```

- **Off chain**, in a client or tool built for the host, there is no Solana C SDK; instead,
  `shinobi_immortals/off_chain.h` must come first, most simply by compiling with
  `-include shinobi_immortals/off_chain.h`.  It defines the few Solana types that the SDK uses, with the Solana C
  SDK's layouts, includes the standard headers, and defines `SI_OFF_CHAIN`, which selects the SDK's own
  implementations of what are syscalls on chain (SHA-256 and program derived addresses), and leaves out what only a
  program can use (such as `SI_invoke`).  Off chain, the SDK needs only a C11 compiler (gcc or clang).

So the code that a program uses is the code that is not marked: everything that is only for clients is within
`#ifdef SI_OFF_CHAIN`.

Every function is declared in a header, and defined in the source file of the same name; no source file includes
another.  There are two ways to build with the SDK:

- **Compiled and linked**, as a client or tool normally is: compile the SDK's source files (`sdk/c/src/*.c`, or just
  those that are needed) along with the program's own, and link them.  The SDK's functions are then ordinary external
  functions.

- **As a single translation unit**, as an on chain program must be when its build compiles one source file (as the
  Shinobi Immortals program's build, `build_tools/sdk/build.sh`, does): add `sdk/c/src` to the include path as well,
  and include, once, each of the SDK's source files that the program needs (such as `#include "checked_cast.c"`).  The
  compiler sees every function, and inlines them as it sees fit; but they are still external functions, so it keeps a
  copy of each, whether or not anything calls it.  To leave out those that the program does not reach, build with
  `-ffunction-sections`, and link with `--gc-sections`, as `build_tools/sdk/build.sh` does.  The Shinobi Immortals
  program is built this way (see `program/entrypoint.c`), as is test/sdk/c/example_game.c.

Each source file needs the source files of the SDK functions that it calls: `checked_cast.c` needs `id.c` and
`state.c`; `id.c` needs `state.c`; `entry.c` needs `sha256.c`; `pda.c` needs `derive.c`, which needs `sha256.c`; and
`instruction.c` needs `pda.c` (and so `derive.c` and `sha256.c`) and `state.c`.  The linker reports a missing one as
an undefined function.

The SDK assumes a little-endian target, as Solana and every host that it runs on are.

test/sdk/c/example_game.c is a small example of a game program that uses it.


## What is in it

The headers are in `inc/shinobi_immortals` (`inc/shinobi_immortals.h` includes them all), and the source files in
`src`.  Each header of functions has a source file of the same name, which defines them.

`src` also holds the SDK's private headers, which are not part of its interface: clients do not have `src` on their
include path, and no header of `inc` includes one.  They are:

- `array_len.h`: `ARRAY_LEN`, the number of elements of an array.
- `checked_math.h`: the checked arithmetic that `calc.c` uses (as does the Shinobi Immortals program, which is built
  from the SDK's sources), defined there as static functions that are always inlined, so that it is never an external
  symbol of a program that links the SDK.
- `sha256.h` (defined in `sha256.c`): SHA-256, which the SDK uses to derive addresses off chain and to compute the
  SHA-256 that an entry is added with; the runtime's syscall on chain, and the SDK's own implementation off chain.
- `derive.h` (defined in `derive.c`): the derivation of program derived addresses from arbitrary seeds, which
  `pda.c` uses to find the program's own addresses; the runtime's syscalls on chain, and the SDK's own derivation
  (with its own check of the ed25519 curve) off chain.

| File | What it holds |
|---|---|
| `off_chain.h` | The Solana types that the SDK uses, and `SI_OFF_CHAIN`, for builds off chain (on chain, the Solana C SDK provides the types) |
| `types.h` | `SI_timestamp_t`, `SI_sha256_t`, `SI_salt_t` |
| `id.h` | The program's address, the addresses (and bump seeds) of its fixed accounts, and the addresses of the programs and sysvars that it uses; and the seed prefixes of its program derived addresses; and `SI_is_program_id`, which tells whether an address is the program's |
| `error.h` | The program's errors (`SI_Error`) |
| `account_type.h` | The type of each of the program's accounts, which is the first field of every account (`SI_AccountType`) |
| `program_state.h`, `authority.h`, `block.h`, `entry.h`, `bid.h`, `whitelist.h` | The program's account structures, with every field documented; and, in `entry.h`, the SHA-256 that an entry is added with (`SI_compute_entry_sha256`) |
| `instruction.h` | The instruction codes (`SI_InstructionCode`), the data structure of each instruction that takes data, and a builder for each instruction (`SI_build_level_up` and so on) |
| `calc.h` | The program's calculations: sale prices, minimum bids, effective stake, Ki harvests, level credits, and reward rates |
| `state.h` | The states of entries and blocks, exactly as the program decides them, and accessors for entries' levels |
| `checked_cast.h` | Checked casts of the data of each of the program's accounts to its account type (`SI_checked_cast_entry` and so on), and verification that a wallet owns a genuine Immortal (`SI_verify_immortal`) |
| `pda.h` | The addresses of the program's accounts, of its mints' Metaplex metadata, and of associated token accounts, each a program derived address (derived by the runtime's syscalls on chain, and by the SDK itself off chain) |


## Trusting an Immortal

A program that uses Immortals must check that an entry account really is an Immortal, and that the player owns it.
`SI_verify_immortal` (or `SI_verify_immortal_accounts`, for `SolAccountInfo`s) does exactly that: the entry account
must be owned by the Shinobi Immortals program and hold an entry, which has not been reauthorized to another program,
and the token account must be an SPL Token account for the entry's mint, owned by the player, holding the token.
That is all that is needed: only the program can write an account that it owns, so an account that it owns and that
holds an entry is an entry that it wrote.  It does not check that the player signed; a program that needs that checks
it itself.  An entry's metadata (its levels, forms, and so on) is final only once it has been unveiled
(`SI_entry_unveiled_metadata`).


## Building instructions

An `SI_Instruction` holds the accounts and data of an instruction itself, with room for any instruction of the program
(`SI_MAX_INSTRUCTION_ACCOUNTS`, 21, the most that the program accepts, and `SI_MAX_INSTRUCTION_DATA` bytes).  Each
builder initializes the whole of the `SI_Instruction` that it is given, so it needs no setup, can be reused for another
instruction, and owns nothing, so it needs no cleanup:

```c
SI_Instruction instruction;
if (SI_build_level_up(&instruction, &entry, ki_to_apply, minimum_credits, &wallet) != SI_BuildError_None) {
    ...
}
```

The only limits on what can be built are the program's own: at most `SI_MAX_ADD_ENTRIES` (3) entries can be added and
`SI_MAX_UNVEIL_ENTRIES` (7) unveiled in one instruction, and SetMetadataBytes can set only as many bytes as fit in a
transaction.

On chain, a program invokes an instruction that it has built with `SI_invoke` (or `SI_invoke_signed`, to sign for its
own program derived addresses), passing the accounts that the instruction uses, normally those that the program was
given:

```c
uint64_t result = SI_invoke(&instruction, params.ka, params.ka_num);
```

These do what `sol_invoke` and `sol_invoke_signed` do, converting the instruction to the runtime's form (whose
accounts refer to their addresses rather than holding them) only for the invocation itself, so that nothing refers
to the `SI_Instruction` after it.  An instruction that was not built successfully is not invoked: they return
`ERROR_INVALID_ARGUMENT` instead.  An `SI_Instruction` is 1,992 bytes, about half of the stack frame of the function
that declares it; the compiler may inline `SI_invoke` there too, adding its 336 bytes of converted accounts, for about
2.4 KB in all.  test/sdk/c/example_game.c builds and invokes an instruction this way.

The accounts and data of each builder are those of the corresponding script in `scripts/`, which the tests check.


## Memory on chain

An on chain program has a stack and a heap, but no writable global or static variables: only constant data.

- **The stack.**  Each function call has a stack frame of its own, of 4 KB, and calls can be at most 64 deep.  So a
  function with many locals besides an `SI_Instruction` can build and invoke the instruction in a function of its
  own, which is not inlined (`__attribute__((noinline))`), and so has a whole frame for it.
- **The heap.**  The runtime gives each invocation (including each program invoked by another) a heap of 32 KB, at a
  fixed address (`HEAP_START_ADDRESS` and `HEAP_LENGTH`, in the Solana C SDK's `sol/constants.h`), zero filled.  A
  transaction can ask for a larger heap, of up to 256 KB, with the Compute Budget program's `RequestHeapFrame`
  instruction, at a cost in compute units; but a program can rely only on the 32 KB unless it requires the
  transactions that invoke it to ask for more.
- **Allocating from the heap.**  The Solana C SDK's `sol_calloc` (in `sol/string.h`) is a bump allocator, compiled
  into the program like any other function: it allocates zero filled, aligned memory from the top of the heap down,
  keeping its position in the first 8 bytes of the heap, and returns `NULL` when the heap is used up.  `sol_free`
  does nothing, so nothing allocated is ever reclaimed within an invocation.  A program can instead manage the heap
  itself, as it is just memory at a known address, but must then not use `sol_calloc` as well.

So a program that is short of stack can put an `SI_Instruction` on the heap instead, which takes about 6% of the
default heap:

```c
SI_Instruction *instruction = sol_calloc(1, sizeof(SI_Instruction));
if (!instruction) {
    ...
}
```

Since memory cannot be freed, a program that builds several instructions should allocate one `SI_Instruction` and
build each instruction in it in turn; every builder initializes it afresh.


## The program's addresses

The SDK has no built in addresses.  Whoever builds code with it decides which deployment of the program the code is
for, and must define every address of `id.h` (the program's own, those of its fixed accounts with their bump seeds,
and those of the programs and sysvars that it uses), or the build fails, naming each one that is missing.  They can be
given as `-D` arguments to the compiler, as `build_program.sh` does for the program's own build (see
`make_build_program.sh`, which makes it), or in a header that is included first, with the compiler's `-include`
argument, as the SDK's tests do with a header made from `build_program.sh`:

```c
#define SI_SELF_PROGRAM_PUBKEY_ARRAY { 6,149,144,... }
#define SI_STATE_PUBKEY_ARRAY { 26,21,252,... }
#define SI_STATE_BUMP_SEED 253
...
```

Each is the bytes of the address, as an initializer of a `SolPubkey`.  The address of each fixed account must be the
program derived address of its seed for the program's address, with its bump seed.


## Tests

`test/sdk/c/run_tests.sh` (`make test-sdk-c`) tests the SDK; see `test/sdk/c/README.txt`.
