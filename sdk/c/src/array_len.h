#pragma once

// A private header of the SDK, not part of its interface: it is in src, not inc, so that clients do not see it.

// The number of elements of an array
#define ARRAY_LEN(x) (sizeof(x) / sizeof((x)[0]))
