"""Unit tests for the knowledge base: chunking, FTS triggers, incremental
indexing, the embedding round-trip and hybrid RRF. Standard library + numpy;
no network and no server.
"""
import argparse
import contextlib
import hashlib
import io
import re
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import registry  # noqa: E402
from kit.domain import knowledge  # noqa: E402


class FakeEmbeddings:
    """Deterministic bag-of-words provider: same text, same vector, no network."""

    model = "fake"
    dims = 64

    def __init__(self):
        self.calls = 0

    def embed(self, texts):
        self.calls += 1
        vectors = []
        for text in texts:
            vector = np.zeros(self.dims, dtype=np.float32)
            for term in re.findall(r"\w+", text.lower()):
                bucket = int(hashlib.sha256(term.encode()).hexdigest(), 16) % self.dims
                vector[bucket] += 1.0
            norm = float(np.linalg.norm(vector))
            if norm:
                vector = vector / norm
            vectors.append(vector.tolist())
        return vectors


class KnowledgeCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.conn = registry.connect(str(self.root / "registry.db"))
        self.conn.execute(
            "INSERT INTO projects (slug,title,root,created_at,updated_at) VALUES ('demo','Demo',?,?,?)",
            (str(self.root), registry.now(), registry.now()))
        self.project_id = self.conn.execute(
            "SELECT id FROM projects WHERE slug='demo'").fetchone()["id"]
        self.store = registry.SqliteStore(self.conn)
        self.docs = self.root / "docs"
        self.docs.mkdir()

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def write(self, name, text):
        path = self.docs / name
        path.write_text(text)
        return path

    def index(self, **kwargs):
        return knowledge.index(self.store, self.project_id, [self.docs], **kwargs)


class ChunkingTest(KnowledgeCase):
    def test_frontmatter_is_stripped_and_h1_h3_split(self):
        metadata, chunks = knowledge.chunk_markdown("""---
title: Limiter
tags: [audio]
---
# Mixing

Intro text about the limiter.

## Ceiling

The ceiling is -1 dB.

### Release

Release is 50 ms.

#### Detail

An H4 stays inside its H3 section.
""")
        self.assertEqual(metadata, "title: Limiter\ntags: [audio]")
        self.assertEqual(len(chunks), 3)
        self.assertTrue(chunks[0].startswith("# Mixing"))
        self.assertTrue(chunks[1].startswith("## Ceiling"))
        self.assertTrue(chunks[2].startswith("### Release"))
        self.assertIn("#### Detail", chunks[2])
        for chunk in chunks:
            self.assertNotIn("title: Limiter", chunk)
            self.assertNotIn("---", chunk)

    def test_long_sections_split_with_overlap(self):
        paragraph = lambda i: " ".join([f"p{i}"] * 100)  # noqa: E731
        body = "# Long\n\n" + "\n\n".join(paragraph(i) for i in range(6))
        _, chunks = knowledge.chunk_markdown(body)
        self.assertGreaterEqual(len(chunks), 2)
        self.assertLessEqual(len(chunks[0].split()), knowledge.MAX_WORDS + 2)
        # The last paragraph of the first chunk is repeated as overlap.
        self.assertIn("p3", chunks[0])
        self.assertIn("p3", chunks[1])
        self.assertNotIn("p0", chunks[1])
        for chunk in chunks:
            self.assertTrue(chunk.startswith("# Long"))

    def test_code_fences_stay_intact_and_hide_headings(self):
        _, chunks = knowledge.chunk_markdown("""# Code

```python
# not a heading
print("a")

print("b")
```

## Next

text
""")
        self.assertEqual(len(chunks), 2)
        self.assertIn("# not a heading", chunks[0])
        self.assertIn('print("a")\n\nprint("b")', chunks[0])
        self.assertTrue(chunks[1].startswith("## Next"))

    def test_fts_query_sanitizer_quotes_terms(self):
        self.assertEqual(knowledge.sanitize_fts("limiter ceiling"),
                         '"limiter" OR "ceiling"')
        self.assertEqual(knowledge.sanitize_fts("  "), '""')


class FtsTriggerTest(KnowledgeCase):
    def test_insert_update_and_delete_keep_fts_in_sync(self):
        source_id = self.store.upsert_knowledge_source(
            self.project_id, str(self.docs / "notes.md"), "doc", "sha", 1, None, registry.now())
        self.conn.execute(
            """INSERT INTO knowledge_chunks (source_id, ordinal, heading, content, tokens, created_at)
               VALUES (?, 0, '# Note', 'alpha beta', 2, ?)""",
            (source_id, registry.now()))
        chunk_id = self.conn.execute("SELECT id FROM knowledge_chunks").fetchone()["id"]

        hits = knowledge.search(self.store, "alpha", mode="text")
        self.assertEqual(len(hits), 1)
        self.assertIn("<<alpha>>", hits[0]["snippet"])

        self.conn.execute(
            "UPDATE knowledge_chunks SET content='gamma delta' WHERE id=?", (chunk_id,))
        self.assertEqual(knowledge.search(self.store, "alpha", mode="text"), [])
        self.assertEqual(len(knowledge.search(self.store, "gamma", mode="text")), 1)

        self.conn.execute("DELETE FROM knowledge_chunks WHERE id=?", (chunk_id,))
        self.assertEqual(knowledge.search(self.store, "gamma", mode="text"), [])


class IndexTest(KnowledgeCase):
    def test_index_stores_frontmatter_and_skips_unchanged_sources(self):
        self.write("meta.md", "---\ntitle: Note\n---\n# H\n\nbody alpha\n")
        first = self.index()
        self.assertEqual((first["sources"], first["chunks"], first["skipped"]), (1, 1, 0))
        row = self.conn.execute("SELECT metadata_json FROM knowledge_sources").fetchone()
        self.assertEqual(row["metadata_json"], "title: Note")

        second = self.index()
        self.assertEqual((second["sources"], second["chunks"], second["skipped"]), (0, 0, 1))
        forced = self.index(force=True)
        self.assertEqual((forced["sources"], forced["skipped"]), (1, 0))

    def test_changed_source_replaces_chunks_and_deleted_source_is_removed(self):
        self.write("one.md", "# One\n\nfirst alpha\n")
        self.write("two.md", "# Two\n\nsecond beta\n")
        self.write("three.md", "# Three\n\nthird gamma\n")
        self.assertEqual(self.index()["sources"], 3)
        self.assertEqual(len(knowledge.search(self.store, "alpha", mode="text")), 1)

        self.write("one.md", "# One\n\nreplaced delta\n")
        changed = self.index()
        self.assertEqual((changed["sources"], changed["skipped"]), (1, 2))
        self.assertEqual(knowledge.search(self.store, "alpha", mode="text"), [])
        self.assertEqual(len(knowledge.search(self.store, "delta", mode="text")), 1)

        (self.docs / "two.md").unlink()
        removed = self.index()
        self.assertEqual((removed["sources"], removed["skipped"], removed["removed"]), (0, 2, 1))
        self.assertEqual(knowledge.search(self.store, "beta", mode="text"), [])
        counts = knowledge.stats(self.store)
        self.assertEqual((counts["sources"], counts["chunks"]), (2, 2))

    def test_source_that_becomes_empty_is_removed(self):
        self.write("note.md", "# Note\n\nsome content\n")
        self.assertEqual(self.index()["sources"], 1)
        self.write("note.md", "")
        result = self.index()
        self.assertEqual((result["sources"], result["removed"]), (0, 1))
        self.assertEqual(knowledge.stats(self.store)["sources"], 0)


class EmbeddingTest(KnowledgeCase):
    def test_fake_provider_round_trip_and_vector_search(self):
        self.write("audio.md", "# Limiter\n\nThe limiter ceiling is minus one decibel.\n")
        self.write("voice.md", "# Voice\n\nRecord the narration at a slow pace.\n")
        fake = FakeEmbeddings()

        result = self.index(model=fake.model, embed=fake)
        self.assertIsNone(result["embedding_error"])
        self.assertEqual(result["embeddings"], 2)
        stored = self.conn.execute(
            "SELECT dimensions, vector FROM knowledge_embeddings").fetchall()
        self.assertEqual(len(stored), 2)
        for row in stored:
            vector = np.frombuffer(row["vector"], dtype=np.float32)
            self.assertEqual(vector.shape[0], row["dimensions"])
            self.assertAlmostEqual(float(np.linalg.norm(vector)), 1.0, places=5)

        # A second run embeds nothing: the vectors are already there.
        self.assertEqual(self.index(model=fake.model, embed=fake)["embeddings"], 0)

        hits = knowledge.search(self.store, "limiter ceiling", mode="vector",
                                model=fake.model, embed=fake)
        self.assertEqual(len(hits), 2)
        self.assertEqual(hits[0]["path"], str((self.docs / "audio.md").resolve()))

        hybrid = knowledge.search(self.store, "limiter", mode="hybrid",
                                  model=fake.model, embed=fake)
        self.assertEqual(hybrid[0]["path"], str((self.docs / "audio.md").resolve()))
        self.assertGreater(hybrid[0]["score"], hybrid[1]["score"])

    def test_rrf_orders_by_reciprocal_rank(self):
        text = [{"id": 1, "heading": "a"}, {"id": 2, "heading": "b"}]
        vector = [{"id": 3, "heading": "c"}, {"id": 1, "heading": "a"}]
        fused = knowledge.rrf(text, vector, limit=3)
        self.assertEqual([row["id"] for row in fused], [1, 3, 2])
        self.assertAlmostEqual(fused[0]["score"], 1 / 61 + 1 / 62)
        self.assertAlmostEqual(fused[1]["score"], 1 / 61)
        self.assertAlmostEqual(fused[2]["score"], 1 / 62)


class CliTest(KnowledgeCase):
    def test_kb_index_search_and_stats_output(self):
        self.write("one.md", "# Alpha\n\nlimiter ceiling\n")
        index = argparse.Namespace(kb_cmd="index", root=[str(self.docs)], project="demo",
                                   kind="doc", model="bge-m3", no_embed=True, force=False)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            registry.cmd_kb(self.conn, index)
        self.assertIn("indexed 1 source(s), 1 chunk(s), 0 embedding(s); "
                      "skipped 0 unchanged, removed 0 stale", out.getvalue())

        search = argparse.Namespace(kb_cmd="search", query="limiter", mode="text",
                                    limit=8, model="bge-m3")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            registry.cmd_kb(self.conn, search)
        self.assertIn("# Alpha", out.getvalue())
        self.assertIn("one.md", out.getvalue())

        stats = argparse.Namespace(kb_cmd="stats")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            registry.cmd_kb(self.conn, stats)
        self.assertIn("sources 1, chunks 1, embeddings 0", out.getvalue())


if __name__ == "__main__":
    unittest.main()
