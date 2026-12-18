// The cut's arithmetic: where each shot lands in the film, from the take's word times.
//   node --test kit/tools/test_timeline.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { applyTimes, buildTimeline, cutOf, durationBudget, projectedSeconds, round } from "../audio/timeline.mjs";

const CUT = { first: 0.15, lead: 0.1, pause: 0.75, tail: 0.9 };
const manifest = (lines, duration = 10) => ({ take: { duration }, lines });
const line = (from, to, word = "word") => ({ text: word, from, to, words: [[from, to, word]] });
const shots = [
  { id: "s01", start: 0, end: 2 },
  { id: "s02", start: 2, end: 4 },
];
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test("the first word comes FIRST after the film starts, and the tail runs after the last", () => {
  const plan = buildTimeline({ manifest: manifest({ s01: line(0.5, 1.5) }), shots: [shots[0]], cut: CUT });
  near(plan.times.s01.start, 0);
  near(plan.said.s01.from, 0.15);
  near(plan.said.s01.to, 1.15);
  near(plan.times.s01.end, 1.15 + CUT.tail);
  near(plan.duration, 2.05);
  assert.equal(plan.pieces.length, 1);
});

test("a loop runs only a breath past the last word", () => {
  const plan = buildTimeline({ manifest: manifest({ s01: line(0.5, 1.5) }), shots: [shots[0]], cut: { ...CUT, tail: 0.3 } });
  near(plan.times.s01.end, 1.45);
});

test("two lines that follow one another stay one unbroken stretch", () => {
  const plan = buildTimeline({ manifest: manifest({ s01: line(0.5, 1.5), s02: line(1.6, 3.0) }), shots, cut: CUT });
  assert.equal(plan.pieces.length, 1); // one unbroken stretch, closed at the end
  near(plan.pieces[0].from, 0.38);
  near(plan.pieces[0].to, 3.25);
  near(plan.pieces[0].at, 0.03);
  near(plan.times.s01.end, plan.times.s02.start);
  near(plan.times.s02.start, 1.2);
  near(plan.times.s02.end, 3.55);
});

test("a pause held too long is shortened and the take is opened in the middle", () => {
  const plan = buildTimeline({ manifest: manifest({ s01: line(0.5, 1.5), s02: line(5.0, 6.0) }), shots, cut: CUT });
  near(plan.pieces[0].to, 1.875);
  near(plan.times.s02.start, 1.8);
  near(plan.duration, 3.8);
});

test("a silent beat stops the take for the shot's planned length", () => {
  const withBeat = [
    { id: "s01", start: 0, end: 2 },
    { id: "m", start: 2, end: 3 },
    { id: "s02", start: 3, end: 5 },
  ];
  const plan = buildTimeline({ manifest: manifest({ s01: line(0.5, 1.5), s02: line(5.0, 6.0) }), shots: withBeat, cut: CUT });
  near(plan.times.m.start, 1.45);
  near(plan.times.m.end, 2.45);
  near(plan.times.s02.start, 2.45);
});

test("a silent beat is never shorter than 0.4 s", () => {
  const withBeat = [
    { id: "m", start: 0, end: 0.1 },
  ];
  const plan = buildTimeline({ manifest: manifest({}), shots: withBeat, cut: CUT });
  near(plan.times.m.start, 0);
  near(plan.times.m.end, 0.4);
});

test("hold adds its silence between the lines", () => {
  const held = [{ id: "s01", start: 0, end: 2, hold: 1 }, { id: "s02", start: 2, end: 4 }];
  const plan = buildTimeline({ manifest: manifest({ s01: line(0.5, 1.5), s02: line(1.6, 3.0) }), shots: held, cut: CUT });
  near(plan.times.s01.end, plan.times.s02.start);
  near(plan.times.s02.start, 2.2);
});

test("the words of each line move into the film's own time", () => {
  const plan = buildTimeline({ manifest: manifest({ s01: line(0.5, 1.5), s02: line(1.6, 3.0) }), shots, cut: CUT });
  near(plan.said.s01.from, 0.15);
  near(plan.said.s01.to, 1.15);
  near(plan.said.s02.from, 1.25);
  near(plan.said.s02.to, 2.65);
  near(plan.said.s02.words[0][0], 1.25);
});

test("every time is rounded to milliseconds", () => {
  const plan = buildTimeline({ manifest: manifest({ s01: line(0.5001, 1.5009) }), shots: [shots[0]], cut: CUT });
  assert.equal(plan.times.s01.end, round(plan.times.s01.end));
  assert.equal(plan.duration, round(plan.duration));
  assert.equal(plan.said.s01.from, round(plan.said.s01.from));
});

test("cutOf reads the pause and the loop from the storyboard", () => {
  assert.deepEqual(cutOf({}), { first: 0.15, lead: 0.1, pause: 0.75, tail: 0.9 });
  assert.deepEqual(cutOf({ voice: { max_pause: 0.4 }, loop: true }), { first: 0.15, lead: 0.1, pause: 0.4, tail: 0.3 });
});

test("applyTimes returns a retimed board and leaves the document it was read from alone", () => {
  const board = { title: "Demo", duration: 9, shots: [{ id: "s01", start: 0, end: 2, caption: "x" }] };
  const plan = buildTimeline({ manifest: manifest({ s01: line(0.5, 1.5) }), shots: [shots[0]], cut: CUT });
  const next = applyTimes(board, plan);
  assert.equal(next.duration, plan.duration);
  assert.equal(next.shots[0].start, plan.times.s01.start);
  assert.equal(next.shots[0].end, plan.times.s01.end);
  assert.equal(next.shots[0].caption, "x");
  assert.equal(board.shots[0].start, 0);
  assert.equal(board.duration, 9);
});

test("the duration budget projects words at the measured pace", () => {
  assert.equal(projectedSeconds(280, 140), 120);
  const over = durationBudget({ words: 1000, wpm: 140, maxSeconds: 420 });
  assert.equal(over.over, true);
  assert.equal(over.waived, false);
  assert.ok(Math.abs(over.projected - 428.571) < 0.01);
  const waived = durationBudget({ words: 1000, wpm: 140, maxSeconds: 420, waiver: "the client asked for the long cut" });
  assert.equal(waived.waived, true);
  const fits = durationBudget({ words: 900, wpm: 140, maxSeconds: 420 });
  assert.equal(fits.over, false);
  assert.equal(durationBudget({ words: 900, wpm: 140, maxSeconds: 0 }).over, false);
});
