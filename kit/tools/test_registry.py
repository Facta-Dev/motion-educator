"""Unit tests for the registry: schema validation, document versions,
transactions and the schema store. Standard library only.

    python3 -m unittest discover -s kit/tools -p 'test_*.py'
"""
import argparse
import concurrent.futures
import contextlib
import hashlib
import io
import json
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import registry  # noqa: E402


class ValidateTest(unittest.TestCase):
    def test_required(self):
        errors = registry.validate({"title": "x"}, {"type": "object", "required": ["title", "shots"]})
        self.assertTrue(any("shots: required" in e for e in errors))

    def test_enum(self):
        schema = {"type": "string", "enum": ["a", "b"]}
        self.assertEqual(registry.validate("a", schema), [])
        self.assertTrue(registry.validate("c", schema))

    def test_pattern(self):
        schema = {"type": "string", "pattern": r"^\d+x\d+$"}
        self.assertEqual(registry.validate("1920x1080", schema), [])
        self.assertTrue(registry.validate("wide", schema))

    def test_types(self):
        self.assertTrue(registry.validate("x", {"type": "number"}))
        self.assertTrue(registry.validate(True, {"type": "number"}))
        self.assertTrue(registry.validate(1.5, {"type": "integer"}))
        self.assertEqual(registry.validate(1, {"type": "integer"}), [])

    def test_min_items_and_nested(self):
        schema = {"type": "array", "minItems": 1, "items": {"type": "object", "required": ["id"]}}
        self.assertTrue(registry.validate([], schema))
        self.assertTrue(registry.validate([{}], schema))
        self.assertEqual(registry.validate([{"id": "s01"}], schema), [])


class RegistryCase(unittest.TestCase):
    """A temporary registry with one project and one film."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.db = self.root / "registry.db"
        self.conn = registry.connect(str(self.db))
        self.conn.execute(
            "INSERT INTO projects (slug,title,root,created_at,updated_at) VALUES ('demo','Demo',?,?,?)",
            (str(self.root), registry.now(), registry.now()))
        self.film = self.root / "films" / "series-e07-en"
        self.film.mkdir(parents=True)
        self.conn.execute(
            """INSERT INTO films (project_id,slug,episode,language,path,title,status,updated_at)
               VALUES (1,'series-e07-en',7,'en',?,'Demo','draft',?)""",
            (str(self.film), registry.now()))
        self.row = self.conn.execute("SELECT * FROM films").fetchone()

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def storyboard(self, title="Demo"):
        return {"title": title, "duration": 12.0,
                "shots": [{"id": "s01", "type": "type", "start": 0, "end": 12}]}


class RegistryTest(RegistryCase):
    def test_schemas_seeded(self):
        rows = self.conn.execute("SELECT kind FROM current_schemas ORDER BY kind").fetchall()
        self.assertGreaterEqual(len(rows), 6)
        self.assertIn("storyboard", [r["kind"] for r in rows])

    def test_document_versions(self):
        v1, new = registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(self.storyboard()))
        self.assertEqual((v1, new), (1, True))
        same, new = registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(self.storyboard()))
        self.assertEqual((same, new), (1, False))
        v2, new = registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(self.storyboard("Demo 2")))
        self.assertEqual((v2, new), (2, True))
        current = registry.current_doc(self.conn, self.row["id"], "storyboard")
        self.assertEqual(json.loads(current["body"])["title"], "Demo 2")

    def test_schema_rejects_bad_document(self):
        bad = {"title": "Broken", "shots": [{"id": "s01"}]}
        with self.assertRaises(SystemExit):
            registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(bad))
        self.assertIsNone(registry.current_doc(self.conn, self.row["id"], "storyboard"))

    def test_expect_version_conflict(self):
        registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(self.storyboard()))
        with self.assertRaises(SystemExit):
            registry.doc_put_raw(self.conn, self.row["id"], "storyboard",
                                 json.dumps(self.storyboard("Demo 2")), expect=7)

    def test_transaction_rolls_back(self):
        with self.assertRaises(RuntimeError):
            with registry.tx(self.conn):
                self.conn.execute(
                    "INSERT INTO deliveries (film_id,destination,delivered_at) VALUES (?,?,?)",
                    (self.row["id"], "/tmp/x", registry.now()))
                raise RuntimeError("boom")
        count = self.conn.execute("SELECT count(*) FROM deliveries").fetchone()[0]
        self.assertEqual(count, 0)

    def test_schema_put_adds_a_version(self):
        path = self.root / "schema.json"
        path.write_text(json.dumps({"type": "object", "required": ["title"]}))
        registry.cmd_schema(self.conn, argparse.Namespace(schema_cmd="put", kind="storyboard", file=str(path)))
        versions = [r["version"] for r in self.conn.execute(
            "SELECT version FROM schemas WHERE kind='storyboard' ORDER BY version")]
        self.assertEqual(versions, [1, 2])

    def test_import_is_idempotent(self):
        (self.film / "storyboard.json").write_text(json.dumps(self.storyboard()))
        imported, changed = registry._doc_import(self.conn, self.film, self.row["id"])
        self.assertEqual((imported, changed), (1, 1))
        imported, changed = registry._doc_import(self.conn, self.film, self.row["id"])
        self.assertEqual((imported, changed), (1, 0))

    def test_backup_makes_a_consistent_copy(self):
        dest = self.root / "copy.db"
        made = registry.backup_db(self.conn, self.root / "registry.db", dest)
        self.assertEqual(made, dest)
        copy = sqlite3.connect(dest)
        try:
            kinds = [r[0] for r in copy.execute("SELECT kind FROM current_schemas ORDER BY kind")]
        finally:
            copy.close()
        self.assertIn("storyboard", kinds)
        with self.assertRaises(SystemExit):
            registry.backup_db(self.conn, self.root / "registry.db", dest)

    def test_connect_backs_up_an_older_database_before_migrating(self):
        legacy = self.root / "legacy.db"
        old = sqlite3.connect(legacy)
        old.execute("PRAGMA user_version=1")
        old.close()
        registry.connect(str(legacy)).close()
        copies = list(self.root.glob("legacy.db.bak-*"))
        self.assertEqual(len(copies), 1)
        check = sqlite3.connect(copies[0])
        try:
            self.assertEqual(check.execute("PRAGMA user_version").fetchone()[0], 1)
        finally:
            check.close()

    def test_export_and_verify(self):
        registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(self.storyboard()))
        args = argparse.Namespace(doc_cmd="export", film=str(self.film), project=None)
        registry.cmd_doc(self.conn, args)
        self.assertTrue((self.film / "storyboard.json").exists())
        args.doc_cmd = "verify"
        registry.cmd_doc(self.conn, args)
        (self.film / "storyboard.json").write_text(json.dumps(self.storyboard("Other")))
        with self.assertRaises(SystemExit):
            registry.cmd_doc(self.conn, args)


class CompressionTest(RegistryCase):
    def test_compress_decompress_round_trip(self):
        raw = json.dumps({"version": 1, "payload": "abc" * 1000})
        packed = registry.compress_body(raw)
        self.assertIsInstance(packed, bytes)
        self.assertEqual(registry.decompress_body(packed), raw)
        self.assertLessEqual(len(packed) * 2, len(raw.encode()),
                             "a repetitive document should compress at least 2x")

    def test_document_body_is_stored_compressed_and_sha_is_plaintext(self):
        raw = json.dumps({"version": 2, "take": {"duration": 10.0},
                          "lines": {f"s{i:02d}": "x" * 200 for i in range(10)}})
        registry.doc_put_raw(self.conn, self.row["id"], "voice", raw)
        stored = self.conn.execute(
            "SELECT body, encoding, sha256 FROM documents WHERE kind='voice'").fetchone()
        self.assertEqual(stored["encoding"], "zlib")
        self.assertIsInstance(stored["body"], bytes)
        self.assertEqual(registry.decompress_body(stored["body"]), raw)
        self.assertLessEqual(len(stored["body"]) * 2, len(raw.encode()))
        self.assertEqual(stored["sha256"], hashlib.sha256(raw.encode()).hexdigest()[:16])
        self.assertEqual(registry.current_doc(self.conn, self.row["id"], "voice")["body"], raw)

    def test_doc_get_output_is_byte_identical_after_compression(self):
        raw = json.dumps(self.storyboard())
        registry.doc_put_raw(self.conn, self.row["id"], "storyboard", raw)
        args = argparse.Namespace(doc_cmd="get", film=str(self.film), kind="storyboard", project=None)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            registry.cmd_doc(self.conn, args)
        self.assertEqual(out.getvalue(), raw)

    def test_project_document_body_is_stored_compressed(self):
        raw = "numbers\n" * 1000
        registry.pdoc_put_raw(self.conn, 1, "numbers", raw)
        stored = self.conn.execute(
            "SELECT body, encoding, sha256 FROM project_documents WHERE kind='numbers'").fetchone()
        self.assertEqual(stored["encoding"], "zlib")
        self.assertEqual(registry.decompress_body(stored["body"]), raw)
        self.assertEqual(stored["sha256"], hashlib.sha256(raw.encode()).hexdigest()[:16])
        self.assertEqual(registry.current_pdoc(self.conn, 1, "numbers")["body"], raw)

    def test_pdoc_import_captures_season3_json(self):
        season = self.root / "series-work" / "season-3"
        season.mkdir(parents=True)
        (season / "voice-status.json").write_text('{"episode": "E20"}\n')
        (season / "pack_inventory.json").write_text('{"packs": 21}\n')
        (season / "reuse.md").write_text("# reuse\n")
        (self.root / "series-work" / "numbers.md").write_text("numbers\n")
        registry.cmd_pdoc(self.conn, argparse.Namespace(
            pdoc_cmd="import", root=str(self.root), project="demo"))
        rows = self.conn.execute(
            "SELECT kind, body FROM current_project_documents ORDER BY kind").fetchall()
        kinds = {r["kind"]: registry.decompress_body(r["body"]) for r in rows}
        self.assertEqual(kinds["season3-voice-status"], '{"episode": "E20"}\n')
        self.assertEqual(kinds["season3-reuse"], "# reuse\n")
        self.assertEqual(kinds["numbers"], "numbers\n")
        # The explicit kind wins over the generic season3-<stem> glob.
        self.assertEqual(kinds["pack-inventory"], '{"packs": 21}\n')
        self.assertNotIn("season3-pack_inventory", kinds)

    def test_plaintext_migration_is_idempotent_and_keeps_the_plaintext_sha(self):
        db = self.root / "legacy.db"
        legacy = sqlite3.connect(db)
        legacy.executescript("""
            CREATE TABLE documents (
              id INTEGER PRIMARY KEY, film_id INTEGER NOT NULL, kind TEXT NOT NULL,
              version INTEGER NOT NULL, body TEXT NOT NULL, sha256 TEXT NOT NULL,
              note TEXT, created_at TEXT NOT NULL, UNIQUE (film_id, kind, version));
            CREATE TABLE project_documents (
              id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, kind TEXT NOT NULL,
              version INTEGER NOT NULL, body TEXT NOT NULL, sha256 TEXT NOT NULL,
              note TEXT, created_at TEXT NOT NULL, UNIQUE (project_id, kind, version));
            PRAGMA user_version = 5;
        """)
        raw = json.dumps({"version": 3, "lines": {f"s{i:02d}": "y" * 100 for i in range(20)}})
        sha = hashlib.sha256(raw.encode()).hexdigest()[:16]
        legacy.execute(
            "INSERT INTO documents (film_id,kind,version,body,sha256,note,created_at) VALUES (1,'voice',3,?,?,NULL,'x')",
            (raw, sha))
        praw = "numbers\n" * 500
        psha = hashlib.sha256(praw.encode()).hexdigest()[:16]
        legacy.execute(
            "INSERT INTO project_documents (project_id,kind,version,body,sha256,note,created_at) VALUES (1,'numbers',1,?,?,NULL,'x')",
            (praw, psha))
        legacy.commit()
        legacy.close()

        conn = registry.connect(str(db))
        try:
            self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], registry.SCHEMA_VERSION)
            row = conn.execute("SELECT body, encoding, sha256 FROM documents").fetchone()
            self.assertEqual(row["encoding"], "zlib")
            self.assertEqual(registry.decompress_body(row["body"]), raw)
            self.assertEqual(row["sha256"], sha)
            prow = conn.execute("SELECT body, encoding, sha256 FROM project_documents").fetchone()
            self.assertEqual(prow["encoding"], "zlib")
            self.assertEqual(registry.decompress_body(prow["body"]), praw)
            self.assertEqual(prow["sha256"], psha)
            # A second open migrates nothing and keeps the stored bytes and hash.
            first = bytes(row["body"])
            conn.close()
            conn = registry.connect(str(db))
            row = conn.execute("SELECT body, encoding, sha256 FROM documents").fetchone()
            self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], registry.SCHEMA_VERSION)
            self.assertEqual(bytes(row["body"]), first)
            self.assertEqual(row["sha256"], sha)
            # The explicit sweep is idempotent, and picks up a stray plaintext row.
            store = registry.SqliteStore(conn)
            self.assertEqual(store.compress_plain_documents(), 0)
            conn.execute(
                "INSERT INTO documents (film_id,kind,version,body,sha256,note,created_at,encoding) "
                "VALUES (1,'take',1,?,?,NULL,'x','plain')", (raw, sha))
            self.assertEqual(store.compress_plain_documents(), 1)
            self.assertEqual(store.compress_plain_documents(), 0)
            self.assertEqual(
                registry.decompress_body(conn.execute(
                    "SELECT body FROM documents WHERE kind='take'").fetchone()["body"]), raw)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                registry.cmd_compress(conn, argparse.Namespace(vacuum=False))
            self.assertEqual(out.getvalue(), "compress: 0 document(s) compressed\n")
        finally:
            conn.close()


class RegistryV8Test(RegistryCase):
    """Read-only opens, bounded retries, review evidence and publications."""

    def setUp(self):
        super().setUp()
        # Resolve now: services resolve the path the same way before looking
        # the film up by path (on macOS /var is a symlink to /private/var).
        self.film = self.film.resolve()
        self.conn.execute("UPDATE films SET path=? WHERE id=?",
                          (str(self.film), self.row["id"]))
        (self.film / "out").mkdir(parents=True)
        self.store = registry.SqliteStore(self.conn)

    def test_schema_v8_columns_and_publications(self):
        reviews = {r["name"] for r in self.conn.execute("PRAGMA table_info(reviews)")}
        films = {r["name"] for r in self.conn.execute("PRAGMA table_info(films)")}
        self.assertTrue({"storyboard_sha256", "master_sha256", "prompt_sha256", "sampled_shots"} <= reviews)
        self.assertTrue({"document_sha256", "rendered_sha256"} <= films)
        self.assertIn("publications", {r["name"] for r in self.conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'")})

    def test_v7_database_gains_the_review_and_film_columns(self):
        legacy = self.root / "legacy-v7.db"
        old = sqlite3.connect(legacy)
        old.executescript("""
            CREATE TABLE films (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL,
              slug TEXT NOT NULL, path TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE reviews (id INTEGER PRIMARY KEY, film_id INTEGER NOT NULL,
              round INTEGER NOT NULL, verdict TEXT NOT NULL, summary TEXT,
              findings_json TEXT, reviewer TEXT, created_at TEXT NOT NULL);
            PRAGMA user_version = 7;
        """)
        old.close()
        conn = registry.connect(str(legacy))
        try:
            films = {r["name"] for r in conn.execute("PRAGMA table_info(films)")}
            reviews = {r["name"] for r in conn.execute("PRAGMA table_info(reviews)")}
            self.assertIn("document_sha256", films)
            self.assertIn("rendered_sha256", films)
            self.assertIn("storyboard_sha256", reviews)
            self.assertIn("sampled_shots", reviews)
            self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], registry.SCHEMA_VERSION)
        finally:
            conn.close()

    def test_a_read_does_not_change_data_version(self):
        registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(self.storyboard()))
        ro = registry.connect(str(self.db), readonly=True)
        try:
            before = ro.execute("PRAGMA data_version").fetchone()[0]
            rows = registry.services.doc_list(registry.SqliteStore(ro), self.film, "demo")
            self.assertEqual([r["kind"] for r in rows], ["storyboard"])
            after = ro.execute("PRAGMA data_version").fetchone()[0]
            self.assertEqual(before, after)
        finally:
            ro.close()

    def test_a_read_under_a_held_write_lock_returns_without_waiting(self):
        registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(self.storyboard()))
        writer = registry.connect(str(self.db))
        writer.execute("BEGIN IMMEDIATE")
        try:
            writer.execute(
                "INSERT INTO deliveries (film_id,destination,delivered_at) VALUES (?,?,?)",
                (self.row["id"], "/tmp/held", registry.now()))
            began = time.monotonic()
            ro = registry.connect(str(self.db), readonly=True)
            try:
                rows = registry.services.doc_list(registry.SqliteStore(ro), self.film, "demo")
            finally:
                ro.close()
            waited = time.monotonic() - began
            self.assertEqual([r["kind"] for r in rows], ["storyboard"])
            self.assertLess(waited, 2.0, f"a read waited {waited:.2f} s on a write lock")
        finally:
            writer.execute("ROLLBACK")
            writer.close()

    def test_contended_doc_put_creates_exactly_one_version(self):
        raw = json.dumps(self.storyboard())
        barrier = threading.Barrier(2)
        results, errors = [], []

        def put():
            conn = registry.connect(str(self.db))
            try:
                barrier.wait()
                results.append(registry.doc_put_raw(conn, self.row["id"], "storyboard", raw))
            except BaseException as error:  # noqa: BLE001 - surfaced below
                errors.append(error)
            finally:
                conn.close()

        threads = [threading.Thread(target=put) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        self.assertFalse(errors, errors)
        self.assertEqual(sorted(results), [(1, False), (1, True)])
        count = self.conn.execute(
            "SELECT count(*) FROM documents WHERE film_id=? AND kind='storyboard'",
            (self.row["id"],)).fetchone()[0]
        self.assertEqual(count, 1)

    def test_status_on_a_v7_registry_migrates_before_reading(self):
        legacy = self.root / "legacy-status-v7.db"
        old = sqlite3.connect(legacy)
        old.executescript("""
            CREATE TABLE projects (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT,
              root TEXT NOT NULL, repo_url TEXT, upstream_url TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE films (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, slug TEXT NOT NULL,
              episode INTEGER, language TEXT, path TEXT NOT NULL, title TEXT, status TEXT NOT NULL DEFAULT 'draft',
              duration_s REAL, frames INTEGER, fps INTEGER, shots INTEGER, facts INTEGER, wpm REAL,
              stt_agreement REAL, lufs REAL, true_peak REAL, effects INTEGER, kit_version TEXT, as_of TEXT,
              storyboard_hash TEXT, updated_at TEXT NOT NULL);
            CREATE TABLE reviews (id INTEGER PRIMARY KEY, film_id INTEGER NOT NULL, round INTEGER NOT NULL,
              verdict TEXT NOT NULL, summary TEXT, findings_json TEXT, reviewer TEXT, created_at TEXT NOT NULL,
              UNIQUE (film_id, round, verdict));
            CREATE TABLE deliveries (id INTEGER PRIMARY KEY, film_id INTEGER NOT NULL, destination TEXT NOT NULL,
              note TEXT, delivered_at TEXT NOT NULL, UNIQUE (film_id, destination));
            INSERT INTO projects (id,slug,title,root,created_at,updated_at) VALUES (1,'demo','Demo','/tmp','x','x');
            INSERT INTO films (project_id,slug,episode,language,path,title,status,updated_at)
              VALUES (1,'series-e07-en',7,'en','/tmp/films/series-e07-en','Demo','shipped','x');
            INSERT INTO reviews (film_id,round,verdict,created_at) VALUES (1,1,'SHIP','x');
            PRAGMA user_version = 7;
        """)
        old.commit()
        old.close()
        conn = registry.connect(str(legacy), readonly=True)
        try:
            self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], registry.SCHEMA_VERSION)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                registry.cmd_status(conn, argparse.Namespace(project=None, json=True, manifest=True))
            rows = json.loads(out.getvalue())
            self.assertEqual([row["slug"] for row in rows], ["series-e07-en"])
            self.assertFalse(rows[0]["reviewed"])
        finally:
            conn.close()

    def test_ship_refuses_a_master_an_earlier_fix_already_flagged(self):
        # A FIX can name only the master it rejected: a SHIP of that same
        # master is a re-roll even when it cites another storyboard.
        self.conn.execute(
            "INSERT INTO reviews (film_id, round, verdict, master_sha256, created_at) "
            "VALUES (?, 1, 'FIX', ?, ?)", (self.row["id"], "m" * 64, registry.now()))
        ship = argparse.Namespace(film=str(self.film), project="demo", round=2, verdict="SHIP",
                                  summary=None, findings=None, reviewer="test",
                                  storyboard_sha256="s" * 16, master_sha256="m" * 64,
                                  prompt_sha256=None, sampled_shots=12)
        with self.assertRaises(SystemExit):
            registry.cmd_review_add(self.conn, ship)
        # A new master is a new build: the SHIP lands.
        ship.master_sha256 = "n" * 64
        registry.cmd_review_add(self.conn, ship)
        # A FIX that named only the storyboard refuses a SHIP of that storyboard.
        self.conn.execute(
            "INSERT INTO reviews (film_id, round, verdict, storyboard_sha256, created_at) "
            "VALUES (?, 3, 'FIX', ?, ?)", (self.row["id"], "t" * 16, registry.now()))
        ship.round, ship.storyboard_sha256, ship.master_sha256 = 4, "t" * 16, "z" * 64
        with self.assertRaises(SystemExit):
            registry.cmd_review_add(self.conn, ship)

    def test_deliver_refuses_when_a_later_fix_follows_the_ship(self):
        registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(self.storyboard()))
        (self.film / "out" / "series-e07-en.mp4").write_bytes(b"master")
        storyboard_sha, master_sha = registry.services.film_hashes(self.store, self.film, self.row["id"])
        registry.cmd_review_add(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", round=1, verdict="SHIP", summary=None,
            findings=None, reviewer="test", storyboard_sha256=storyboard_sha,
            master_sha256=master_sha, prompt_sha256=None, sampled_shots=3))
        registry.cmd_review_add(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", round=2, verdict="FIX", summary="same build",
            findings=None, reviewer="test", storyboard_sha256=storyboard_sha,
            master_sha256=master_sha, prompt_sha256=None, sampled_shots=None))
        with self.assertRaises(SystemExit):
            registry.cmd_deliver(self.conn, argparse.Namespace(
                film=str(self.film), project="demo", destination=str(self.root / "drop"),
                note=None, storyboard_sha256=storyboard_sha, master_sha256=master_sha))
        self.assertEqual(self.store.delivery_count(), 0)

    def test_manifest_marks_only_the_latest_ship_hashes_as_reviewed(self):
        self.conn.execute(
            "UPDATE films SET status='delivered', document_sha256=?, rendered_sha256=? WHERE id=?",
            ("s" * 16, "m" * 64, self.row["id"]))

        def manifest():
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                registry.cmd_status(self.conn, argparse.Namespace(project="demo", json=True, manifest=True))
            return json.loads(out.getvalue())

        self.assertFalse(manifest()[0]["reviewed"], "a delivered film with no review is not upload-ready")
        registry.cmd_review_add(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", round=1, verdict="SHIP", summary=None,
            findings=None, reviewer="test", storyboard_sha256="s" * 16, master_sha256="m" * 64,
            prompt_sha256=None, sampled_shots=3))
        self.assertTrue(manifest()[0]["reviewed"])
        registry.cmd_review_add(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", round=2, verdict="SHIP", summary=None,
            findings=None, reviewer="test", storyboard_sha256="t" * 16, master_sha256="n" * 64,
            prompt_sha256=None, sampled_shots=3))
        self.assertFalse(manifest()[0]["reviewed"], "a SHIP for another build does not review this one")

    def test_delivery_stores_the_hashes_it_verified(self):
        registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(self.storyboard()))
        (self.film / "out" / "series-e07-en.mp4").write_bytes(b"master")
        storyboard_sha, master_sha = registry.services.film_hashes(self.store, self.film, self.row["id"])
        registry.cmd_review_add(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", round=1, verdict="SHIP", summary=None,
            findings=None, reviewer="test", storyboard_sha256=storyboard_sha,
            master_sha256=master_sha, prompt_sha256=None, sampled_shots=3))
        registry.cmd_deliver(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", destination=str(self.root / "drop"), note=None,
            storyboard_sha256=storyboard_sha, master_sha256=master_sha))
        row = self.conn.execute("SELECT * FROM deliveries").fetchone()
        self.assertEqual((row["storyboard_sha256"], row["master_sha256"]),
                         (storyboard_sha, master_sha))

    def test_review_kind_records_visual_and_listen(self):
        args = argparse.Namespace(film=str(self.film), project="demo", round=1, verdict="FIX",
                                  summary=None, findings=None, reviewer="test",
                                  storyboard_sha256=None, master_sha256=None,
                                  prompt_sha256=None, sampled_shots=None)
        registry.cmd_review_add(self.conn, args)  # no --kind: a visual review
        args.round, args.kind = 2, "listen"
        registry.cmd_review_add(self.conn, args)
        kinds = [row["kind"] for row in self.conn.execute(
            "SELECT kind FROM reviews ORDER BY round")]
        self.assertEqual(kinds, ["visual", "listen"])

    def test_a_run_records_start_and_finish_timestamps(self):
        registry.cmd_run(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", stage="render", status=None,
            note="batch-1", start=True, finish=False))
        row = self.conn.execute("SELECT * FROM runs").fetchone()
        self.assertEqual(row["status"], "running")
        self.assertIsNone(row["finished_at"], "a started stage is in flight")
        started = row["created_at"]
        self.assertEqual(self.conn.execute(
            "SELECT count(*) FROM runs WHERE finished_at IS NULL").fetchone()[0], 1)
        registry.cmd_run(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", stage="render", status="ok",
            note="batch-1", start=False, finish=True))
        row = self.conn.execute("SELECT * FROM runs").fetchone()
        self.assertEqual(row["status"], "ok")
        self.assertEqual(row["created_at"], started)
        self.assertIsNotNone(row["finished_at"])
        self.assertEqual(self.conn.execute(
            "SELECT count(*) FROM runs WHERE finished_at IS NULL").fetchone()[0], 0)
        # A bare --status is a result: it closes the stage too.
        registry.cmd_run(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", stage="check", status="ok",
            note="plain", start=False, finish=False))
        self.assertIsNotNone(self.conn.execute(
            "SELECT finished_at FROM runs WHERE stage='check'").fetchone()["finished_at"])
        with self.assertRaises(SystemExit):
            registry.services.run(self.store, str(self.film), "render", None, project="demo")

    def test_film_sync_reads_db_only_documents_without_json_files(self):
        self.assertFalse((self.film / "storyboard.json").exists())
        registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(self.storyboard()))
        registry.doc_put_raw(self.conn, self.row["id"], "voice", json.dumps(
            {"version": 2, "agreement": 0.9, "take": {"duration": 10.0}}))
        registry.doc_put_raw(self.conn, self.row["id"], "words", json.dumps(
            {"words": [{"text": "a", "start": 0, "end": 0.1, "type": "word"}] * 20}))
        result = registry.services.film_sync(self.store, str(self.film), project="demo")
        row = self.conn.execute("SELECT * FROM films WHERE id=?", (self.row["id"],)).fetchone()
        self.assertEqual(row["duration_s"], 12.0)
        self.assertEqual(row["shots"], 1)
        self.assertEqual(row["wpm"], 120.0)
        self.assertEqual(row["stt_agreement"], 0.9)
        document_sha = registry.current_doc(self.conn, self.row["id"], "storyboard")["sha256"]
        self.assertEqual(row["document_sha256"], document_sha)
        self.assertEqual(row["storyboard_hash"], document_sha)
        self.assertEqual(result["status"], "draft")

    def test_film_show_returns_the_orchestration_state(self):
        registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(self.storyboard()))
        (self.film / "out" / "series-e07-en.mp4").write_bytes(b"master")
        registry.services.film_sync(self.store, str(self.film), project="demo")
        storyboard_sha, master_sha = registry.services.film_hashes(self.store, self.film, self.row["id"])
        registry.cmd_review_add(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", round=1, verdict="SHIP", summary=None,
            findings=None, reviewer="test", storyboard_sha256=storyboard_sha,
            master_sha256=master_sha, prompt_sha256=None, sampled_shots=3, kind="listen"))
        registry.cmd_deliver(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", destination=str(self.root / "drop"), note=None,
            storyboard_sha256=storyboard_sha, master_sha256=master_sha))
        registry.cmd_publication(self.conn, argparse.Namespace(
            publication_cmd="add", film=str(self.film), project="demo", platform="youtube",
            url="https://example.test/e07", published_at=None, note=None))
        registry.cmd_plan(self.conn, argparse.Namespace(
            plan_cmd="seed", project="demo", season="season-3"))
        # Episode 7 of the seeded season is B07; the film has no E07 plan row.
        registry.services.plan_status(self.store, "B07", "in_progress", project="demo")

        data = registry.services.film_show(self.store, str(self.film), "demo")
        self.assertEqual(data["slug"], "series-e07-en")
        self.assertEqual(data["status"], "shipped")
        self.assertEqual(data["document_sha256"], storyboard_sha)
        self.assertEqual(data["rendered_sha256"], master_sha)
        self.assertEqual(data["review"]["verdict"], "SHIP")
        self.assertEqual(data["review"]["kind"], "listen")
        self.assertEqual(data["review"]["master_sha256"], master_sha)
        self.assertEqual(data["delivery"]["destination"], str(self.root / "drop"))
        self.assertEqual(data["delivery"]["master_sha256"], master_sha)
        self.assertEqual(data["publication"]["platform"], "youtube")
        self.assertEqual(data["plan"]["code"], "B07")
        self.assertEqual(data["plan"]["status"], "in_progress")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            registry.cmd_film_show(self.conn, argparse.Namespace(
                film=str(self.film), project="demo", json=True))
        self.assertEqual(json.loads(out.getvalue())["slug"], "series-e07-en")

    def test_two_processes_writing_the_same_document_create_one_version(self):
        raw = json.dumps(self.storyboard())
        command = [sys.executable, str(Path(registry.__file__)), "--db", str(self.db),
                   "doc", "put", str(self.film), "storyboard", "--project", "demo"]

        def put(_):
            return subprocess.run(command, input=raw, capture_output=True, text=True, timeout=60)

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(put, range(2)))
        self.assertEqual([result.returncode for result in results], [0, 0],
                         [result.stderr for result in results])
        self.assertTrue(any("(unchanged)" in result.stdout for result in results),
                        [result.stdout for result in results])
        count = self.conn.execute(
            "SELECT count(*) FROM documents WHERE film_id=? AND kind='storyboard'",
            (self.row["id"],)).fetchone()[0]
        self.assertEqual(count, 1)

    def test_ship_refuses_the_hashes_an_earlier_fix_already_flagged(self):
        args = argparse.Namespace(film=str(self.film), project="demo", round=1, verdict="FIX",
                                  summary=None, findings=None, reviewer="test",
                                  storyboard_sha256="s" * 16, master_sha256="m" * 64,
                                  prompt_sha256=None, sampled_shots=None)
        registry.cmd_review_add(self.conn, args)
        args.round, args.verdict, args.sampled_shots = 2, "SHIP", 12
        with self.assertRaises(SystemExit):
            registry.cmd_review_add(self.conn, args)
        # Different content is a new build: the SHIP lands.
        args.storyboard_sha256, args.master_sha256 = "t" * 16, "n" * 64
        registry.cmd_review_add(self.conn, args)
        verdicts = [r["verdict"] for r in self.store.reviews_for_film(self.row["id"])]
        self.assertEqual(verdicts, ["FIX", "SHIP"])

    def test_ship_requires_hashes_and_sampled_shots(self):
        args = argparse.Namespace(film=str(self.film), project="demo", round=1, verdict="SHIP",
                                  summary=None, findings=None, reviewer="test",
                                  storyboard_sha256=None, master_sha256=None,
                                  prompt_sha256=None, sampled_shots=None)
        with self.assertRaises(SystemExit):
            registry.cmd_review_add(self.conn, args)
        args.storyboard_sha256, args.master_sha256, args.sampled_shots = "s" * 16, "m" * 64, 0
        with self.assertRaises(SystemExit):
            registry.cmd_review_add(self.conn, args)

    def test_deliver_refuses_a_hash_that_is_not_the_current_film(self):
        registry.doc_put_raw(self.conn, self.row["id"], "storyboard", json.dumps(self.storyboard()))
        master = self.film / "out" / "series-e07-en.mp4"
        master.write_bytes(b"first master")
        storyboard_sha, master_sha = registry.services.film_hashes(self.store, self.film, self.row["id"])
        self.assertTrue(storyboard_sha and master_sha)
        registry.cmd_review_add(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", round=1, verdict="SHIP", summary=None,
            findings=None, reviewer="test", storyboard_sha256=storyboard_sha,
            master_sha256=master_sha, prompt_sha256=None, sampled_shots=3))
        args = argparse.Namespace(film=str(self.film), project="demo",
                                  destination=str(self.root / "drop"), note=None,
                                  storyboard_sha256=storyboard_sha, master_sha256=master_sha)
        with self.assertRaises(SystemExit):
            registry.cmd_deliver(self.conn, argparse.Namespace(**{**vars(args), "master_sha256": "0" * 64}))
        master.write_bytes(b"second master")
        with self.assertRaises(SystemExit):
            registry.cmd_deliver(self.conn, args)
        # The build changed: a new SHIP and its hashes allow the delivery.
        storyboard_sha, master_sha = registry.services.film_hashes(self.store, self.film, self.row["id"])
        registry.cmd_review_add(self.conn, argparse.Namespace(
            film=str(self.film), project="demo", round=2, verdict="SHIP", summary=None,
            findings=None, reviewer="test", storyboard_sha256=storyboard_sha,
            master_sha256=master_sha, prompt_sha256=None, sampled_shots=3))
        registry.cmd_deliver(self.conn, argparse.Namespace(
            **{**vars(args), "storyboard_sha256": storyboard_sha, "master_sha256": master_sha}))
        self.assertEqual(self.store.delivery_count(), 1)

    def test_publications_are_recorded_and_listed(self):
        registry.cmd_publication(self.conn, argparse.Namespace(
            publication_cmd="add", film=str(self.film), project="demo", platform="youtube",
            url="https://example.test/a", published_at="2026-12-18T10:00:00Z", note="first"))
        registry.cmd_publication(self.conn, argparse.Namespace(
            publication_cmd="add", film=str(self.film), project="demo", platform="youtube",
            url="https://example.test/a", published_at="2026-12-18T11:00:00Z", note="updated"))
        registry.cmd_publication(self.conn, argparse.Namespace(
            publication_cmd="add", film=str(self.film), project="demo", platform="tiktok",
            url="https://example.test/b", published_at=None, note=None))
        rows = registry.services.publication_list(self.store, "demo")
        self.assertEqual(len(rows), 2)
        youtube = next(r for r in rows if r["platform"] == "youtube")
        self.assertEqual(youtube["note"], "updated")
        self.assertEqual(youtube["published_at"], "2026-12-18T11:00:00Z")

    def test_status_json_is_read_only_and_carries_publications(self):
        self.conn.execute("UPDATE films SET status='delivered' WHERE id=?", (self.row["id"],))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            registry.cmd_status(self.conn, argparse.Namespace(project="demo", json=True, manifest=True))
        rows = json.loads(out.getvalue())
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["slug"], "series-e07-en")
        self.assertIn("published", rows[0])


if __name__ == "__main__":
    unittest.main()
