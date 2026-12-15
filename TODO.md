# TODO — motion-educator improvements

Working list for making the kit easier to change without changing what it
renders. Order is priority: **P0** correctness and contracts, **P1**
maintainability, **P2** developer experience, **P3** release hygiene.

Ground rule: every item that touches the engine or a tool must leave the
existing example films byte-comparable at the still level (`lookmatch.mjs`,
`--stills`) and keep `npm test` green.

## P0 — Registry: database as the source of truth

Done:

- [x] SQLite registry (`kit/tools/registry.py`): projects, films, reviews,
  deliveries, runs.
- [x] Versioned `documents` table for `storyboard`, `cues`, `voice`, `words`
  and `take`, with an append-only history and `current_documents` view.
- [x] Transactions on every command (`BEGIN`, `BEGIN IMMEDIATE` for document
  writes, nested calls join) and optimistic locking via `--expect-version`.
- [x] `doc get/put/list/import/export/verify`; the 38 series films imported
  (190 documents) and verified hash-for-hash.
- [x] `setup` creates the workspace, the local `.motion/registry.db` and,
  with `--create-repo`, the private GitHub repository.

Remaining:

- [x] **Port `storyboard.mjs`** to read the storyboard with `doc get`; the
  gate also passes on a DB-only film with no `storyboard.json` on disk.
- [x] **Port `make.mjs`, `check.mjs`, `social.mjs`, `lookmatch.mjs` and
  `music.mjs`** to the same reader; `make` imports edited files first.
- [x] **Port `render.mjs`**: the cache fingerprint uses the storyboard
  document version, and the HTTP server answers `/storyboard.json` from the
  database so the browser never reads the file.
- [x] **Port `voice.mjs`**: storyboard, voice, words and take are documents;
  `--retime` is a document write.
- [x] **Port `mix.py`** to read `cues` and the storyboard document, with a
  file fallback for films outside a project.
- [x] **Port `new.mjs`** to register and import the scaffolded film.
- [x] `film add` + `doc put` create a film without any JSON on disk.
- [x] **Port the series builders** (`motion-films/series-work/build-eNN.py`)
  to `doc put`; all 19 storyboard builders and 20 cue builders now read and
  write documents through `series-work/registry_doc.py`. Rehearsed on a copy of
  the project database: every document validates; e19 matches exactly, and the
  five pre-existing builder/series deltas are noted in that repo's README.
- [x] **Stop the dual write** in `store.putDoc` and remove the JSON exports
  from film folders; keep `doc export` only for external tools and delivery.
  `store.putDoc` writes the database only; the 190 JSON exports (five kinds
  across 38 series films) are deleted, all documents validate and verify, and
  delivery scripts export them on demand.
- [x] `registry.py backup` (`VACUUM INTO`) before migrations and before
  committing the database.
- [x] Commit `.motion/registry.db` to the project's private repository; on a
  fresh clone, `project add` re-registers the root path.

## P0 — Contracts

- [x] **One schema per contract, in SQLite.** The `schemas` table holds one
  versioned body per kind (`storyboard`, `cues`, `voice`, `words`, `take`,
  `template`) and `current_schemas` points at the newest. No schema file is
  read at runtime; `schema put` adds a version.
- [x] **Fail at the gate, not at render.** `doc put` validates against the
  current schema before writing, naming the kind and the JSON path;
  `doc validate` re-checks what is stored. The 190 series documents pass.
- [x] **Template validation at render time.** `schema validate template` checks
  the asset against the schema in SQLite; `render.mjs` refuses to render and
  `check.mjs` sets a failing exit code when `templates/<key>/template.json`
  does not match.
- [x] **Document the contracts.** `docs/registry.md` covers the document
  kinds, the schema table and the commands.
- [x] **Single source for the numbers gate.** `storyboard-gate.mjs` reads the
  number tokens in a caption, requires the shot to cite a fact (error), and
  warns when no cited claim carries the number. Claims may state it in words
  or with a thousands separator. The 38 series films keep 0 errors.

## P0 — Tests

- [x] **Unit tests, stdlib only**: `kit/tools/test_registry.py` (unittest, 11
  tests: validation, document versions, expect-version, transaction rollback,
  schema versions) and `kit/tools/test_store.mjs` (node:test: a document
  round-trips through a project database and a schema rejection never lands
  in a file).
- [x] **`npm run test:unit`** and a CI step before the smoke render.
- [x] **Schema rejection tests**: a malformed storyboard is refused with the
  JSON path.
- [x] **Examples stay valid**: the smoke test runs the storyboard gate over
  every `examples/*/storyboard.json`.
- [x] **Gate, cache and retime unit tests**: `storyboard-gate.mjs`,
  `cache.mjs` and `audio/timeline.mjs` are the pure functions; `test_gate.mjs`
  has one fixture per rule, `test_cache.mjs` the key matrix, `test_timeline.mjs`
  the cut arithmetic and `test_cues.py` the cue placement window.

## P1 — Types and API

- [x] **JSDoc typedefs** for `Shot`, `Storyboard`, `CueSheet`, `VoicePlan`
  and the `createFilm()` return value in `kit/engine/motion.js`; `store.mjs`
  annotates every exported reader/writer.
- [ ] **Optional `tsc --noEmit`** in CI (no build, no emit): type-check the
  `.mjs` with `checkJs` against the JSDoc. Skipped: the repo has no TypeScript
  compiler and adding one is a new dependency; the typedefs are documentation
  until a check is installed.
- [x] **Document `createFilm()`** in `references/engine.md`: the helper table
  and "Rules that keep a film seekable" already cover `scene`, `typeIn`,
  `split`, `each`, `finish` and the no-clock/no-CSS-animation/no-rAF rule.

## P1 — Godfiles and cohesion

- [x] **Split `kit/engine/tissue3d.js` (2,371 lines)** into
  `tissue/topology.js`, `tissue/geometry.js`, `tissue/materials.js` and
  `tissue/levels.js`; `tissue3d.js` is the 82-line index. A muscle still and a
  sarcomere still are byte-identical before and after; all six builders build;
  lookmatch passes.
- [x] **Review `kit/engine/parts3d.js` (736)** for material-recipe extraction:
  reviewed, not split. `M.*` is the recipe table and `P.*` the parts; moving
  either into another module would add a dependency between them without
  changing a call site.
- [x] **Keep `motion.js` a facade.** It is 602 lines including the JSDoc
  typedefs; the logic is still the facade (one timeline and the helpers), so no
  scene group was extracted. If a helper group grows, put it in
  `kit/engine/scene/`.
- [x] **Shared CLI parsing.** `kit/tools/cli.mjs` gives `args`, `has`, `flag` and
  `positional`; the repeated `process.argv.slice(2)`/`flag` block is gone from
  render, storyboard, make, social, check, lookmatch, voice and music. The
  tools with a genuinely different grammar (reference, new, farm, anatomy)
  keep their own parsers. Flags and usage text are unchanged.

## P1 — Series production (outside this repo)

- [ ] The per-episode builders live in `motion-films/series-work/` (~13.3k
  lines of Python, 57 scripts) and repeat `title`, `label`, `panel`, `card`,
  `chip`, `line` helpers. Extract `series_lib.py` and move the episode data
  to YAML/JSON, one generic builder. This is the largest modification cost at
  series scale; link this TODO from that repo. **Deferred:** the production
  repo was in scope only for porting the builders to `doc put`; this refactor
  would touch every series builder and was not attempted.
- [x] Keep the contract between Python and JS explicit — it is now the
  documents, not files: builders call `doc get`/`doc put` through
  `series-work/registry_doc.py` and never import kit internals; JSON is
  written only as a delivery export.

## P2 — Documentation

- [x] `docs/architecture.md`: layers (data / engine / pipeline / audio), the
  single paused timeline, the 4-second segment cache, the file layout of a
  film, and where each tool sits.
- [x] `README.md`: added "Repository layout" and "Modifying the kit" sections;
  both link this TODO and the architecture/contracts docs.
- [x] `THIRD_PARTY_NOTICES.md`: BodyParts3D (CC BY 4.0), reanimate (MIT),
  three.js, GSAP (its own no-charge licence, not MIT), fontsource fonts
  (OFL-1.1), Okabe-Ito (design reference only; no palette data bundled),
  Mixkit, NASA and ElevenLabs, verified against the installed packages.
- [x] Document the fork relationship and upstream sync policy
  (`origin` Facta-Dev, `upstream` zeative) in `README.md`.

## P2 — Tooling and DX

- [x] `package.json`: `version` 1.0.0, `engines` node >= 22, and the
  `test:unit` script (the lockfile root matches).
- [x] `doctor.mjs`: Node 22, FFmpeg plus x264/AAC/MP3/ebur128, Playwright
  Chromium/WebGL2, Python numpy, every package in `package.json` (fonts
  included); each failure prints a fix command.
- [x] `make.mjs --dry-run`: prints the seven steps and their exact commands
  without syncing, importing or running anything.
- [x] `render.mjs --cache-report`: reads `source-<fps>.meta` and prints, per
  segment, reuse or the component that changed (`engine changed`, `--force`,
  `segment file missing`, ...).
- [ ] Consider content-addressed segment filenames (hash in the name) so a
  stale segment cannot be reused after a partial render. Not done: `list.txt`,
  `--only`, the per-segment `.sha` and resume are all keyed by segment index;
  hash names would need an index-to-file map and would orphan old segments.
  The per-segment stamp already prevents a stale file from being reused.

## P2 — Quality gates

- [x] `check.mjs`: `layout.mjs` seeks the page at 25% and 75% of every shot
  and reports captions, panels, rows, cards and table cells that are clipped
  (`scrollWidth/Height`) or outside the frame; check exits 1 on a finding.
- [x] `storyboard.mjs`: warns when a `screen` note exceeds 600 characters
  (480 in portrait), a cheap pre-render hint alongside the layout probe.
- [x] Add a `--why` mode to the gate: every warning prints its rule, its
  shot (or `storyboard`/`script`) and the shot's timings, text lengths and
  frame count (or the document's facts/acts/frames/duration).

## P3 — Release hygiene

- [x] Tag kit versions (`v1.x`) and keep a `CHANGELOG.md`; the kit is consumed
  as a skill, so an install pin needs a version to pin to. `v1.0.0` is tagged
  on the release commit.
- [x] Decide the upstream policy: generic kit changes go to
  `zeative/motion-educator`; production data, series builders, private paths
  and delivery notes stay on `Facta-Dev`. The sync commands are in `README.md`.

## Definition of done for P0 (met)

- A malformed `cues.json` fails the storyboard gate with its JSON path
  (`cues.events[0].t`), covered by the smoke test.
- The same schema body is read by JS and Python from SQLite (no second copy);
  JS calls `registry.py schema validate`.
- `npm run test:unit` covers the gate (one fixture per rule), the cache key,
  the retime arithmetic and the cue window.
- CI (`.github/workflows/test.yml`) runs the unit tests and the doctor before
  the smoke render, which includes schema rejections and the example gate.
