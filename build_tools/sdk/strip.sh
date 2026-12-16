#!/bin/bash
# Strip a program built by build.sh: strip.sh PROGRAM.so
#
# Removes the symbol table and every other section that the program does not need
# (as "strip -s --strip-unneeded" does), in place, with the pinned platform-tools
# llvm-objcopy rather than the host's strip: the host's binutils may not support
# eBPF ELF files at all (many distributions' do not), and when they do, their
# output depends on their version, so the stripped program, and so its hash,
# could differ from host to host.  The loaded segments (the program's code and
# read-only data) are not changed by stripping; only the section headers and the
# tables that they refer to are.
set -euo pipefail
# Resolve the verifier scripts independently of the caller's directory.
SDK_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PROGRAM_FILE=${1:?Usage: build_tools/sdk/strip.sh PROGRAM.so}
# The same installation as build.sh uses, and the same check of its bytes, which
# include llvm-objcopy's.
PLATFORM_TOOLS=${PLATFORM_TOOLS:-${XDG_CACHE_HOME:-$HOME/.cache}/solana/v1.57/platform-tools}
bash "$SDK_DIR/verify_toolchain.sh" "$PLATFORM_TOOLS"
# --strip-all is llvm-objcopy's equivalent of strip -s, which removes everything
# that --strip-unneeded would as well.
"$PLATFORM_TOOLS/llvm/bin/llvm-objcopy" --strip-all "$PROGRAM_FILE"
# Check the stripped file as build.sh checks the unstripped one.
bash "$SDK_DIR/verify_elf.sh" "$PROGRAM_FILE"
echo "Stripped: $PROGRAM_FILE"
