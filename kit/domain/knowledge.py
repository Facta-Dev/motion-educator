"""Knowledge base: markdown chunking, SHA-256 incremental indexing, hybrid search.

This is the domain half of the ``kb`` command. It never imports ``sqlite3`` and
never contains SQL: the tables live behind ``KnowledgeRepository`` in
``ports.py`` and are implemented by ``kit.data.sqlite.SqliteStore``. Embedding
models live behind ``EmbeddingProvider``; ``kit.data.ollama.OllamaEmbeddings``
is the production adapter and tests inject a deterministic fake.

Pipeline (port of the local prototype):

1. Walk markdown under the roots; hash each file with SHA-256.
2. Unchanged sources are skipped; changed sources replace their chunks
   (and their embeddings, which cascade).
3. Chunk by H1-H3 sections, ~400 words with 60 words of overlap; code fences
   stay intact and headings inside them do not split a section.
4. Text search is FTS5/BM25 with ``snippet()``; vector search is a normalized
   dot product over float32 BLOBs; hybrid search fuses both with RRF.
"""
import hashlib
import os
import re
from pathlib import Path

import numpy as np

from ..data import now
from .ports import EmbeddingError

MAX_WORDS = 400
OVERLAP_WORDS = 60
EMBED_BATCH = 16
RRF_K = 60
EXCLUDE = {".git", "node_modules", "__pycache__", "venv", ".venv", ".codegraph",
           "graphify-out", "dist", "build", ".next", "target"}
FRONTMATTER = re.compile(r"^---\s*\n(.*?)\n---\s*\n", re.S)
HEADING = re.compile(r"^(#{1,3})\s+(.+)")
FENCE = re.compile(r"^\s*(```|~~~)")
TERM = re.compile(r"[\wáéíóúüñÁÉÍÓÚÜÑ-]+", re.UNICODE)


# -- chunking -------------------------------------------------------------

def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def strip_frontmatter(text):
    """Return (frontmatter text or None, body)."""
    match = FRONTMATTER.match(text)
    if not match:
        return None, text
    return match.group(1), text[match.end():]


def split_sections(body):
    """Split at H1-H3 headings; headings inside code fences are content."""
    sections, heading, buf, in_fence = [], "", [], False
    for line in body.splitlines():
        if FENCE.match(line):
            in_fence = not in_fence
        match = None if in_fence else HEADING.match(line)
        if match:
            if any(part.strip() for part in buf) or heading:
                sections.append((heading, "\n".join(buf).strip()))
            heading, buf = line.strip(), []
        else:
            buf.append(line)
    if any(part.strip() for part in buf) or heading:
        sections.append((heading, "\n".join(buf).strip()))
    return [section for section in sections if section[1]]


def _paragraphs(text):
    """Blank-line paragraphs, but never split inside a fenced code block."""
    paragraphs, buf, in_fence = [], [], False
    for line in text.splitlines():
        if FENCE.match(line):
            in_fence = not in_fence
            buf.append(line)
            continue
        if not in_fence and not line.strip():
            if buf:
                paragraphs.append("\n".join(buf).strip())
                buf = []
            continue
        buf.append(line)
    if buf:
        paragraphs.append("\n".join(buf).strip())
    return [paragraph for paragraph in paragraphs if paragraph]


def chunk_section(heading, text):
    """One or more ~400-word chunks, each prefixed by its heading."""
    paragraphs = _paragraphs(text)
    chunks, current, words = [], [], 0
    for paragraph in paragraphs:
        count = len(paragraph.split())
        if current and words + count > MAX_WORDS:
            chunks.append("\n\n".join(current))
            tail, tail_words = [], 0
            for previous in reversed(current):
                if tail_words >= OVERLAP_WORDS:
                    break
                tail.insert(0, previous)
                tail_words += len(previous.split())
            current, words = tail, tail_words
        current.append(paragraph)
        words += count
    if current:
        chunks.append("\n\n".join(current))
    prefix = f"{heading}\n\n" if heading else ""
    return [prefix + chunk for chunk in chunks]


def chunk_markdown(text):
    """Return (frontmatter or None, [chunk text])."""
    metadata, body = strip_frontmatter(text)
    chunks = []
    for heading, section in split_sections(body):
        chunks.extend(chunk_section(heading, section))
    return metadata, [chunk for chunk in chunks if chunk.strip()]


def walk_markdown(root):
    root = Path(root).expanduser().resolve()
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [name for name in dirnames
                       if name not in EXCLUDE and not name.startswith(".")]
        for name in sorted(filenames):
            if name.lower().endswith(".md"):
                yield Path(dirpath) / name


# -- indexing -------------------------------------------------------------

def _embed_pending(store, embed, model):
    rows = store.knowledge_chunks_without_embeddings(model)
    embedded = 0
    for start in range(0, len(rows), EMBED_BATCH):
        batch = rows[start:start + EMBED_BATCH]
        vectors = embed.embed([row["content"] for row in batch])
        if len(vectors) != len(batch):
            raise EmbeddingError(
                f"provider returned {len(vectors)} vector(s) for {len(batch)} input(s)")
        payload = []
        for row, vector in zip(batch, vectors):
            array = np.asarray(vector, dtype=np.float32)
            norm = float(np.linalg.norm(array))
            if norm:
                array = array / norm
            payload.append((row["id"], model, int(array.shape[0]), array.tobytes()))
        with store.transaction(immediate=True):
            store.store_knowledge_embeddings(payload)
        embedded += len(batch)
    return embedded


def index(store, project_id, roots, kind="doc", model="bge-m3", embed=None, force=False):
    """Index markdown under ``roots``; unchanged SHA-256 sources are skipped."""
    roots = [Path(root).expanduser().resolve() for root in roots]
    known = {row["path"]: row for row in store.knowledge_sources(project_id)}
    seen = set()
    sources = skipped = chunks_added = removed = 0

    for root in roots:
        for path in walk_markdown(root):
            key = str(path)
            seen.add(key)
            digest = sha256(path)
            current = known.get(key)
            if current and current["sha256"] == digest and not force:
                skipped += 1
                continue
            metadata, pieces = chunk_markdown(
                path.read_text(encoding="utf-8", errors="replace"))
            if not pieces:
                if current:
                    with store.transaction(immediate=True):
                        store.delete_knowledge_source(current["id"])
                    removed += 1
                continue
            with store.transaction(immediate=True):
                if current:
                    store.delete_knowledge_source(current["id"])
                source_id = store.upsert_knowledge_source(
                    project_id, key, kind, digest, path.stat().st_size, metadata, now())
                chunks_added += len(store.replace_knowledge_chunks(source_id, [
                    {"ordinal": ordinal,
                     "heading": piece.split("\n", 1)[0][:160],
                     "content": piece,
                     "tokens": len(piece.split()),
                     "created_at": now()}
                    for ordinal, piece in enumerate(pieces)
                ]))
            sources += 1

    if roots:
        prefixes = tuple(str(root) + os.sep for root in roots)
        for path, row in known.items():
            if path.startswith(prefixes) and path not in seen:
                with store.transaction(immediate=True):
                    store.delete_knowledge_source(row["id"])
                removed += 1

    store.rebuild_knowledge_fts()

    result = {"sources": sources, "chunks": chunks_added, "embeddings": 0,
              "skipped": skipped, "removed": removed, "embedding_error": None}
    if embed is not None:
        try:
            result["embeddings"] = _embed_pending(store, embed, model)
        except EmbeddingError as exc:
            result["embedding_error"] = str(exc)
    return result


# -- search ---------------------------------------------------------------

def sanitize_fts(query):
    """Turn free text into a safe OR-of-quoted-terms FTS5 expression."""
    terms = TERM.findall(query)
    return " OR ".join(f'"{term}"' for term in terms) or '""'


def _vector_search(store, query, limit, model, embed, project_id=None):
    if embed is None:
        return []
    query_vector = np.asarray(embed.embed([query])[0], dtype=np.float32)
    norm = float(np.linalg.norm(query_vector))
    if norm:
        query_vector = query_vector / norm
    scored = []
    for row in store.knowledge_vectors(model, project_id):
        vector = np.frombuffer(row["vector"], dtype=np.float32)
        if vector.shape != query_vector.shape:
            continue
        scored.append((float(vector @ query_vector), row))
    scored.sort(key=lambda item: item[0], reverse=True)
    results = []
    for score, row in scored[:limit]:
        item = dict(row)
        item["score"] = score
        item["snippet"] = item["content"][:220]
        results.append(item)
    return results


def rrf(text_results, vector_results, limit, k=RRF_K):
    """Reciprocal Rank Fusion: score = sum(1 / (k + rank)) over both lists."""
    scores, payload = {}, {}
    for rank, row in enumerate(text_results, 1):
        key = row["id"]
        scores[key] = scores.get(key, 0.0) + 1.0 / (k + rank)
        payload[key] = dict(row)
    for rank, row in enumerate(vector_results, 1):
        key = row["id"]
        scores[key] = scores.get(key, 0.0) + 1.0 / (k + rank)
        payload.setdefault(key, dict(row))
    ordered = sorted(scores.items(), key=lambda item: item[1], reverse=True)[:limit]
    return [{**payload[key], "score": score} for key, score in ordered]


def search(store, query, mode="text", limit=8, model="bge-m3", embed=None,
           project_id=None):
    if mode not in ("text", "vector", "hybrid"):
        raise ValueError(f"unknown search mode: {mode}")
    text_results = (store.search_knowledge_text(sanitize_fts(query), limit * 2, project_id)
                    if mode in ("text", "hybrid") else [])
    vector_results = (_vector_search(store, query, limit * 2, model, embed, project_id)
                      if mode in ("vector", "hybrid") else [])
    if mode == "text":
        return text_results[:limit]
    if mode == "vector":
        return vector_results[:limit]
    return rrf(text_results, vector_results, limit)


def stats(store):
    return store.knowledge_stats()
