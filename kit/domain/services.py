"""Application services: what every registry command does.

The functions take a store that satisfies ``kit.domain.ports.RegistryStore``.
They never import ``sqlite3`` and never contain SQL; printing stays in the CLI
adapter so output strings have exactly one home.
"""
import json
import os
import re
from pathlib import Path

from ..data import now, text_sha16
from ..data.seed import FEATURE_BEATS, PRODUCT_BEATS, SEASON3_PLAN
from .metrics import read_film, sha16, sha256_file
from .validation import validate, validate_doc

STATUS_RANK = {"draft": 0, "built": 1, "checked": 2, "delivered": 3, "shipped": 4}
# The pipeline stages recorded in `runs`. A stage starts with status "running"
# (created_at) and finishes with "ok" or "failed" (finished_at); in-flight work
# is the row whose finished_at is null. Production scripts record a stage with
# `registry.py run --start` / `run --finish`, never by checking paths.
STAGES = ("plan", "storyboard", "voice", "render", "check", "mix", "deliver", "publish")
DOCS = {
    "storyboard": "storyboard.json",
    "cues": "cues.json",
    "voice": "voice/voice.json",
    "words": "voice/words.json",
    "take": "voice/take.json",
}


def _row(row):
    return dict(row) if row is not None else None


# -- projects and film resolution -----------------------------------------

def resolve_project(store, film_path):
    film_path = str(Path(film_path).expanduser().resolve())
    for row in store.projects_by_root_length():
        root = str(Path(os.path.expanduser(row["root"])).resolve()).rstrip(os.sep)
        if film_path == root or film_path.startswith(root + os.sep):
            return _row(row)
    return None


def resolve_film(store, film_path, project=None):
    film_path = Path(film_path).expanduser().resolve()
    if project:
        prow = _row(store.project_by_slug(project))
        if not prow:
            raise SystemExit(f"registry: unknown project '{project}'")
    else:
        prow = resolve_project(store, film_path)
        if not prow:
            raise SystemExit(f"registry: no project owns {film_path}; add one with `project add` or pass --project")
    row = _row(store.film_row(prow["id"], film_path.name))
    return film_path, prow, row


def project_row(store, project):
    """Resolve --project, or the only project in the database."""
    slug = project
    if not slug:
        rows = store.project_slugs()
        if len(rows) != 1:
            raise SystemExit("registry: pass --project (more than one project in the database)")
        slug = rows[0]["slug"]
    row = _row(store.project_by_slug(slug))
    if not row:
        raise SystemExit(f"registry: unknown project '{slug}'")
    return row


_plan_project = project_row


def _film_status_for_plan(store, code):
    prefix = f"series-pilot-{code.lower()}-" if code in ("E24", "B01") else f"series-s3-{code.lower()}-"
    films = store.film_statuses_like(prefix + "%")
    if films and all(f["status"] == "shipped" for f in films):
        return "delivered"
    if films:
        return "in_progress"
    return "planned"


# -- project commands -----------------------------------------------------

def project_add(store, slug, root, title=None, repo=None, upstream=None):
    root = str(Path(root).expanduser().resolve())
    t = now()
    store.upsert_project(slug, title or slug, root, repo, upstream, t, t)
    return slug, root


def project_setup(store, slug, root, title=None, repo_url=None):
    root = str(Path(root).expanduser().resolve())
    t = now()
    store.upsert_project_setup(slug, title or slug, root, repo_url, t, t)
    return slug, root


def project_list(store):
    return [_row(r) for r in store.project_list()]


# -- film commands --------------------------------------------------------

def film_add(store, film, project=None, episode=None, language=None, title=None):
    film = Path(film).expanduser().resolve()
    film.mkdir(parents=True, exist_ok=True)
    _, prow, _ = resolve_film(store, film, project)
    slug = film.name
    m = re.match(r"(?:series-)?e(\d+)[-_](en|es)", slug)
    episode = episode if episode is not None else (int(m.group(1)) if m else None)
    language = language or (m.group(2) if m else None)
    store.upsert_film(prow["id"], slug, episode, language, str(film), title or slug, now())
    return slug, film


def film_sync(store, film, project=None, episode=None, language=None, kit=None, as_of=None):
    data = read_film(store, film)
    film_path, prow, existing = resolve_film(store, film, project)
    if episode is not None:
        data["episode"] = episode
    if language:
        data["language"] = language
    status = "built" if data.pop("built") else "draft"
    if existing and STATUS_RANK.get(existing["status"], 0) > STATUS_RANK[status]:
        status = existing["status"]
    document_sha256, rendered_sha256 = film_hashes(store, film_path, existing["id"] if existing else None)
    store.upsert_film_sync(
        prow["id"], data["slug"], data["episode"], data["language"], data["path"],
        data["title"], status, data["duration_s"], data["frames"], data["fps"],
        data["shots"], data["facts"], data["wpm"], data["stt_agreement"], data["lufs"],
        data["true_peak"], data["effects"], kit, as_of, data["storyboard_hash"], now(),
        STATUS_RANK[status], STATUS_RANK[existing["status"]] if existing else -1,
        document_sha256=document_sha256, rendered_sha256=rendered_sha256,
    )
    return {
        "slug": data["slug"],
        "status": status,
        "duration_s": data["duration_s"],
        "stt_agreement": data["stt_agreement"],
        "wpm": data["wpm"],
    }


def film_hashes(store, film_path, film_id=None):
    """The evidence a review binds to: the storyboard document's sha (or the file's
    when the film has no document yet) and the full sha256 of the master file."""
    film_path = Path(film_path)
    doc = store.current_document(film_id, "storyboard") if film_id else None
    storyboard = doc["sha256"] if doc else None
    if not storyboard:
        path = film_path / "storyboard.json"
        storyboard = sha16(path) if path.exists() else None
    master = None
    for rel in (f"out/{film_path.name}.mp4", "out/picture.mp4"):
        path = film_path / rel
        if path.exists():
            master = sha256_file(path)
            break
    return storyboard, master


def _check_ship_hashes(store, film_id, storyboard_sha256, master_sha256, prompt_sha256):
    """A SHIP on the content a FIX/BLOCK already refused is a re-roll, not a review.

    Only the components both reviews recorded are compared: an earlier FIX that
    named the master but not the storyboard still refuses a SHIP of that same
    master, whatever storyboard hash it cites.
    """
    provided = {column: value for column, value in
                (("storyboard_sha256", storyboard_sha256),
                 ("master_sha256", master_sha256),
                 ("prompt_sha256", prompt_sha256)) if value}
    for earlier in store.reviews_for_film(film_id):
        if earlier["verdict"] not in ("FIX", "BLOCK"):
            continue
        shared = {column: earlier[column] for column in provided if earlier[column]}
        if shared and all(provided[column] == value for column, value in shared.items()):
            matched = ", ".join(f"{column.removesuffix('_sha256')} {value}" for column, value in shared.items())
            raise SystemExit(
                f"registry: SHIP refused: the same content ({matched}) was already "
                f"{earlier['verdict']} in round {earlier['round']}; "
                "change the film or cite different hashes")


def review_add(store, film, round, verdict, summary=None, findings=None,
               reviewer=None, project=None, storyboard_sha256=None, master_sha256=None,
               prompt_sha256=None, sampled_shots=None, kind="visual"):
    _, _, row = resolve_film(store, film, project)
    if not row:
        raise SystemExit("registry: sync the film before adding a review")
    if verdict == "SHIP":
        missing = [name for name, value in
                   (("--storyboard-sha256", storyboard_sha256),
                    ("--master-sha256", master_sha256),
                    ("--sampled-shots", sampled_shots)) if value is None]
        if missing:
            raise SystemExit("registry: a SHIP needs the evidence: " + ", ".join(missing))
        if sampled_shots < 1:
            raise SystemExit("registry: a SHIP needs --sampled-shots of at least 1")
        _check_ship_hashes(store, row["id"], storyboard_sha256, master_sha256, prompt_sha256)
    findings_text = None
    if findings:
        findings_text = Path(findings).expanduser().read_text()
    store.upsert_review(row["id"], round, verdict, summary, findings_text, reviewer, now(),
                        storyboard_sha256=storyboard_sha256, master_sha256=master_sha256,
                        prompt_sha256=prompt_sha256, sampled_shots=sampled_shots, kind=kind)
    if verdict == "SHIP":
        store.update_film_status(row["id"], "shipped", now())
    return row["slug"], round, verdict


def deliver(store, film, destination, note=None, project=None, storyboard_sha256=None,
            master_sha256=None):
    film_path, _, row = resolve_film(store, film, project)
    if not row:
        raise SystemExit("registry: sync the film before recording a delivery")
    if not storyboard_sha256 or not master_sha256:
        raise SystemExit("registry: a delivery needs the evidence: --storyboard-sha256 and --master-sha256")
    # The latest review overall must be a SHIP: a later FIX/BLOCK on the same
    # hashes is a rejection, not a note under an older approval.
    ship = store.latest_review(row["id"])
    if not ship:
        raise SystemExit("registry: deliver needs a SHIP review for this film first")
    if ship["verdict"] != "SHIP":
        raise SystemExit(
            f"registry: the latest review (round {ship['round']}) is {ship['verdict']}; "
            "review the build and add a new SHIP before delivering")
    current_storyboard, current_master = film_hashes(store, film_path, row["id"])
    if current_storyboard != storyboard_sha256:
        raise SystemExit(
            f"registry: the storyboard hash does not match the current document "
            f"(current {current_storyboard or 'none'}); re-review the build before delivering")
    if current_master != master_sha256:
        raise SystemExit(
            f"registry: the master hash does not match the current film "
            f"(current {current_master or 'none'}); re-review the build before delivering")
    if ship["storyboard_sha256"] != storyboard_sha256 or ship["master_sha256"] != master_sha256:
        raise SystemExit(
            f"registry: the latest SHIP (round {ship['round']}) was for storyboard "
            f"{ship['storyboard_sha256']} / master {ship['master_sha256']}; add a SHIP for this build")
    store.upsert_delivery(row["id"], destination, note, now(),
                          storyboard_sha256=storyboard_sha256, master_sha256=master_sha256)
    if STATUS_RANK.get(row["status"], 0) < STATUS_RANK["delivered"]:
        store.update_film_status(row["id"], "delivered", now())
    return row["slug"], destination


def publication_add(store, film, platform, url, published_at=None, note=None, project=None):
    _, _, row = resolve_film(store, film, project)
    if not row:
        raise SystemExit("registry: sync the film before recording a publication")
    published_at = published_at or now()
    store.upsert_publication(row["id"], platform, url, published_at, note)
    return row["slug"], platform, url


def publication_list(store, project=None):
    return [_row(r) for r in store.publications(project)]


def run(store, film, stage, status=None, note="", project=None, start=False, finish=False):
    """Record a stage. `start` opens it (created_at, no finished_at); `finish`
    closes the same row with its status and finished_at. Neither is a file
    check: in-flight work is a runs row with no finished_at."""
    _, _, row = resolve_film(store, film, project)
    if not row:
        raise SystemExit("registry: sync the film before recording a run")
    if start and finish:
        raise SystemExit("registry: a run starts or finishes, not both")
    if not status and not (start or finish):
        raise SystemExit("registry: a run needs --status (or --start / --finish)")
    t = now()
    if start:
        status = status or "running"
        store.upsert_run_state(row["id"], stage, status, note, None, t)
    elif finish:
        status = status or "ok"
        store.upsert_run_state(row["id"], stage, status, note, None, t, finished_at=t)
    else:
        # A bare --status records a result, so the stage is closed too.
        store.upsert_run_state(row["id"], stage, status, note, None, t, finished_at=t)
    return row["slug"], stage, status


def status(store, project=None):
    return [_row(r) for r in store.status_rows(project)]


def film_show(store, film, project=None):
    """Everything production needs to resume a film, from the database alone."""
    _, prow, row = resolve_film(store, film, project)
    if not row:
        raise SystemExit("registry: sync the film first")
    review = _row(store.latest_review(row["id"]))
    delivery = _row(store.latest_delivery(row["id"]))
    publication = _row(store.latest_publication(row["id"]))
    plan = _row(store.plan_episode_for_film(prow["id"], row["slug"], row["episode"]))
    return {
        "project": prow["slug"],
        "slug": row["slug"],
        "episode": row["episode"],
        "language": row["language"],
        "title": row["title"],
        "path": row["path"],
        "status": row["status"],
        "document_sha256": row["document_sha256"],
        "rendered_sha256": row["rendered_sha256"],
        "storyboard_hash": row["storyboard_hash"],
        "updated_at": row["updated_at"],
        "review": review and {key: review[key] for key in (
            "round", "verdict", "kind", "storyboard_sha256", "master_sha256",
            "prompt_sha256", "sampled_shots", "reviewer", "created_at")},
        "delivery": delivery and {key: delivery[key] for key in (
            "destination", "storyboard_sha256", "master_sha256", "note", "delivered_at")},
        "publication": publication and {key: publication[key] for key in (
            "platform", "url", "note", "published_at")},
        "plan": plan and {key: plan[key] for key in (
            "season", "code", "track", "status", "title")},
    }


def import_deliveries(store, slug, root):
    root = Path(root).expanduser().resolve()
    rows = store.films_for_project(slug)
    n = 0
    for r in rows:
        if r["episode"] is None or not r["language"]:
            continue
        folders = sorted((root / r["language"]).glob(f"{r['episode']:02d}-*"))
        if not folders:
            continue
        dest = str(folders[0].resolve())
        store.upsert_delivery(r["id"], dest, "imported from the delivery root", now())
        if STATUS_RANK.get(r["status"], 0) < STATUS_RANK["delivered"]:
            store.update_film_status(r["id"], "delivered", now())
        n += 1
    return n, len(rows), root


def import_series(store, slug, root, emit=None):
    root = Path(root).expanduser().resolve()
    prow = store.project_by_slug(slug)
    if not prow:
        raise SystemExit(f"registry: add the project first: project add {slug} --root {root}")
    films = sorted((root / "films").glob("series-*"))
    for film in films:
        if (film / "storyboard.json").exists():
            result = film_sync(store, str(film), project=slug)
            if emit:
                emit(result)
            _, _, frow = resolve_film(store, film, slug)
            if frow:
                doc_import_files(store, film, frow["id"])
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
            film_path, _, row = resolve_film(store, film_path, slug)
            if not row:
                continue
            note = f"{pair.get('id', '?')} {pair.get('run', pair_path.stem)}"
            store.upsert_run_state(row["id"], "pair", entry.get("status") or pair.get("status"),
                                   note, json.dumps(pair, ensure_ascii=False), now())
            if pair.get("status") == "delivered" and STATUS_RANK.get(row["status"], 0) < STATUS_RANK["delivered"]:
                store.update_film_status(row["id"], "delivered", now())
            if pair.get("kit"):
                store.update_film_kit(row["id"], pair.get("kit"), pair.get("asOf"))
    return len(films), len(pairs)


# -- film documents -------------------------------------------------------

def doc_put_raw(store, film_id, kind, raw, note=None, expect=None):
    """Append one immutable version; the current view points at the newest."""
    try:
        body = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise SystemExit(f"registry: {kind} is not valid JSON: {exc}")
    errors = validate_doc(store, kind, body)
    if errors:
        raise SystemExit(f"registry: {kind} does not match its schema: " + "; ".join(errors[:6]))
    sha = text_sha16(raw)
    with store.transaction(immediate=True):
        cur = store.current_document(film_id, kind)
        if expect is not None and (cur["version"] if cur else 0) != expect:
            raise SystemExit(
                f"registry: {kind} is at version {cur['version'] if cur else 0}, expected {expect}")
        if cur and cur["sha256"] == sha:
            return cur["version"], False
        version = (cur["version"] + 1) if cur else 1
        store.insert_document(film_id, kind, version, raw, sha, note, now())
    return version, True


def doc_import_files(store, film_path, film_id):
    imported = changed = 0
    for kind, rel in DOCS.items():
        path = Path(film_path) / rel
        if not path.exists():
            continue
        _, new = doc_put_raw(store, film_id, kind, path.read_text(), note="imported from file")
        imported += 1
        changed += 1 if new else 0
    return imported, changed


def doc_target(store, film, project=None):
    """Resolve a film for a document command, or fail like the CLI always has.

    The CLI checks this before reading a file or stdin, which is the order the
    command has always failed in.
    """
    _, _, row = resolve_film(store, film, project)
    if not row:
        raise SystemExit("registry: sync the film first")
    return row


def doc_list(store, film, project=None):
    row = doc_target(store, film, project)
    return [_row(r) for r in store.document_metadata(row["id"])]


def doc_import(store, film, project=None):
    film_path, _, row = resolve_film(store, film, project)
    if not row:
        raise SystemExit("registry: sync the film first")
    imported, changed = doc_import_files(store, film_path, row["id"])
    return imported, changed, row["slug"]


def doc_get(store, film, kind, project=None):
    row = doc_target(store, film, project)
    cur = store.current_document(row["id"], kind)
    if not cur:
        raise SystemExit(f"registry: no {kind} for {row['slug']}")
    return cur["body"]


def doc_put(store, film, kind, raw=None, project=None, note=None, expect=None, read=None):
    row = doc_target(store, film, project)
    if read is not None:
        raw = read()
    version, changed = doc_put_raw(store, row["id"], kind, raw, note=note, expect=expect)
    return row["slug"], kind, version, changed


def doc_export(store, film, project=None):
    film_path, _, row = resolve_film(store, film, project)
    if not row:
        raise SystemExit("registry: sync the film first")
    n = 0
    for kind, rel in DOCS.items():
        cur = store.current_document(row["id"], kind)
        if not cur:
            continue
        dest = film_path / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(cur["body"])
        n += 1
    return n, film_path


def doc_validate(store, film, project=None):
    row = doc_target(store, film, project)
    lines, bad = [], 0
    for r in store.current_documents(row["id"]):
        errors = validate_doc(store, r["kind"], json.loads(r["body"]))
        if errors:
            bad += 1
            lines.append(f"{r['kind']:<12} INVALID  " + "; ".join(errors[:4]))
        else:
            lines.append(f"{r['kind']:<12} ok")
    return lines, bad


def doc_verify(store, film, project=None):
    film_path, _, row = resolve_film(store, film, project)
    if not row:
        raise SystemExit("registry: sync the film first")
    lines, drift = [], 0
    for kind, rel in DOCS.items():
        cur = store.current_document(row["id"], kind)
        path = film_path / rel
        if not cur:
            continue
        if not path.exists():
            lines.append(f"{kind:<12} DB-ONLY      {rel} (no compatibility export)")
            continue
        file_sha = sha16(path)
        mark = "ok" if file_sha == cur["sha256"] else "DRIFT"
        if mark != "ok":
            drift += 1
        lines.append(f"{kind:<12} {mark:<5} v{cur['version']} file={file_sha} db={cur['sha256']}")
    return lines, drift


# -- schemas --------------------------------------------------------------

def schema_list(store):
    return [_row(r) for r in store.current_schemas()]


def schema_get(store, kind):
    row = store.current_schema(kind)
    if not row:
        raise SystemExit(f"registry: no schema for '{kind}'")
    return row["body"]


def schema_put(store, kind, raw):
    try:
        body = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise SystemExit(f"registry: schema is not valid JSON: {exc}")
    if not isinstance(body, dict) or "type" not in body:
        raise SystemExit("registry: a schema must be a JSON object with a 'type'")
    current = store.max_schema_version(kind)
    version = (current["version"] or 0) + 1
    sha = text_sha16(raw)
    store.insert_schema(kind, version, raw, sha, now())
    return version, sha


def schema_validate(store, kind, raw=None, read=None):
    row = store.current_schema(kind)
    if not row:
        raise SystemExit(f"registry: no schema for '{kind}'")
    if read is not None:
        raw = read()
    try:
        body = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise SystemExit(f"registry: {kind} is not valid JSON: {exc}")
    return validate(body, json.loads(row["body"]), kind)


# -- storage maintenance --------------------------------------------------

def compress_documents(store):
    return store.compress_plain_documents()


# -- season plans ---------------------------------------------------------

def plan_seed(store, project=None, season=None):
    prow = _plan_project(store, project)
    season = season or "season-3"
    inserted = 0
    for code, track, slug, title, promise, notes in SEASON3_PLAN:
        if store.plan_episode(prow["id"], season, code):
            continue
        beats = FEATURE_BEATS if track == "feature" else PRODUCT_BEATS
        beats = [{**b, "words": [round(seconds * 140 / 60) for seconds in b["seconds"]]} for b in beats]
        seconds = [60, 180] if track == "feature" else [300, 420]
        words = [round(seconds[0] * 140 / 60), round(seconds[1] * 140 / 60)]
        store.insert_plan_episode(
            prow["id"], season, code, track, slug, title, promise, seconds[0], seconds[1],
            words[0], words[1], json.dumps(beats, ensure_ascii=False),
            json.dumps([{"file": "series-work/season-3/reuse.md", "section": code},
                        {"file": "series-work/season-3/product-sources.md", "section": code}]),
            _film_status_for_plan(store, code), None, None, now(),
        )
        inserted += 1
    return season, inserted


def plan_list(store, project=None, season=None, track=None, status=None):
    prow = _plan_project(store, project)
    season = season or "season-3"
    return [_row(r) for r in store.plan_episodes(prow["id"], season, track, status)]


def plan_get(store, code, project=None, season=None):
    prow = _plan_project(store, project)
    season = season or "season-3"
    existing = store.plan_episode(prow["id"], season, code)
    if not existing:
        raise SystemExit(f"registry: no plan episode {season}/{code}")
    return _row(existing)


def plan_status(store, code, status, project=None, season=None):
    prow = _plan_project(store, project)
    season = season or "season-3"
    existing = store.plan_episode(prow["id"], season, code)
    if not existing:
        raise SystemExit(f"registry: no plan episode {season}/{code}")
    store.update_plan_status(existing["id"], status, now())
    return season, code, status


def plan_set(store, code, project=None, season=None, track=None, slug=None, title=None,
             promise=None, min_seconds=None, max_seconds=None, word_min=None,
             word_max=None, beats=None, sources=None, status=None, batch=None,
             notes=None):
    prow = _plan_project(store, project)
    season = season or "season-3"
    existing = store.plan_episode(prow["id"], season, code)

    def read_json(value):
        if value is None:
            return None
        path = Path(value).expanduser()
        raw = path.read_text() if path.exists() else value
        json.loads(raw)
        return raw

    def pick(value, column, default=None):
        if value is not None:
            return value
        return existing[column] if existing else default

    values = {
        "track": pick(track, "track", "feature"),
        "slug": pick(slug, "slug"),
        "title": pick(title, "title"),
        "promise": pick(promise, "promise"),
        "min_seconds": pick(min_seconds, "min_seconds"),
        "max_seconds": pick(max_seconds, "max_seconds"),
        "word_min": pick(word_min, "word_min"),
        "word_max": pick(word_max, "word_max"),
        "beats": read_json(beats) if beats else (existing["beats_json"] if existing else None),
        "sources": read_json(sources) if sources else (existing["sources_json"] if existing else None),
        "status": pick(status, "status", "planned"),
        "batch": pick(batch, "batch"),
        "notes": pick(notes, "notes"),
    }
    if existing:
        store.update_plan_episode(
            existing["id"], values["track"], values["slug"], values["title"], values["promise"],
            values["min_seconds"], values["max_seconds"], values["word_min"], values["word_max"],
            values["beats"], values["sources"], values["status"], values["batch"],
            values["notes"], now(),
        )
    else:
        store.insert_plan_episode(
            prow["id"], season, code, values["track"], values["slug"], values["title"],
            values["promise"], values["min_seconds"], values["max_seconds"],
            values["word_min"], values["word_max"], values["beats"], values["sources"],
            values["status"], values["batch"], values["notes"], now(),
        )
    return season, code


# -- project documents ----------------------------------------------------

def pdoc_put_raw(store, project_id, kind, raw, note=None):
    sha = text_sha16(raw)
    with store.transaction(immediate=True):
        cur = store.current_project_document(project_id, kind)
        if cur and cur["sha256"] == sha:
            return cur["version"], False
        version = (cur["version"] + 1) if cur else 1
        store.insert_project_document(project_id, kind, version, raw, sha, note, now())
    return version, True


def pdoc_list(store, project=None):
    prow = _plan_project(store, project)
    return [_row(r) for r in store.current_project_documents(prow["id"])]


def pdoc_get(store, kind, project=None):
    prow = _plan_project(store, project)
    row = store.current_project_document(prow["id"], kind)
    if not row:
        raise SystemExit(f"registry: no project document '{kind}'")
    return row["body"]


def pdoc_put(store, kind, raw=None, project=None, note=None, read=None):
    prow = _plan_project(store, project)
    if read is not None:
        raw = read()
    return pdoc_put_raw(store, prow["id"], kind, raw, note=note)


def pdoc_export(store, kind, out, project=None):
    prow = _plan_project(store, project)
    row = store.current_project_document(prow["id"], kind)
    if not row:
        raise SystemExit(f"registry: no project document '{kind}'")
    out = Path(out).expanduser()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(row["body"])
    return kind, out


def pdoc_import(store, root, project=None):
    prow = _plan_project(store, project)
    root = Path(root).expanduser().resolve()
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
    for path in sorted((root / "series-work" / "season-3").glob("*.json")):
        add(path, f"season3-{path.stem}")
    for path in sorted((root / "series-work").glob("*.md")):
        add(path, f"note-{path.stem}")
    for path in sorted((root / "series-work" / "e05-artifacts").glob("*.json")):
        add(path, f"artifact-e05-{path.stem}")
    imported = changed = 0
    for _, (kind, path) in sorted(files.items()):
        _, new = pdoc_put_raw(store, prow["id"], kind, path.read_text(), note=str(path))
        imported += 1
        changed += 1 if new else 0
    return imported, changed
