#pragma once


// This is a unix timestamp
typedef int64_t SI_timestamp_t;

// 32 bytes of a SHA-256 value
typedef struct
{
    uint8_t x[32];
} SI_sha256_t;

// This is a 64 bit seed value used to make the SHA-256 of an entry unguessable
typedef uint64_t SI_salt_t;
