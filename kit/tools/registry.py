#!/usr/bin/env python3
"""The motion registry: one SQLite database for every project that uses the kit.

The kit is per-film; the registry is per-portfolio. It records which projects
use motion-educator, every film they built, the review verdicts, the deliveries
and the pipeline runs, so a growing repository can be queried instead of
re-read from a pile of pair JSON files.

    python3 kit/tools/registry.py init
    python3 kit/tools/registry.py project add el-contrato --root ~/motion-films --repo https://github.com/Facta-Dev/el-contrato
    python3 kit/tools/registry.py film sync ~/motion-films/films/series-e19-en
    python3 kit/tools/registry.py review add ~/motion-films/films/series-e19-en --round 4 --verdict SHIP \\
        --storyboard-sha256 SHA --master-sha256 SHA --sampled-shots 12
    python3 kit/tools/registry.py deliver ~/motion-films/films/series-e19-en --destination "~/Dropbox/…/series/en/19-the-register" \\
        --storyboard-sha256 SHA --master-sha256 SHA
    python3 kit/tools/registry.py publication add ~/motion-films/films/series-e19-en --platform youtube --url https://…
    python3 kit/tools/registry.py status --project el-contrato --json --manifest
    python3 kit/tools/registry.py film show ~/motion-films/films/series-e19-en --json
    python3 kit/tools/registry.py import-series el-contrato --root ~/motion-films
    python3 kit/tools/registry.py kb index --project el-contrato --root ~/motion-films
    python3 kit/tools/registry.py kb search "limiter ceiling" --mode hybrid

The database lives at $MOTION_REGISTRY_DB or ~/.motion-educator/registry.db.
`--db PATH` overrides it. Only the Python standard library is used.

Stages (`run --stage`) are plan, storyboard, voice, render, check, mix,
deliver and publish. `run --start` opens a stage (created_at, finished_at
null: in flight); `run --finish` closes it with its status and finished_at.
Production reads `film show --json` instead of inferring state from paths.

`film sync` reads the film's documents from SQLite first (storyboard, voice,
words) and the compatibility files only when they are absent; it also reads
out/check.txt and out/<film>.mix.txt. It never renders anything and it is safe
to run after every step.

This file is the CLI adapter: argparse, the composition root and output
formatting. The SQL lives in `kit/data/`; the application rules live in
`kit/domain/`.
"""
import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from kit.data import now  # noqa: E402
from kit.data import seed as _seed  # noqa: E402
from kit.data.ollama import OllamaEmbeddings  # noqa: E402
from kit.data.seed import (BUILTIN_SCHEMAS, FEATURE_BEATS, PRODUCT_BEATS,  # noqa: E402,F401
                           SEASON3_PLAN, SHOT_TYPES)
from kit.data.sqlite import (DEFAULT_DB, SCHEMA, SCHEMA_VERSION, SqliteStore,  # noqa: E402,F401
                             backup_db, compress_body, connect, decompress_body,
                             default_db, tx)
from kit.domain import knowledge, services  # noqa: E402
from kit.domain.ports import EmbeddingError  # noqa: E402
from kit.domain.metrics import number, read_film as _read_film, sha16  # noqa: E402,F401
from kit.domain.services import DOCS, STATUS_RANK  # noqa: E402,F401
from kit.domain.validation import validate  # noqa: E402,F401
from kit.domain.validation import validate_doc as _validate_doc  # noqa: E402


def _as_store(conn):
    return conn if isinstance(conn, SqliteStore) else SqliteStore(conn)


def seed_schemas(conn):
    """Compatibility wrapper: seed the built-in schemas into a connection."""
    _seed.seed_schemas(_as_store(conn))


# -- compatibility wrappers over the data and domain layers ---------------

def current_doc(conn, film_id, kind):
    return _as_store(conn).current_document(film_id, kind)


def current_pdoc(conn, project_id, kind):
    return _as_store(conn).current_project_document(project_id, kind)


def film_row(conn, film_path, project=None):
    return services.resolve_film(_as_store(conn), film_path, project)


def resolve_project(conn, film_path):
    return services.resolve_project(_as_store(conn), film_path)


def doc_put_raw(conn, film_id, kind, raw, note=None, expect=None):
    return services.doc_put_raw(_as_store(conn), film_id, kind, raw, note=note, expect=expect)


def pdoc_put_raw(conn, project_id, kind, raw, note=None):
    return services.pdoc_put_raw(_as_store(conn), project_id, kind, raw, note=note)


def _doc_import(conn, film_path, film_id):
    return services.doc_import_files(_as_store(conn), film_path, film_id)


def validate_doc(conn, kind, body):
    return _validate_doc(_as_store(conn), kind, body)


def read_film(conn, film):
    return _read_film(_as_store(conn), film)


# -- command adapters -----------------------------------------------------

def _print_film(r):
    print(f"film {r['slug']} [{r['status']}] {r['duration_s']}s stt={r['stt_agreement']} wpm={r['wpm']}")


def _input_reader(file):
    """Read --file or stdin only after the service has accepted the target."""
    if file:
        return lambda: Path(file).expanduser().read_text()
    return sys.stdin.read


def cmd_init(conn, args):
    print(f"registry: {_as_store(conn).schema_version()} schema at {args.db}")


def cmd_project_add(conn, args):
    slug, root = services.project_add(
        _as_store(conn), args.slug, args.root,
        title=args.title, repo=args.repo, upstream=args.upstream)
    print(f"project {slug} -> {root}")


def cmd_project_list(conn, args):
    for r in services.project_list(_as_store(conn)):
        print(f"{r['slug']:<24} {r['films']:>3} films  {r['root']}")


def cmd_film_add(conn, args):
    slug, film = services.film_add(
        _as_store(conn), args.film, project=args.project, episode=args.episode,
        language=args.language, title=args.title)
    print(f"film {slug} [draft] {film}")


def cmd_film_sync(conn, args):
    _print_film(services.film_sync(
        _as_store(conn), args.film, project=args.project, episode=args.episode,
        language=args.language, kit=args.kit, as_of=args.as_of))


def cmd_review_add(conn, args):
    slug, round, verdict = services.review_add(
        _as_store(conn), args.film, args.round, args.verdict, summary=args.summary,
        findings=args.findings, reviewer=args.reviewer, project=args.project,
        storyboard_sha256=getattr(args, "storyboard_sha256", None),
        master_sha256=getattr(args, "master_sha256", None),
        prompt_sha256=getattr(args, "prompt_sha256", None),
        sampled_shots=getattr(args, "sampled_shots", None),
        kind=getattr(args, "kind", "visual"))
    print(f"review {slug} r{round} {verdict}")


def cmd_deliver(conn, args):
    slug, destination = services.deliver(
        _as_store(conn), args.film, args.destination, note=args.note, project=args.project,
        storyboard_sha256=getattr(args, "storyboard_sha256", None),
        master_sha256=getattr(args, "master_sha256", None))
    print(f"delivery {slug} -> {destination}")


def cmd_publication(conn, args):
    store = _as_store(conn)
    if args.publication_cmd == "add":
        slug, platform, url = services.publication_add(
            store, args.film, args.platform, args.url, published_at=args.published_at,
            note=args.note, project=args.project)
        print(f"publication {slug} {platform} {url}")
        return
    rows = services.publication_list(store, args.project)
    if getattr(args, "json", False):
        print(json.dumps(rows, ensure_ascii=False, indent=1))
        return
    for r in rows:
        print(f"{r['project']:<16} {r['film']:<20} {r['platform']:<12} {r['published_at']:<20} {r['url']}")


def cmd_run(conn, args):
    slug, stage, status = services.run(
        _as_store(conn), args.film, args.stage, getattr(args, "status", None), note=args.note,
        project=args.project, start=getattr(args, "start", False),
        finish=getattr(args, "finish", False))
    print(f"run {slug} {stage} {status}")


def cmd_film_show(conn, args):
    data = services.film_show(_as_store(conn), args.film, args.project)
    if args.json:
        print(json.dumps(data, ensure_ascii=False, indent=1))
        return
    review = data["review"]
    delivery = data["delivery"]
    print(f"film {data['slug']} [{data['status']}] review={review['verdict'] if review else '—'} "
          f"delivery={delivery['destination'] if delivery else '—'} "
          f"document={data['document_sha256'] or '—'} rendered={data['rendered_sha256'] or '—'}")


def cmd_status(conn, args):
    rows = services.status(_as_store(conn), args.project)
    if args.json:
        if getattr(args, "manifest", False):
            # An upload manifest from the database: every film that was delivered or shipped, with the
            # evidence a platform listing needs and whatever has already been published where. A build
            # is only "reviewed" when the latest SHIP names this exact storyboard and master.
            rows = [
                {
                    "project": r["project"], "slug": r["slug"], "episode": r["episode"],
                    "language": r["language"], "title": r["title"], "status": r["status"],
                    "duration_s": r["duration_s"], "path": r["path"],
                    "storyboard_sha256": r["document_sha256"],
                    "master_sha256": r["rendered_sha256"],
                    "published": bool(r["publications"]),
                    "reviewed": bool(
                        r["ship_storyboard_sha256"] and r["ship_master_sha256"]
                        and r["ship_storyboard_sha256"] == r["document_sha256"]
                        and r["ship_master_sha256"] == r["rendered_sha256"]
                    ),
                }
                for r in rows if r["status"] in ("delivered", "shipped")
            ]
        print(json.dumps(rows, ensure_ascii=False, indent=1))
        return
    for r in rows:
        print(f"{r['project']:<16} {r['slug']:<20} {r['status']:<9} {str(r['verdict'] or '—'):<6} "
              f"{r['duration_s'] or '—':>7}s stt={r['stt_agreement'] or '—'} deliv={r['deliveries']}")


def cmd_import_deliveries(conn, args):
    n, total, root = services.import_deliveries(_as_store(conn), args.slug, args.root)
    print(f"deliveries: {n} of {total} films matched under {root}")


def cmd_import_series(conn, args):
    film_count, pair_count = services.import_series(
        _as_store(conn), args.slug, args.root, emit=_print_film)
    print(f"import: {film_count} film folders, {pair_count} pair files")


def cmd_doc(conn, args):
    store = _as_store(conn)
    if args.doc_cmd == "list":
        for r in services.doc_list(store, args.film, args.project):
            print(f"{r['kind']:<12} v{r['version']:<3} {r['sha256']}  {r['created_at']}")
        return
    if args.doc_cmd == "import":
        imported, changed, slug = services.doc_import(store, args.film, args.project)
        print(f"imported {imported} documents ({changed} new versions) for {slug}")
        return
    if args.doc_cmd == "get":
        sys.stdout.write(services.doc_get(store, args.film, args.kind, args.project))
        return
    if args.doc_cmd == "put":
        slug, kind, version, changed = services.doc_put(
            store, args.film, args.kind, project=args.project, note=args.note,
            expect=args.expect_version, read=_input_reader(args.file))
        print(f"{slug} {kind} v{version}{'' if changed else ' (unchanged)'}")
        return
    if args.doc_cmd == "export":
        n, film_path = services.doc_export(store, args.film, args.project)
        print(f"exported {n} documents into {film_path}")
        return
    if args.doc_cmd == "validate":
        lines, bad = services.doc_validate(store, args.film, args.project)
        for line in lines:
            print(line)
        if bad:
            raise SystemExit(f"registry: {bad} document(s) do not match their schema")
        return
    if args.doc_cmd == "verify":
        lines, drift = services.doc_verify(store, args.film, args.project)
        for line in lines:
            print(line)
        if drift:
            raise SystemExit(f"registry: {drift} document(s) drifted from the database")
        return


def cmd_schema(conn, args):
    store = _as_store(conn)
    if args.schema_cmd == "list":
        for r in services.schema_list(store):
            print(f"{r['kind']:<12} v{r['version']:<3} {r['sha256']}  {r['created_at']}")
        return
    if args.schema_cmd == "get":
        sys.stdout.write(services.schema_get(store, args.kind))
        return
    if args.schema_cmd == "validate":
        errors = services.schema_validate(store, args.kind, read=_input_reader(args.file))
        if errors:
            for error in errors:
                print(error, file=sys.stderr)
            raise SystemExit(f"registry: {args.kind} does not match its schema")
        print(f"{args.kind} ok")
        return
    raw = Path(args.file).expanduser().read_text() if args.file else sys.stdin.read()
    version, sha = services.schema_put(store, args.kind, raw)
    print(f"schema {args.kind} v{version} {sha}")


def cmd_backup(conn, args):
    db_path = _as_store(conn).database_path()
    if not db_path:
        raise SystemExit("registry: an in-memory database has no file to back up")
    dest = backup_db(conn, db_path, args.to)
    print(f"backup {dest}")


def cmd_compress(conn, args):
    store = _as_store(conn)
    n = services.compress_documents(store)
    print(f"compress: {n} document(s) compressed")
    if args.vacuum:
        store.vacuum()
        print("compress: vacuum done")


def cmd_setup(conn, args):
    root = Path(args.root).expanduser().resolve()
    for sub in ("films", "series-work"):
        (root / sub).mkdir(parents=True, exist_ok=True)
    services.project_setup(_as_store(conn), args.slug, str(root),
                           title=args.title, repo_url=args.repo_url)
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


def cmd_plan(conn, args):
    store = _as_store(conn)
    if args.plan_cmd == "list":
        rows = services.plan_list(
            store, project=args.project, season=getattr(args, "season", None),
            track=getattr(args, "track", None), status=getattr(args, "status", None))
        for r in rows:
            print(f"{r['code']:<4} {r['track']:<8} {r['status']:<12} {r['min_seconds']}-{r['max_seconds']}s  {r['title']}")
        return
    if args.plan_cmd == "seed":
        season, inserted = services.plan_seed(store, project=args.project, season=args.season)
        print(f"plan {season}: {inserted} episode(s) inserted")
        return
    if args.plan_cmd == "get":
        row = services.plan_get(store, args.code, project=args.project, season=args.season)
        print(json.dumps(row, ensure_ascii=False, indent=1))
        return
    if args.plan_cmd == "status":
        season, code, status = services.plan_status(
            store, args.code, args.status, project=args.project, season=args.season)
        print(f"plan {season}/{code} -> {status}")
        return
    season, code = services.plan_set(
        store, args.code, project=args.project, season=args.season, track=args.track,
        slug=args.slug, title=args.title, promise=args.promise,
        min_seconds=args.min_seconds, max_seconds=args.max_seconds,
        word_min=args.word_min, word_max=args.word_max, beats=args.beats,
        sources=args.sources, status=args.status, batch=args.batch, notes=args.notes)
    print(f"plan {season}/{code} saved")


def cmd_pdoc(conn, args):
    store = _as_store(conn)
    if args.pdoc_cmd == "list":
        for r in services.pdoc_list(store, args.project):
            print(f"{r['kind']:<28} v{r['version']:<3} {r['sha256']}  {r['created_at']}")
        return
    if args.pdoc_cmd == "get":
        sys.stdout.write(services.pdoc_get(store, args.kind, args.project))
        return
    if args.pdoc_cmd == "put":
        version, changed = services.pdoc_put(
            store, args.kind, project=args.project, note=args.note,
            read=_input_reader(args.file))
        print(f"{args.kind} v{version}{'' if changed else ' (unchanged)'}")
        return
    if args.pdoc_cmd == "export":
        kind, out = services.pdoc_export(store, args.kind, args.out, args.project)
        print(f"{kind} -> {out}")
        return
    imported, changed = services.pdoc_import(store, args.root, args.project)
    print(f"imported {imported} project document(s) ({changed} new version(s))")


def cmd_kb(conn, args):
    store = _as_store(conn)
    if args.kb_cmd == "index":
        project = services.project_row(store, args.project)
        embed = None if args.no_embed else OllamaEmbeddings(args.model)
        result = knowledge.index(
            store, project["id"], args.root, kind=args.kind, model=args.model,
            embed=embed, force=args.force)
        if result["embedding_error"]:
            print(f"  embedding skipped: {result['embedding_error']}")
        print(f"indexed {result['sources']} source(s), {result['chunks']} chunk(s), "
              f"{result['embeddings']} embedding(s); skipped {result['skipped']} unchanged, "
              f"removed {result['removed']} stale")
        return
    if args.kb_cmd == "search":
        embed = OllamaEmbeddings(args.model) if args.mode in ("vector", "hybrid") else None
        try:
            rows = knowledge.search(store, args.query, mode=args.mode, limit=args.limit,
                                    model=args.model, embed=embed)
        except EmbeddingError as exc:
            print(f"vector search skipped: {exc}", file=sys.stderr)
            rows = (knowledge.search(store, args.query, mode="text", limit=args.limit)
                    if args.mode == "hybrid" else [])
        for index, row in enumerate(rows, 1):
            print(f"\n{index}. {row.get('heading') or '(no heading)'}")
            print(f"   {row['path']}")
            print(f"   score {row.get('score', 0):.4f}")
            print(f"   {(row.get('snippet') or '')[:300]}")
        if not rows:
            print("no results")
        return
    data = knowledge.stats(store)
    print(f"database {store.database_path()}")
    print(f"sources {data['sources']}, chunks {data['chunks']}, "
          f"embeddings {data['embeddings']}")
    for model in data["models"]:
        print(f"  model {model['model']} dims {model['dimensions']}: "
              f"{model['vectors']} vectors")


def self_test():
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        db = os.path.join(tmp, "registry.db")
        conn = connect(db)
        store = _as_store(conn)
        cmd_project_add(conn, argparse.Namespace(slug="demo", root=tmp, title="Demo",
                                                 repo=None, upstream=None))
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
        row = store.films()[0]
        assert row["episode"] == 7 and row["language"] == "en", row
        assert row["frames"] == 720 and row["effects"] == 3, dict(row)
        assert row["wpm"] == 120.0, row["wpm"]
        assert row["status"] == "built", row["status"]

        storyboard_sha, master_sha = services.film_hashes(store, film, row["id"])
        cmd_review_add(conn, argparse.Namespace(film=str(film), project="demo", round=1,
                                                verdict="SHIP", summary="ok", findings=None, reviewer="test",
                                                storyboard_sha256=storyboard_sha, master_sha256=master_sha,
                                                prompt_sha256=None, sampled_shots=1))
        assert store.films()[0]["status"] == "shipped"

        cmd_deliver(conn, argparse.Namespace(film=str(film), project="demo",
                                             destination=str(Path(tmp) / "dropbox"), note=None,
                                             storyboard_sha256=storyboard_sha, master_sha256=master_sha))
        assert store.delivery_count() == 1
        cmd_publication(conn, argparse.Namespace(publication_cmd="add", film=str(film), project="demo",
                                                 platform="youtube", url="https://example.test/film",
                                                 published_at=None, note=None))
        assert len(store.publications()) == 1

        imported, changed = _doc_import(conn, film, row["id"])
        assert (imported, changed) == (3, 3), (imported, changed)
        assert store.current_schema_count() >= 5
        cmd_plan(conn, argparse.Namespace(plan_cmd="seed", project="demo", season="season-3"))
        assert store.plan_episode_count() == 26
        cmd_plan(conn, argparse.Namespace(plan_cmd="status", project="demo",
                                          season="season-3", code="E20", status="in_progress"))
        project_id = store.project_by_slug("demo")["id"]
        assert store.plan_episode(project_id, "season-3", "E20")["status"] == "in_progress"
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
    show = fsub.add_parser("show")
    show.add_argument("film")
    show.add_argument("--project")
    show.add_argument("--json", action="store_true",
                      help="the database state production resumes from: status, hashes, review, delivery, publication, plan")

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
    ra.add_argument("--storyboard-sha256", dest="storyboard_sha256",
                    help="the storyboard document sha the reviewer read (required for SHIP)")
    ra.add_argument("--master-sha256", dest="master_sha256",
                    help="sha256 of the master file the reviewer watched (required for SHIP)")
    ra.add_argument("--prompt-sha256", dest="prompt_sha256",
                    help="sha256 of the prompt/build inputs, when the round cites one")
    ra.add_argument("--sampled-shots", dest="sampled_shots", type=int,
                    help="how many shots were sampled for the review (required for SHIP)")
    ra.add_argument("--kind", default="visual", choices=["visual", "listen"],
                    help="what the review covered: the picture (visual) or the take, heard by a person (listen)")

    d = sub.add_parser("deliver")
    d.add_argument("film")
    d.add_argument("--project")
    d.add_argument("--destination", required=True)
    d.add_argument("--note")
    d.add_argument("--storyboard-sha256", dest="storyboard_sha256",
                   help="the storyboard hash the SHIP reviewed (required)")
    d.add_argument("--master-sha256", dest="master_sha256",
                   help="sha256 of the master file being delivered (required)")

    run = sub.add_parser("run")
    run.add_argument("film")
    run.add_argument("--project")
    run.add_argument("--stage", required=True,
                     help="one of the pipeline stages: " + ", ".join(services.STAGES))
    run.add_argument("--status",
                     help="ok, failed or the stage's own status (default: running with --start, ok with --finish)")
    run.add_argument("--note", default="")
    when = run.add_mutually_exclusive_group()
    when.add_argument("--start", action="store_true",
                      help="the stage started now: created_at, no finished_at (in flight)")
    when.add_argument("--finish", action="store_true",
                      help="the stage finished now: status and finished_at")

    st = sub.add_parser("status")
    st.add_argument("--project")
    st.add_argument("--json", action="store_true")
    st.add_argument("--manifest", action="store_true",
                    help="with --json: only delivered films, with the hashes and publication state an upload needs")

    pub = sub.add_parser("publication")
    pubsub = pub.add_subparsers(dest="publication_cmd", required=True)
    pa = pubsub.add_parser("add")
    pa.add_argument("film")
    pa.add_argument("--project")
    pa.add_argument("--platform", required=True)
    pa.add_argument("--url", required=True)
    pa.add_argument("--published-at", dest="published_at",
                    help="ISO timestamp (default: now)")
    pa.add_argument("--note")
    pl = pubsub.add_parser("list")
    pl.add_argument("--project")
    pl.add_argument("--json", action="store_true")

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

    cmp = sub.add_parser("compress")
    cmp.add_argument("--vacuum", action="store_true",
                     help="VACUUM the database after migrating plaintext document rows")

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

    kb = sub.add_parser("kb")
    ksub = kb.add_subparsers(dest="kb_cmd", required=True)
    ki = ksub.add_parser("index")
    ki.add_argument("--root", action="append", required=True)
    ki.add_argument("--project")
    ki.add_argument("--kind", default="doc")
    ki.add_argument("--model", default="bge-m3")
    ki.add_argument("--no-embed", dest="no_embed", action="store_true")
    ki.add_argument("--force", action="store_true")
    ks = ksub.add_parser("search")
    ks.add_argument("query")
    ks.add_argument("--mode", choices=["text", "vector", "hybrid"], default="hybrid")
    ks.add_argument("--limit", type=int, default=8)
    ks.add_argument("--model", default="bge-m3")
    ksub.add_parser("stats")

    sub.add_parser("self-test")
    return p


def main():
    args = build_parser().parse_args()
    if args.cmd == "self-test":
        self_test()
        return
    if args.cmd == "setup" and not args.db and not os.environ.get("MOTION_REGISTRY_DB"):
        args.db = str(Path(args.root).expanduser().resolve() / ".motion" / "registry.db")
    # Reads open mode=ro: no DDL, no seed, no transaction, and data_version is untouched.
    readonly = (args.cmd == "status"
                or (args.cmd == "film" and args.film_cmd == "show")
                or (args.cmd == "doc" and args.doc_cmd in ("get", "list", "export")))
    conn = connect(args.db or default_db(), readonly=readonly)
    handler = {
        "init": cmd_init,
        "project": lambda c, a: cmd_project_add(c, a) if a.project_cmd == "add" else cmd_project_list(c, a),
        "film": lambda c, a: (cmd_film_add(c, a) if a.film_cmd == "add"
                              else cmd_film_show(c, a) if a.film_cmd == "show"
                              else cmd_film_sync(c, a)),
        "review": cmd_review_add,
        "deliver": cmd_deliver,
        "run": cmd_run,
        "status": cmd_status,
        "publication": cmd_publication,
        "import-series": cmd_import_series,
        "import-deliveries": cmd_import_deliveries,
        "doc": cmd_doc,
        "schema": cmd_schema,
        "setup": cmd_setup,
        "plan": cmd_plan,
        "pdoc": cmd_pdoc,
        "backup": cmd_backup,
        "compress": cmd_compress,
        "kb": cmd_kb,
    }[args.cmd]
    if readonly or args.cmd in ("backup", "compress", "kb"):
        # VACUUM cannot run inside a transaction; kb index checkpoints per source.
        handler(conn, args)
    else:
        # IMMEDIATE from the outer transaction: a writer that finds the database
        # locked retries before it reads, so two producers cannot both insert
        # version 1. A nested doc_put joins this transaction instead of opening
        # its own (BEGIN IMMEDIATE inside a deferred one would never run).
        with SqliteStore(conn).transaction(immediate=True):
            handler(conn, args)


if __name__ == "__main__":
    main()
