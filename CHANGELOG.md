# Changelog

All notable changes to the kit. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions are
[semver](https://semver.org/). The kit is consumed as a skill/workspace copy,
so a version is the pin: `v1.0.0` is the first tagged release.

## [1.0.1] - 2026-12-15

### Added

- The storyboard gate validates an existing `cues` document against the
  `cues` schema and reports the failing JSON path before a render.
- `kit/audio/cues.py` is the cue placement window as a pure function, with
  `kit/tools/test_cues.py` (start/peak/end alignment, clipping at both ends).

### Changed

- The P0 definition of done is met: the malformed-cue smoke test, the shared
  schema body, gate/cache/retime/cue-window unit coverage and the CI order are
  all in place.

## [1.0.0] - 2026-12-15

### Added

- **SQLite registry as the source of truth** (`kit/tools/registry.py`):
  projects, films, reviews, deliveries, runs, append-only document versions
  (`storyboard`, `cues`, `voice`, `words`, `take`) and versioned contract
  schemas in `schemas`/`current_schemas`. One transaction per command,
  `--expect-version` optimistic locking, `doc get/put/list/import/export/
  verify/validate`, `schema list/get/put/validate`, `backup` (`VACUUM INTO`,
  also run before a schema migration), and `setup` for a workspace + private
  repo.
- **`docs/architecture.md`** (layers, one paused timeline, the 4-second
  segment cache, film layout, tool map) and **`docs/contracts.md`** (document
  kinds, validator subset, every command, the numbers gate).
- **`THIRD_PARTY_NOTICES.md`**, verified against the installed packages and
  the repository: GSAP's own licence (not MIT), three.js, fontsource (OFL),
  reanimate, BodyParts3D (CC BY 4.0), Mixkit, NASA and ElevenLabs.
- **Unit tests with no build step**: `test_gate.mjs` (one failing fixture per
  storyboard rule), `test_cache.mjs` (the segment key matrix), `test_timeline.mjs`
  (the cut arithmetic), `test_template.mjs`, `test_cli.mjs`, plus the existing
  `test_registry.py` and `test_store.mjs`. `npm run test:unit` runs them.
- **Template validation at render time**: `schema validate template` checks
  `templates/<key>/template.json`; `render.mjs` refuses a mismatched template
  and `check.mjs` exits non-zero.
- **The numbers gate in one place**: a caption or spoken line with a number
  must cite a fact (error); a caption's number should appear in the cited
  claim (warning, with words and thousands separators understood).
- **`render.mjs --cache-report`**: per segment, reuse or the component that
  changed, from `source-<fps>.meta`.
- **`check.mjs` layout probe** (`layout.mjs`): measures captions, panels,
  rows, cards and table cells in Playwright at key shots and fails on clipping
  or a box outside the frame.
- **`storyboard.mjs --why`** and a screen-note budget warning.
- **`make.mjs --dry-run`**.
- **`doctor.mjs`** now checks Node 22, the FFmpeg encoders (x264, AAC, MP3)
  and ebur128, Playwright Chromium/WebGL2, numpy and every package in
  `package.json`, each with its fix command.
- **Shared CLI reader** (`kit/tools/cli.mjs`).
- **JSDoc types** for `Shot`, `Storyboard`, `CueSheet`, `VoicePlan` and the
  `createFilm()` return; `store.mjs` is annotated.
- **README**: repository layout, modifying the kit, fork/upstream policy.

### Changed

- All kit readers use `doc get` through `kit/tools/store.mjs` (or the same
  lookup in `mix.py`). `render.mjs` serves `/storyboard.json` and
  `/voice/voice.json` from the documents.
- `store.putDoc` no longer refreshes a JSON compatibility file after a
  successful database write; the file remains only as the fallback for a film
  outside a project. `doc export` is the one way to materialise exports.
- The segment cache keys on both the storyboard and voice document versions.
- `kit/engine/tissue3d.js` is a thin index over `kit/engine/tissue/`
  (`topology`, `geometry`, `materials`, `levels`); a muscle still and a
  sarcomere still were byte-identical before and after the split.
- `package.json` is `1.0.0` and requires Node `>=22`.

### Removed

- The 190 JSON document exports (`storyboard.json`, `cues.json`,
  `voice/voice.json`, `voice/words.json`, `voice/take.json`) from the 38
  series film folders in the private `motion-films` repository, after every
  document validated and verified. The series builders write through
  `doc put`; delivery exports on demand.

### Fixed

- Gate, cache and retime behaviour is covered by unit tests before further
  changes; the series films keep 0 gate errors.

### Known limits

- Content-addressed segment names are not used: `list.txt`, `--only` and
  resume are keyed by segment index, and the per-segment `.sha` already
  prevents a stale segment from being reused.
- `tsc --noEmit` is not wired: the repository has no TypeScript compiler and
  the JSDoc types are documentation until one is added.
- The private series builders have five reviewed differences from the
  delivered documents (listed in that repository's README); the database is
  authoritative and a builder run must be compared with `doc get` first.

[1.0.1]: https://github.com/Facta-Dev/motion-educator/releases/tag/v1.0.1
[1.0.0]: https://github.com/Facta-Dev/motion-educator/releases/tag/v1.0.0
