// The voice policy: the provider's take cap, the act-chunk plan and its join
// arithmetic, and the estimated-times gate. No provider or audio is touched.
//   node --test kit/audio/test_voice.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { estimatedGate, joinOffsets, offsetWords, planActChunks, TAKE, takeProblems } from "./vertex.mjs";

test("a take at the provider cap is refused", () => {
  assert.ok(takeProblems({ duration: 640, bytes: 1, words: 100, wpm: 140 }).some((line) => /caps it at 640/.test(line)));
  assert.deepEqual(takeProblems({ duration: 639.9, bytes: 1, words: 0 }), []);
});

test("a take at 10 MiB is refused", () => {
  assert.ok(takeProblems({ duration: 100, bytes: TAKE.bytes, words: 0 }).some((line) => /caps it at 10 MiB/.test(line)));
  assert.deepEqual(takeProblems({ duration: 100, bytes: TAKE.bytes - 1, words: 0 }), []);
});

test("a take under the words/wpm floor is truncated", () => {
  // 100 words at 120 wpm is 50 s; the floor is 70% of it, 35 s.
  assert.ok(takeProblems({ duration: 34, bytes: 1, words: 100, wpm: 120 }).some((line) => /cut off/.test(line)));
  assert.deepEqual(takeProblems({ duration: 36, bytes: 1, words: 100, wpm: 120 }), []);
});

test("fast narration at the gate's fast bound is accepted", () => {
  // 100 words at 180 wpm is 33.3 s: a 34 s take is fast, not cut off.
  assert.ok(TAKE.wpm >= 175);
  assert.ok(TAKE.minRatio <= 0.7);
  assert.deepEqual(takeProblems({ duration: 34, bytes: 1, words: 100 }), []);
  assert.ok(takeProblems({ duration: 20, bytes: 1, words: 100 }).some((line) => /cut off/.test(line)));
});

test("an estimated take needs an explicit acceptance", () => {
  assert.match(estimatedGate({ estimated: true, accepted: false }), /--accept-estimate/);
  assert.equal(estimatedGate({ estimated: true, accepted: true }), null);
  assert.equal(estimatedGate({ estimated: false, accepted: false }), null);
});

function board() {
  const shot = (id, act, words) => ({ id, act, voice: Array.from({ length: words }, (_, i) => `word${i}`).join(" ") });
  return {
    shots: [
      shot("s01", "hook", 10),
      shot("s02", "hook", 10),
      shot("s03", "why", 40),
      shot("s04", "why", 40),
      shot("s05", "solution", 30),
      shot("s06", "solution", 30),
      shot("s07", "recap", 10),
    ],
  };
}

test("the act plan splits only at act boundaries and keeps every word in order", () => {
  const chunks = planActChunks(board(), { chunks: 3 });
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks.map((chunk) => chunk.acts.length >= 1), [true, true, true]);
  const acts = chunks.flatMap((chunk) => chunk.acts);
  assert.deepEqual(acts, ["hook", "why", "solution", "recap"]);
  const total = chunks.reduce((n, chunk) => n + chunk.words, 0);
  assert.equal(total, 170);
  // The split minimises the largest chunk: 80+ is the unavoidable middle act, not 170 in one take.
  assert.ok(Math.max(...chunks.map((chunk) => chunk.words)) < 170);
});

test("fewer acts than chunks gives one chunk per act", () => {
  const chunks = planActChunks(board(), { chunks: 8 });
  assert.equal(chunks.length, 4);
  assert.deepEqual(chunks.map((chunk) => chunk.acts[0]), ["hook", "why", "solution", "recap"]);
});

test("a single-act script stays one chunk", () => {
  const sb = { shots: [{ id: "s01", act: "a", voice: "one two three" }, { id: "s02", act: "a", voice: "four five" }] };
  assert.deepEqual(planActChunks(sb, { chunks: 3 }), [{ text: "one two three four five", words: 5, acts: ["a"] }]);
});

test("join offsets place each chunk after the silence that follows it", () => {
  const { chunks, duration } = joinOffsets([10, 20, 30], 0.5);
  assert.deepEqual(chunks, [
    { from: 0, to: 10 },
    { from: 10.5, to: 30.5 },
    { from: 31, to: 61 },
  ]);
  assert.equal(duration, 61);
});

test("word times shift onto the joined take's clock", () => {
  assert.deepEqual(offsetWords([{ text: "a", start: 1, end: 2 }], 10), [{ text: "a", start: 11, end: 12 }]);
});

test("a fake provider's chunks are joined and their words land on the take clock", () => {
  // Two words a second: every chunk's duration comes from its word count.
  const chunks = planActChunks(board(), { chunks: 2 });
  const durations = chunks.map((chunk) => chunk.words / 2);
  const { chunks: spans, duration } = joinOffsets(durations, 0.35);
  const heard = chunks.map((chunk, index) =>
    offsetWords(Array.from({ length: chunk.words }, (_, i) => ({ text: `w${i}`, start: i / 2, end: (i + 1) / 2 })), spans[index].from));
  const all = heard.flat();
  assert.equal(all.length, 170);
  assert.equal(heard[0][0].start, 0);
  assert.equal(heard[1][0].start, spans[1].from);
  // The join silence sits between chunks and is not part of either.
  assert.ok(Math.abs(heard[1][0].start - heard[0].at(-1).end - 0.35) < 1e-9);
  assert.equal(duration, spans.at(-1).to);
});

