"""SQLite storage: connection helpers and the concrete store adapter.

All SQL lives in this module and in ``schema.sql``. Document bodies are stored
zlib-compressed (``encoding = 'zlib'``); the sha256 is computed over the
plaintext body, and every reader decompresses transparently.
"""
import os
import sqlite3
import time
import zlib
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from .seed import seed_schemas

DEFAULT_DB = os.environ.get("MOTION_REGISTRY_DB", os.path.expanduser("~/.motion-educator/registry.db"))
SCHEMA_VERSION = 9
SCHEMA = (Path(__file__).with_name("schema.sql")).read_text()
BUSY_RETRIES = 6
BUSY_DELAY = 0.05


def _is_busy(error):
    text = str(error).lower()
    return "locked" in text or "busy" in text


def compress_body(raw):
    """Compress a document body (plaintext str) for storage."""
    return zlib.compress(raw.encode())


def decompress_body(body):
    """Return the plaintext body from either storage form."""
    if isinstance(body, str):
        return body
    return zlib.decompress(bytes(body)).decode()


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


def _open(path, **options):
    """A registry connection. busy_timeout comes first: journal_mode itself can
    wait on another connection."""
    conn = sqlite3.connect(path, isolation_level=None, **options)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=60000")
    return conn


def connect(path, readonly=False):
    """Open the database. ``readonly`` opens ``mode=ro``: a read never writes, never
    migrates and never seeds, so ``PRAGMA data_version`` is untouched by a read.
    The DDL and the seed run only when the stored ``user_version`` is older than
    ``SCHEMA_VERSION``; an up-to-date database is opened as it is."""
    path = Path(os.path.expanduser(path))
    existed = path.exists()
    version = 0
    if existed:
        probe = sqlite3.connect(path)
        try:
            version = probe.execute("PRAGMA user_version").fetchone()[0]
        finally:
            probe.close()
    if readonly and existed:
        # A read-only handle cannot run the DDL, so an older registry is migrated
        # first by a writable open (which backs up and seeds), then read here.
        # `status` on a v7 database must not fail because `publications` is new.
        if version < SCHEMA_VERSION:
            connect(path).close()
        # WAL readers do not wait for a writer and a read-only handle cannot run
        # the DDL, so a `doc list` under a producer's write lock returns at once.
        return _open(f"file:{path}?mode=ro", uri=True)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = _open(path)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    # A database written by an older schema is copied before it is migrated.
    if existed and version < 3:
        backup_db(conn, path)
    if version < SCHEMA_VERSION:
        conn.executescript(SCHEMA)
        _add_missing_columns(conn)
        store = SqliteStore(conn)
        if existed and _encoding_migration_needed(conn):
            _migrate_encoding(conn)
        seed_schemas(store)
    return conn


# Columns added after a table first shipped. CREATE TABLE IF NOT EXISTS leaves an
# older table alone, so an existing database gains them here.
_ADDED_COLUMNS = {
    "films": {"document_sha256": "TEXT", "rendered_sha256": "TEXT"},
    "reviews": {"storyboard_sha256": "TEXT", "master_sha256": "TEXT",
                "prompt_sha256": "TEXT", "sampled_shots": "INTEGER",
                "kind": "TEXT NOT NULL DEFAULT 'visual'"},
    "deliveries": {"storyboard_sha256": "TEXT", "master_sha256": "TEXT"},
    "runs": {"finished_at": "TEXT"},
}


def _add_missing_columns(conn):
    for table, columns in _ADDED_COLUMNS.items():
        present = _columns(conn, table)
        if not present:
            continue
        for name, kind in columns.items():
            if name not in present:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {kind}")


def _execute_busy(conn, statement):
    """Run BEGIN or COMMIT, retrying with bounded backoff while another writer
    holds the database."""
    delay = BUSY_DELAY
    for attempt in range(BUSY_RETRIES):
        try:
            conn.execute(statement)
            return
        except sqlite3.OperationalError as error:
            if not _is_busy(error) or attempt == BUSY_RETRIES - 1:
                raise
            time.sleep(delay)
            delay *= 2


@contextmanager
def tx(conn, immediate=False):
    """One transaction per command; nested calls join the open one.

    A writer that finds the database locked retries with bounded backoff, so
    two producers do not fail the command; ``doc put`` is idempotent, so a
    retried write lands exactly once."""
    if conn.in_transaction:
        yield
        return
    _execute_busy(conn, "BEGIN IMMEDIATE" if immediate else "BEGIN")
    try:
        yield
        _execute_busy(conn, "COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise


def _columns(conn, table):
    return {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}


def _encoding_migration_needed(conn):
    return any("encoding" not in _columns(conn, table)
               for table in ("documents", "project_documents"))


def _compress_plain_rows(conn):
    """Compress every plaintext document row; returns how many it changed."""
    compressed = 0
    for table in ("documents", "project_documents"):
        rows = conn.execute(
            f"SELECT id, body FROM {table} WHERE encoding IS NULL OR encoding != 'zlib'"
        ).fetchall()
        for row in rows:
            body = row["body"]
            if isinstance(body, str):
                conn.execute(
                    f"UPDATE {table} SET body=?, encoding='zlib' WHERE id=?",
                    (compress_body(body), row["id"]),
                )
            else:
                # Already a blob but mislabelled: only the marker is missing.
                conn.execute(f"UPDATE {table} SET encoding='zlib' WHERE id=?", (row["id"],))
            compressed += 1
    return compressed


def _migrate_encoding(conn):
    """Add the encoding column to a version-5 database and compress its rows."""
    with tx(conn):
        for table in ("documents", "project_documents"):
            if "encoding" not in _columns(conn, table):
                conn.execute(
                    f"ALTER TABLE {table} ADD COLUMN encoding TEXT NOT NULL DEFAULT 'plain'"
                )
        _compress_plain_rows(conn)
        conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")


def _decode(row):
    """A row mapping with the document body decompressed."""
    if row is None:
        return None
    row = dict(row)
    if "body" in row:
        row["body"] = decompress_body(row["body"])
    return row


class SqliteStore:
    """Every registry query, behind one object. Satisfies kit.domain.ports."""

    def __init__(self, conn):
        self.conn = conn

    # -- unit of work -----------------------------------------------------

    @contextmanager
    def transaction(self, immediate=False):
        with tx(self.conn, immediate):
            yield

    def compress_plain_documents(self):
        with self.transaction():
            return _compress_plain_rows(self.conn)

    def vacuum(self):
        # VACUUM cannot run inside a transaction; the caller opens none.
        self.conn.execute("VACUUM")

    def schema_version(self):
        return self.conn.execute("PRAGMA user_version").fetchone()[0]

    def database_path(self):
        row = self.conn.execute("PRAGMA database_list").fetchone()
        return row["file"] if row else ""

    # -- projects ---------------------------------------------------------

    def upsert_project(self, slug, title, root, repo_url, upstream_url, created_at, updated_at):
        self.conn.execute(
            """INSERT INTO projects (slug, title, root, repo_url, upstream_url, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(slug) DO UPDATE SET title=excluded.title, root=excluded.root,
                 repo_url=excluded.repo_url, upstream_url=excluded.upstream_url, updated_at=excluded.updated_at""",
            (slug, title, root, repo_url, upstream_url, created_at, updated_at),
        )

    def upsert_project_setup(self, slug, title, root, repo_url, created_at, updated_at):
        self.conn.execute(
            """INSERT INTO projects (slug, title, root, repo_url, created_at, updated_at)
               VALUES (?,?,?,?,?,?)
               ON CONFLICT(slug) DO UPDATE SET title=excluded.title, root=excluded.root,
                 repo_url=excluded.repo_url, updated_at=excluded.updated_at""",
            (slug, title, root, repo_url, created_at, updated_at),
        )

    def project_by_slug(self, slug):
        return self.conn.execute("SELECT * FROM projects WHERE slug = ?", (slug,)).fetchone()

    def projects_by_root_length(self):
        return self.conn.execute("SELECT * FROM projects ORDER BY length(root) DESC").fetchall()

    def project_slugs(self):
        return self.conn.execute("SELECT slug FROM projects ORDER BY slug").fetchall()

    def project_list(self):
        return self.conn.execute(
            """SELECT p.*, count(f.id) AS films FROM projects p
               LEFT JOIN films f ON f.project_id = p.id GROUP BY p.id ORDER BY p.slug"""
        ).fetchall()

    # -- films ------------------------------------------------------------

    def film_id_by_path(self, path):
        return self.conn.execute("SELECT id FROM films WHERE path=?", (path,)).fetchone()

    def film_row(self, project_id, slug):
        return self.conn.execute(
            "SELECT * FROM films WHERE project_id = ? AND slug = ?", (project_id, slug)
        ).fetchone()

    def upsert_film(self, project_id, slug, episode, language, path, title, updated_at):
        self.conn.execute(
            """INSERT INTO films (project_id, slug, episode, language, path, title, status, updated_at)
               VALUES (?,?,?,?,?,?,'draft',?)
               ON CONFLICT(project_id, slug) DO UPDATE SET episode=excluded.episode,
                 language=excluded.language, path=excluded.path, title=excluded.title, updated_at=excluded.updated_at""",
            (project_id, slug, episode, language, path, title, updated_at),
        )

    def upsert_film_sync(self, project_id, slug, episode, language, path, title, status,
                         duration_s, frames, fps, shots, facts, wpm, stt_agreement, lufs,
                         true_peak, effects, kit_version, as_of, storyboard_hash, updated_at,
                         status_rank, existing_rank, document_sha256=None, rendered_sha256=None):
        self.conn.execute(
            """INSERT INTO films (project_id, slug, episode, language, path, title, status, duration_s,
                 frames, fps, shots, facts, wpm, stt_agreement, lufs, true_peak, effects,
                 kit_version, as_of, storyboard_hash, document_sha256, rendered_sha256, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(project_id, slug) DO UPDATE SET
                 episode=excluded.episode, language=excluded.language, path=excluded.path,
                 title=excluded.title, status=CASE WHEN ? >= ? THEN excluded.status ELSE films.status END,
                 duration_s=excluded.duration_s, frames=excluded.frames, fps=excluded.fps,
                 shots=excluded.shots, facts=excluded.facts, wpm=excluded.wpm,
                 stt_agreement=excluded.stt_agreement, lufs=excluded.lufs, true_peak=excluded.true_peak,
                 effects=excluded.effects, storyboard_hash=excluded.storyboard_hash,
                 document_sha256=excluded.document_sha256, rendered_sha256=excluded.rendered_sha256,
                 updated_at=excluded.updated_at""",
            (project_id, slug, episode, language, path, title, status, duration_s,
             frames, fps, shots, facts, wpm, stt_agreement, lufs, true_peak, effects,
             kit_version, as_of, storyboard_hash, document_sha256, rendered_sha256, updated_at,
             status_rank, existing_rank),
        )

    def update_film_status(self, film_id, status, updated_at):
        self.conn.execute("UPDATE films SET status=?, updated_at=? WHERE id=?",
                          (status, updated_at, film_id))

    def update_film_kit(self, film_id, kit_version, as_of):
        self.conn.execute("UPDATE films SET kit_version=?, as_of=? WHERE id=?",
                          (kit_version, as_of, film_id))

    def films_for_project(self, slug):
        return self.conn.execute(
            """SELECT f.* FROM films f JOIN projects p ON p.id=f.project_id
               WHERE p.slug=? ORDER BY f.episode, f.language""", (slug,)).fetchall()

    def film_statuses_like(self, pattern):
        return self.conn.execute("SELECT status FROM films WHERE slug LIKE ?", (pattern,)).fetchall()

    def status_rows(self, project=None):
        where, params = "", []
        if project:
            where, params = "WHERE p.slug = ?", [project]
        return self.conn.execute(
            f"""SELECT p.slug AS project, f.*,
                  (SELECT verdict FROM reviews r WHERE r.film_id=f.id ORDER BY round DESC, id DESC LIMIT 1) AS verdict,
                  (SELECT storyboard_sha256 FROM reviews r WHERE r.film_id=f.id AND r.verdict='SHIP'
                     ORDER BY round DESC, id DESC LIMIT 1) AS ship_storyboard_sha256,
                  (SELECT master_sha256 FROM reviews r WHERE r.film_id=f.id AND r.verdict='SHIP'
                     ORDER BY round DESC, id DESC LIMIT 1) AS ship_master_sha256,
                  (SELECT count(*) FROM deliveries d WHERE d.film_id=f.id) AS deliveries,
                  (SELECT count(*) FROM publications pub WHERE pub.film_id=f.id) AS publications
                FROM films f JOIN projects p ON p.id=f.project_id {where}
                ORDER BY p.slug, f.episode, f.language""",
            params,
        ).fetchall()

    def films(self):
        return self.conn.execute("SELECT * FROM films").fetchall()

    def film_by_id(self, film_id):
        return self.conn.execute("SELECT * FROM films WHERE id=?", (film_id,)).fetchone()

    def delivery_count(self):
        return self.conn.execute("SELECT count(*) FROM deliveries").fetchone()[0]

    # -- reviews, deliveries, runs ---------------------------------------

    def upsert_review(self, film_id, round, verdict, summary, findings, reviewer,
                      created_at, storyboard_sha256=None, master_sha256=None,
                      prompt_sha256=None, sampled_shots=None, kind="visual"):
        self.conn.execute(
            """INSERT INTO reviews (film_id, round, verdict, kind, summary, findings_json, reviewer,
                 storyboard_sha256, master_sha256, prompt_sha256, sampled_shots, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(film_id, round, verdict) DO UPDATE SET
                 kind=excluded.kind, summary=excluded.summary, findings_json=excluded.findings_json,
                 reviewer=excluded.reviewer, storyboard_sha256=excluded.storyboard_sha256,
                 master_sha256=excluded.master_sha256, prompt_sha256=excluded.prompt_sha256,
                 sampled_shots=excluded.sampled_shots""",
            (film_id, round, verdict, kind, summary, findings, reviewer, storyboard_sha256,
             master_sha256, prompt_sha256, sampled_shots, created_at),
        )

    def reviews_for_film(self, film_id):
        return self.conn.execute(
            "SELECT * FROM reviews WHERE film_id=? ORDER BY round, id", (film_id,)
        ).fetchall()

    def latest_review(self, film_id, verdict=None):
        where, params = "film_id=?", [film_id]
        if verdict:
            where, params = "film_id=? AND verdict=?", [film_id, verdict]
        return self.conn.execute(
            f"SELECT * FROM reviews WHERE {where} ORDER BY round DESC, id DESC LIMIT 1", params
        ).fetchone()

    def latest_delivery(self, film_id):
        return self.conn.execute(
            "SELECT * FROM deliveries WHERE film_id=? ORDER BY delivered_at DESC, id DESC LIMIT 1",
            (film_id,),
        ).fetchone()

    def latest_publication(self, film_id):
        return self.conn.execute(
            "SELECT * FROM publications WHERE film_id=? ORDER BY published_at DESC, id DESC LIMIT 1",
            (film_id,),
        ).fetchone()

    def upsert_publication(self, film_id, platform, url, published_at, note):
        self.conn.execute(
            """INSERT INTO publications (film_id, platform, url, published_at, note)
               VALUES (?,?,?,?,?)
               ON CONFLICT(film_id, platform, url) DO UPDATE SET
                 published_at=excluded.published_at, note=excluded.note""",
            (film_id, platform, url, published_at, note),
        )

    def publications(self, project=None):
        where, params = "", []
        if project:
            where, params = "WHERE p.slug = ?", [project]
        return self.conn.execute(
            f"""SELECT pub.*, f.slug AS film, f.episode, f.language, p.slug AS project
                FROM publications pub
                JOIN films f ON f.id = pub.film_id
                JOIN projects p ON p.id = f.project_id {where}
                ORDER BY p.slug, f.episode, f.language, pub.platform, pub.url""",
            params,
        ).fetchall()

    def upsert_delivery(self, film_id, destination, note, delivered_at,
                        storyboard_sha256=None, master_sha256=None):
        self.conn.execute(
            """INSERT INTO deliveries (film_id, destination, storyboard_sha256, master_sha256, note, delivered_at)
               VALUES (?,?,?,?,?,?)
               ON CONFLICT(film_id, destination) DO UPDATE SET
                 storyboard_sha256=excluded.storyboard_sha256, master_sha256=excluded.master_sha256,
                 note=excluded.note, delivered_at=excluded.delivered_at""",
            (film_id, destination, storyboard_sha256, master_sha256, note, delivered_at),
        )

    def upsert_run(self, film_id, stage, status, note, created_at):
        self.conn.execute(
            """INSERT INTO runs (film_id, stage, status, note, created_at) VALUES (?,?,?,?,?)
               ON CONFLICT(film_id, stage, note) DO UPDATE SET status=excluded.status""",
            (film_id, stage, status, note, created_at),
        )

    def upsert_run_state(self, film_id, stage, status, note, state_json, created_at,
                         finished_at=None):
        self.conn.execute(
            """INSERT INTO runs (film_id, stage, status, note, state_json, created_at, finished_at)
               VALUES (?,?,?,?,?,?,?)
               ON CONFLICT(film_id, stage, note) DO UPDATE SET
                 status=excluded.status, state_json=COALESCE(excluded.state_json, runs.state_json),
                 finished_at=excluded.finished_at""",
            (film_id, stage, status, note, state_json, created_at, finished_at),
        )

    # -- film documents ---------------------------------------------------

    def current_document(self, film_id, kind):
        return _decode(self.conn.execute(
            "SELECT * FROM current_documents WHERE film_id=? AND kind=?", (film_id, kind)
        ).fetchone())

    def current_documents(self, film_id):
        rows = self.conn.execute(
            "SELECT * FROM current_documents WHERE film_id=? ORDER BY kind", (film_id,)
        ).fetchall()
        return [_decode(row) for row in rows]

    def document_metadata(self, film_id):
        # Metadata only: listing must not decompress every stored body.
        return self.conn.execute(
            "SELECT kind, version, sha256, created_at FROM current_documents WHERE film_id=? ORDER BY kind",
            (film_id,),
        ).fetchall()

    def insert_document(self, film_id, kind, version, body, sha256, note, created_at):
        self.conn.execute(
            """INSERT INTO documents (film_id, kind, version, body, sha256, note, created_at, encoding)
               VALUES (?,?,?,?,?,?,?,'zlib')""",
            (film_id, kind, version, compress_body(body), sha256, note, created_at),
        )

    # -- schemas ----------------------------------------------------------

    def current_schema(self, kind):
        return self.conn.execute(
            "SELECT * FROM current_schemas WHERE kind=?", (kind,)
        ).fetchone()

    def current_schemas(self):
        return self.conn.execute(
            "SELECT kind, version, sha256, created_at FROM current_schemas ORDER BY kind"
        ).fetchall()

    def insert_schema(self, kind, version, body, sha256, created_at):
        self.conn.execute(
            "INSERT INTO schemas (kind, version, body, sha256, created_at) VALUES (?,?,?,?,?)",
            (kind, version, body, sha256, created_at),
        )

    def insert_schema_if_absent(self, kind, body, sha256, created_at):
        self.conn.execute(
            """INSERT INTO schemas (kind, version, body, sha256, created_at)
               SELECT ?, 1, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM schemas WHERE kind=?)""",
            (kind, body, sha256, created_at, kind),
        )

    def max_schema_version(self, kind):
        return self.conn.execute(
            "SELECT MAX(version) AS version FROM schemas WHERE kind=?", (kind,)
        ).fetchone()

    def current_schema_count(self):
        return self.conn.execute("SELECT count(*) FROM current_schemas").fetchone()[0]

    # -- plan -------------------------------------------------------------

    def plan_episodes(self, project_id, season, track=None, status=None):
        where, params = "project_id=? AND season=?", [project_id, season]
        if track:
            where += " AND track=?"
            params.append(track)
        if status:
            where += " AND status=?"
            params.append(status)
        return self.conn.execute(
            f"SELECT code, track, status, min_seconds, max_seconds, title FROM plan_episodes WHERE {where} ORDER BY track DESC, code",
            params,
        ).fetchall()

    def plan_episode(self, project_id, season, code):
        return self.conn.execute(
            "SELECT * FROM plan_episodes WHERE project_id=? AND season=? AND code=?",
            (project_id, season, code),
        ).fetchone()

    def plan_episode_for_film(self, project_id, slug, episode):
        """The plan row a film belongs to: by episode code first, then by slug."""
        if episode is not None:
            row = self.conn.execute(
                "SELECT * FROM plan_episodes WHERE project_id=? AND code IN (?,?) "
                "ORDER BY season DESC, code LIMIT 1",
                (project_id, f"E{episode:02d}", f"B{episode:02d}"),
            ).fetchone()
            if row:
                return row
        return self.conn.execute(
            "SELECT * FROM plan_episodes WHERE project_id=? AND (slug=? OR ? LIKE slug || '-%') "
            "ORDER BY season DESC, code LIMIT 1",
            (project_id, slug, slug),
        ).fetchone()

    def insert_plan_episode(self, project_id, season, code, track, slug, title, promise,
                            min_seconds, max_seconds, word_min, word_max, beats_json,
                            sources_json, status, batch, notes, updated_at):
        self.conn.execute(
            """INSERT INTO plan_episodes (project_id, season, code, track, slug, title, promise,
                 min_seconds, max_seconds, word_min, word_max, beats_json, sources_json,
                 status, batch, notes, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (project_id, season, code, track, slug, title, promise, min_seconds, max_seconds,
             word_min, word_max, beats_json, sources_json, status, batch, notes, updated_at),
        )

    def update_plan_episode(self, episode_id, track, slug, title, promise, min_seconds,
                            max_seconds, word_min, word_max, beats_json, sources_json,
                            status, batch, notes, updated_at):
        self.conn.execute(
            """UPDATE plan_episodes SET track=?, slug=?, title=?, promise=?, min_seconds=?, max_seconds=?,
                 word_min=?, word_max=?, beats_json=?, sources_json=?, status=?, batch=?, notes=?, updated_at=?
               WHERE id=?""",
            (track, slug, title, promise, min_seconds, max_seconds, word_min, word_max,
             beats_json, sources_json, status, batch, notes, updated_at, episode_id),
        )

    def update_plan_status(self, episode_id, status, updated_at):
        self.conn.execute("UPDATE plan_episodes SET status=?, updated_at=? WHERE id=?",
                          (status, updated_at, episode_id))

    def plan_episode_count(self):
        return self.conn.execute("SELECT count(*) FROM plan_episodes").fetchone()[0]

    # -- project documents ------------------------------------------------

    def current_project_document(self, project_id, kind):
        return _decode(self.conn.execute(
            "SELECT * FROM current_project_documents WHERE project_id=? AND kind=?",
            (project_id, kind),
        ).fetchone())

    def current_project_documents(self, project_id):
        return self.conn.execute(
            """SELECT kind, version, sha256, created_at FROM current_project_documents
               WHERE project_id=? ORDER BY kind""", (project_id,)
        ).fetchall()

    def insert_project_document(self, project_id, kind, version, body, sha256, note, created_at):
        self.conn.execute(
            """INSERT INTO project_documents (project_id, kind, version, body, sha256, note, created_at, encoding)
               VALUES (?,?,?,?,?,?,?,'zlib')""",
            (project_id, kind, version, compress_body(body), sha256, note, created_at),
        )

    # -- knowledge base ---------------------------------------------------

    def upsert_knowledge_source(self, project_id, path, kind, sha256, size,
                                metadata_json, indexed_at):
        row = self.conn.execute(
            """INSERT INTO knowledge_sources
                 (project_id, path, kind, sha256, size, metadata_json, indexed_at)
               VALUES (?,?,?,?,?,?,?)
               ON CONFLICT(project_id, path) DO UPDATE SET
                 kind=excluded.kind, sha256=excluded.sha256, size=excluded.size,
                 metadata_json=excluded.metadata_json, indexed_at=excluded.indexed_at
               RETURNING id""",
            (project_id, path, kind, sha256, size, metadata_json, indexed_at),
        ).fetchone()
        return row["id"]

    def delete_knowledge_source(self, source_id):
        # Chunks, their FTS rows and embeddings follow the foreign key cascade.
        self.conn.execute("DELETE FROM knowledge_sources WHERE id=?", (source_id,))

    def knowledge_sources(self, project_id=None):
        if project_id is None:
            return self.conn.execute(
                "SELECT * FROM knowledge_sources ORDER BY path").fetchall()
        return self.conn.execute(
            "SELECT * FROM knowledge_sources WHERE project_id=? ORDER BY path",
            (project_id,)).fetchall()

    def replace_knowledge_chunks(self, source_id, chunks):
        self.conn.execute("DELETE FROM knowledge_chunks WHERE source_id=?", (source_id,))
        ids = []
        for chunk in chunks:
            cursor = self.conn.execute(
                """INSERT INTO knowledge_chunks
                     (source_id, ordinal, heading, content, tokens, created_at)
                   VALUES (?,?,?,?,?,?)""",
                (source_id, chunk["ordinal"], chunk.get("heading"), chunk["content"],
                 chunk.get("tokens"), chunk.get("created_at")),
            )
            ids.append(cursor.lastrowid)
        return ids

    def search_knowledge_text(self, match, limit, project_id=None):
        where, params = "", [match]
        if project_id is not None:
            where, params = " AND s.project_id=?", [match, project_id]
        rows = self.conn.execute(
            f"""SELECT c.id AS id, c.heading, c.content, s.path,
                       snippet(knowledge_fts, 0, '<<', '>>', '…', 24) AS snippet,
                       bm25(knowledge_fts) AS rank
                FROM knowledge_fts
                JOIN knowledge_chunks c ON c.id = knowledge_fts.rowid
                JOIN knowledge_sources s ON s.id = c.source_id
                WHERE knowledge_fts MATCH ?{where}
                ORDER BY rank LIMIT ?""",
            params + [limit],
        ).fetchall()
        results = []
        for row in rows:
            item = dict(row)
            item["score"] = -float(item.pop("rank") or 0.0)
            results.append(item)
        return results

    def knowledge_vectors(self, model, project_id=None):
        where, params = "", [model]
        if project_id is not None:
            where, params = " AND s.project_id=?", [model, project_id]
        return self.conn.execute(
            f"""SELECT e.chunk_id AS id, e.dimensions, e.vector,
                       c.heading, c.content, s.path
                FROM knowledge_embeddings e
                JOIN knowledge_chunks c ON c.id = e.chunk_id
                JOIN knowledge_sources s ON s.id = c.source_id
                WHERE e.model=?{where}""",
            params,
        ).fetchall()

    def knowledge_chunks_without_embeddings(self, model):
        return self.conn.execute(
            """SELECT c.id, c.content FROM knowledge_chunks c
               LEFT JOIN knowledge_embeddings e ON e.chunk_id = c.id AND e.model = ?
               WHERE e.chunk_id IS NULL ORDER BY c.id""",
            (model,),
        ).fetchall()

    def store_knowledge_embeddings(self, rows):
        for chunk_id, model, dimensions, vector in rows:
            self.conn.execute(
                """INSERT OR REPLACE INTO knowledge_embeddings
                     (chunk_id, model, dimensions, vector)
                   VALUES (?,?,?,?)""",
                (chunk_id, model, dimensions, vector),
            )

    def knowledge_stats(self):
        counts = {
            table: self.conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
            for table in ("knowledge_sources", "knowledge_chunks", "knowledge_embeddings")
        }
        models = [dict(row) for row in self.conn.execute(
            """SELECT model, dimensions, count(*) AS vectors
               FROM knowledge_embeddings GROUP BY model, dimensions ORDER BY model""")]
        return {"sources": counts["knowledge_sources"],
                "chunks": counts["knowledge_chunks"],
                "embeddings": counts["knowledge_embeddings"],
                "models": models}

    def rebuild_knowledge_fts(self):
        self.conn.execute("INSERT INTO knowledge_fts(knowledge_fts) VALUES('rebuild')")
