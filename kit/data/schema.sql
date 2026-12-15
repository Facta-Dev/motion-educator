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
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, slug)
);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY,
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  round INTEGER NOT NULL,
  verdict TEXT NOT NULL,
  summary TEXT,
  findings_json TEXT,
  reviewer TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (film_id, round, verdict)
);
CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY,
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  destination TEXT NOT NULL,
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
  created_at TEXT NOT NULL,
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
PRAGMA user_version = 6;
