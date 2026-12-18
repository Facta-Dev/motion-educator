PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT,
  root TEXT NOT NULL,
  repo_url TEXT,
  upstream_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS films (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  episode INTEGER,
  language TEXT,
  path TEXT NOT NULL,
  title TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  duration_s REAL,
  frames INTEGER,
  fps INTEGER,
  shots INTEGER,
  facts INTEGER,
  wpm REAL,
  stt_agreement REAL,
  lufs REAL,
  true_peak REAL,
  effects INTEGER,
  kit_version TEXT,
  as_of TEXT,
  storyboard_hash TEXT,
  document_sha256 TEXT,               -- the current storyboard document's sha
  rendered_sha256 TEXT,               -- sha256 of the delivered master file
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, slug)
);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY,
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  round INTEGER NOT NULL,
  verdict TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'visual',  -- visual | listen (a person heard the take)
  summary TEXT,
  findings_json TEXT,
  reviewer TEXT,
  storyboard_sha256 TEXT,
  master_sha256 TEXT,
  prompt_sha256 TEXT,
  sampled_shots INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE (film_id, round, verdict)
);
CREATE TABLE IF NOT EXISTS publications (
  id INTEGER PRIMARY KEY,
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  url TEXT NOT NULL,
  published_at TEXT NOT NULL,
  note TEXT,
  UNIQUE (film_id, platform, url)
);
CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY,
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  destination TEXT NOT NULL,
  storyboard_sha256 TEXT,             -- the evidence the delivery was made from
  master_sha256 TEXT,
  note TEXT,
  delivered_at TEXT NOT NULL,
  UNIQUE (film_id, destination)
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  status TEXT,
  note TEXT,
  state_json TEXT,
  created_at TEXT NOT NULL,           -- when the stage started
  finished_at TEXT,                   -- null while it is still running
  UNIQUE (film_id, stage, note)
);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  version INTEGER NOT NULL,
  body BLOB NOT NULL,
  sha256 TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  encoding TEXT NOT NULL DEFAULT 'zlib',
  UNIQUE (film_id, kind, version)
);
CREATE VIEW IF NOT EXISTS current_documents AS
  SELECT d.* FROM documents d
  JOIN (SELECT film_id, kind, max(version) AS version
        FROM documents GROUP BY film_id, kind) m
    ON m.film_id = d.film_id AND m.kind = d.kind AND m.version = d.version;
CREATE TABLE IF NOT EXISTS schemas (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (kind, version)
);
CREATE VIEW IF NOT EXISTS current_schemas AS
  SELECT s.* FROM schemas s
  JOIN (SELECT kind, max(version) AS version FROM schemas GROUP BY kind) m
    ON m.kind = s.kind AND m.version = s.version;
CREATE TABLE IF NOT EXISTS plan_episodes (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  season TEXT NOT NULL,
  code TEXT NOT NULL,
  track TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT,
  promise TEXT,
  min_seconds INTEGER,
  max_seconds INTEGER,
  word_min INTEGER,
  word_max INTEGER,
  beats_json TEXT,
  sources_json TEXT,
  status TEXT NOT NULL DEFAULT 'planned',
  batch INTEGER,
  notes TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, season, code)
);
CREATE TABLE IF NOT EXISTS project_documents (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  version INTEGER NOT NULL,
  body BLOB NOT NULL,
  sha256 TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  encoding TEXT NOT NULL DEFAULT 'zlib',
  UNIQUE (project_id, kind, version)
);
CREATE VIEW IF NOT EXISTS current_project_documents AS
  SELECT d.* FROM project_documents d
  JOIN (SELECT project_id, kind, max(version) AS version
        FROM project_documents GROUP BY project_id, kind) m
    ON m.project_id = d.project_id AND m.kind = d.kind AND m.version = d.version;
CREATE TABLE IF NOT EXISTS knowledge_sources (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  kind TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER,
  metadata_json TEXT,
  indexed_at TEXT NOT NULL,
  UNIQUE (project_id, path)
);
CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES knowledge_sources(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  heading TEXT,
  content TEXT NOT NULL,
  tokens INTEGER,
  created_at TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
  content, tokenize='unicode61 remove_diacritics 1',
  content='knowledge_chunks', content_rowid='id'
);
CREATE TRIGGER IF NOT EXISTS knowledge_fts_ai AFTER INSERT ON knowledge_chunks BEGIN
  INSERT INTO knowledge_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE TRIGGER IF NOT EXISTS knowledge_fts_ad AFTER DELETE ON knowledge_chunks BEGIN
  INSERT INTO knowledge_fts(knowledge_fts, rowid, content) VALUES('delete', old.id, old.content);
END;
CREATE TRIGGER IF NOT EXISTS knowledge_fts_au AFTER UPDATE ON knowledge_chunks BEGIN
  INSERT INTO knowledge_fts(knowledge_fts, rowid, content) VALUES('delete', old.id, old.content);
  INSERT INTO knowledge_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE TABLE IF NOT EXISTS knowledge_embeddings (
  chunk_id INTEGER PRIMARY KEY REFERENCES knowledge_chunks(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  vector BLOB NOT NULL                -- float32, L2-normalized
);
CREATE INDEX IF NOT EXISTS knowledge_sources_project ON knowledge_sources(project_id, kind);
CREATE INDEX IF NOT EXISTS knowledge_chunks_source ON knowledge_chunks(source_id, ordinal);
CREATE INDEX IF NOT EXISTS knowledge_embeddings_model ON knowledge_embeddings(model);
CREATE INDEX IF NOT EXISTS publications_film ON publications(film_id, platform);
PRAGMA user_version = 9;
