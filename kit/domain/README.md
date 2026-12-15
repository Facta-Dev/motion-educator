# The domain layer

Application rules without a database.

- `ports.py` — `typing.Protocol` interfaces: `ProjectRepository`,
  `FilmRepository`, `DocumentRepository`, `SchemaRepository`,
  `PlanRepository`, `ProjectDocumentRepository`, `ReviewRepository`,
  `DeliveryRepository`, `RunRepository` and `UnitOfWork`.
  `kit.data.sqlite.SqliteStore` satisfies them structurally.
- `validation.py` — the pure JSON-schema-style `validate`, and
  `validate_doc(store, kind, body)` against the current schema port.
- `metrics.py` — `check.txt`/`mix.txt` parsing and film metrics assembly,
  with the registry documents as the fallback when files are absent.
- `services.py` — one function per CLI command: film sync, document
  get/put/list/import/export/verify/validate, schema list/get/put, project
  add/list, review add, deliver, run, status, import-series,
  import-deliveries, plan seed/list/get/set/status and project documents.

**Dependency rule:** domain code depends only on the ports (plus the standard
library and static seed data). It never imports `sqlite3` and contains no SQL;
that belongs to `kit/data`. Presentation stays in the CLI adapter
(`kit/tools/registry.py`), so services return data and keep the same
`SystemExit` messages the CLI has always printed.
