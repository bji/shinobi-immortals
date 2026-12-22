These scripts use the solxact program:

https://github.com/bji/solxact

These scripts encode transactions for all Shinobi Immortals commands.

The *_tx.sh scripts all read common.sh, so it must be kept in the same directory as them.

show.sh prints the accounts of the program as JSON.  In addition to solxact, it needs curl, jq, and base64 (which
must support the -d option).

admin_add_entries_to_block_tx.sh checks the strings in each entry's metadata if it is given the metadata file and salt
rather than a SHA-256; prefer this, since metadata cannot be corrected once an entry has been added.  This needs iconv
and sha256sum.

These are GNU Bash scripts; the commands contained therein should be fairly easily ported to other scripting environments.
