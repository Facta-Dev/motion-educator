"""Film metrics: read what the pipeline wrote and assemble one film row.

This is the parsing that used to live in ``registry.read_film``; the documents
are the fallback when the compatibility JSON files are absent.
"""
import hashlib
import json
import re
from pathlib import Path


def _sha(path, full=False):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    digest = h.hexdigest()
    return digest if full else digest[:16]


def sha16(path):
    """The short sha the registry uses for a document."""
    return _sha(path)


def sha256_file(path):
    """The full sha256 of a file: the master a review and a delivery name."""
    return _sha(path, full=True)


def number(pattern, text, cast=float):
    m = re.search(pattern, text or "")
    return cast(m.group(1)) if m else None


def read_film(store, film):
    """Assemble a film row. For a registered film the documents in SQLite are
    the source of truth; the compatibility files are read only when the
    document (or the film row) is absent, so a DB-only film syncs cleanly."""
    film = Path(film).expanduser().resolve()
    row = store.film_id_by_path(str(film))

    def document(kind):
        return store.current_document(row["id"], kind) if row else None

    sb_path = film / "storyboard.json"
    storyboard_doc = document("storyboard")
    sb = json.loads(storyboard_doc["body"]) if storyboard_doc else (
        json.loads(sb_path.read_text()) if sb_path.exists() else None)
    if not sb:
        raise SystemExit(f"registry: no storyboard document or storyboard.json in {film}")
    slug = film.name
    m = re.match(r"(?:series-)?e(\d+)[-_](en|es)", slug)
    episode = int(m.group(1)) if m else None
    language = m.group(2) if m else sb.get("language")

    vpath = film / "voice" / "voice.json"
    voice_doc = document("voice")
    voice = json.loads(voice_doc["body"]) if voice_doc else (
        json.loads(vpath.read_text()) if vpath.exists() else {})
    wpath = film / "voice" / "words.json"
    words_doc = document("words")
    if words_doc is not None:
        words_doc = json.loads(words_doc["body"])
    elif wpath.exists():
        words_doc = json.loads(wpath.read_text())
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
        "storyboard_hash": storyboard_doc["sha256"] if storyboard_doc else (
            sha16(sb_path) if sb_path.exists() else None),
        "built": master.exists(),
    }
