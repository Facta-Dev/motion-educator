# Vector search in SQLite — implemented in the registry

Reference: the *RAG con SQLite y Ollama* episode (atareao, 2026-08-03). The
prototype lived at `series-work/kb/kb.py`; this is its port into the kit's
hexagonal architecture. SQLite is the whole store: FTS5 for text, `bge-m3`
embeddings over Ollama for semantics, hybrid ranking for retrieval. Everything
stays local.

## Layer rule

The knowledge base follows the same split as the rest of the registry:

```
kit/tools/registry.py    CLI: kb index/search/stats, composition root
kit/domain/knowledge.py  chunking, SHA-256 index plan, RRF — no SQL
kit/domain/ports.py      KnowledgeRepository, EmbeddingProvider, EmbeddingError
kit/data/sqlite.py       SqliteStore implements every knowledge query
kit/data/ollama.py       OllamaEmbeddings: POST /api/embed, L2 normalization
kit/data/schema.sql      knowledge_* DDL and FTS5 triggers (user_version = 8)
```

No SQL outside `kit/data`; the domain never imports `sqlite3`. Embedding
providers are injected: production uses `OllamaEmbeddings`, tests use a
deterministic fake and make no network calls.

## Schema (version 8)

```sql
CREATE TABLE knowledge_sources (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  kind TEXT NOT NULL,              -- playbook, series, storyboard, doc, ...
  sha256 TEXT NOT NULL,
  size INTEGER,
  metadata_json TEXT,              -- YAML frontmatter, verbatim
  indexed_at TEXT NOT NULL,
  UNIQUE (project_id, path)
);
CREATE TABLE knowledge_chunks (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES knowledge_sources(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  heading TEXT,
  content TEXT NOT NULL,           -- heading + body, plain text
  tokens INTEGER,                  -- whitespace word estimate
  created_at TEXT NOT NULL
);
CREATE VIRTUAL TABLE knowledge_fts USING fts5(
  content, tokenize='unicode61 remove_diacritics 1',
  content='knowledge_chunks', content_rowid='id'
);
-- knowledge_fts_ai / knowledge_fts_ad / knowledge_fts_au keep it in sync.
CREATE TABLE knowledge_embeddings (
  chunk_id INTEGER PRIMARY KEY REFERENCES knowledge_chunks(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  vector BLOB NOT NULL             -- float32, L2-normalized
);
```

Indexes: `knowledge_sources(project_id, kind)`,
`knowledge_chunks(source_id, ordinal)`, `knowledge_embeddings(model)`.
Text bodies stay plain (they are the search surface); vectors are raw float32,
because compression does not help high-entropy data. `knowledge_embeddings`
holds one row per chunk: re-embedding with a different model replaces the row,
and the model/dimensions travel with the vector.

## Chunking

- YAML frontmatter is split off with a regex and stored in `metadata_json`;
  it never reaches a chunk.
- Sections split at H1–H3. H4 and deeper stay inside their parent section.
- Code fences are tracked line by line: `#` lines inside a fence are content,
  and a blank line inside a fence does not split a paragraph.
- Paragraphs are packed to `MAX_WORDS = 400`; when a new paragraph would
  overflow, the chunk is emitted and the tail paragraphs (at least
  `OVERLAP_WORDS = 60` words) start the next one.
- Each chunk is prefixed with its heading (`# Heading\n\nbody`), so BM25 and
  the embedding both see the section title. The heading is part of the stored
  content, which is what the prototype did; snippets therefore show it.
- Only markdown is walked: `.git`, `node_modules`, build output and dotted
  directories are skipped.

## Indexing

`kb index` is incremental by SHA-256:

1. Each file is hashed and compared with `knowledge_sources.sha256`.
2. Unchanged files are skipped (`--force` reindexes them).
3. A changed source is deleted and reinserted with fresh chunks in one
   transaction; the chunk cascade removes its embeddings, and the FTS delete/
   insert triggers keep the index consistent.
4. A source that disappears from the roots, or becomes empty, is removed.
5. `knowledge_fts` is rebuilt once per batch.
6. When embeddings are enabled, every chunk with no row for the requested
   model is embedded in batches of 16. This also backfills a previous
   `--no-embed` run. If Ollama fails, the text index is still committed and
   the CLI reports `embedding skipped: …`.

`--no-embed` indexes text only. `kb search --mode text` then works with no
server; a later `kb index` (without `--no-embed`) adds the vectors without
re-chunking.

## Search

1. **Text**: FTS5 `MATCH` over an OR of quoted terms, BM25 `rank`, and
   `snippet(..., '<<', '>>', '…', 24)`. Scores are `-rank`.
2. **Vector**: the query is embedded with the same model, L2-normalized, then
   every stored float32 vector is scored with a dot product. Vectors whose
   dimensions do not match the query are skipped, so models never mix.
3. **Hybrid** (default): Reciprocal Rank Fusion of both lists,
   `score = Σ 1/(60 + rank)`. Both lists are fetched at `2 × limit` before
   fusion.

At tens of thousands of chunks the numpy scan is cheap; `sqlite-vec` remains
an option later, not a dependency. If Ollama is unreachable, `kb search`
prints `vector search skipped: …` on stderr and hybrid falls back to the text
list.

## CLI

```sh
python3 kit/tools/registry.py kb index --root ~/Github/ai-coding-playbook --kind playbook
python3 kit/tools/registry.py kb index --project el-contrato --root ~/motion-films --no-embed
python3 kit/tools/registry.py kb search "where did we fix the limiter ceiling" --mode hybrid --limit 8
python3 kit/tools/registry.py kb search "limiter" --mode text
python3 kit/tools/registry.py kb stats
```

`kb index` takes one or more `--root` (repeatable), `--kind`, `--model`
(default `bge-m3`), `--no-embed` and `--force`. It resolves the project like
`plan` does: `--project SLUG`, or the only project in the database. `kb
search` takes `--mode text|vector|hybrid`, `--limit` and `--model`. `kb stats`
prints the database path, source/chunk/embedding counts and one line per
model/dimension pair.

Output of a source run:

```text
indexed 3 source(s), 12 chunk(s), 0 embedding(s); skipped 1 unchanged, removed 0 stale
database /path/.motion/registry.db
sources 3, chunks 12, embeddings 12
  model bge-m3 dims 1024: 12 vectors
```

## Tests

`kit/tools/test_knowledge.py` (stdlib `unittest`, no network) covers:

- frontmatter stripping, H1–H3 splitting, overlap, code fences;
- FTS triggers on insert, update and delete (including the cascade);
- incremental index: skip unchanged, replace changed, remove deleted/empty;
- a deterministic `EmbeddingProvider` round-trip, float32 normalization and
  backfill;
- RRF ordering and hybrid ranking;
- the `kb index/search/stats` CLI output on a temp database.

Vector search in production was also smoke-tested against local Ollama with
`bge-m3` (1024 dims) on a three-file fixture; tests itself never start a
server. Missing models produce a clear `ollama pull <model>` error.

## Costs and risks

- **Storage**: 4 KB/vector at 1024 dims; 30k chunks ≈ 120 MB of vectors.
  The registry keeps knowledge tables in the same database (text plain,
  vectors raw).
- **Embedding time**: CPU hours for a first full index; batch size is 16 and
  each source is checkpointed, so a failure resumes.
- **Model drift**: changing the model invalidates vectors for that model;
  `model`/`dimensions` are stored and searches filter by model. Never mix
  models in one search.
- **Language**: `unicode61 remove_diacritics 1` handles Spanish accents;
  Spanish morphology is covered by the semantic side rather than by stemming.
- **Privacy**: embeddings are derived from internal documents; keep the
  database in the private repository. Ollama is `127.0.0.1` only.
- **Freshness**: run `kb index` after edits (the knowledge-sync hooks are the
  natural place); unchanged files cost one hash each.

## Not yet implemented

- Per-shot/per-fact chunks for storyboard and plan JSON (markdown only today).
- Metadata filters by kind/date/language in `kb search`.
- An explicit `kb embed` backfill command; `kb index` already backfills the
  requested model.
- `sqlite-vec` ANN indexes; the numpy scan is the intended scale.
