#!/usr/bin/env python3
"""The motion registry: one SQLite database for every project that uses the kit.

The kit is per-film; the registry is per-portfolio. It records which projects
use motion-educator, every film they built, the review verdicts, the deliveries
and the pipeline runs, so a growing repository can be queried instead of
re-read from a pile of pair JSON files.

    python3 kit/tools/registry.py init
    python3 kit/tools/registry.py project add el-contrato --root ~/motion-films --repo https://github.com/Facta-Dev/el-contrato
    python3 kit/tools/registry.py film sync ~/motion-films/films/series-e19-en
    python3 kit/tools/registry.py review add ~/motion-films/films/series-e19-en --round 4 --verdict SHIP
    python3 kit/tools/registry.py deliver ~/motion-films/films/series-e19-en --destination "~/Dropbox/…/series/en/19-the-register"
    python3 kit/tools/registry.py status --project el-contrato
    python3 kit/tools/registry.py import-series el-contrato --root ~/motion-films

The database lives at $MOTION_REGISTRY_DB or ~/.motion-educator/registry.db.
`--db PATH` overrides it. Only the Python standard library is used.

`film sync` reads what the pipeline already writes: storyboard.json,
voice/voice.json, voice/words.json, out/check.txt and out/<film>.mix.txt. It
never renders anything and it is safe to run after every step.
"""
import argparse
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_DB = os.environ.get("MOTION_REGISTRY_DB", os.path.expanduser("~/.motion-educator/registry.db"))
STATUS_RANK = {"draft": 0, "built": 1, "checked": 2, "delivered": 3, "shipped": 4}

SHOT_TYPES = ["type", "object3d", "diagram", "chart", "macro", "wide", "ui", "compare", "recap", "endcard"]
BUILTIN_SCHEMAS = {
    "storyboard": {
        "type": "object",
        "required": ["title", "shots"],
        "properties": {
            "title": {"type": "string"},
            "duration": {"type": "number", "minimum": 0},
            "fps": {"type": "integer", "minimum": 1},
            "format": {"type": "string", "pattern": r"^\d+x\d+$"},
            "language": {"type": "string"},
            "template": {"type": "string"},
            "shots": {
                "type": "array", "minItems": 1,
                "items": {
                    "type": "object",
                    "required": ["id", "type", "start", "end"],
                    "properties": {
                        "id": {"type": "string"},
                        "type": {"type": "string", "enum": SHOT_TYPES},
                        "start": {"type": "number", "minimum": 0},
                        "end": {"type": "number", "minimum": 0},
                        "teaches": {"type": "string"},
                        "screen": {"type": "string"},
                        "motion": {"type": "string"},
                        "transition": {"type": "string"},
                        "sound": {"type": "string"},
                        "check": {"type": "string"},
                    },
                },
            },
        },
    },
    "cues": {
        "type": "object",
        "required": ["events"],
        "properties": {
            "events": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["t", "file"],
                    "properties": {
                        "t": {"type": "number", "minimum": 0},
                        "file": {"type": "string"},
                        "db": {"type": "number"},
                        "align": {"type": "string", "enum": ["peak", "end", "start"]},
                    },
                },
            },
            "music": {
                "type": "object",
                "required": ["file"],
                "properties": {
                    "file": {"type": "string"},
                    "start": {"type": "number", "minimum": 0},
                    "lufs": {"type": "number"},
                },
            },
        },
    },
    "voice": {
        "type": "object",
        "required": ["version"],
        "properties": {
            "version": {"type": "integer", "minimum": 0},
            "agreement": {"type": ["number", "null"]},
            "take": {"type": "object"},
            "lines": {"type": "object"},
            "film": {"type": "object"},
            "pieces": {"type": "array"},
            "voice": {"type": ["object", "null"]},
        },
    },
    "words": {
        "type": "object",
        "required": ["words"],
        "properties": {
            "words": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["text", "start", "end"],
                    "properties": {
                        "text": {"type": "string"},
                        "start": {"type": "number"},
                        "end": {"type": "number"},
                    },
                },
            },
        },
    },
    "take": {
        "type": "object",
        "required": ["sha", "model", "voice"],
        "properties": {
            "sha": {"type": "string"},
            "model": {"type": "string"},
            "voice": {"type": "string"},
            "languageCode": {"type": "string"},
        },
    },
    "template": {
        "type": "object",
        "required": ["key", "name", "version"],
        "properties": {
            "key": {"type": "string"},
            "name": {"type": "string"},
            "version": {"type": "integer", "minimum": 1},
            "palette": {"type": "array"},
        },
    },
}

SCHEMA = """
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
  body TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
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
  body TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, kind, version)
);
CREATE VIEW IF NOT EXISTS current_project_documents AS
  SELECT d.* FROM project_documents d
  JOIN (SELECT project_id, kind, max(version) AS version
        FROM project_documents GROUP BY project_id, kind) m
    ON m.project_id = d.project_id AND m.kind = d.kind AND m.version = d.version;
PRAGMA user_version = 5;
"""


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def seed_schemas(conn):
    for kind, schema in BUILTIN_SCHEMAS.items():
        raw = json.dumps(schema, ensure_ascii=False, sort_keys=True)
        sha = hashlib.sha256(raw.encode()).hexdigest()[:16]
        conn.execute(
            """INSERT INTO schemas (kind, version, body, sha256, created_at)
               SELECT ?, 1, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM schemas WHERE kind=?)""",
            (kind, raw, sha, now(), kind),
        )


def validate(value, schema, path="document"):
    errors = []
    expected = schema.get("type")
    if expected:
        names = expected if isinstance(expected, list) else [expected]
        def is_type(name):
            return {
                "object": isinstance(value, dict), "array": isinstance(value, list),
                "string": isinstance(value, str), "null": value is None,
                "boolean": isinstance(value, bool),
                "number": isinstance(value, (int, float)) and not isinstance(value, bool),
                "integer": isinstance(value, int) and not isinstance(value, bool),
            }[name]
        if not any(is_type(name) for name in names):
            return [f"{path}: expected {'/'.join(names)}, got {type(value).__name__}"]
    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{path}: must be one of {schema['enum']}")
    if isinstance(value, dict):
        for key in schema.get("required", []):
            if key not in value:
                errors.append(f"{path}.{key}: required")
        for key, sub in schema.get("properties", {}).items():
            if key in value:
                errors.extend(validate(value[key], sub, f"{path}.{key}"))
    if isinstance(value, list):
        if len(value) < schema.get("minItems", 0):
            errors.append(f"{path}: at least {schema['minItems']} item(s)")
        item = schema.get("items")
        if item:
            for index, entry in enumerate(value):
                errors.extend(validate(entry, item, f"{path}[{index}]"))
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append(f"{path}: must be >= {schema['minimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            errors.append(f"{path}: must be <= {schema['maximum']}")
    if isinstance(value, str) and "pattern" in schema and not re.search(schema["pattern"], value):
        errors.append(f"{path}: does not match {schema['pattern']}")
    return errors


def validate_doc(conn, kind, body):
    row = conn.execute("SELECT body FROM current_schemas WHERE kind=?", (kind,)).fetchone()
    if not row:
        return []
    return validate(body, json.loads(row["body"]), kind)


def default_db():
    env = os.environ.get("MOTION_REGISTRY_DB")
    if env:
        return env
    here = Path.cwd()
    for parent in (here, *here.parents):
        candidate = parent / ".motion" / "registry.db"
        if candidate.exists():
            return str(candidate)
    return os.path.expanduser("~/.motion-educator/registry.db")


def backup_db(conn, path, dest=None):
    """One consistent copy (VACUUM INTO), before a migration or a commit."""
    path = Path(path)
    if str(path) == ":memory:":
        return None
    dest = Path(dest) if dest else Path(f"{path}.bak-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        raise SystemExit(f"registry: backup target already exists: {dest}")
    conn.execute("VACUUM INTO ?", (str(dest),))
    return dest


def connect(path):
    path = Path(os.path.expanduser(path))
    existed = path.exists()
    version = 0
    if existed:
        probe = sqlite3.connect(path)
        try:
            version = probe.execute("PRAGMA user_version").fetchone()[0]
        finally:
            probe.close()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=60000")
    conn.execute("PRAGMA synchronous=NORMAL")
    # A database written by an older schema is copied before it is migrated.
    if existed and version < 3:
        backup_db(conn, path)
    conn.executescript(SCHEMA)
    seed_schemas(conn)
    return conn


@contextmanager
def tx(conn, immediate=False):
    """One transaction per command; nested calls join the open one."""
    if conn.in_transaction:
        yield
        return
    conn.execute("BEGIN IMMEDIATE" if immediate else "BEGIN")
    try:
        yield
        conn.execute("COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise


def sha16(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()[:16]


def number(pattern, text, cast=float):
    m = re.search(pattern, text or "")
    return cast(m.group(1)) if m else None


def read_film(conn, film):
    film = Path(film).expanduser().resolve()
    row = conn.execute("SELECT id FROM films WHERE path=?", (str(film),)).fetchone()

    def doc(kind):
        current = current_doc(conn, row["id"], kind) if row else None
        return json.loads(current["body"]) if current else None

    sb_path = film / "storyboard.json"
    sb = json.loads(sb_path.read_text()) if sb_path.exists() else doc("storyboard")
    if not sb:
        raise SystemExit(f"registry: no storyboard document or storyboard.json in {film}")
    slug = film.name
    m = re.match(r"(?:series-)?e(\d+)[-_](en|es)", slug)
    episode = int(m.group(1)) if m else None
    language = m.group(2) if m else sb.get("language")

    vpath = film / "voice" / "voice.json"
    voice = json.loads(vpath.read_text()) if vpath.exists() else (doc("voice") or {})
    wpath = film / "voice" / "words.json"
    words_doc = json.loads(wpath.read_text()) if wpath.exists() else doc("words")
    words = sum(1 for w in (words_doc or {}).get("words", []) if w.get("type", "word") == "word")
    take = voice.get("take") or {}
    take_duration = take.get("duration") or voice.get("duration")
    wpm = round(words / take_duration * 60, 1) if words and take_duration else None

    check_txt = (film / "out" / "check.txt")
    check = check_txt.read_text() if check_txt.exists() else ""
    mix_txt = film / "out" / f"{slug}.mix.txt"
    mix = mix_txt.read_text() if mix_txt.exists() else ""
    master = film / "out" / f"{slug}.mp4"

    frames = number(r"(\d+) frames", check, int)
    fps = number(r"at (\d+) fps", check, int) or sb.get("fps")
    lufs = number(r"([-\d.]+) LUFS", mix) or number(r"([-\d.]+) LUFS", check)
    peak = number(r"true peak ([-\d.]+) dBFS", mix) or number(r"true peak ([-\d.]+) dBFS", check)
    effects = number(r"\((\d+) effects", mix, int)

    return {
        "slug": slug,
        "episode": episode,
        "language": language,
        "path": str(film),
        "title": sb.get("title") or slug,
        "duration_s": sb.get("duration") or voice.get("duration"),
        "frames": frames,
        "fps": int(fps) if fps else None,
        "shots": len(sb.get("shots", [])),
        "facts": len(sb.get("facts", [])),
        "wpm": wpm,
        "stt_agreement": voice.get("agreement"),
        "lufs": lufs,
        "true_peak": peak,
        "effects": effects,
        "storyboard_hash": sha16(sb_path),
        "built": master.exists(),
    }


def resolve_project(conn, film_path):
    film_path = str(Path(film_path).expanduser().resolve())
    rows = conn.execute("SELECT * FROM projects ORDER BY length(root) DESC").fetchall()
    for row in rows:
        root = str(Path(os.path.expanduser(row["root"])).resolve()).rstrip(os.sep)
        if film_path == root or film_path.startswith(root + os.sep):
            return row
    return None


def film_row(conn, film_path, project=None):
    film_path = Path(film_path).expanduser().resolve()
    if project:
        prow = conn.execute("SELECT * FROM projects WHERE slug = ?", (project,)).fetchone()
        if not prow:
            raise SystemExit(f"registry: unknown project '{project}'")
    else:
        prow = resolve_project(conn, film_path)
        if not prow:
            raise SystemExit(f"registry: no project owns {film_path}; add one with `project add` or pass --project")
    row = conn.execute(
        "SELECT * FROM films WHERE project_id = ? AND slug = ?", (prow["id"], film_path.name)
    ).fetchone()
    return film_path, prow, row


def cmd_init(conn, args):
    print(f"registry: {conn.execute('PRAGMA user_version').fetchone()[0]} schema at {args.db}")


def cmd_project_add(conn, args):
    root = str(Path(args.root).expanduser().resolve())
    t = now()
    conn.execute(
        """INSERT INTO projects (slug, title, root, repo_url, upstream_url, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(slug) DO UPDATE SET title=excluded.title, root=excluded.root,
             repo_url=excluded.repo_url, upstream_url=excluded.upstream_url, updated_at=excluded.updated_at""",
        (args.slug, args.title or args.slug, root, args.repo, args.upstream, t, t),
    )
    print(f"project {args.slug} -> {root}")


def cmd_project_list(conn, args):
    rows = conn.execute(
        """SELECT p.*, count(f.id) AS films FROM projects p
           LEFT JOIN films f ON f.project_id = p.id GROUP BY p.id ORDER BY p.slug"""
    ).fetchall()
    for r in rows:
        print(f"{r['slug']:<24} {r['films']:>3} films  {r['root']}")


def cmd_film_add(conn, args):
    film = Path(args.film).expanduser().resolve()
    film.mkdir(parents=True, exist_ok=True)
    _, prow, _ = film_row(conn, film, args.project)
    slug = film.name
    m = re.match(r"(?:series-)?e(\d+)[-_](en|es)", slug)
    episode = args.episode if args.episode is not None else (int(m.group(1)) if m else None)
    language = args.language or (m.group(2) if m else None)
    t = now()
    conn.execute(
        """INSERT INTO films (project_id, slug, episode, language, path, title, status, updated_at)
           VALUES (?,?,?,?,?,?,'draft',?)
           ON CONFLICT(project_id, slug) DO UPDATE SET episode=excluded.episode,
             language=excluded.language, path=excluded.path, title=excluded.title, updated_at=excluded.updated_at""",
        (prow["id"], slug, episode, language, str(film), args.title or slug, t),
    )
    print(f"film {slug} [draft] {film}")


def cmd_film_sync(conn, args):
    data = read_film(conn, args.film)
    film_path, prow, existing = film_row(conn, args.film, args.project)
    if args.episode is not None:
        data["episode"] = args.episode
    if args.language:
        data["language"] = args.language
    status = "built" if data.pop("built") else "draft"
    if existing and STATUS_RANK.get(existing["status"], 0) > STATUS_RANK[status]:
        status = existing["status"]
    t = now()
    conn.execute(
        """INSERT INTO films (project_id, slug, episode, language, path, title, status, duration_s,
             frames, fps, shots, facts, wpm, stt_agreement, lufs, true_peak, effects,
             kit_version, as_of, storyboard_hash, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(project_id, slug) DO UPDATE SET
             episode=excluded.episode, language=excluded.language, path=excluded.path,
             title=excluded.title, status=CASE WHEN ? >= ? THEN excluded.status ELSE films.status END,
             duration_s=excluded.duration_s, frames=excluded.frames, fps=excluded.fps,
             shots=excluded.shots, facts=excluded.facts, wpm=excluded.wpm,
             stt_agreement=excluded.stt_agreement, lufs=excluded.lufs, true_peak=excluded.true_peak,
             effects=excluded.effects, storyboard_hash=excluded.storyboard_hash, updated_at=excluded.updated_at""",
        (prow["id"], data["slug"], data["episode"], data["language"], data["path"], data["title"],
         status, data["duration_s"], data["frames"], data["fps"], data["shots"], data["facts"],
         data["wpm"], data["stt_agreement"], data["lufs"], data["true_peak"], data["effects"],
         args.kit, args.as_of, data["storyboard_hash"], t,
         STATUS_RANK[status], STATUS_RANK[existing["status"]] if existing else -1),
    )
    print(f"film {data['slug']} [{status}] {data['duration_s']}s stt={data['stt_agreement']} wpm={data['wpm']}")


def cmd_review_add(conn, args):
    film_path, prow, row = film_row(conn, args.film, args.project)
    if not row:
        raise SystemExit("registry: sync the film before adding a review")
    findings = None
    if args.findings:
        findings = Path(args.findings).expanduser().read_text()
    conn.execute(
        """INSERT INTO reviews (film_id, round, verdict, summary, findings_json, reviewer, created_at)
           VALUES (?,?,?,?,?,?,?)
           ON CONFLICT(film_id, round, verdict) DO UPDATE SET
             summary=excluded.summary, findings_json=excluded.findings_json, reviewer=excluded.reviewer""",
        (row["id"], args.round, args.verdict, args.summary, findings, args.reviewer, now()),
    )
    if args.verdict == "SHIP":
        conn.execute("UPDATE films SET status='shipped', updated_at=? WHERE id=?", (now(), row["id"]))
    print(f"review {row['slug']} r{args.round} {args.verdict}")


def cmd_deliver(conn, args):
    film_path, prow, row = film_row(conn, args.film, args.project)
    if not row:
        raise SystemExit("registry: sync the film before recording a delivery")
    conn.execute(
        """INSERT INTO deliveries (film_id, destination, note, delivered_at) VALUES (?,?,?,?)
           ON CONFLICT(film_id, destination) DO UPDATE SET note=excluded.note, delivered_at=excluded.delivered_at""",
        (row["id"], args.destination, args.note, now()),
    )
    if STATUS_RANK.get(row["status"], 0) < STATUS_RANK["delivered"]:
        conn.execute("UPDATE films SET status='delivered', updated_at=? WHERE id=?", (now(), row["id"]))
    print(f"delivery {row['slug']} -> {args.destination}")


def cmd_run(conn, args):
    film_path, prow, row = film_row(conn, args.film, args.project)
    if not row:
        raise SystemExit("registry: sync the film before recording a run")
    conn.execute(
        """INSERT INTO runs (film_id, stage, status, note, created_at) VALUES (?,?,?,?,?)
           ON CONFLICT(film_id, stage, note) DO UPDATE SET status=excluded.status""",
        (row["id"], args.stage, args.status, args.note, now()),
    )
    print(f"run {row['slug']} {args.stage} {args.status}")


def cmd_status(conn, args):
    where, params = "", []
    if args.project:
        where, params = "WHERE p.slug = ?", [args.project]
    rows = conn.execute(
        f"""SELECT p.slug AS project, f.*,
              (SELECT verdict FROM reviews r WHERE r.film_id=f.id ORDER BY round DESC, id DESC LIMIT 1) AS verdict,
              (SELECT count(*) FROM deliveries d WHERE d.film_id=f.id) AS deliveries
            FROM films f JOIN projects p ON p.id=f.project_id {where}
            ORDER BY p.slug, f.episode, f.language""",
        params,
    ).fetchall()
    if args.json:
        print(json.dumps([dict(r) for r in rows], ensure_ascii=False, indent=1))
        return
    for r in rows:
        print(f"{r['project']:<16} {r['slug']:<20} {r['status']:<9} {str(r['verdict'] or '—'):<6} "
              f"{r['duration_s'] or '—':>7}s stt={r['stt_agreement'] or '—'} deliv={r['deliveries']}")


def cmd_import_deliveries(conn, args):
    root = Path(args.root).expanduser().resolve()
    rows = conn.execute(
        """SELECT f.* FROM films f JOIN projects p ON p.id=f.project_id
           WHERE p.slug=? ORDER BY f.episode, f.language""", (args.slug,)).fetchall()
    n = 0
    for r in rows:
        if r["episode"] is None or not r["language"]:
            continue
        folders = sorted((root / r["language"]).glob(f"{r['episode']:02d}-*"))
        if not folders:
            continue
        dest = str(folders[0].resolve())
        conn.execute(
            """INSERT INTO deliveries (film_id, destination, note, delivered_at) VALUES (?,?,?,?)
               ON CONFLICT(film_id, destination) DO UPDATE SET note=excluded.note, delivered_at=excluded.delivered_at""",
            (r["id"], dest, "imported from the delivery root", now()),
        )
        if STATUS_RANK.get(r["status"], 0) < STATUS_RANK["delivered"]:
            conn.execute("UPDATE films SET status='delivered', updated_at=? WHERE id=?", (now(), r["id"]))
        n += 1
    print(f"deliveries: {n} of {len(rows)} films matched under {root}")


def cmd_import_series(conn, args):
    root = Path(args.root).expanduser().resolve()
    prow = conn.execute("SELECT * FROM projects WHERE slug = ?", (args.slug,)).fetchone()
    if not prow:
        raise SystemExit(f"registry: add the project first: project add {args.slug} --root {root}")
    films = sorted((root / "films").glob("series-*"))
    for film in films:
        if (film / "storyboard.json").exists():
            ns = argparse.Namespace(film=str(film), project=args.slug, episode=None, language=None,
                                    kit=None, as_of=None)
            cmd_film_sync(conn, ns)
            _, _, frow = film_row(conn, film, args.slug)
            if frow:
                _doc_import(conn, film, frow["id"])
    pairs = sorted((root / "series-work" / "pairs").glob("*.json"))
    for pair_path in pairs:
        try:
            pair = json.loads(pair_path.read_text())
        except Exception:
            continue
        for entry in pair.get("films", []):
            film_path = root / "films" / entry.get("film", "")
            if not (film_path / "storyboard.json").exists():
                continue
            film_path, _, row = film_row(conn, film_path, args.slug)
            if not row:
                continue
            note = f"{pair.get('id', '?')} {pair.get('run', pair_path.stem)}"
            conn.execute(
                """INSERT INTO runs (film_id, stage, status, note, state_json, created_at)
                   VALUES (?,?,?,?,?,?)
                   ON CONFLICT(film_id, stage, note) DO UPDATE SET
                     status=excluded.status, state_json=excluded.state_json""",
                (row["id"], "pair", entry.get("status") or pair.get("status"), note,
                 json.dumps(pair, ensure_ascii=False), now()),
            )
            if pair.get("status") == "delivered" and STATUS_RANK.get(row["status"], 0) < STATUS_RANK["delivered"]:
                conn.execute("UPDATE films SET status='delivered', updated_at=? WHERE id=?", (now(), row["id"]))
            if pair.get("kit"):
                conn.execute("UPDATE films SET kit_version=?, as_of=? WHERE id=?",
                             (pair.get("kit"), pair.get("asOf"), row["id"]))
    print(f"import: {len(films)} film folders, {len(pairs)} pair files")


DOCS = {
    "storyboard": "storyboard.json",
    "cues": "cues.json",
    "voice": "voice/voice.json",
    "words": "voice/words.json",
    "take": "voice/take.json",
}


def current_doc(conn, film_id, kind):
    return conn.execute(
        "SELECT * FROM current_documents WHERE film_id=? AND kind=?", (film_id, kind)
    ).fetchone()


def doc_put_raw(conn, film_id, kind, raw, note=None, expect=None):
    """Append one immutable version; the current view points at the newest."""
    try:
        body = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise SystemExit(f"registry: {kind} is not valid JSON: {exc}")
    errors = validate_doc(conn, kind, body)
    if errors:
        raise SystemExit(f"registry: {kind} does not match its schema: " + "; ".join(errors[:6]))
    sha = hashlib.sha256(raw.encode()).hexdigest()[:16]
    with tx(conn, immediate=True):
        cur = current_doc(conn, film_id, kind)
        if expect is not None and (cur["version"] if cur else 0) != expect:
            raise SystemExit(
                f"registry: {kind} is at version {cur['version'] if cur else 0}, expected {expect}")
        if cur and cur["sha256"] == sha:
            return cur["version"], False
        version = (cur["version"] + 1) if cur else 1
        conn.execute(
            """INSERT INTO documents (film_id, kind, version, body, sha256, note, created_at)
               VALUES (?,?,?,?,?,?,?)""",
            (film_id, kind, version, raw, sha, note, now()),
        )
    return version, True


def _doc_import(conn, film_path, film_id):
    imported = changed = 0
    for kind, rel in DOCS.items():
        path = Path(film_path) / rel
        if not path.exists():
            continue
        _, new = doc_put_raw(conn, film_id, kind, path.read_text(), note="imported from file")
        imported += 1
        changed += 1 if new else 0
    return imported, changed


def cmd_doc(conn, args):
    film_path, prow, row = film_row(conn, args.film, args.project)
    if args.doc_cmd == "list":
        if not row:
            raise SystemExit("registry: sync the film first")
        for r in conn.execute(
                "SELECT kind, version, sha256, created_at FROM current_documents WHERE film_id=? ORDER BY kind",
                (row["id"],)):
            print(f"{r['kind']:<12} v{r['version']:<3} {r['sha256']}  {r['created_at']}")
        return
    if args.doc_cmd == "import":
        if not row:
            raise SystemExit("registry: sync the film first")
        imported, changed = _doc_import(conn, film_path, row["id"])
        print(f"imported {imported} documents ({changed} new versions) for {row['slug']}")
        return
    if args.doc_cmd == "get":
        if not row:
            raise SystemExit("registry: sync the film first")
        cur = current_doc(conn, row["id"], args.kind)
        if not cur:
            raise SystemExit(f"registry: no {args.kind} for {row['slug']}")
        sys.stdout.write(cur["body"])
        return
    if args.doc_cmd == "put":
        if not row:
            raise SystemExit("registry: sync the film first")
        if args.file:
            raw = Path(args.file).expanduser().read_text()
        else:
            raw = sys.stdin.read()
        version, changed = doc_put_raw(conn, row["id"], args.kind, raw,
                                       note=args.note, expect=args.expect_version)
        print(f"{row['slug']} {args.kind} v{version}{'' if changed else ' (unchanged)'}")
        return
    if args.doc_cmd == "export":
        if not row:
            raise SystemExit("registry: sync the film first")
        n = 0
        for kind, rel in DOCS.items():
            cur = current_doc(conn, row["id"], kind)
            if not cur:
                continue
            dest = film_path / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(cur["body"])
            n += 1
        print(f"exported {n} documents into {film_path}")
        return
    if args.doc_cmd == "validate":
        if not row:
            raise SystemExit("registry: sync the film first")
        bad = 0
        for r in conn.execute("SELECT kind, body FROM current_documents WHERE film_id=? ORDER BY kind",
                              (row["id"],)):
            errors = validate_doc(conn, r["kind"], json.loads(r["body"]))
            if errors:
                bad += 1
                print(f"{r['kind']:<12} INVALID  " + "; ".join(errors[:4]))
            else:
                print(f"{r['kind']:<12} ok")
        if bad:
            raise SystemExit(f"registry: {bad} document(s) do not match their schema")
        return
    if args.doc_cmd == "verify":
        if not row:
            raise SystemExit("registry: sync the film first")
        drift = 0
        for kind, rel in DOCS.items():
            cur = current_doc(conn, row["id"], kind)
            path = film_path / rel
            if not cur:
                continue
            if not path.exists():
                print(f"{kind:<12} DB-ONLY      {rel} (no compatibility export)")
                continue
            file_sha = sha16(path)
            mark = "ok" if file_sha == cur["sha256"] else "DRIFT"
            if mark != "ok":
                drift += 1
            print(f"{kind:<12} {mark:<5} v{cur['version']} file={file_sha} db={cur['sha256']}")
        if drift:
            raise SystemExit(f"registry: {drift} document(s) drifted from the database")
        return


def cmd_schema(conn, args):
    if args.schema_cmd == "list":
        for r in conn.execute("SELECT kind, version, sha256, created_at FROM current_schemas ORDER BY kind"):
            print(f"{r['kind']:<12} v{r['version']:<3} {r['sha256']}  {r['created_at']}")
        return
    if args.schema_cmd == "get":
        row = conn.execute("SELECT body FROM current_schemas WHERE kind=?", (args.kind,)).fetchone()
        if not row:
            raise SystemExit(f"registry: no schema for '{args.kind}'")
        sys.stdout.write(row["body"])
        return
    if args.schema_cmd == "validate":
        row = conn.execute("SELECT body FROM current_schemas WHERE kind=?", (args.kind,)).fetchone()
        if not row:
            raise SystemExit(f"registry: no schema for '{args.kind}'")
        raw = Path(args.file).expanduser().read_text() if args.file else sys.stdin.read()
        try:
            body = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise SystemExit(f"registry: {args.kind} is not valid JSON: {exc}")
        errors = validate(body, json.loads(row["body"]), args.kind)
        if errors:
            for error in errors:
                print(error, file=sys.stderr)
            raise SystemExit(f"registry: {args.kind} does not match its schema")
        print(f"{args.kind} ok")
        return
    raw = Path(args.file).expanduser().read_text() if args.file else sys.stdin.read()
    try:
        body = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise SystemExit(f"registry: schema is not valid JSON: {exc}")
    if not isinstance(body, dict) or "type" not in body:
        raise SystemExit("registry: a schema must be a JSON object with a 'type'")
    current = conn.execute("SELECT MAX(version) AS version FROM schemas WHERE kind=?", (args.kind,)).fetchone()
    version = (current["version"] or 0) + 1
    sha = hashlib.sha256(raw.encode()).hexdigest()[:16]
    conn.execute("INSERT INTO schemas (kind, version, body, sha256, created_at) VALUES (?,?,?,?,?)",
                 (args.kind, version, raw, sha, now()))
    print(f"schema {args.kind} v{version} {sha}")


def cmd_backup(conn, args):
    row = conn.execute("PRAGMA database_list").fetchone()
    db_path = row["file"] if row else ""
    if not db_path:
        raise SystemExit("registry: an in-memory database has no file to back up")
    dest = backup_db(conn, db_path, args.to)
    print(f"backup {dest}")


def cmd_setup(conn, args):
    root = Path(args.root).expanduser().resolve()
    for sub in ("films", "series-work"):
        (root / sub).mkdir(parents=True, exist_ok=True)
    t = now()
    conn.execute(
        """INSERT INTO projects (slug, title, root, repo_url, created_at, updated_at)
           VALUES (?,?,?,?,?,?)
           ON CONFLICT(slug) DO UPDATE SET title=excluded.title, root=excluded.root,
             repo_url=excluded.repo_url, updated_at=excluded.updated_at""",
        (args.slug, args.title or args.slug, str(root), args.repo_url, t, t),
    )
    if not (root / ".git").exists():
        subprocess.run(["git", "init", "-b", "main", str(root)], check=True, capture_output=True)
        ignore = root / ".gitignore"
        if not ignore.exists():
            ignore.write_text("node_modules/\nout/\n*.mp4\n*.wav\nverification/\n"
                              ".motion/*.db-wal\n.motion/*.db-shm\n.DS_Store\n")
    if args.create_repo:
        if not args.github:
            raise SystemExit("registry: --create-repo needs --github ORG/NAME")
        auth = subprocess.run(["gh", "auth", "status"], capture_output=True)
        if auth.returncode:
            raise SystemExit("registry: gh is not authenticated; run `gh auth login` first")
        exists = subprocess.run(["gh", "repo", "view", args.github], capture_output=True)
        if exists.returncode:
            subprocess.run(["gh", "repo", "create", args.github, "--private",
                            "--description", f"Motion work for {args.slug}"], check=True)
        remotes = subprocess.run(["git", "-C", str(root), "remote"], capture_output=True, text=True).stdout.split()
        if "origin" not in remotes:
            subprocess.run(["git", "-C", str(root), "remote", "add", "origin",
                            f"https://github.com/{args.github}.git"], check=True)
        name = subprocess.run(["git", "config", "user.name"], capture_output=True, text=True).stdout.strip() or "motion-educator"
        email = subprocess.run(["git", "config", "user.email"], capture_output=True, text=True).stdout.strip() or "motion@localhost"
        subprocess.run(["git", "-C", str(root), "add", "-A"], check=True)
        dirty = subprocess.run(["git", "-C", str(root), "status", "--porcelain"],
                               capture_output=True, text=True).stdout.strip()
        if dirty:
            subprocess.run(["git", "-C", str(root), "-c", f"user.name={name}", "-c", f"user.email={email}",
                            "commit", "-m", "chore: start the motion work"], check=True, capture_output=True)
        subprocess.run(["git", "-C", str(root), "push", "-u", "origin", "main"], check=True)
    print(f"setup {args.slug} at {root}" + (f" -> {args.github}" if args.create_repo else ""))


FEATURE_BEATS = [
    {"beat": "hook", "seconds": [3, 5]},
    {"beat": "problem", "seconds": [12, 20]},
    {"beat": "why", "seconds": [8, 12]},
    {"beat": "solution", "seconds": [18, 30]},
    {"beat": "benefit", "seconds": [20, 40]},
    {"beat": "cta", "seconds": [5, 8]},
]
PRODUCT_BEATS = [
    {"beat": "hook", "seconds": [5, 10]},
    {"beat": "problem", "seconds": [20, 30]},
    {"beat": "why", "seconds": [15, 25]},
    {"beat": "solution", "seconds": [120, 170]},
    {"beat": "benefit", "seconds": [80, 120]},
    {"beat": "cta", "seconds": [10, 15]},
]
SEASON3_PLAN = [
    ("E20", "feature", "the-extension-release", "The Extension Release",
     "Four browser channels, one reviewed ZIP, no store rollback.", None),
    ("E21", "feature", "the-cli-release", "The CLI Release",
     "Seven channels, one signed build, zero publish tokens.", None),
    ("E22", "feature", "the-mobile-release", "The Mobile Release",
     "Three app variants, two store floors, keys never on laptops.", None),
    ("E23", "feature", "the-pages-own-words", "The Page's Own Words",
     "Per-page copy files, five rules, CI fails on a missing translation.",
     "The missing-file check is a playbook plan, not a shipped pack test."),
    ("E24", "feature", "what-changed", "What Changed",
     "The playbook moved: four new guides, nine revised, 21 packs, one launcher.", None),
    ("B01", "product", "beautiful-android", "Beautiful Android",
     "21 detekt rules and a zero-issue budget.", None),
    ("B02", "product", "beautiful-cli", "Beautiful CLI",
     "The core cannot import terminal, fs or process; 14 pinned rule families.", None),
    ("B03", "product", "beautiful-cli-rust", "Beautiful CLI Rust",
     "11 scanner rules; no production panic, exit-code table.", None),
    ("B04", "product", "beautiful-desktop-gpui", "Beautiful Desktop GPUI",
     "12 rules; UI thread free, keychain, signed updates.", None),
    ("B05", "product", "beautiful-devops", "Beautiful DevOps",
     "10 policy rules; deny by default.", None),
    ("B06", "product", "beautiful-devops-cli", "Beautiful DevOps CLI",
     "10 rules; OIDC publishing, no npm token.", None),
    ("B07", "product", "beautiful-devops-extension", "Beautiful DevOps Extension",
     "10 rules; separate channels, deterministic bundle.", None),
    ("B08", "product", "beautiful-devops-frontend", "Beautiful DevOps Frontend",
     "9 rules; immutable hashed assets, strict CSP.",
     "Gate self-test red at HEAD: version-skew-retained fires on its passing fixture and two rules lack fixtures. Never claim proven."),
    ("B09", "product", "beautiful-devops-mobile", "Beautiful DevOps Mobile",
     "6 rules; signing custody, staged rollout.", None),
    ("B10", "product", "beautiful-electron", "Beautiful Electron",
     "15 rule families; the renderer never imports Node or Electron.", None),
    ("B11", "product", "beautiful-extension", "Beautiful Extension",
     "15 rule families; the domain never touches chrome.", None),
    ("B12", "product", "beautiful-go", "Beautiful Go",
     "10 linters; depguard architecture law.", None),
    ("B13", "product", "beautiful-ios", "Beautiful iOS",
     "9 opt-in SwiftLint rules; no force unwrap.", None),
    ("B14", "product", "beautiful-j2ee", "Beautiful J2EE",
     "22 Checkstyle modules plus SpotBugs.", None),
    ("B15", "product", "beautiful-mcp", "Beautiful MCP",
     "31 clippy lints; no ambient authority, plan-hash approval.", None),
    ("B16", "product", "beautiful-nodejs", "Beautiful Node.js",
     "12 families; an I/O wall around the domain.", None),
    ("B17", "product", "beautiful-python", "Beautiful Python",
     "Two active import contracts plus one dormant skeleton; 19 ruff rules.",
     "slice-independence is commented out at HEAD; say two active plus one dormant."),
    ("B18", "product", "beautiful-qt", "Beautiful Qt",
     "6 clang-tidy families; warnings as errors.", None),
    ("B19", "product", "beautiful-react", "Beautiful React",
     "15 families; the View never imports the SDK, token colors, declarative charts.", None),
    ("B20", "product", "beautiful-react-native", "Beautiful React Native",
     "14 families; View/ViewModel/SDK walls.", None),
    ("B21", "product", "beautiful-rust", "Beautiful Rust",
     "31 clippy lints; unwrap is a warning and every suppression explains itself.", None),
]


def _plan_project(conn, args):
    slug = getattr(args, "project", None)
    if not slug:
        rows = conn.execute("SELECT slug FROM projects ORDER BY slug").fetchall()
        if len(rows) != 1:
            raise SystemExit("registry: pass --project (more than one project in the database)")
        slug = rows[0]["slug"]
    row = conn.execute("SELECT * FROM projects WHERE slug=?", (slug,)).fetchone()
    if not row:
        raise SystemExit(f"registry: unknown project '{slug}'")
    return row


def _film_status_for_plan(conn, code):
    prefix = f"series-pilot-{code.lower()}-" if code in ("E24", "B01") else f"series-s3-{code.lower()}-"
    films = conn.execute("SELECT status FROM films WHERE slug LIKE ?", (prefix + "%",)).fetchall()
    if films and all(f["status"] == "shipped" for f in films):
        return "delivered"
    if films:
        return "in_progress"
    return "planned"


def cmd_plan(conn, args):
    prow = _plan_project(conn, args)
    season = getattr(args, "season", None) or "season-3"
    if args.plan_cmd == "list":
        where, params = "project_id=? AND season=?", [prow["id"], season]
        if getattr(args, "track", None):
            where += " AND track=?"
            params.append(args.track)
        if getattr(args, "status", None):
            where += " AND status=?"
            params.append(args.status)
        rows = conn.execute(
            f"SELECT code, track, status, min_seconds, max_seconds, title FROM plan_episodes WHERE {where} ORDER BY track DESC, code",
            params,
        ).fetchall()
        for r in rows:
            print(f"{r['code']:<4} {r['track']:<8} {r['status']:<12} {r['min_seconds']}-{r['max_seconds']}s  {r['title']}")
        return
    if args.plan_cmd == "seed":
        inserted = 0
        for code, track, slug, title, promise, notes in SEASON3_PLAN:
            existing = conn.execute(
                "SELECT id FROM plan_episodes WHERE project_id=? AND season=? AND code=?",
                (prow["id"], season, code)).fetchone()
            if existing:
                continue
            beats = FEATURE_BEATS if track == "feature" else PRODUCT_BEATS
            beats = [{**b, "words": [round(seconds * 140 / 60) for seconds in b["seconds"]]} for b in beats]
            seconds = [60, 180] if track == "feature" else [300, 420]
            words = [round(seconds[0] * 140 / 60), round(seconds[1] * 140 / 60)]
            conn.execute(
                """INSERT INTO plan_episodes (project_id, season, code, track, slug, title, promise,
                     min_seconds, max_seconds, word_min, word_max, beats_json, sources_json,
                     status, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (prow["id"], season, code, track, slug, title, promise, seconds[0], seconds[1],
                 words[0], words[1], json.dumps(beats, ensure_ascii=False),
                 json.dumps([{"file": "series-work/season-3/reuse.md", "section": code},
                             {"file": "series-work/season-3/product-sources.md", "section": code}]),
                 _film_status_for_plan(conn, code), now()),
            )
            inserted += 1
        print(f"plan {season}: {inserted} episode(s) inserted")
        return
    code = args.code
    existing = conn.execute(
        "SELECT * FROM plan_episodes WHERE project_id=? AND season=? AND code=?",
        (prow["id"], season, code)).fetchone()
    if args.plan_cmd == "get":
        if not existing:
            raise SystemExit(f"registry: no plan episode {season}/{code}")
        print(json.dumps(dict(existing), ensure_ascii=False, indent=1))
        return
    if args.plan_cmd == "status":
        if not existing:
            raise SystemExit(f"registry: no plan episode {season}/{code}")
        conn.execute("UPDATE plan_episodes SET status=?, updated_at=? WHERE id=?",
                     (args.status, now(), existing["id"]))
        print(f"plan {season}/{code} -> {args.status}")
        return
    # set
    def read_json(value):
        if value is None:
            return None
        path = Path(value).expanduser()
        raw = path.read_text() if path.exists() else value
        json.loads(raw)
        return raw

    def pick(attr, column, default=None):
        value = getattr(args, attr, None)
        if value is not None:
            return value
        return existing[column] if existing else default

    values = {
        "track": pick("track", "track", "feature"),
        "slug": pick("slug", "slug"),
        "title": pick("title", "title"),
        "promise": pick("promise", "promise"),
        "min_seconds": pick("min_seconds", "min_seconds"),
        "max_seconds": pick("max_seconds", "max_seconds"),
        "word_min": pick("word_min", "word_min"),
        "word_max": pick("word_max", "word_max"),
        "beats": read_json(args.beats) if args.beats else (existing["beats_json"] if existing else None),
        "sources": read_json(args.sources) if args.sources else (existing["sources_json"] if existing else None),
        "status": pick("status", "status", "planned"),
        "batch": pick("batch", "batch"),
        "notes": pick("notes", "notes"),
    }
    if existing:
        conn.execute(
            """UPDATE plan_episodes SET track=?, slug=?, title=?, promise=?, min_seconds=?, max_seconds=?,
                 word_min=?, word_max=?, beats_json=?, sources_json=?, status=?, batch=?, notes=?, updated_at=?
               WHERE id=?""",
            (values["track"], values["slug"], values["title"], values["promise"], values["min_seconds"],
             values["max_seconds"], values["word_min"], values["word_max"], values["beats"], values["sources"],
             values["status"], values["batch"], values["notes"], now(), existing["id"]),
        )
    else:
        conn.execute(
            """INSERT INTO plan_episodes (project_id, season, code, track, slug, title, promise,
                 min_seconds, max_seconds, word_min, word_max, beats_json, sources_json, status, batch, notes, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (prow["id"], season, code, values["track"], values["slug"], values["title"], values["promise"],
             values["min_seconds"], values["max_seconds"], values["word_min"], values["word_max"],
             values["beats"], values["sources"], values["status"], values["batch"], values["notes"], now()),
        )
    print(f"plan {season}/{code} saved")


def current_pdoc(conn, project_id, kind):
    return conn.execute(
        "SELECT * FROM current_project_documents WHERE project_id=? AND kind=?",
        (project_id, kind)).fetchone()


def pdoc_put_raw(conn, project_id, kind, raw, note=None):
    sha = hashlib.sha256(raw.encode()).hexdigest()[:16]
    with tx(conn, immediate=True):
        cur = current_pdoc(conn, project_id, kind)
        if cur and cur["sha256"] == sha:
            return cur["version"], False
        version = (cur["version"] + 1) if cur else 1
        conn.execute(
            """INSERT INTO project_documents (project_id, kind, version, body, sha256, note, created_at)
               VALUES (?,?,?,?,?,?,?)""",
            (project_id, kind, version, raw, sha, note, now()))
    return version, True


def cmd_pdoc(conn, args):
    prow = _plan_project(conn, args)
    if args.pdoc_cmd == "list":
        for r in conn.execute(
                """SELECT kind, version, sha256, created_at FROM current_project_documents
                   WHERE project_id=? ORDER BY kind""", (prow["id"],)):
            print(f"{r['kind']:<28} v{r['version']:<3} {r['sha256']}  {r['created_at']}")
        return
    if args.pdoc_cmd == "get":
        row = current_pdoc(conn, prow["id"], args.kind)
        if not row:
            raise SystemExit(f"registry: no project document '{args.kind}'")
        sys.stdout.write(row["body"])
        return
    if args.pdoc_cmd == "put":
        raw = Path(args.file).expanduser().read_text() if args.file else sys.stdin.read()
        version, changed = pdoc_put_raw(conn, prow["id"], args.kind, raw, note=args.note)
        print(f"{args.kind} v{version}{'' if changed else ' (unchanged)'}")
        return
    if args.pdoc_cmd == "export":
        row = current_pdoc(conn, prow["id"], args.kind)
        if not row:
            raise SystemExit(f"registry: no project document '{args.kind}'")
        out = Path(args.out).expanduser()
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(row["body"])
        print(f"{args.kind} -> {out}")
        return
    # import: capture the project's markdown/json data files as versioned documents
    root = Path(args.root).expanduser().resolve()
    files = {}

    def add(path, kind):
        if path.exists() and path.is_file():
            files.setdefault(str(path), (kind, path))

    add(root / "series-work" / "numbers.md", "numbers")
    add(root / "series-work" / "state.json", "state")
    add(root / "series-work" / "season-3" / "pack_inventory.json", "pack-inventory")
    add(root / "series-work" / "e08-artifacts" / "openapi-rust.json", "artifact-e08-openapi")
    for path in sorted((root / "series-work" / "pairs").glob("*-numbers.md")):
        add(path, f"numbers-{path.stem}")
    for path in sorted((root / "series-work" / "pairs").glob("*.json")):
        add(path, f"pair-{path.stem}")
    for path in sorted((root / "series-work" / "season-3").glob("*.md")):
        add(path, f"season3-{path.stem}")
    for path in sorted((root / "series-work").glob("*.md")):
        add(path, f"note-{path.stem}")
    for path in sorted((root / "series-work" / "e05-artifacts").glob("*.json")):
        add(path, f"artifact-e05-{path.stem}")
    imported = changed = 0
    for _, (kind, path) in sorted(files.items()):
        _, new = pdoc_put_raw(conn, prow["id"], kind, path.read_text(), note=str(path))
        imported += 1
        changed += 1 if new else 0
    print(f"imported {imported} project document(s) ({changed} new version(s))")


def self_test():
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        db = os.path.join(tmp, "registry.db")
        conn = connect(db)
        conn.execute("INSERT INTO projects (slug,title,root,created_at,updated_at) VALUES ('demo','Demo',?,?,?)",
                     (tmp, now(), now()))
        film = Path(tmp) / "films" / "series-e07-en"
        (film / "voice").mkdir(parents=True)
        (film / "out").mkdir(parents=True)
        (film / "storyboard.json").write_text(json.dumps({
            "title": "Demo Film", "duration": 12.0, "fps": 60, "language": "en",
            "shots": [{"id": "s01", "type": "type", "start": 0, "end": 12}],
            "facts": [{"id": "f1"}]}))
        (film / "voice" / "voice.json").write_text(json.dumps({
            "version": 2, "agreement": 0.9, "take": {"duration": 10.0}}))
        (film / "voice" / "words.json").write_text(json.dumps({
            "words": [{"text": "a", "start": 0, "end": 0.1, "type": "word"}] * 20}))
        (film / "out" / "check.txt").write_text("picture: 1920x1080, 720 frames, 12.000 s at 60 fps\n")
        (film / "out" / "series-e07-en.mix.txt").write_text(
            "mix: -14.0 LUFS, range 2.0 LU, true peak -1.5 dBFS (3 effects)\n")
        (film / "out" / "series-e07-en.mp4").write_bytes(b"x")

        ns = argparse.Namespace(film=str(film), project="demo", episode=None, language=None,
                                kit="1.0", as_of="abc123")
        cmd_film_sync(conn, ns)
        row = conn.execute("SELECT * FROM films").fetchone()
        assert row["episode"] == 7 and row["language"] == "en", row
        assert row["frames"] == 720 and row["effects"] == 3, dict(row)
        assert row["wpm"] == 120.0, row["wpm"]
        assert row["status"] == "built", row["status"]

        cmd_review_add(conn, argparse.Namespace(film=str(film), project="demo", round=1,
                                                verdict="SHIP", summary="ok", findings=None, reviewer="test"))
        assert conn.execute("SELECT status FROM films").fetchone()[0] == "shipped"

        cmd_deliver(conn, argparse.Namespace(film=str(film), project="demo",
                                             destination=str(Path(tmp) / "dropbox"), note=None))
        assert conn.execute("SELECT count(*) FROM deliveries").fetchone()[0] == 1

        imported, changed = _doc_import(conn, film, row["id"])
        assert (imported, changed) == (3, 3), (imported, changed)
        assert conn.execute("SELECT count(*) FROM current_schemas").fetchone()[0] >= 5
        cmd_plan(conn, argparse.Namespace(plan_cmd="seed", project="demo", season="season-3"))
        assert conn.execute("SELECT count(*) FROM plan_episodes").fetchone()[0] == 26
        cmd_plan(conn, argparse.Namespace(plan_cmd="status", project="demo",
                                          season="season-3", code="E20", status="in_progress"))
        assert conn.execute("SELECT status FROM plan_episodes WHERE code='E20'").fetchone()[0] == "in_progress"
        project_id = conn.execute("SELECT id FROM projects WHERE slug='demo'").fetchone()["id"]
        assert pdoc_put_raw(conn, project_id, "numbers", "one\n") == (1, True)
        assert pdoc_put_raw(conn, project_id, "numbers", "one\n") == (1, False)
        assert pdoc_put_raw(conn, project_id, "numbers", "two\n") == (2, True)
        story_v1 = current_doc(conn, row["id"], "storyboard")
        assert story_v1["version"] == 1
        v2, new = doc_put_raw(conn, row["id"], "storyboard",
                              json.dumps({"title": "Demo v2", "duration": 12.0, "fps": 60,
                                          "shots": [{"id": "s01", "type": "type", "start": 0, "end": 12}]}), expect=1)
        assert (v2, new) == (2, True)
        assert json.loads(current_doc(conn, row["id"], "storyboard")["body"])["title"] == "Demo v2"
        try:
            doc_put_raw(conn, row["id"], "storyboard", json.dumps({"title": "Broken", "shots": [{"id": "s01"}]}))
        except SystemExit:
            pass
        else:
            raise AssertionError("schema must reject a shot without type/start/end")
        try:
            doc_put_raw(conn, row["id"], "storyboard",
                        json.dumps({"title": "Demo v3", "duration": 12.0,
                                    "shots": [{"id": "s01", "type": "type", "start": 0, "end": 12}]}),
                        expect=1)
        except SystemExit:
            pass
        else:
            raise AssertionError("stale expect-version must fail")
        print("registry: self-test OK")


def build_parser():
    p = argparse.ArgumentParser(prog="registry.py", description=__doc__.split("\n")[0])
    p.add_argument("--db", default=None, help="database path (default: project .motion or ~/.motion-educator)")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("init")

    pa = sub.add_parser("project")
    pasub = pa.add_subparsers(dest="project_cmd", required=True)
    add = pasub.add_parser("add")
    add.add_argument("slug")
    add.add_argument("--root", required=True)
    add.add_argument("--title")
    add.add_argument("--repo")
    add.add_argument("--upstream")
    pasub.add_parser("list")

    f = sub.add_parser("film")
    fsub = f.add_subparsers(dest="film_cmd", required=True)
    fa = fsub.add_parser("add")
    fa.add_argument("film")
    fa.add_argument("--project")
    fa.add_argument("--episode", type=int)
    fa.add_argument("--language", choices=["en", "es"])
    fa.add_argument("--title")
    sync = fsub.add_parser("sync")
    sync.add_argument("film")
    sync.add_argument("--project")
    sync.add_argument("--episode", type=int)
    sync.add_argument("--language", choices=["en", "es"])
    sync.add_argument("--kit")
    sync.add_argument("--as-of", dest="as_of")

    r = sub.add_parser("review")
    rsub = r.add_subparsers(dest="review_cmd", required=True)
    ra = rsub.add_parser("add")
    ra.add_argument("film")
    ra.add_argument("--project")
    ra.add_argument("--round", type=int, required=True)
    ra.add_argument("--verdict", required=True, choices=["SHIP", "FIX", "BLOCK"])
    ra.add_argument("--summary")
    ra.add_argument("--findings")
    ra.add_argument("--reviewer")

    d = sub.add_parser("deliver")
    d.add_argument("film")
    d.add_argument("--project")
    d.add_argument("--destination", required=True)
    d.add_argument("--note")

    run = sub.add_parser("run")
    run.add_argument("film")
    run.add_argument("--project")
    run.add_argument("--stage", required=True)
    run.add_argument("--status", required=True)
    run.add_argument("--note", default="")

    st = sub.add_parser("status")
    st.add_argument("--project")
    st.add_argument("--json", action="store_true")

    imp = sub.add_parser("import-series")
    imp.add_argument("slug")
    imp.add_argument("--root", required=True)

    impd = sub.add_parser("import-deliveries")
    impd.add_argument("slug")
    impd.add_argument("--root", required=True)

    doc = sub.add_parser("doc")
    dsub = doc.add_subparsers(dest="doc_cmd", required=True)
    for name in ("get", "list", "import", "export", "verify", "validate"):
        dp = dsub.add_parser(name)
        dp.add_argument("film")
        dp.add_argument("--project")
        if name == "get":
            dp.add_argument("kind", choices=sorted(DOCS))
    dp = dsub.add_parser("put")
    dp.add_argument("film")
    dp.add_argument("kind", choices=sorted(DOCS))
    dp.add_argument("--project")
    dp.add_argument("--file")
    dp.add_argument("--expect-version", type=int)
    dp.add_argument("--note")

    setup = sub.add_parser("setup")
    setup.add_argument("slug")
    setup.add_argument("--root", required=True)
    setup.add_argument("--title")
    setup.add_argument("--repo-url")
    setup.add_argument("--github", help="ORG/NAME of the private repository to create")
    setup.add_argument("--create-repo", action="store_true")

    schema = sub.add_parser("schema")
    ssub = schema.add_subparsers(dest="schema_cmd", required=True)
    ssub.add_parser("list")
    sg = ssub.add_parser("get")
    sg.add_argument("kind")
    sp = ssub.add_parser("put")
    sp.add_argument("kind")
    sp.add_argument("--file")
    sv = ssub.add_parser("validate")
    sv.add_argument("kind")
    sv.add_argument("--file", help="the document to validate (default: standard input)")

    bk = sub.add_parser("backup")
    bk.add_argument("--to", help="destination file (default: NEXT TO THE DB, registry.db.bak-TIMESTAMP)")

    plan = sub.add_parser("plan")
    psub = plan.add_subparsers(dest="plan_cmd", required=True)
    pl = psub.add_parser("list")
    pl.add_argument("--project")
    pl.add_argument("--season")
    pl.add_argument("--track", choices=["feature", "product"])
    pl.add_argument("--status")
    pl.add_argument("--json", action="store_true")
    pg = psub.add_parser("get")
    pg.add_argument("code")
    pg.add_argument("--project")
    pg.add_argument("--season")
    ps = psub.add_parser("set")
    ps.add_argument("code")
    ps.add_argument("--project")
    ps.add_argument("--season")
    ps.add_argument("--track", choices=["feature", "product"])
    ps.add_argument("--slug")
    ps.add_argument("--title")
    ps.add_argument("--promise")
    ps.add_argument("--min", dest="min_seconds", type=int)
    ps.add_argument("--max", dest="max_seconds", type=int)
    ps.add_argument("--word-min", dest="word_min", type=int)
    ps.add_argument("--word-max", dest="word_max", type=int)
    ps.add_argument("--beats")
    ps.add_argument("--sources")
    ps.add_argument("--status")
    ps.add_argument("--batch", type=int)
    ps.add_argument("--notes")
    pst = psub.add_parser("status")
    pst.add_argument("code")
    pst.add_argument("--project")
    pst.add_argument("--season")
    pst.add_argument("--status", required=True)
    psd = psub.add_parser("seed")
    psd.add_argument("--project")
    psd.add_argument("--season")

    pdoc = sub.add_parser("pdoc")
    dsub = pdoc.add_subparsers(dest="pdoc_cmd", required=True)
    dl = dsub.add_parser("list")
    dl.add_argument("--project")
    dg = dsub.add_parser("get")
    dg.add_argument("kind")
    dg.add_argument("--project")
    dp = dsub.add_parser("put")
    dp.add_argument("kind")
    dp.add_argument("--file")
    dp.add_argument("--project")
    dp.add_argument("--note")
    de = dsub.add_parser("export")
    de.add_argument("kind")
    de.add_argument("--out", required=True)
    de.add_argument("--project")
    di = dsub.add_parser("import")
    di.add_argument("--root", required=True)
    di.add_argument("--project")

    sub.add_parser("self-test")
    return p


def main():
    args = build_parser().parse_args()
    if args.cmd == "self-test":
        self_test()
        return
    if args.cmd == "setup" and not args.db and not os.environ.get("MOTION_REGISTRY_DB"):
        args.db = str(Path(args.root).expanduser().resolve() / ".motion" / "registry.db")
    conn = connect(args.db or default_db())
    handler = {
        "init": cmd_init,
        "project": lambda c, a: cmd_project_add(c, a) if a.project_cmd == "add" else cmd_project_list(c, a),
        "film": lambda c, a: cmd_film_add(c, a) if a.film_cmd == "add" else cmd_film_sync(c, a),
        "review": cmd_review_add,
        "deliver": cmd_deliver,
        "run": cmd_run,
        "status": cmd_status,
        "import-series": cmd_import_series,
        "import-deliveries": cmd_import_deliveries,
        "doc": cmd_doc,
        "schema": cmd_schema,
        "setup": cmd_setup,
        "plan": cmd_plan,
        "pdoc": cmd_pdoc,
        "backup": cmd_backup,
    }[args.cmd]
    if args.cmd == "backup":
        # VACUUM INTO cannot run inside a transaction.
        handler(conn, args)
    else:
        with tx(conn):
            handler(conn, args)


if __name__ == "__main__":
    main()
