// The implementation of shinobi_immortals/entry.h, which documents each of its functions

#include "shinobi_immortals/entry.h"
#include "array_len.h"
#include "sha256.h"


void SI_compute_entry_sha256(const SI_EntryMetadata *metadata, SI_salt_t salt, SI_sha256_t *result)
{
    SI_sha256_t metadata_sha256;
    SI_Bytes metadata_bytes = { (const uint8_t *) metadata, sizeof(*metadata) };
    SI_sha256(&metadata_bytes, 1, &metadata_sha256);

    uint8_t salt_bytes[8];
    for (unsigned i = 0; i < 8; i++) {
        salt_bytes[i] = (uint8_t) (salt >> (8 * i));
    }
    SI_Bytes strings[] = { { metadata_sha256.x, sizeof(metadata_sha256.x) }, { salt_bytes, 8 } };

    SI_sha256(strings, ARRAY_LEN(strings), result);
}
