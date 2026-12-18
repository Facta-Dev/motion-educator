# The motion registry

One SQLite database for every project that uses the kit. The kit stays
per-film; the registry is the portfolio view: which projects exist, which
films they built, what each independent review said, where the cut was
delivered, and the state each pipeline run left behind.

## Where it lives

- A project-local database: `<project>/.motion/registry.db`. Commands resolve
  it by walking up from the current directory, so running the kit from the
  project root uses the project's own store. This is the one to commit to the
  project's private repository.
- Global fallback: `~/.motion-educator/registry.db`.
- Override per command with `--db PATH`, or globally with `MOTION_REGISTRY_DB`.

The database is SQLite (WAL); it uses only the Python standard library.

## Layers: ports and adapters

The registry is split so SQL has exactly one home:

```
kit/tools/registry.py    CLI: argparse, output strings, composition root
kit/domain/services.py   application rules, behind the Protocols
kit/domain/knowledge.py  knowledge base: chunking, index plan, hybrid search
kit/domain/ports.py      ProjectRepository, FilmRepository, ..., KnowledgeRepository,
                         EmbeddingProvider, UnitOfWork
kit/data/sqlite.py       SqliteStore: every query; connect/tx/default_db
kit/data/ollama.py       OllamaEmbeddings: local /api/embed adapter
kit/data/schema.sql      all DDL and the current_* views (user_version = 9)
kit/data/seed.py         built-in schemas and the season-3 plan
```

**No SQL outside `kit/data`.** New queries go on `SqliteStore`; services never
import `sqlite3`. `registry.py` keeps the old helper names as thin wrappers
(`connect`, `tx`, `default_db`, `current_doc`, `film_row`, `doc_put_raw`,
`pdoc_put_raw`, `validate`, `read_film`, `validate_doc`, `_doc_import`,
`backup_db`) so `mix.py` and the tests keep working.

## Storage layout and compression

Document bodies (`documents` and `project_documents`) are stored
zlib-compressed. The `encoding` column is `'zlib'`; `'plain'` exists only for
migration. The sha256 is computed over the **plaintext** body, so versions,
`doc verify` and existing hashes are unchanged. Readers (`doc get`,
`pdoc get`, `doc export`, `mix.py`, `store.mjs`) decompress transparently;
`doc put` and `pdoc put` compress on write.

`connect()` migrates a version-5 database on open: it adds `encoding`,
compresses every plaintext row in one transaction, and keeps the plaintext
sha. Schema version 8 added the review evidence columns, the film state hashes
and the `publications` table; version 9 adds `reviews.kind`
(`visual|listen`), the delivery evidence hashes and `runs.finished_at`. The
DDL and the schema seed run only when `user_version < SCHEMA_VERSION`, so
opening a current database writes nothing.
`CREATE TABLE IF NOT EXISTS` plus an `ALTER TABLE` sweep migrates older
databases on open without touching existing rows. The same compression sweep
is explicit and idempotent; `--vacuum` reclaims the pages afterwards (VACUUM
cannot run inside a transaction):

```sh
python3 kit/tools/registry.py compress --vacuum
# compress: N document(s) compressed
# compress: vacuum done
```

A second run reports `0 document(s) compressed`. On the production database
(123.7 MB, 120.9 MB of documents, 115 MB of storyboard versions) this is
expected to land around 15–20 MB, because storyboards and pair state are
highly repetitive JSON.

## Documents: the database is the source of truth

The per-film JSON contracts are stored as versioned documents, not as separate
files:

| kind | file it replaces |
|---|---|
| `storyboard` | `storyboard.json` |
| `cues` | `cues.json` |
| `voice` | `voice/voice.json` |
| `words` | `voice/words.json` |
| `take` | `voice/take.json` |

`documents` is append-only: every write adds a version, and the
`current_documents` view points at the newest. `doc put --expect-version N`
fails if another writer moved the document, which is the optimistic lock for
parallel work.

The contracts themselves live in SQLite too: `schemas` holds one versioned
body per kind (`storyboard`, `cues`, `voice`, `words`, `take`, `template`) and
`current_schemas` points at the newest. `doc put` validates against the
current schema before writing; `doc validate` re-checks the documents already
stored; `schema put` adds a version, `schema get` prints it, `schema list` shows
the set and `schema validate KIND [--file PATH]` checks any JSON body against
the current schema (stdin by default). `render.mjs` and `check.mjs` use that
command for `templates/<key>/template.json`, the one kit asset with a schema.
No schema file is read at runtime.

```sh
python3 kit/tools/registry.py schema list
python3 kit/tools/registry.py schema get storyboard
python3 kit/tools/registry.py schema validate template --file templates/glass/template.json
python3 kit/tools/registry.py doc validate FILM
```

Every write command runs inside one `BEGIN IMMEDIATE` transaction, opened
before the handler; nested calls (including `doc put`) join it, so the busy
retry covers the whole command and two producers cannot both insert version 1.
A failed import or a stale version rolls back whole, leaving no half-written
state. `backup` and `compress --vacuum` run their `VACUUM` outside a
transaction.

File copies are **exports**, not sources. `doc export` regenerates them for
tools that have not been ported yet; `doc verify` compares each file's hash
with the database and fails on drift. All kit readers go through
`kit/tools/store.mjs` (or the same lookup in `mix.py`), the renderer serves
`/storyboard.json` and `/voice/voice.json` from the documents, and `film add` +
`doc put` can create a film with no JSON on disk at all. The series builders
write through `doc put`; `store.putDoc` no longer refreshes a file after a
successful write, and the 190 JSON exports were removed from the 38 series
film folders. `series-work/registry_doc.py export_all()` materialises them for
a delivery, the one place that still needs files.

```sh
python3 kit/tools/registry.py doc list  FILM
python3 kit/tools/registry.py doc get   FILM storyboard
python3 kit/tools/registry.py doc put   FILM storyboard --file storyboard.json --expect-version 3
python3 kit/tools/registry.py doc import FILM
python3 kit/tools/registry.py doc export FILM
python3 kit/tools/registry.py doc verify FILM
```

`doc get`, `doc list`, `doc export`, `film show` and `status` open the database
read-only (`file:...?mode=ro`). They never run the DDL, the seed or a write
transaction, so a read during a producer's write leaves `PRAGMA data_version`
unchanged and returns without waiting on the writer. A read command on an older
schema migrates through a short writable open first and then continues
read-only, so `status` works on a v7 database. Writers retry `SQLITE_BUSY` with
bounded backoff; `doc put` is idempotent, so a retried write creates exactly one
version.

For a film with a project database, `kit/tools/store.mjs` is SQLite-only:
`getDoc` never falls back to a neighbouring JSON (a missing document is
`null`, a database error throws) and `putDoc` never writes one. The file
fallback exists only for a scratch film with no `.motion/registry.db` anywhere
above it. `MOTION_KIT` that does not name a kit throws at module load instead
of silently reading files.

## Review evidence, deliveries and publications

A review is bound to the content it saw:

```sh
python3 kit/tools/registry.py review add FILM --round 4 --verdict FIX --sampled-shots 12
python3 kit/tools/registry.py review add FILM --round 5 --verdict SHIP \
  --storyboard-sha256 "$(sqlite3 .motion/registry.db "SELECT sha256 FROM current_documents d JOIN films f ON f.id=d.film_id WHERE f.slug='FILM' AND kind='storyboard'")" \
  --master-sha256 "$(sha256sum out/FILM.mp4 | cut -d' ' -f1)" \
  --sampled-shots 12
python3 kit/tools/registry.py review add FILM --round 6 --verdict SHIP --kind listen \
  --storyboard-sha256 "$STORYBOARD_SHA" --master-sha256 "$MASTER_SHA" --sampled-shots 12
python3 kit/tools/registry.py deliver FILM --destination ~/Dropbox/... \
  --storyboard-sha256 "$STORYBOARD_SHA" --master-sha256 "$MASTER_SHA"
```

- A `SHIP` requires `--storyboard-sha256`, `--master-sha256` and
  `--sampled-shots` (at least 1). `--prompt-sha256` is optional; FIX/BLOCK
  rounds may record any of them. `--kind visual|listen` says what was reviewed.
- A `SHIP` is refused when any component both it and an earlier FIX/BLOCK
  recorded matches — a FIX that named the master refuses a SHIP of that same
  master even when the storyboard hash differs. Re-rolling unchanged content is
  not a review.
- `deliver` requires the two hashes, requires the latest review overall to be a
  SHIP (a later FIX/BLOCK blocks delivery), and refuses unless they match both
  the current film (its storyboard document and its master file) and that SHIP.
  `films.document_sha256` and `films.rendered_sha256` carry the current values,
  and the delivery row stores the hashes it verified.
- Sampling rule: cover every act (one legible sheet per act) and every
  fact- or number-bearing shot. `sampled_shots` records the count so a reviewer
  cannot claim coverage they did not look at.
- `publication add FILM --platform youtube --url URL [--published-at ISO]`
  records where a film went; `publication list` reads it back.
  `status --json --manifest` emits every delivered film with its hashes,
  publication state and `reviewed`: true only when the latest SHIP names the
  current document and master, so an unreviewed build is never upload-ready.

`film show --json` is the orchestration state production resumes from — slug,
status, current hashes, the latest review (verdict, kind, hashes), the latest
delivery (destination, hashes), the latest publication and the plan row:

```sh
python3 kit/tools/registry.py film show FILM --json
```

Stages recorded in `runs` are `plan`, `storyboard`, `voice`, `render`, `check`,
`mix`, `deliver` and `publish`. `run --start` writes the row with `created_at`
and no `finished_at` (in flight); `run --finish --status ok|failed` closes the
same row with `finished_at`. The database is the only place a pipeline's state
lives.

## Setup and the private repository

`setup` creates the workspace and, with `--create-repo`, its private GitHub
repository — the same shape as the production repository this kit was built
for:

```sh
python3 kit/tools/registry.py setup mi-proyecto --root ~/motion-work \
  --title "Mi proyecto" --github mi-org/mi-motion-work --create-repo
```

`connect()` also writes a `VACUUM INTO` copy before migrating a database written
by an older schema, and `backup` does the same on demand — run it before
committing the database.

It creates `films/`, `series-work/` and `.motion/` (the local database),
initializes git when the root is not a repository, writes a `.gitignore`
(`out/`, media, WAL files), and — only with `--create-repo` and an
authenticated `gh` — creates the **private** repository, adds `origin` and
pushes `main`. Without `--create-repo` it never touches GitHub.

## Multiple projects

A project is a root directory that owns films. `film sync` resolves the film's
project by longest root prefix; `--project SLUG` overrides it. Films from
different repositories can live anywhere:

```sh
python3 kit/tools/registry.py project add el-contrato --root ~/motion-films \
  --title "El Contrato — AI Coding Playbook series" \
  --repo https://github.com/Facta-Dev/motion-films
python3 kit/tools/registry.py project add otro-proyecto --root ~/work/otro
```

## Commands

| Command | What it does |
|---|---|
| `init` | Create the schema (implicit on any other command). |
| `project add SLUG --root PATH [--title --repo --upstream]` | Register or update a project root. |
| `project list` | Projects with their film counts. |
| `film sync FILM_DIR [--project --episode --language --kit --as-of]` | Upsert a film and read its metrics. The documents in SQLite win; `storyboard.json`, `voice/`, `out/check.txt` and `out/*.mix.txt` are only read when the document (or the film row) is absent, so a DB-only film syncs. Never renders. |
| `film show FILM_DIR [--project] [--json]` | The orchestration state: status, hashes, latest review (verdict/kind/hashes), latest delivery (destination/hashes), latest publication and plan row. Read-only. |
| `review add FILM_DIR --round N --verdict SHIP\|FIX\|BLOCK [--kind visual\|listen --summary --findings --reviewer --storyboard-sha256 --master-sha256 --prompt-sha256 --sampled-shots N]` | Record a verdict bound to the content it saw; `SHIP` requires the hashes and sampled shots and sets the film status to `shipped`. |
| `deliver FILM_DIR --destination PATH --storyboard-sha256 H --master-sha256 H [--note]` | Record a delivery only when the hashes match the current film and the latest SHIP; sets `delivered` if the film was lower. |
| `publication add FILM --platform P --url U [--published-at ISO --note]` / `publication list [--project --json]` | Where a film was published. |
| `run FILM_DIR --stage S (--status S \| --start \| --finish) [--note]` | Record a pipeline stage: `--start` opens it (in flight), `--finish` closes it with `finished_at`. Stage names are listed above. |
| `status [--project SLUG] [--json] [--manifest]` | The portfolio table; `--json --manifest` is the upload manifest, with `reviewed` bound to the latest SHIP's hashes. |
| `import-series SLUG --root MOTION_FILMS_ROOT` | Walk `films/series-*` and `series-work/pairs/*.json`; sync films and keep each pair's full JSON in `runs.state_json`. |
| `import-deliveries SLUG --root SERIES_ROOT` | Match each film to `SERIES_ROOT/<lang>/NN-slug` and record the delivery. |
| `backup [--to PATH]` | Write a consistent copy with `VACUUM INTO` (default: `registry.db.bak-TIMESTAMP` next to the database); refuses to overwrite. |
| `compress [--vacuum]` | Compress any plaintext document rows in one transaction (idempotent); `--vacuum` then reclaims the freed pages. |
| `kb index --root PATH [--project --kind --model --no-embed --force]` | Incrementally index markdown (SHA-256); chunk, FTS5, optional `bge-m3` embeddings. |
| `kb search QUERY [--mode text\|vector\|hybrid --limit --model]` | BM25, vector or RRF-fused results with path, heading, score and snippet. |
| `kb stats` | Source, chunk and embedding counts, plus vectors per model/dimension. |
| `self-test` | Build a temporary database and exercise sync/review/deliver. |

## Pipeline hook

`make.mjs` ends with a best-effort `registry.py film sync <film>`: a film that
belongs to a registered project updates its row after every build; a film
outside any project prints a warning and the build still succeeds.

## Tables

- `projects` — slug, title, root, repo URL, upstream URL.
- `films` — one row per film folder: episode, language, status
  (`draft` → `built` → `checked` → `delivered` → `shipped`), duration, frames,
  fps, shots, facts, wpm, STT agreement, LUFS, true peak, effects, storyboard
  hash, the current storyboard document sha (`document_sha256`), the master
  file sha (`rendered_sha256`), kit version and source commit.
- `reviews` — round, verdict, kind (`visual` or `listen`), summary, findings
  JSON, reviewer, and the evidence: `storyboard_sha256`, `master_sha256`,
  `prompt_sha256`, `sampled_shots`.
- `deliveries` — destination path, the `storyboard_sha256` and
  `master_sha256` it verified, and timestamp.
- `publications` — film, platform, URL, published_at, note; one row per place
  a film was published.
- `runs` — stage, status, note, the full state JSON (the pair files), and the
  start/finish timestamps: `created_at` and `finished_at` (null while the
  stage is in flight).
- `plan_episodes` — the season plan: code, track (`feature`/`product`), slug,
  title, promise, target seconds and word budgets, beat map, sources, status
  (`planned` → `scripted` → `voiced` → `rendered` → `reviewed` → `delivered`)
  and batch. The plan is data, not a markdown file.
- `documents` — one row per kind and version, body zlib-compressed
  (`encoding = 'zlib'`), sha256 over the plaintext body;
  `current_documents` points at the newest.
- `project_documents` — versioned project-level data that used to live in
  markdown/JSON files: the numbers sheet, per-episode fact sheets, pair
  states, season plans, reuse/product inventories, queue and process notes,
  and evidence artifacts. Same append-only/versioned shape and compression as
  film documents. `schemas`/`current_schemas` hold the JSON schemas (plaintext
  — they are small).
- `knowledge_sources`, `knowledge_chunks`, `knowledge_fts`,
  `knowledge_embeddings` — the local knowledge base (schema version 8). Sources
  are hashed for incremental indexing; chunks feed an FTS5 external-content
  table; embeddings are float32 L2-normalized BLOBs keyed by chunk and model.
  Text stays plain; only document bodies use zlib.

### Two use cases

1. **Source lookup before a claim.** Index the playbooks and the series'
   source notes once; `kb search "<the thing a fact sheet needs>"` finds the
   section and its path before a builder writes `facts[]`.
2. **Reuse search across a season.** Index `series-work/` so a new episode can
   find the episode that already explained a mechanism, instead of rebuilding
   the same diagrams.

The playbook and series trees can be indexed together (`--root` repeats):

```sh
python3 kit/tools/registry.py kb index --project el-contrato \
  --root ~/motion-films/series-work \
  --root ~/motion-films/playbooks \
  --no-embed
python3 kit/tools/registry.py kb search "register allocation" --mode text
```

There is no second search engine: markdown is chunked, hashed, stored in
`knowledge_*` and searched with FTS5 (plus optional `bge-m3` vectors).

## Project documents

```sh
python3 kit/tools/registry.py pdoc import --project el-contrato --root ~/motion-films
python3 kit/tools/registry.py pdoc list --project el-contrato
python3 kit/tools/registry.py pdoc get numbers --project el-contrato
python3 kit/tools/registry.py pdoc put numbers --file numbers.md --project el-contrato
python3 kit/tools/registry.py pdoc export numbers --out numbers.md --project el-contrato
```

`pdoc import` captures the known data files under `series-work/` (numbers,
`pairs/*-numbers.md`, `pairs/*.json`, season plans, `reuse.md`,
`product-sources.md`, `pack_inventory.json`, every other
`season-3/*.json` such as `voice-status.json`, process notes and evidence).
The files become exports/history; the database is the source of truth.

## Season plans

```sh
python3 kit/tools/registry.py plan seed --project el-contrato
python3 kit/tools/registry.py plan list --project el-contrato
python3 kit/tools/registry.py plan get E20 --project el-contrato
python3 kit/tools/registry.py plan status E20 --project el-contrato --status rendered
python3 kit/tools/registry.py plan set E20 --project el-contrato --promise "…" --beats beats.json
```

`plan seed` inserts the built-in season-3 plan (26 episodes: E20–E24 features,
B01–B21 products) once; it never overwrites statuses already set. The six-beat
archetype lives in `beats_json` (hook, problem, why, solution, benefit, CTA)
with seconds and word budgets per track.

Status only moves forward: a later `film sync` does not downgrade a
`delivered` or `shipped` film.

## Knowledge base

`kb` indexes markdown into SQLite: FTS5 for text, optional `bge-m3` vectors
for semantics. See [vector-search.md](vector-search.md) for the design.
`kb index` is incremental by SHA-256, replaces changed sources in one
transaction, removes sources that disappear, and rebuilds FTS once per batch.
`--no-embed` keeps it text-only; a later plain `kb index` backfills the
vectors.

```sh
python3 kit/tools/registry.py kb index --project el-contrato --root ~/motion-films/series-work --no-embed
python3 kit/tools/registry.py kb index --project el-contrato --root ~/motion-films/series-work --model bge-m3
python3 kit/tools/registry.py kb search "limiter ceiling" --mode hybrid --limit 5
python3 kit/tools/registry.py kb search "register" --mode text
python3 kit/tools/registry.py kb stats
```

The project resolves like `plan`: `--project SLUG`, or the only project in
the database. Embeddings talk to Ollama at `OLLAMA_HOST` (default
`http://127.0.0.1:11434`); a missing model fails with `ollama pull <model>`,
and hybrid search falls back to the text list if Ollama is down. The chunker
handles frontmatter, H1–H3 sections, ~400-word chunks with 60 words of
overlap, and keeps code fences intact. No SQL lives outside `kit/data`: the
service in `kit/domain/knowledge.py` depends on `KnowledgeRepository` and
`EmbeddingProvider`, and tests inject a deterministic fake provider.

## Example queries

```sh
sqlite3 ~/.motion-educator/registry.db \
  "SELECT episode, language, status, verdict FROM films f
     LEFT JOIN (SELECT film_id, verdict FROM reviews ORDER BY round DESC) r ON r.film_id=f.id
    ORDER BY episode, language;"
```

```sh
sqlite3 ~/.motion-educator/registry.db \
  "SELECT episode, language, wpm, stt_agreement FROM films WHERE wpm < 120;"
```
