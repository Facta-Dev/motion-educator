# Contracts

A film is described by five versioned documents in SQLite, plus one kit asset
schema. The schema bodies live in the `schemas` table; `current_schemas`
points at the newest version per kind. No schema file is read at runtime.
`kit/tools/registry.py` validates before every write and can re-check what is
stored.

| Kind | What it describes | Stored as | Required by the schema |
| --- | --- | --- | --- |
| `storyboard` | the film: metadata, facts, acts, shots, frames | JSON object | `title`, `shots`; each shot `id`, `type`, `start`, `end` |
| `cues` | sound events and the music bed in film time | JSON object | `events` array; each event `t`, `file` |
| `voice` | the take, aligned words and the cut | JSON object | `version` |
| `words` | the word times heard in the take | JSON object | `words` array; each word `text`, `start`, `end` |
| `take` | what a generated take was performed from | JSON object | `sha`, `model`, `voice` |
| `template` | a visual template (`templates/<key>/template.json`) | JSON object | `key`, `name`, `version` |

The current bodies are in `BUILTIN_SCHEMAS` in `kit/tools/registry.py`; the
database is seeded on first connect and `schema put` adds a version. The
validator supports the subset the kit uses:

- `type` (a string or a list of strings), `enum`, `required`, `properties`;
- `items`, `minItems`, `minimum`, `maximum`, `pattern`.

It reports the JSON path of every failure (`storyboard.shots[3].type: must be
one of [...]`). `doc put` refuses the write; `doc validate` re-checks the
current documents; `schema validate KIND [--file PATH]` checks an arbitrary
body (used by `render.mjs`/`check.mjs` for template assets and by
`storyboard.mjs` for an existing `cues` document). A malformed cue sheet
stops the gate with `cues.json: cues.events[0].t: ...`.

## Storyboard in practice

The SQLite schema is deliberately permissive: it guarantees the fields a tool
must find (`title`, a non-empty `shots` with `id`/`type`/`start`/`end`). The
rest of the storyboard standard is enforced by the gate
(`kit/tools/storyboard-gate.mjs`), which can change with the editorial rules
without migrating every document: acts, facts and sources, shot length,
captions, reading speed, frames, models, the script, the loop, and the
numbers gate (a caption or spoken line with a number must cite a fact; the
cited claim should carry the number).

Typical shot fields beyond the schema: `act`, `teaches`, `screen`, `motion`,
`transition`, `sound`, `check`, `carries`, `camera`, `voice`, `caption`,
`facts`, `frames`, `keys`, `hold`.

## Cues in practice

```json
{
  "music": { "file": "lib/music/bed.mp3", "start": 0.679, "lufs": -24,
             "fade_in": 0.01, "fade_out": 1.8, "duck_db": -6 },
  "events": [
    { "t": 4.2, "file": "lib/sfx/card_1.mp3", "db": -2, "align": "peak",
      "note": "s04 card lands" }
  ]
}
```

`align` is `peak`, `start` or `end`; `db` is relative to the library level;
`trim` (used by some effects) keeps a slice of the source. Events outside the
film are dropped by the cue builders. The cue sheet alone never invalidates a
rendered segment.

## Voice and words

A version-2 voice document is the cut:

```json
{
  "version": 2,
  "take": { "file": "take.mp3", "duration": 77.4 },
  "lines": { "s01": { "text": "…", "from": 0.5, "to": 2.3,
                      "words": [[0.5, 0.7, "Why"]] } },
  "pieces": [{ "from": 0.38, "to": 1.87, "at": 0.03 }],
  "film": { "s01": { "from": 0.15, "to": 1.95, "words": [] } },
  "agreement": 0.883,
  "missed": [],
  "duration": 77.4
}
```

`lines` is the take's own time; `film` is the film's time after the cut;
`pieces` are the unbroken stretches of take actually played. The `words`
document holds the transcription's word times, which is what lets a retime
after shots move or split re-align without re-performing the take.

## Commands

```sh
# read and write
python3 kit/tools/registry.py doc list FILM
python3 kit/tools/registry.py doc get FILM storyboard
python3 kit/tools/registry.py doc put FILM storyboard --file storyboard.json --expect-version 3
python3 kit/tools/registry.py doc validate FILM
python3 kit/tools/registry.py doc verify FILM
python3 kit/tools/registry.py doc import FILM          # files -> documents
python3 kit/tools/registry.py doc export FILM          # documents -> compatibility files

# schemas
python3 kit/tools/registry.py schema list
python3 kit/tools/registry.py schema get storyboard
python3 kit/tools/registry.py schema put storyboard --file schema.json
python3 kit/tools/registry.py schema validate template --file templates/glass/template.json

# the database itself
python3 kit/tools/registry.py backup [--to PATH]
```

`doc put` is a no-op when the body hashes the same as the current version; it
returns the version and whether a new version was written. Writes are
append-only; there is no delete. `doc verify` prints `DB-ONLY` for a document
with no export and `DRIFT` (exit 1) when an exported file differs from the
database.

## The numbers gate

A caption (`caption`) or a spoken line (`voice`) that states a number must
cite a fact id on its shot: `facts: ["f2"]`. When the storyboard declares
facts, the gate also warns if the caption's number does not appear in the
cited claim; claims may write the number in words ("four due dates") or with
a thousands separator ("40,000"). The hard citation is an error, the
claim-carrying check is a warning, so a claim phrased differently does not
stop a film that a person has checked.

## Exports and external tools

`doc export` writes the five compatibility files (`storyboard.json`,
`cues.json`, `voice/voice.json`, `voice/words.json`,
`voice/take.json`). The kit does not need them; `series-work/registry_doc.py`
calls `export_all()` for a delivery, and `doc verify` is the check that an
export has not drifted. A film outside any registered project still uses the
files as its store, which is why `new.mjs` scaffolds them.
