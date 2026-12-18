# Architecture

The kit is four layers with one contract between them: the film's documents in
SQLite. Nothing downstream invents a time or a word; every layer reads the
same document.

```
documents (SQLite)  ->  engine (browser)  ->  renderer (Playwright/FFmpeg)
        ^                                          |
        |                                          v
   tools + audio  <----------------------------  out/ (media)
```

## 0. The registry: ports and adapters

The registry is hexagonal, so every caller can use it without knowing SQL:

```
kit/tools/registry.py     CLI adapter: argparse, composition root, output strings
          |
          v
kit/domain/services.py    application services (film sync, documents, plans, ...)
kit/domain/knowledge.py   knowledge base: chunking, incremental index, hybrid search
kit/domain/ports.py       Protocols: ProjectRepository, FilmRepository,
                          DocumentRepository, SchemaRepository, PlanRepository,
                          ProjectDocumentRepository, ReviewRepository,
                          DeliveryRepository, RunRepository, KnowledgeRepository,
                          EmbeddingProvider, UnitOfWork
          ^
          |  implemented structurally by
kit/data/sqlite.py        SqliteStore: every query; connect/tx/default_db
kit/data/schema.sql       all DDL and the current_* views (user_version = 8)
kit/data/ollama.py        OllamaEmbeddings: POST /api/embed, L2-normalized
kit/data/seed.py          built-in schemas and the season-3 plan seed
```

**Rule: no SQL outside `kit/data`.**

```sh
grep -nE '\b(SELECT|INSERT|UPDATE|DELETE|CREATE TABLE|PRAGMA)\b' \
  kit/tools/registry.py kit/domain/*.py    # must print nothing
```

Services depend on the Protocols, never on `sqlite3`; the CLI owns every
help text and output string. `registry.py` re-exports the old names
(`connect`, `tx`, `default_db`, `current_doc`, `film_row`, `doc_put_raw`,
`pdoc_put_raw`, `validate`, `read_film`, `validate_doc`, `_doc_import`,
`backup_db`) as thin wrappers over `kit/data` and `kit/domain`, so `mix.py`
and `test_registry.py` keep working unchanged.

## 1. Documents: the data layer

`.motion/registry.db` (project) or `~/.motion-educator/registry.db` holds:

- `documents` — append-only versions of `storyboard`, `cues`, `voice`,
  `words` and `take`, with `current_documents` pointing at the newest;
- `schemas` + `current_schemas` — one versioned JSON schema per kind,
  including `template` for `templates/<key>/template.json`;
- portfolio tables (`projects`, `films`, `reviews`, `deliveries`, `runs`);
- the season plan (`plan_episodes`) and project-level data
  (`project_documents` + `current_project_documents`).

`SqliteStore` (`kit/data/sqlite.py`) is the only writer, reached through
`kit/domain/services.py`. Every command runs in one transaction; document
writes use `BEGIN IMMEDIATE` and `--expect-version` as an optimistic lock.
`doc put` validates against the current schema before it writes.
`kit/tools/store.mjs` is the JavaScript reader
(`getDoc`/`getDocMeta`/`putDoc`/`validateDoc`); `mix.py` uses the same lookup.
A film outside any project still falls back to its JSON file, which is what
lets the smoke test and a freshly scaffolded film work before registration.

Document bodies are stored zlib-compressed (`encoding = 'zlib'`); the sha256
is over the plaintext body, so hashes, versions and `doc verify` stay stable.
Readers decompress in `SqliteStore`, and `connect()` migrates a version-5
database in place. See [registry.md](registry.md#storage-layout-and-compression).

Compatibility exports are not sources: `doc export` writes one when an
external tool needs a file, and delivery scripts call
`series-work/registry_doc.export_all()`.

## 2. Engine: the browser layer

`kit/engine/motion.js` is the facade. `createFilm({ storyboard })`:

1. applies the visual template (`look.js`: stage, type, palette, stepped
   frame rate) before anything is drawn;
2. waits for `document.fonts.ready`;
3. builds one paused GSAP timeline, `tl`;
4. returns the shot map (`shots[id] = { ...shot, dur }`), the frame size, the
   stage light, the caption/chapter builders and `each()`.

One paused timeline is the only clock. `window.__seek(t)` sets `tl.time(t)`
and draws a frame: every `each()` job runs with that time, the backdrop
renders, then the after-jobs (caption plate luminance) run. `render.mjs`
seeks frame by frame in time order, so a frame never depends on the order in
which frames were drawn.

Rules that keep a film seekable (enforced by review, checked by the gate):

- no wall clock, `setTimeout`, `requestAnimationFrame`, CSS animation or
  unseeded `Math.random` (the injected clock seeds it and can virtualise all
  of those);
- anything GSAP cannot tween exactly keeps its value in a plain state object
  and draws it in `film.each()`;
- `fromTo()` on a property an earlier tween animates passes
  `immediateRender: false`;
- assets load before `film.finish()`.

3D is `stage3d.js` (renderer, studio light, directed camera, pins, cutaways),
`parts3d.js` (materials, primitives, ready-made parts) and `tissue3d.js`
(the scale ladder, split into `tissue/topology.js`, `geometry.js`,
`materials.js`, `levels.js`). `body3d.js` loads a BodyParts3D `.glb` and
poses it at joints. `look.js` owns the template palette and the stepped time.

## 3. Pipeline: the tools layer

```
new.mjs        scaffold a workspace/film, register it, import its documents
storyboard.mjs gate + board (storyboard-gate.mjs is the pure rule set)
make.mjs       storyboard -> voice -> render -> mix -> check -> share -> social
render.mjs     Playwright seeks tl; FFmpeg encodes 4 s segments
check.mjs      contact sheets, loop seam, frozen time, loudness, lookmatch
social.mjs     posts/calendar from the same storyboard
lookmatch.mjs  a still's palette/line/grain against the template's golden
```

`new.mjs` copies `kit/` and `templates/` into the workspace, so a film's pages
load the engine from the workspace (`../../kit/...`). `render.mjs` finds that
workspace by walking up for `kit/engine/motion.js`, serves the film over a
local HTTP server, and answers `/storyboard.json` and `/voice/voice.json`
from the documents.

Shared plumbing: `store.mjs` (documents), `cache.mjs` (per-segment key),
`template.mjs` (template lookup + schema check), `cli.mjs` (flags and the
positional film), `test_registry.py` / `test_*.mjs` (unit tests).

**One kit resolution.** `MOTION_KIT` names the skill's kit; `store.mjs` calls
that kit's `registry.py` instead of a workspace copy. The film's page still
loads the workspace `kit/engine`, so the two must be the same checkout:
`doctor.mjs` prints the kit version and an md5 of the tool layer and fails when
a named `MOTION_KIT` does not match the workspace.

## 4. Audio: the sound layer

`kit/audio/voice.mjs` performs one take (`--script` for a person or a speech
connector, `--generate` for ElevenLabs/Vertex) and aligns the heard words to
the written ones (`timeline.mjs` does the cut arithmetic as pure functions).
A take is refused when it reaches the provider's cap (640 s or 10 MiB) or runs
under 80% of the words/measured-wpm estimate. On Vertex, `--generate --vertex
--chunk-acts` performs a long script a few acts at a time, joins the chunks
with small silences and records `{chunks, joins}` in the take, so no take is
truncated at the cap. Speech-to-Text runs per 25 s chunk with retry and keeps
partial words on failure; `--estimate-words` needs `--accept-estimate`, which
is recorded in the voice document. `--retime` writes the shot times into the
storyboard document and the cut into the voice document. `mix.py` reads the
`cues` and `storyboard` documents, lays music, effects and voice at measured
levels, and writes the mixed film. `music.mjs` composes a bed; `foley.py` helps
place effects.

## The 4-second segment cache

`render.mjs` cuts the picture into 4-second segments (`--segment`), each its
own MP4 that starts on a keyframe. The key (`cache.mjs`) is computed **per
segment** from only the inputs that affect it:

- every file in the film folder except `out/`, `storyboard/`,
  `node_modules/`, `cues.*`, `storyboard.json`, `storyboard.html`, `.mp3`,
  `.wav`, `.py` and dotfiles (the film's renderer);
- `kit/engine/`, `kit/css/` and `templates/<key>/` (the renderer, the look and
  the template);
- the storyboard shots that overlap `[i×segment, (i+1)×segment)` and the voice
  timings (`lines`/`pieces`) of those shots;
- `WxH@fps/segment` and `--raw`.

A shot changed at 60 s therefore invalidates the segments that show it and
leaves the first minute alone. Each finished segment writes `<segment>.sha`
with its own key, so an interrupted render resumes where it stopped. `--only
12-16` renders the touching segments and stamps only those; it never blesses a
segment it did not draw. Before concatenating, the renderer compares every
`seg-*.sha` with the current key and refuses to concat when any differs,
naming the stale segments: a fix that retimes later scenes cannot ship a
picture spliced from two generations. A whole-render `source-<fps>.sha` is
still written for `--cache-report`; it no longer substitutes for per-segment
evidence. `--force` ignores the stamps. A change to the cue sheet or a
delivery export costs no rendering.

The final picture is the concatenation of the segment files, with the
template's finishing pass (bloom and grain) applied before encoding.

## A film's files

```
films/NAME/
  index.html          page, import map, GSAP
  film.js             createFilm(), scenes, timeline tweens
  film.css            film-specific styling (tokens live in kit/css)
  voice/take.mp3      the performed narration (audio, not a document)
  social/             drafts from social.mjs
  source/             delivery copies and review artifacts
  out/                picture.mp4, segments/, stills/, sheets/, check.txt
  storyboard.html     the board the gate writes
```

The `storyboard`, `cues`, `voice`, `words` and `take` JSON files are not part
of the folder for a registered series film; they live in `.motion/registry.db`.
A film outside a project may still keep them as its only store.

## Determinism

- The page clock is seeded; with `"clock": "virtual"` it also virtualises
  timers, rAF, CSS/Web Animations, `<video>` and `Date`.
- Fonts are awaited before the first frame.
- Frames are captured as near-lossless JPEG over the DevTools protocol and
  encoded with fixed `libx264` settings.
- The segment key is a content hash, so the same inputs give the same
  segments; `--stills` seeks in time order and applies the same finishing
  pass.

## Where to change what

| Change | File |
| --- | --- |
| A gate rule | `kit/tools/storyboard-gate.mjs` (+ a fixture in `test_gate.mjs`) |
| A segment input | `kit/tools/cache.mjs` (+ `test_cache.mjs`) |
| The cut arithmetic | `kit/audio/timeline.mjs` (+ `test_timeline.mjs`) |
| A document shape | `registry.py schema put KIND --file schema.json`, then `doc validate` |
| A registry query | `SqliteStore` in `kit/data/sqlite.py` (or `schema.sql`); never in the CLI |
| A registry rule | `kit/domain/services.py`, behind a port in `kit/domain/ports.py` |
| A CLI output string | `kit/tools/registry.py` (the only place that prints) |
| Storage encoding | `kit/data/sqlite.py` + `schema.sql` (+ a migration in `connect`) |
| A helper the film calls | `kit/engine/motion.js` (keep it a facade) |
| A template's look | `templates/<key>/template.json` + `look.css` + golden stills (`lookmatch.mjs`) |
| A CLI flag | the tool's own usage comment and `cli.mjs` |
