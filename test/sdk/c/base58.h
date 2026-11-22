#pragma once

// Base58, as Solana (and Bitcoin) write addresses, for test_sdk, which reads addresses from its arguments and prints
// them as text, to compare its results with solxact's.  This is part of the tests, not of the C SDK: the SDK has no use
// for addresses as text, and a client that does has its own means of encoding them.



// The longest base58 encoding of an address, not counting the terminating zero byte
#define BASE58_ADDRESS_MAX_LENGTH 44


// Writes into [result], which must have room for BASE58_ADDRESS_MAX_LENGTH + 1 characters, the base58 encoding of
// [address], terminated by a zero byte, and returns its length
uint32_t base58_encode_address(const SolPubkey *address, char *result);


// Decodes the base58 string [string] (terminated by a zero byte) into [address].  Returns false if it is not the base58
// encoding of a 32 byte address.
bool base58_decode_address(const char *string, SolPubkey *address);
