// The segment cache key: which inputs invalidate a segment and which do not.
//   node --test kit/tools/test_cache.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { skipsFilmFile, sourceFingerprint } from "./cache.mjs";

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

test("cues, exports and media are not picture inputs", () => {
  for (const name of ["cues.json", "storyboard.json", "storyboard.html", "take.mp3", "take.wav", "build.py", ".DS_Store", "out", "storyboard", "node_modules"]) {
    assert.ok(skipsFilmFile(name), `${name} should be skipped`);
  }
  for (const name of ["index.html", "film.js", "film.css", "assets", "voice", "picture.png"]) {
    assert.ok(!skipsFilmFile(name), `${name} should be hashed`);
  }
});
