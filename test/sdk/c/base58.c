// The implementation of base58.h, which documents each of its functions: base58, for the tests

#include "base58.h"


// The base58 alphabet
#define BASE58_ALPHABET "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


uint32_t base58_encode_address(const SolPubkey *address, char *result)
{
    // Each leading zero byte is encoded as a leading "1"
    uint32_t zeros = 0;
    while ((zeros < sizeof(address->x)) && (address->x[zeros] == 0)) {
        zeros++;
    }

    // Convert the remaining bytes, a big-endian base 256 number, into base 58 digits, held least significant first.
    // Each byte multiplies the number so far by 256 and adds the byte.
    uint8_t digits[BASE58_ADDRESS_MAX_LENGTH];
    uint32_t digit_count = 0;
    for (uint32_t i = zeros; i < sizeof(address->x); i++) {
        uint32_t carry = address->x[i];
        for (uint32_t j = 0; j < digit_count; j++) {
            carry += ((uint32_t) digits[j]) * 256;
            digits[j] = (uint8_t) (carry % 58);
            carry /= 58;
        }
        while (carry > 0) {
            digits[digit_count++] = (uint8_t) (carry % 58);
            carry /= 58;
        }
    }

    // Emit the leading "1"s and then the digits, most significant first
    uint32_t length = 0;
    for (uint32_t i = 0; i < zeros; i++) {
        result[length++] = '1';
    }
    for (uint32_t i = digit_count; i > 0; i--) {
        result[length++] = BASE58_ALPHABET[digits[i - 1]];
    }
    result[length] = 0;

    return length;
}


bool base58_decode_address(const char *string, SolPubkey *address)
{
    // Each leading "1" is a leading zero byte
    uint32_t zeros = 0;
    while (string[zeros] == '1') {
        zeros++;
    }

    // Convert the remaining characters, a big-endian base 58 number, into bytes, held least significant first.  Each
    // character multiplies the number so far by 58 and adds the character's value.
    uint8_t bytes[sizeof(address->x)];
    uint32_t byte_count = 0;
    for (const char *c = &(string[zeros]); *c; c++) {
        // The value of the character
        uint32_t carry = 58;
        for (uint32_t v = 0; v < 58; v++) {
            if (BASE58_ALPHABET[v] == *c) {
                carry = v;
                break;
            }
        }
        if (carry == 58) {
            return false;
        }
        for (uint32_t j = 0; j < byte_count; j++) {
            carry += ((uint32_t) bytes[j]) * 58;
            bytes[j] = (uint8_t) (carry & 0xff);
            carry >>= 8;
        }
        while (carry > 0) {
            if (byte_count == sizeof(bytes)) {
                return false;
            }
            bytes[byte_count++] = (uint8_t) (carry & 0xff);
            carry >>= 8;
        }
    }

    // The leading zero bytes and then the bytes, most significant first, must make exactly 32 bytes
    if ((zeros + byte_count) != sizeof(address->x)) {
        return false;
    }
    for (uint32_t i = 0; i < zeros; i++) {
        address->x[i] = 0;
    }
    for (uint32_t i = 0; i < byte_count; i++) {
        address->x[zeros + i] = bytes[byte_count - 1 - i];
    }

    return true;
}
