// One failing fixture per storyboard rule, against the pure gate.
//   node --test kit/tools/test_gate.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkStoryboard, claimHasNumber, languageLeak, numberClaims, numberTokens, promiseCounts, statesNumber, statesNumberWord, visualTexts } from "./storyboard-gate.mjs";

const TEMPLATE = { name: "Graphite Glass", status: "ready", defaults: { format: "1920x1080" } };
const camera = "Wide from the left, a 35 mm lens, the glass panel in focus.";
const frames = [0, 0.5, 1].map((at) => ({
  at,
  note: "How the shot starts and what moves.",
  draw: [{ dot: [100, 100, 10] }, { label: [120, 120], text: "start" }],
}));
const shot = (id, type, act, start, extra = {}) => ({
  id,
  type,
  act,
  start,
  end: start + 3.2,
  teaches: "Why the air looks blue at midday.",
  screen: "The same glass panel, the light through it, and the colour that reaches the eye.",
  motion: "The camera moves slowly while the parts settle into place.",
  transition: "Cut on the beat, then hold for a breath.",
  sound: "A low room tone under the line.",
  check: "Read the caption twice before moving on.",
  carries: "The next shot answers it.",
  caption: "Blue light scatters.",
  frames: structuredClone(frames),
  ...extra,
});

function base() {
  return {
    standard: 2,
    title: "Why the sky is blue",
    question: "Why is the sky blue?",
    audience: "Curious adults",
    promise: "See why air scatters blue light more than red, in one picture.",
    language: "en",
    duration: 12.8,
    format: "1920x1080",
    fps: 60,
    template: "glass",
    look: { accent: "#ffb90e", mood: "graphite stage with glass panels" },
    music: { bpm: 120 },
    facts: [{ id: "f1", claim: "Air scatters blue light about five times more than red.", source: "Rayleigh scattering, 1871" }],
    acts: [
      { id: "a1", title: "Hook", goal: "Open on the question the film answers." },
      { id: "a2", title: "Why", goal: "Show the scattering that makes the colour." },
      { id: "a3", title: "Recap", goal: "Say again what the viewer now knows." },
    ],
    shots: [
      shot("s01", "type", "a1", 0),
      shot("s02", "diagram", "a2", 3.2, { facts: ["f1"] }),
      shot("s03", "chart", "a3", 6.4),
      shot("s04", "recap", "a3", 9.6),
    ],
  };
}

function narrated() {
  const sb = base();
  sb.voice = { voice_id: "test-voice", name: "Test", model: "eleven_v3", language: "en" };
  sb.shots[0].voice = "Why is the sky blue?";
  sb.shots[1].voice = "Air scatters blue light more than red.";
  sb.shots[2].voice = "That is the whole answer.";
  sb.shots[3].voice = "So the sky looks blue.";
  return sb;
}

// A take that lets a fixture skip the planned-length voice-speed rule.
function takeFor(sb, { words = 10, seconds = 2, agreement = 0.95 } = {}) {
  const lines = {};
  for (const shot of sb.shots) if (shot.voice) lines[shot.id] = { from: 0, to: seconds, words: [] };
  return { version: 2, pieces: [{ from: 0, to: seconds, at: 0 }], agreement, missed: [], take: { duration: seconds }, lines, film: {}, _words: words };
}

const report = (sb, options = {}) => checkStoryboard(sb, { template: TEMPLATE, ...options });
const all = (r) => [...r.errors, ...r.warns];
const matches = (r, re) => all(r).some((line) => re.test(line));

function caseTest(name, mutate, re, { kind = "error", options = {} } = {}) {
  test(name, () => {
    const sb = base();
    mutate(sb);
    const r = report(sb, typeof options === "function" ? options(sb) : options);
    assert.ok(matches(r, re), `expected ${kind} ${re}, got:\n${all(r).join("\n") || "(clean)"}`);
  });
}

test("the base storyboard passes cleanly", () => {
  const r = report(base());
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warns, []);
});

// ── Errors: the document's shape ───────────────────────────────────────────
caseTest('missing "title"', (sb) => delete sb.title, /"title" is missing/);
caseTest('promise too thin', (sb) => (sb.promise = "short"), /"promise" is missing or too thin/);
caseTest('missing "duration"', (sb) => (sb.duration = 0), /"duration" in seconds is missing/);
caseTest("odd frame width", (sb) => (sb.format = "1921x1080"), /"format" must be like/);
caseTest("shots speak but no voice is named", (sb) => (sb.shots[0].voice = "Why is the sky blue?"), /shots have "voice" lines but the storyboard names no voice/);
caseTest("no facts", (sb) => { sb.facts = []; delete sb.shots[1].facts; }, /no facts/);
caseTest('fact claim too thin', (sb) => (sb.facts[0].claim = "short"), /fact f1: "claim"/);
caseTest('fact source too thin', (sb) => (sb.facts[0].source = "x"), /fact f1: "source"/);
caseTest("fewer than three acts", (sb) => (sb.acts = sb.acts.slice(0, 2)), /fewer than three acts/);
caseTest('act goal too thin', (sb) => (sb.acts[0].goal = "short"), /act a1: "goal"/);
caseTest("shot names an act that is not in the sheet", (sb) => (sb.shots[1].act = "nope"), /act "nope" is not one of/);
caseTest("shot has an unknown type", (sb) => (sb.shots[1].type = "hologram"), /type "hologram" is not one of/);
caseTest("shot's on-screen line too thin", (sb) => (sb.shots[1].screen = "short"), /"screen" is missing or too thin/);
caseTest("shot does not carry on", (sb) => delete sb.shots[0].carries, /"carries" is missing/);
caseTest("a gap between shots", (sb) => { sb.shots[1].start = 4; sb.shots[1].end = 7.2; }, /starts at 4 but the shot before ends at 3.2/);
caseTest("a shot too short to read", (sb) => (sb.shots[0].end = 0.5), /0.50 s is too short/);
caseTest("a shot too long without a new picture", (sb) => (sb.shots[0].end = 7.5), /7.50 s is too long/);
caseTest("a spoken line no voice could deliver", (sb) => {
  sb.voice = { voice_id: "test-voice" };
  sb.shots[0].voice = "This line is far too long to say inside three seconds, however quickly the narrator tries to get through it.";
}, /no voice speaks that fast/);
caseTest("a spoken number with no fact", (sb) => {
  sb.voice = { voice_id: "test-voice" };
  sb.shots[0].voice = "There are 5 reasons.";
}, /the spoken line states a number but the shot cites no fact/);
caseTest("a caption number with no fact", (sb) => { delete sb.shots[1].facts; sb.shots[1].caption = "It scatters 5 times more."; }, /the caption states a number but the shot cites no fact/);
caseTest("a caption number in words with no fact is a warning", (sb) => { delete sb.shots[1].facts; sb.shots[1].caption = "Four of them."; }, /caption states a number in words/, { kind: "warn" });

test("a caption number in words with a cited fact is not warned", () => {
  const sb = base();
  sb.shots[1].caption = "Four of them.";
  const r = report(sb);
  assert.ok(!all(r).some((line) => /number in words/.test(line)), all(r).join("\n"));
});

test("statesNumberWord reads small numbers; statesNumber keeps reading digits", () => {
  assert.equal(statesNumberWord("Four of them"), true);
  assert.equal(statesNumberWord("Blue light scatters"), false);
  assert.equal(statesNumber("Four of them"), false);
  assert.equal(statesNumber("4 of them"), true);
});
caseTest("a caption too long for two lines", (sb) => (sb.shots[1].caption = "x".repeat(105)), /maximum 104/);
caseTest("a caption read too fast", (sb) => (sb.shots[1].caption = "x".repeat(100)), /characters a second \(maximum 21\)/);
caseTest("a shot cites a fact that is not in the sheet", (sb) => (sb.shots[1].facts = ["f2"]), /cites fact "f2"/);
caseTest("a shot with too few drawn frames", (sb) => (sb.shots[0].frames = [frames[0]]), /needs at least 2/);
caseTest("a frame note too thin", (sb) => (sb.shots[0].frames[0].note = "short"), /frame 1: "note"/);
caseTest("a frame at outside the shot", (sb) => (sb.shots[0].frames[0].at = 1.5), /"at" must say where in the shot/);
caseTest("a frame that draws one thing", (sb) => (sb.shots[0].frames[0].draw = [{ dot: [1, 2, 3] }]), /draws fewer than two things/);
caseTest("a frame that draws an unknown thing", (sb) => sb.shots[0].frames[0].draw.push({ wiggle: [1] }), /sketcher does not know/);
caseTest("frames out of order", (sb) => (sb.shots[0].frames[1].at = 0), /comes before the frame before it/);
caseTest("the last shot does not end with the film", (sb) => (sb.shots[3].end = 12), /the last shot ends at 12 but the film is 12.8/);
caseTest("the first shot does not start at zero", (sb) => (sb.shots[0].start = 0.1), /the first shot must start at 0/);
caseTest("too few shots for the length", (sb) => (sb.duration = 20), /at least 7 are needed/, { kind: "error" });
caseTest("too few drawn frames for the length", (sb) => { for (const s of sb.shots) s.frames = [{ ...frames[0] }, { ...frames[2] }]; }, /8 drawn frames .* at least 11/);
caseTest("fewer than four kinds of shot", (sb) => { sb.shots[2].type = "diagram"; }, /fewer than four kinds of shot/);
caseTest("too few captions for the sound-off viewer", (sb) => { for (const s of sb.shots) delete s.caption; }, /fewer than 85% of the shots/);
caseTest("the last shot is not a recap or endcard", (sb) => (sb.shots[3].type = "wide"), /the last shot must be a "recap" or an "endcard"/);
caseTest("no recap shot", (sb) => (sb.shots[3].type = "endcard"), /no recap shot/);
caseTest("an act with no shots", (sb) => { sb.shots[2].act = "a2"; sb.shots[3].act = "a2"; }, /act a3: has no shots/);
caseTest("a third shot of the same type in a row", (sb) => { sb.shots[1].type = "type"; sb.shots[2].type = "type"; }, /third "type" shot in a row/);
caseTest("3D shots but no model sheet", (sb) => (sb.shots[1].type = "object3d"), /3D shots but no "models"/);
caseTest("a model with no reference", (sb) => {
  sb.shots[1].type = "object3d";
  sb.shots[1].camera = camera;
  sb.models = [{ name: "Glass", reference: "short", variant: "The panel in the reference photo.", looks: "Clear glass with a faint green edge.", blueprints: ["blueprint-1"], photos: ["photo-1"], parts: ["frame", "pane", "seal", "clip", "edge"], notShown: "clip" }];
}, /model Glass: "reference" is missing or too thin/);
caseTest("a model with no variant", (sb) => {
  sb.shots[1].type = "object3d";
  sb.shots[1].camera = camera;
  sb.models = [{ name: "Glass", reference: "The pane in the reference photograph.", looks: "Clear glass with a faint green edge.", blueprints: ["blueprint-1"], photos: ["photo-1"], parts: ["frame", "pane", "seal", "clip", "edge"], notShown: "clip" }];
}, /"variant" is missing/);
caseTest("a model with no looks", (sb) => {
  sb.shots[1].type = "object3d";
  sb.shots[1].camera = camera;
  sb.models = [{ name: "Glass", reference: "The pane in the reference photograph.", variant: "The panel in the reference photo.", blueprints: ["blueprint-1"], photos: ["photo-1"], parts: ["frame", "pane", "seal", "clip", "edge"], notShown: "clip" }];
}, /"looks" is missing/);
caseTest("a model with fewer than five parts", (sb) => {
  sb.shots[1].type = "object3d";
  sb.shots[1].camera = camera;
  sb.models = [{ name: "Glass", reference: "The pane in the reference photograph.", variant: "The panel in the reference photo.", looks: "Clear glass with a faint green edge.", blueprints: ["blueprint-1"], photos: ["photo-1"], parts: ["frame", "pane"], notShown: "clip" }];
}, /"parts" needs at least five/);
caseTest("strict standard refuses an empty blueprint list", (sb) => {
  sb.standard = 3;
  sb.shots[1].type = "object3d";
  sb.shots[1].camera = camera;
  sb.models = [{ name: "Glass", reference: "The pane in the reference photograph.", variant: "The panel in the reference photo.", looks: "Clear glass with a faint green edge.", photos: ["photo-1"], parts: ["frame", "pane", "seal", "clip", "edge"], notShown: "clip" }];
}, /"blueprints" is empty/);

// ── Warnings ───────────────────────────────────────────────────────────────
caseTest("a fact nobody cites", (sb) => delete sb.shots[1].facts, /fact f1: is never cited/, { kind: "warn" });
caseTest("no music bpm", (sb) => delete sb.music, /"music.bpm" is missing/, { kind: "warn" });
caseTest("no template named", (sb) => delete sb.template, /"template" is missing/, { kind: "warn" });
caseTest("a concept template", (sb) => {}, /concept template/, { kind: "warn", options: { template: { ...TEMPLATE, status: "concept" } } });
caseTest("a template for another format", (sb) => {}, /template's films are 1080x1920/, { kind: "warn", options: { template: { ...TEMPLATE, defaults: { format: "1080x1920" } } } });
caseTest("the same camera move twice", (sb) => { sb.shots[0].camera = camera; sb.shots[1].camera = camera; }, /the same camera move as the shot before/, { kind: "warn" });
caseTest("a cut off the beat", (sb) => (sb.music = { bpm: 120, beat: 1.5 }), /s off the beat/, { kind: "warn" });
caseTest("a caption near the reading limit", (sb) => (sb.shots[1].caption = `${"a".repeat(20)} ${"b".repeat(33)}`), /comfortable is under 17/, { kind: "warn" });
caseTest("a frame uses text as a thing", (sb) => sb.shots[0].frames[0].draw.push({ text: "x" }), /uses "text" as a thing/, { kind: "warn" });

// ── The script, as a listener hears it ─────────────────────────────────────
function scriptCase(name, mutate, re, extra = {}) {
  test(name, () => {
    const sb = narrated();
    mutate(sb);
    const r = report(sb, { take: takeFor(sb, extra.take), ...extra.options });
    assert.ok(matches(r, re), `expected warn ${re}, got:\n${all(r).join("\n") || "(clean)"}`);
  });
}
scriptCase("a sentence too long to follow by ear", (sb) => (sb.shots[0].voice = "This is one sentence with far too many words in it to follow comfortably when it is only heard once at a fast speed."), /too long to follow by ear/);
scriptCase("three clipped sentences in a row", (sb) => { sb.shots[0].voice = "Blue. Light. Air."; }, /three clipped sentences in a row/);
scriptCase("a script that does not open on a question", (sb) => { sb.shots[0].voice = "The sky is blue."; }, /does not open on a question/);
scriptCase("digits in a spoken line", (sb) => (sb.shots[1].voice = "Air scatters blue light 5 times more."), /the spoken line has digits/);
scriptCase("an essay tell", (sb) => (sb.shots[1].voice = "In this video, air scatters blue light."), /marks the script as an essay/);
scriptCase("written Indonesian", (sb) => { sb.voice.language = "id"; sb.language = "id"; sb.shots[1].voice = "Tidak semua cahaya biru sampai ke mata."; }, /is written Indonesian/);
scriptCase("a persona pronoun", (sb) => { sb.voice.language = "id"; sb.language = "id"; sb.shots[1].voice = "Gue tahu cahaya biru itu sampai."; }, /belongs to a creator with a persona/);
scriptCase("a stiff Indonesian phrase", (sb) => { sb.voice.language = "id"; sb.language = "id"; sb.shots[1].voice = "Oleh karena itu cahaya biru sampai."; }, /is written Indonesian; said aloud/);
scriptCase("a caption that repeats the voice", (sb) => { sb.shots[1].voice = "Air scatters blue light far more than red."; sb.shots[1].caption = "Air scatters blue light far more than red."; }, /caption repeats the spoken line/);
scriptCase("a take that drags", (sb) => {}, /words a minute/, { take: { words: 20, seconds: 20 } });
scriptCase("a take that does not align", (sb) => {}, /aligned with the take/, { take: { agreement: 0.5 } });
test("an estimated take is flagged for a review that listened", () => {
  const sb = narrated();
  const take = takeFor(sb, { seconds: 10 });
  take.estimated = true;
  const r = report(sb, { take });
  assert.ok(matches(r, /word times were estimated/), all(r).join("\n"));
});
test("a transcribed take is not flagged as estimated", () => {
  const sb = narrated();
  const take = takeFor(sb, { seconds: 10 });
  const r = report(sb, { take });
  assert.ok(!all(r).some((line) => /word times were estimated/.test(line)), all(r).join("\n"));
});
test("a take recorded line by line is a warning", () => {
  const sb = narrated();
  const r = report(sb, { take: { version: 1 } });
  assert.ok(matches(r, /recorded line by line/), all(r).join("\n"));
});

// ── The loop ───────────────────────────────────────────────────────────────
caseTest("loop is not an object", (sb) => (sb.loop = "yes"), /"loop" is an object/);
caseTest("loop line too thin", (sb) => (sb.loop = { line: "short", picture: "The last frame becomes the first frame again." }), /loop: "line" is missing/);
test("a loop with a silent last shot", () => {
  const sb = narrated();
  sb.loop = { line: "The last line runs into the first line.", picture: "The last frame becomes the first frame again." };
  delete sb.shots[3].voice;
  const r = report(sb, { take: takeFor(sb) });
  assert.ok(matches(r, /the last shot s04 is silent/), all(r).join("\n"));
});
test("a loop that ends on an endcard", () => {
  const sb = base();
  sb.loop = { line: "The last line runs into the first line.", picture: "The last frame becomes the first frame again." };
  sb.shots[3].type = "endcard";
  const r = report(sb);
  assert.ok(matches(r, /an endcard stops the loop/), all(r).join("\n"));
});
caseTest("a loop whose last line closes with a full stop", (sb) => {
  sb.loop = { line: "The last line runs into the first line.", picture: "The last frame becomes the first frame again." };
  sb.shots[3].caption = "So the sky looks blue.";
}, /a full stop closes the loop/, { kind: "warn" });
caseTest("a loop whose last shot has no words", (sb) => {
  sb.loop = { line: "The last line runs into the first line.", picture: "The last frame becomes the first frame again." };
  delete sb.shots[3].caption;
}, /the last shot s04 has no caption/, { kind: "warn" });
test("a portrait short that does not loop", () => {
  const sb = narrated();
  sb.format = "1080x1920";
  const r = report(sb, { take: takeFor(sb) });
  assert.ok(matches(r, /a portrait short that does not loop/), all(r).join("\n"));
});

// ── The numbers gate ───────────────────────────────────────────────────────
test("a caption's number found in the cited claim raises no warning", () => {
  const sb = base();
  sb.shots[1].caption = "It scatters 5 times more.";
  const r = report(sb);
  assert.ok(!all(r).some((line) => /caption's number/.test(line)), all(r).join("\n"));
});

test("a caption's number the cited claim does not carry is a warning", () => {
  const sb = base();
  sb.shots[1].caption = "It scatters 7 times more.";
  const r = report(sb);
  assert.ok(matches(r, /caption's number "7" is not in the claim/), all(r).join("\n"));
});

test("a claim that states the number as a word still maps", () => {
  const sb = base();
  sb.shots[1].caption = "It scatters 5 times more.";
  const r = report(sb);
  assert.ok(!all(r).some((line) => /caption's number "5"/.test(line)), all(r).join("\n"));
});

test("a claim that states the number in digits maps", () => {
  const sb = base();
  sb.facts[0].claim = "There are 19 open claims, each with an owner.";
  sb.shots[1].caption = "19 open claims.";
  const r = report(sb);
  assert.ok(!all(r).some((line) => /caption's number "19"/.test(line)), all(r).join("\n"));
});

test("numberTokens normalizes versions, dates and thousands", () => {
  assert.deepEqual(numberTokens("v1.2.3 · 40,000 · 2026-12-15"), ["1.2.3", "40.000", "40000", "2026", "12", "15"]);
  assert.equal(claimHasNumber("forty thousand, 40.000", "40000"), true);
  assert.equal(claimHasNumber("four due dates", "4"), true);
  assert.equal(claimHasNumber("three domains", "3"), true);
  assert.equal(claimHasNumber("no episode", "0"), true);
});

test("a screen note longer than the frame budget is a warning", () => {
  const sb = base();
  sb.shots[1].screen = "x".repeat(601);
  const r = report(sb);
  assert.ok(matches(r, /the "screen" description is 601 characters/), all(r).join("\n"));
});

// ── Language, fact status and the numbers gate ─────────────────────────────
caseTest("a Spanish cost row in an English board", (sb) => {
  sb.shots[1].screen = "Costo total: 40.000 por mes, sin impuestos.";
}, /the screen looks Spanish in a film written in en \("por"\)/);

caseTest("a Spanish frame note in an English board", (sb) => {
  sb.shots[1].frames[0].note = "El costo total por mes, sin impuestos.";
}, /the frame note looks Spanish/);

test("an English line with a borrowed word is not foreign", () => {
  const leak = languageLeak("The taco al pastor with the pineapple on top", "en");
  assert.equal(leak, null, JSON.stringify(leak));
});

test("a Spanish board rejects English visual text", () => {
  const leak = languageLeak("The cost of the pack with taxes", "es");
  assert.equal(leak?.language, "en");
});

test("proper nouns, code and URLs are not language evidence", () => {
  assert.equal(languageLeak("El Niño data from google.com/maps", "en"), null);
  assert.equal(languageLeak("Run npm install with the --save flag", "en"), null);
});

test("lowercase name particles are not language evidence", () => {
  assert.equal(languageLeak("A study by de la Cruz", "en"), null);
  assert.equal(languageLeak("de la Cruz", "en"), null);
  // Outside a name the same words still mark Spanish prose.
  assert.equal(languageLeak("de la casa", "en")?.language, "es");
});

caseTest("a promise that counts a dormant fact", (sb) => {
  sb.facts.push({ id: "f2", claim: "One contract is dormant until renewal.", source: "contract sheet", status: "dormant" });
  sb.promise = "Three contracts, all live, in one picture.";
}, /the promise states a count .*fact f2 is dormant/);

caseTest("a promise that counts a conflicting fact", (sb) => {
  sb.facts.push({ id: "f2", claim: "The contract count conflicts across sheets.", source: "contract sheet", status: "conflict" });
  sb.promise = "Two contracts, both settled.";
}, /the promise states a count .*fact f2 is conflict/);

caseTest("a visual number with no cited fact", (sb) => {
  sb.shots[2].screen = "A card that reads 'It costs 40.000 a month.'";
}, /the screen states a number \("40.000"\) but the shot cites no fact/);

caseTest("a frame text number with no cited fact", (sb) => {
  sb.shots[0].frames[0].draw.push({ label: [200, 200], text: "Save 30 percent" });
}, /the frame text states a number .*cites no fact/);

test("production numbers in a screen note are not claims", () => {
  const sb = base();
  sb.shots[2].screen = "The cassette at 30%, 84 px, centred at y 1240, at 3.2 px per mm.";
  const r = report(sb);
  assert.ok(!r.errors.some((line) => /states a number/.test(line)), all(r).join("\n"));
});

test("version tokens in a visual are not claims", () => {
  const sb = base();
  sb.shots[2].screen = "C++20, Qt 6 and ES2015 build the same diagram.";
  const r = report(sb);
  assert.ok(!r.errors.some((line) => /states a number/.test(line)), all(r).join("\n"));
  assert.deepEqual(numberClaims("C++20, Qt 6, ES2015, v1.2.3, 2026-12-15"), ["2026", "12", "15"]);
});

caseTest("a proves line over a failed pack", (sb) => {
  sb.facts[0].pack_status = "fail";
  sb.shots[1].caption = "It proves the pack passes.";
}, /claims that it works while fact f1 has pack_status "fail"/);

caseTest("a pass line over a known gap", (sb) => {
  sb.facts[0].pack_status = "known_gap";
  sb.shots[1].caption = "The self-test passes with zero errors.";
}, /claims that it works while fact f1 has pack_status "known_gap"/);

test("a pass line over a passing fact is fine", () => {
  const sb = base();
  sb.facts[0].pack_status = "pass";
  sb.shots[1].caption = "It passes.";
  const r = report(sb);
  assert.deepEqual(r.errors, []);
});

test("production prose is not a pass claim", () => {
  const sb = base();
  sb.facts[0].pack_status = "fail";
  sb.shots[1].screen = "The camera works as the panel passes out of frame.";
  sb.shots[1].frames[0].note = "The glass works as a lens and passes the light through.";
  const r = report(sb);
  assert.ok(!all(r).some((line) => /claims that it works/.test(line)), all(r).join("\n"));
});

test("visualTexts reads the screen, the frame notes and the lettering", () => {
  const texts = visualTexts({
    screen: "The panel",
    frames: [{ note: "A note", draw: [{ label: [1, 2], text: "A word" }, { dot: [1, 2, 3] }] }],
  });
  assert.deepEqual(texts, [["screen", "The panel"], ["frame note", "A note"], ["frame text", "A word"]]);
});

test("promiseCounts reads digits and number words in both languages", () => {
  assert.deepEqual(promiseCounts("Three contracts in one picture"), ["three", "one"]);
  assert.deepEqual(promiseCounts("Tres contratos, 3 meses"), ["3", "tres"]);
});

test("the checked examples still pass the gate", () => {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const examples = join(repo, "examples");
  // The smoke test (test.mjs) checks the film at the top of each example folder; nested files are assets.
  const files = readdirSync(examples, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(examples, entry.name, "storyboard.json")))
    .map((entry) => join(examples, entry.name, "storyboard.json"));
  for (const file of files) {
    const sb = JSON.parse(readFileSync(file, "utf8"));
    let template = null;
    if (sb.template) {
      const asset = join(repo, "templates", sb.template, "template.json");
      if (existsSync(asset)) template = JSON.parse(readFileSync(asset, "utf8"));
    }
    const r = checkStoryboard(sb, { template });
    assert.deepEqual(r.errors, [], `${file}\n${r.errors.join("\n")}`);
  }
});
