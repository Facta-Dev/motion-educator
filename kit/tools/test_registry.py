"""Unit tests for the registry: schema validation, document versions,
transactions and the schema store. Standard library only.

    python3 -m unittest discover -s kit/tools -p 'test_*.py'
"""
import argparse
import contextlib
import hashlib
import io
import json
import sqlite3
import sys
import tempfile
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


class RegistryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.conn = registry.connect(str(self.root / "registry.db"))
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


class CompressionTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.conn = registry.connect(str(self.root / "registry.db"))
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
            self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], 6)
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
            self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], 6)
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


if __name__ == "__main__":
    unittest.main()
