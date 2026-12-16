# Pipeline retrospective — Season 3

What the Season 3 run (26 episodes / 52 films, 2026-12-15/16) exposed in the
kit and the production pipeline, with the evidence and the changes that would
have prevented each failure. The series shipped, but several defects were
found by hand after delivery; this is the list to fix before the next season.

## Executive summary

Five systemic causes explain almost every incident:

1. **False freshness.** The renderer and the producer infer "this is current"
   from a global hash or from a file existing, not from the content that made
   the artifact. This produced the E16 splice and the re-delivery churn.
2. **Reviews are not evidence-bound.** A fresh reviewer re-samples and can
   flip FIX/BLOCK to SHIP without a build change; nobody listens to audio.
3. **No preflight or budget.** Disk, projected duration, TTS size and STT
   reliability are discovered after spending the work.
4. **SQLite treated as a shared write service.** Every command opened a write
   transaction; two producers collided.
5. **Claims are not machine-checked.** Language, fact status and promise
   consistency were verified by eye, after render.

## P0 — correctness

### 1. `--only` blesses segments it did not render
`render.mjs` writes the new global source hash onto every existing segment
outside the `--only` range (`kit/tools/render.mjs:328`). A retime or voice
change moves scenes in later segments; the stamps are false and the next
render reuses a mixed generation. E16 r2 re-rendered only 56–64 and 72–80 and
delivered a picture spliced from ~60 s (`series-work/pairs/E16-r2.json`,
`repair-e16-render.md`); E07 r2 and E08 ES show the same class.

**Fix:** per-segment cache keys in `kit/tools/cache.mjs` — hash only the shots
and voice timings overlapping that segment, plus the renderer/look. Delete the
blanket blessing; `--only` stamps only the segments it wrote. Refuse to concat
when any `seg-*.sha` differs, naming the stale segments. Tests: change a shot
at 60 s, render `--only 60-64`, assert 0–14 keep the old key and a full run
re-renders exactly the affected segments.

### 2. Producer resume is path-existence based; delivery reuses in-place encodes
`produce-s3.py:68-72` skips render if the master exists and deletes the whole
segment cache when `picture.mp4` is missing. `deliver-s3.py:60-65` reuses
share/music by `exists()`; a killed ffmpeg leaves a truncated MP4 (the B09 ES
ENOSPC case in `/tmp/produce-b09-es.log`) that the next run copies to Dropbox.

**Fix:** always call the renderer and let it no-op on an unchanged source;
never wipe the cache; encode share/music to `.part` and rename after a probe;
key the delivery skip on a content hash stored in the delivery row.

### 3. Review verdicts are re-rolled on unchanged content
B18 EN went BLOCK → SHIP and B20 EN FIX → FIX → SHIP with the flagged content
unchanged; the reviewer saw ~27 stills for ~100 shots and graded against the
builder's own fact sheet.

**Fix:** add `storyboard_sha256`, `master_sha256`, `prompt_sha256` and
`sampled_shots` to `reviews`; a SHIP requires hashes that differ from the
earlier FIX/BLOCK for the same film, and `deliver` requires the latest SHIP
hashes to equal the current storyboard/master. Sample every fact- or
number-bearing shot (or one legible sheet per act). Add a human `listen`
review kind (timestamp, pass/fail) before publishing.

### 4. Language and claims are not enforced
The cost row carried the opposite language in 18 B13–B21 boards (112 cells
repaired by hand); 19 of 142 films had registry/source divergence; B17
promised three contracts while its own fact says two active plus one dormant;
B08 spoke "proven" over a red self-test.

**Fix:** a language gate in `storyboard-gate.mjs` (EN/ES stopword check over
voice, caption and every visual string), a `status: active|dormant|conflict`
field on facts, a gate rule that a promise may not count a dormant/conflict
fact, and a `pass|fail|known_gap` status that a "proves/pass" line must match.
Make the numbers gate an error for any number-bearing shot (voice, caption and
visual), not a warning.

### 5. TTS cap and STT timeouts are silent quality failures
Vertex returned exactly 655.05 s / 10,482,092 bytes three times for B07 ES; the
pipeline accepted it. 36 of 48 Season 3 films shipped with estimated word
times after STT timeouts.

**Fix:** in `voice.mjs`, fail when the take is ≥640 s or ≥10 MiB, or when
duration is <80% of the words/wpm estimate, and run the chunk-per-act path
automatically (now in `series-work/season-3/take-chunked.mjs`); store
`{chunks, joins}` in the take. Retry STT per 20–30 s chunk with backoff,
persist partial words, and require an explicit `--accept-estimate` recorded in
the review/delivery gate.

### 6. Every registry command writes; two producers collide
`connect()` ran DDL + seed on every invocation, so `doc list` changed
`PRAGMA data_version`; with the 5 s busy timeout, two producers hit
`database is locked` (`produce-series-s3-e21-es.log`). The later 60 s timeout
only hides the churn.

**Fix:** migrate/seed only when `user_version < SCHEMA_VERSION`; add a
read-only URI for `doc get/list/export/status`; set `busy_timeout` before
`journal_mode`; retry `SQLITE_BUSY` in `tx()` with backoff; `doc put` is
idempotent, so retry is safe. Test: a read under a held write lock returns
without waiting and does not change `data_version`.

### 7. No disk preflight; the pipeline retains too much
One 5–7 min film needs ~8 GB; the disk hit 6.3 GiB and `mix.py` died with
ENOSPC after the render. 25 segment dirs kept 26 GB; delivered films kept
47.6 GB of near-duplicate music-only; `mix.py` leaves a `.mix.wav` of the
whole film.

**Fix:** preflight `free >= max(8 GB, 4 MB/s × duration + 2 GB)` before each
render/batch; delete `.mix.wav` after encoding; prune segments/sheets/backups
after a SHIP delivery (`--keep-cache` to opt out); encode music-only at the
share bitrate or generate it on demand; store a delivery hash.

## P1 — quality and operations

- **Duration budget not enforced.** B15 ES 456 s and B20 ES 467 s shipped
  against a 420 s target. Preflight `projected_s = words / measured_wpm` and
  require an explicit waiver in the DB if the target is soft.
- **check.mjs is too slow.** `-count_frames` on every probe costs minutes
  (162 s for a 467 s film); 57 watchdog kills. Use the container's
  `nb_frames`, one probe, `-vn` for ebur128, one decode pass, and stream output
  to `check.txt`.
- **Two kit checkouts.** The producer mixed a newer tool layer with an older
  workspace; the renderer was not in the cache key. Resolve tools through one
  `MOTION_KIT`/symlink and assert kit version/md5 in `doctor`/`produce`.
- **Review sampling.** Require coverage of every fact/number shot, not 27
  stills for 100 shots.
- **Publication state.** `shipped` means "copied to Dropbox"; add a
  `publications` table (platform, URL, published_at) and generate
  `UPLOAD-READY.md` from the DB instead of editing markdown.
- **Knowledge base disconnected.** The `kb` port works, but the registry has
  zero knowledge sources and only markdown is chunked. Decide source lookup or
  film search; migrate or archive the prototype.

## P2 — hygiene

- Sweep the language gate over all 142 films to find residues.
- Delivery rows should carry `master_sha256`, `bytes`, `duration_s`,
  `storyboard_sha256` and `review_id`; pair JSON master paths must point at the
  delivered copy.
- `batch-voice` should reject takes outside 0.85–1.15× the script estimate or
  agreement <0.8 without an explicit flag.
- Review once per build; a new round requires a changed storyboard/voice
  version, not a re-roll.

## Root causes

1. **False freshness** — global hash + path existence instead of per-artifact
   content keys.
2. **Reviews without evidence** — no hashes, no coverage, no listening.
3. **No preflight** — capacity, duration and provider limits discovered late.
4. **Single-writer SQLite misused** — DDL/seeds on every command.
5. **Claims not machine-checked** — language, fact status and promise counts
   left to human review.

## Suggested order

1. Per-segment cache keys + concat guard (P0.1).
2. Producer always-render + atomic encodes + delivery hashes (P0.2).
3. Registry read-only/migration/retry (P0.3).
4. Disk + duration + TTS-size preflight; prune policy (P0.7, P1).
5. Review hashes/coverage/listen gate (P0.3, P1).
6. Language/fact/numbers gates (P0.4).
7. check.mjs fast path, single kit resolution, publications table, kb
   integration (P1).

## Already done, do not redo

- Hexagonal layers (`kit/data`, `kit/domain`) with all SQL in the data layer.
- zlib document storage + VACUUM (123.7 MB → 9.3 MB at migration; now ~15 MB).
- Plan and project documents in SQLite (`plan_episodes`,
  `project_documents`); `pdoc import` captures the old markdown/JSON.
- Knowledge ports + `kb index/search/stats` with bge-m3; FTS5 hybrid search.
- Cost-row repair: 112 cells across 18 boards, DB and delivered sources
  synchronized; B07 ES produced with a chunked take; B01–B21 complete.
