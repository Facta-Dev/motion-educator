"""Ollama embeddings adapter: POST /api/embed, stdlib transport, L2-normalized.

The domain depends on ``kit.domain.ports.EmbeddingProvider``; this adapter is
injected at the composition root (``registry.py kb``) and in production talks
only to the local Ollama on ``127.0.0.1``. Tests inject a fake provider and
never import a running server.

    provider = OllamaEmbeddings("bge-m3")
    vectors = provider.embed(["text one", "text two"])

Ollama's ``/api/embed`` accepts a list of inputs, so batching is one request.
Normalizing here makes cosine similarity a dot product downstream.
"""
import json
import math
import os
import urllib.error
import urllib.request

from ..domain.ports import EmbeddingError

DEFAULT_HOST = "http://127.0.0.1:11434"
DEFAULT_MODEL = "bge-m3"
KNOWN_DIMS = {"bge-m3": 1024, "nomic-embed-text": 768}


class OllamaEmbeddings:
    """An ``EmbeddingProvider`` backed by the local Ollama daemon."""

    def __init__(self, model=DEFAULT_MODEL, host=None, timeout=600):
        self.model = model
        self.host = (host or os.environ.get("OLLAMA_HOST") or DEFAULT_HOST).rstrip("/")
        self.timeout = timeout
        self.dims = KNOWN_DIMS.get(model, 0)

    def embed(self, texts):
        texts = list(texts)
        if not texts:
            return []
        payload = json.dumps({"model": self.model, "input": texts}).encode()
        request = urllib.request.Request(
            f"{self.host}/api/embed", data=payload,
            headers={"content-type": "application/json"})
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                data = json.load(response)
        except urllib.error.HTTPError as exc:
            detail = self._detail(exc)
            if exc.code == 404:
                raise EmbeddingError(
                    f"Ollama model '{self.model}' is not installed; "
                    f"run `ollama pull {self.model}`" + (f" ({detail})" if detail else "")) from exc
            raise EmbeddingError(
                f"Ollama returned HTTP {exc.code} for model '{self.model}'"
                + (f": {detail}" if detail else "")) from exc
        except urllib.error.URLError as exc:
            raise EmbeddingError(
                f"cannot reach Ollama at {self.host}: {exc.reason}") from exc

        vectors = data.get("embeddings")
        if not vectors:
            raise EmbeddingError(
                f"Ollama returned no embeddings for model '{self.model}': {str(data)[:200]}")
        if len(vectors) != len(texts):
            raise EmbeddingError(
                f"Ollama returned {len(vectors)} vector(s) for {len(texts)} input(s)")
        normalized = [self._normalize(vector) for vector in vectors]
        self.dims = len(normalized[0])
        return normalized

    @staticmethod
    def _detail(exc):
        try:
            return exc.read().decode("utf-8", "replace")[:300]
        except Exception:
            return ""

    @staticmethod
    def _normalize(vector):
        norm = math.sqrt(sum(value * value for value in vector))
        return [value / norm for value in vector] if norm else list(vector)
