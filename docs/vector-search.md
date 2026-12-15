# Vector search in SQLite — analysis and plan

Reference: the *RAG con SQLite y Ollama* episode (atareao, 2026-08-03): markdown
chunking, frontmatter stripping, FTS5 for text, `bge-m3` embeddings stored as
float32 BLOBs, incremental indexing by MD5, and a local-only query loop. This
note maps that approach onto the kit's hexagonal layout and the SQLite registry.

## What the article gets right, and what we change

Keep:

- **SQLite as the whole store**: one file, no server, FTS5 in the box.
- **FTS5 external-content table** (`content='chunks'`) plus triggers, so the
  text is not duplicated; `snippet()` and BM25 `rank` for the answer.
- **Chunking by markdown headings** with a token cap and overlap; frontmatter
  parsed separately and kept as metadata.
- **Embeddings as float32 BLOBs** (1024 dims × 4 bytes = 4 KB per vector);
  normalization makes cosine a dot product.
- **Incremental indexing by content hash**: reindex only new/changed/deleted
  sources.
- **Local-only**: Ollama on `127.0.0.1`, no cloud, no data leaving the machine.

Change for this repo:

- Hashing with **SHA-256**, not MD5.
- The article's `texto.split()` token estimate is fine for chunk *boundaries*;
  store the real token count only when a tokenizer is available. Add
  `tiktoken` only if a hard budget is needed.
- Do not put SQL in the indexer/query services: the tables live behind a
  `KnowledgeRepository` port (see `docs/architecture.md`).
- Do not index binary/media; index markdown, playbook files and the JSON
  documents' text fields.
- At our scale (tens of thousands of chunks) a numpy dot-product scan beats
  adding `sqlite-vec`; the extension is an option later, not a dependency.

## Local capability check (2026-12-15)

- SQLite **3.54.0** with FTS5 (`unicode61 remove_diacritics 1`) — works.
- numpy **2.5.1** — available; cosine scan is cheap.
- Ollama is running. `nomic-embed-text` (768 dims, 274 MB) is installed;
  **`bge-m3` is not** and should be pulled (1.1 GB) for Spanish/English
  quality. The model is configuration, not code: `embedding_model` in the
  index metadata.

## Schema (data layer)

```sql
CREATE TABLE knowledge_sources (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  kind TEXT NOT NULL,              -- playbook, storyboard, fact, review, doc
  sha256 TEXT NOT NULL,
  size INTEGER,
  metadata_json TEXT,              -- frontmatter/title/tags/as-of
  indexed_at TEXT NOT NULL,
  UNIQUE (project_id, path)
);
CREATE TABLE knowledge_chunks (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES knowledge_sources(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  heading TEXT,
  content TEXT NOT NULL,
  tokens INTEGER,
  created_at TEXT NOT NULL
);
CREATE VIRTUAL TABLE knowledge_fts USING fts5(
  content, tokenize='unicode61 remove_diacritics 1',
  content='knowledge_chunks', content_rowid='id'
);
-- triggers ai/ad/au keep knowledge_fts in sync; one 'rebuild' after bulk loads.
CREATE TABLE knowledge_embeddings (
  chunk_id INTEGER PRIMARY KEY REFERENCES knowledge_chunks(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  vector BLOB NOT NULL             -- float32, L2-normalized
);
```

Indexes: `knowledge_sources(project_id, kind)`,
`knowledge_chunks(source_id, ordinal)`, and an FTS5 index by construction.
Vectors are not compressed: float32 is already high-entropy; compressing the
text bodies (the registry's zlib rule) and leaving vectors raw is the right
split.

## Ports and adapters

- `KnowledgeRepository` (domain port): upsert source, replace chunks, list
  changed sources, FTS search, fetch vectors, stats.
- `EmbeddingProvider` (domain port): `embed(texts) -> list[float[]]` and
  `model/dimensions`. Adapters: `OllamaEmbeddings` (`POST /api/embed`,
  `bge-m3` or `nomic-embed-text`), and a deterministic test double.
- `KnowledgeService` (domain): chunking, incremental plan, hybrid ranking.
- `SqliteStore` implements `KnowledgeRepository`; all SQL stays in `kit/data`.

## Chunking rules

- Strip YAML frontmatter into `metadata_json`; never embed it as body text.
- Split at H1–H3; keep code fences intact; when a section exceeds 512 estimated
  tokens, split with 64–128 tokens of overlap.
- For JSON documents (storyboards, facts, plans), emit one chunk per shot or
  fact with a synthetic heading (`E20 s07`, `B08 f03`), so a citation points to
  a real row.
- Prefix each chunk with `source path · heading` in the embedding input, not in
  the stored content, so retrieval sees context but snippets stay clean.

## Search

1. **Text**: FTS5 `MATCH`, BM25 `rank`, `snippet()`; queries with quoted
   phrases, `AND`/`OR`, prefix `*`.
2. **Semantic**: normalize the query with the same model, dot-product every
   vector, top-k. At 30k chunks × 1024 dims this is ~30M multiply-adds,
   well under 100 ms in numpy.
3. **Hybrid**: Reciprocal Rank Fusion of the two lists (`1/(60+rank)`), or a
   weighted score when a caller wants text precision. Return source path,
   heading, snippet, scores and the as-of commit.
4. **Filters**: project, kind (`playbook`, `storyboard`, `review`), date/as-of,
   language.

## CLI (on top of the registry)

```sh
python3 kit/tools/registry.py kb index --project el-contrato --root ~/motion-films \
  --include ~/Github/ai-coding-playbook --model bge-m3
python3 kit/tools/registry.py kb search "where did we fix the limiter ceiling" --hybrid --limit 8
python3 kit/tools/registry.py kb stats
python3 kit/tools/registry.py kb reindex --changed
```

`kb index` is idempotent: unchanged SHA-256 sources are skipped; changed
sources replace their chunks and embeddings in one transaction; deleted
sources cascade. The FTS rebuild runs once per batch.

## Costs and risks

- **Storage**: 4 KB/vector at 1024 dims; 30k chunks ≈ 120 MB of vectors plus
  text. The registry already carries 120 MB of storyboards; keep the knowledge
  index in the same DB only after compression, or in a sibling
  `knowledge.db` referenced by the registry.
- **Embedding time**: CPU hours for a first full index; a GPU or the cloud
  Ollama endpoint cuts it to minutes. Index in batches of 16–32; checkpoint
  each source so a failure resumes.
- **Model drift**: changing the embedding model invalidates all vectors.
  Store `model`/`dimensions` and re-embed on change; never mix models in one
  search.
- **Language**: `porter` stemming is English; `unicode61 remove_diacritics 1`
  handles Spanish accents. Spanish morphology is covered by the semantic side,
  not by FTS.
- **Privacy**: embeddings are derived from internal documents; keep the index
  in the private repo/Dropbox, never send it to a cloud service.
- **Freshness**: the knowledge-sync/cost hooks already run after edits; add a
  `kb reindex --changed` step there, not a manual cron.

## Phases

1. **Data layer** (after the hexagonal refactor merges): tables, triggers,
   `KnowledgeRepository`, FTS5 search, tests for chunking and triggers.
2. **Indexer**: playbooks + series project documents; SHA-256 incremental;
   `kb index/stats`; no embeddings yet.
3. **Embeddings**: `EmbeddingProvider` + Ollama adapter; pull `bge-m3`;
   `kb search --hybrid`; RRF; tests with a deterministic fake provider.
4. **Integration**: pre-production research ("what did we already say about
   X?"), fact/review evidence lookup, and plan grounding; surface citations in
   the film `source/` and the board.

Acceptance: a Spanish or English query returns the correct source and heading
with a real snippet; an unchanged reindex does zero work; no network call
leaves `127.0.0.1`; the index survives a DB copy.
