# The data layer

Adapters only. Everything that touches SQLite lives here:

- `schema.sql` — the whole DDL and the `current_*` views, schema version 6.
- `sqlite.py` — `connect`, `tx`, `default_db`, `backup_db` and `SqliteStore`,
  the adapter that implements the ports in `kit/domain/ports.py`.
- `seed.py` — the built-in document schemas and the season-3 plan seed.

**Rule: no SQL outside `kit/data`.** New queries go on `SqliteStore` (or in
`schema.sql`); callers get plain data back. `grep -nE
'\b(SELECT|INSERT|UPDATE|DELETE|CREATE TABLE|PRAGMA)\b' kit/tools/registry.py
kit/domain/*.py` must return nothing.

## Document compression

Document bodies (`documents` and `project_documents`) are stored
zlib-compressed. The `encoding` column is `'zlib'`; `'plain'` exists only so a
version-5 database can be migrated. The sha256 is computed over the
**plaintext** body, so versions, `doc verify` and existing hashes stay stable.
`SqliteStore` decompresses transparently on read and compresses on write;
callers never see bytes.

`schema.sql` sets `PRAGMA user_version = 6`. `connect()` migrates a version-5
database on open: it adds the `encoding` column and compresses plaintext rows
in one transaction. The same sweep is available explicitly, and
`--vacuum` reclaims the freed pages afterwards (VACUUM cannot run inside a
transaction):

```sh
python3 kit/tools/registry.py compress --vacuum
```

The sweep is idempotent: a second run reports `0 document(s) compressed`.
