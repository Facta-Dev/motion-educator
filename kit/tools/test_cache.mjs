// The segment cache key: which inputs invalidate a segment and which do not.
//   node --test kit/tools/test_cache.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { changedComponents, componentHashes, readComponents, segmentFingerprint, segmentKeys, skipsFilmFile, sourceFingerprint, staleSegments, wantedSegments, writeComponents } from "./cache.mjs";

const base = {
  files: [
    ["film.js", Buffer.from("the film")],
    ["film.css", Buffer.from("the style")],
  ],
  storyboard: { version: 3, sha: "abc123" },
  voice: { version: 2, sha: "voice123" },
  format: "1920x1080",
  fps: 60,
  segment: 4,
  raw: false,
};
const fingerprint = (over = {}) => sourceFingerprint({ ...base, ...over });

test("the same inputs give the same key", () => {
  assert.equal(fingerprint(), fingerprint());
});

test("a changed film script invalidates the segment", () => {
  assert.notEqual(fingerprint({ files: [["film.js", Buffer.from("the film, edited")], base.files[1]] }), fingerprint());
});

test("a changed engine file invalidates the segment", () => {
  assert.notEqual(fingerprint({ files: [...base.files, ["motion.js", Buffer.from("engine v2")]] }), fingerprint());
});

test("a changed file name invalidates the segment", () => {
  assert.notEqual(fingerprint({ files: [["renamed.js", base.files[0][1]], base.files[1]] }), fingerprint());
});

test("a storyboard document version or hash invalidates the segment", () => {
  assert.notEqual(fingerprint({ storyboard: { version: 4, sha: "abc123" } }), fingerprint());
  assert.notEqual(fingerprint({ storyboard: { version: 3, sha: "def456" } }), fingerprint());
});

test("dropping the storyboard document changes the key (file fallback)", () => {
  assert.notEqual(fingerprint({ storyboard: null }), fingerprint());
});

test("a changed voice document invalidates the segment", () => {
  assert.notEqual(fingerprint({ voice: { version: 3, sha: "voice123" } }), fingerprint());
  assert.notEqual(fingerprint({ voice: { version: 2, sha: "voice456" } }), fingerprint());
  assert.notEqual(fingerprint({ voice: null }), fingerprint());
});

test("format, fps, segment length and raw all invalidate", () => {
  assert.notEqual(fingerprint({ format: "1080x1920" }), fingerprint());
  assert.notEqual(fingerprint({ fps: 30 }), fingerprint());
  assert.notEqual(fingerprint({ segment: 6 }), fingerprint());
  assert.notEqual(fingerprint({ raw: true }), fingerprint());
});

test("cues, exports, reviews, social and media are not picture inputs", () => {
  for (const name of ["cues.json", "storyboard.json", "storyboard.html", "take.mp3", "take.wav", "build.py", ".DS_Store", "out", "storyboard", "node_modules", "source", "social", "voice", "events.json", "film.md", "subtitles.srt", "words.vtt"]) {
    assert.ok(skipsFilmFile(name), `${name} should be skipped`);
  }
  for (const name of ["index.html", "film.js", "film.css", "assets", "picture.png", "scenes"]) {
    assert.ok(!skipsFilmFile(name), `${name} should be hashed`);
  }
});

test("component hashes name the input that changed", () => {
  const groups = {
    filmFiles: [["film.js", Buffer.from("film")]],
    engineFiles: [["motion.js", Buffer.from("engine")]],
    cssFiles: [["film.css", Buffer.from("css")]],
    templateFiles: [],
    storyboard: { version: 1, sha: "a" },
    voice: { version: 1, sha: "v" },
    format: "1920x1080",
    fps: 60,
    segment: 4,
    raw: false,
  };
  const one = componentHashes(groups);
  const two = componentHashes({ ...groups, engineFiles: [["motion.js", Buffer.from("engine v2")]] });
  assert.deepEqual(changedComponents(one, two), ["engine"]);
  assert.deepEqual(readComponents(writeComponents(one)), one);
  assert.deepEqual(changedComponents(one, one), []);
});

// ── Per-segment keys ───────────────────────────────────────────────────────
// A 124 s film: one 4 s shot per segment, so shot i only fills segment i.
function film(seconds = 124) {
  const shots = [];
  for (let start = 0; start < seconds; start += 4) {
    shots.push({
      id: `s${String(start / 4).padStart(2, "0")}`,
      type: "type",
      act: "a1",
      start,
      end: Math.min(seconds, start + 4),
      screen: `Picture at ${start}`,
      caption: `Line at ${start}`,
    });
  }
  return {
    standard: 2,
    duration: seconds,
    format: "1920x1080",
    look: { accent: "#ffb90e" },
    template: "glass",
    shots,
  };
}
const keysOf = (storyboard, extra = {}) =>
  segmentKeys({
    segments: Math.ceil(storyboard.duration / 4),
    filmFiles: [["film.js", Buffer.from("the film")]],
    engineFiles: [["motion.js", Buffer.from("engine")]],
    cssFiles: [],
    templateFiles: [],
    storyboard,
    voice: null,
    format: "1920x1080",
    fps: 60,
    segment: 4,
    ...extra,
  });
const all = (segments) => Array.from({ length: segments }, () => true);

test("a shot change at 60 s only invalidates the segments that show it", () => {
  const board = film();
  const before = keysOf(board);
  const changed = structuredClone(board);
  changed.shots[15].screen = "A different picture at 60";
  const after = keysOf(changed);
  changed.shots.forEach((shot, i) => {
    assert.equal(after[i] === before[i], i !== 15, `segment ${i} should ${i === 15 ? "change" : "stay the same"}`);
  });
});

test("a full run re-renders exactly the segment the changed shot touches", () => {
  const board = film();
  const before = keysOf(board);
  const changed = structuredClone(board);
  changed.shots[15].screen = "A different picture at 60";
  const after = keysOf(changed);
  assert.deepEqual(wantedSegments({ keys: after, stamps: before, files: all(after.length), segment: 4 }), [15]);
});

test("--only 60-64 renders segment 15 and leaves 0-14 on their old key", () => {
  const board = film();
  const before = keysOf(board);
  const changed = structuredClone(board);
  changed.shots[15].screen = "A different picture at 60";
  const after = keysOf(changed);
  assert.deepEqual(wantedSegments({ keys: after, stamps: before, files: all(after.length), segment: 4, only: [[60, 64]] }), [15]);
  // Segments 0-14 keep the key they had: the --only render never stamps a segment it did not draw.
  const legacy = "a-global-source-from-an-old-render";
  const stamps = after.map((key, i) => (i === 15 ? key : legacy));
  const stale = staleSegments({ keys: after, stamps, files: all(after.length) });
  assert.deepEqual(stale, [
    ...Array.from({ length: 15 }, (_, i) => i),
    ...Array.from({ length: after.length - 16 }, (_, i) => i + 16),
  ]);
  // A full run re-renders exactly those and then the concat guard is clean.
  assert.deepEqual(wantedSegments({ keys: after, stamps, files: all(after.length), segment: 4 }), stale);
  assert.deepEqual(staleSegments({ keys: after, stamps: after, files: all(after.length) }), []);
});

test("a retime into a later segment invalidates the segments it moves", () => {
  const board = film();
  const before = keysOf(board);
  const moved = structuredClone(board);
  moved.shots[15].start = 61;
  moved.shots[15].end = 65;
  moved.shots[16].start = 65;
  const after = keysOf(moved);
  assert.notEqual(after[15], before[15]);
  assert.notEqual(after[16], before[16]);
  assert.equal(after[14], before[14]);
});

test("a cache stamped by the old blanket behavior fails the concat guard", () => {
  const board = film();
  const keys = keysOf(board);
  const blanket = sourceFingerprint({
    files: [["film.js", Buffer.from("the film")], ["motion.js", Buffer.from("engine")]],
    storyboard: { version: 1, sha: "abc" },
    format: "1920x1080",
    fps: 60,
    segment: 4,
  });
  const stale = staleSegments({ keys, stamps: keys.map(() => blanket), files: all(keys.length) });
  assert.equal(stale.length, keys.length, "a global source stamp must never satisfy a per-segment key");
  assert.deepEqual(staleSegments({ keys, stamps: keys, files: all(keys.length) }), []);
});

test("a voice line outside the window does not invalidate other segments", () => {
  const board = film();
  const voice = {
    version: 2,
    lines: Object.fromEntries(board.shots.map((shot) => [shot.id, { from: shot.start, to: shot.end, words: [[shot.start, shot.end, "word"]] }])),
    pieces: [{ from: 0, to: 124, at: 0 }],
  };
  const before = keysOf(board, { voice });
  const edited = structuredClone(voice);
  edited.lines.s15.to = 63;
  edited.lines.s15.words = [[60, 63, "word"]];
  const after = keysOf(board, { voice: edited });
  assert.notEqual(after[15], before[15]);
  for (let i = 0; i < 15; i++) assert.equal(after[i], before[i], `segment ${i} should not change`);
});

test("a caption style, subtitle or act change invalidates every segment", () => {
  const board = film();
  board.acts = [
    { id: "a1", title: "Hook", rail: true },
    { id: "a2", title: "Why", rail: true },
  ];
  board.captions = "pill";
  board.subtitles = false;
  const before = keysOf(board);
  const changes = [
    (b) => (b.captions = "pop"),
    (b) => (b.subtitles = true),
    (b) => (b.acts[0].title = "The hook"),
    (b) => (b.acts[1].rail = false),
  ];
  for (const change of changes) {
    const changed = structuredClone(board);
    change(changed);
    const after = keysOf(changed);
    assert.ok(after.every((key, i) => key !== before[i]), "every segment key must change");
  }
});

test("facts and music are not per-segment picture inputs", () => {
  const board = film();
  board.facts = [{ id: "f1", claim: "One thing.", source: "a source" }];
  board.music = { bpm: 120 };
  const before = keysOf(board);
  const changed = structuredClone(board);
  changed.facts[0].claim = "Another thing.";
  changed.music = { bpm: 90 };
  assert.deepEqual(keysOf(changed), before);
});

test("segmentFingerprint is stable across a document rewritten with the same values", () => {
  const board = film();
  const reordered = { shots: board.shots.map((shot) => Object.fromEntries(Object.entries(shot).reverse())), ...board };
  assert.equal(segmentFingerprint({ index: 3, storyboard: board, format: "1920x1080", fps: 60 }), segmentFingerprint({ index: 3, storyboard: reordered, format: "1920x1080", fps: 60 }));
});
