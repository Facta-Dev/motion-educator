"""Unit tests for the registry: schema validation, document versions,
transactions and the schema store. Standard library only.

    python3 -m unittest discover -s kit/tools -p 'test_*.py'
"""
import argparse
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


if __name__ == "__main__":
    unittest.main()
