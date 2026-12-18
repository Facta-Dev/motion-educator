// The storyboard gate's rules, as a pure function: given a storyboard (and its
// take, when one exists), return the errors and warnings. The CLI in
// storyboard.mjs draws the board; this module decides whether it passes.
import { THINGS } from "./sketch.mjs";

export const TYPES = ["type", "object3d", "diagram", "chart", "macro", "wide", "ui", "compare", "recap", "endcard"];
export const MIN = { teaches: 20, screen: 70, motion: 45, transition: 20, sound: 15, check: 15 };
export const SHOT = { shortest: 1.0, longest: 6.0, average: 3.2 };
export const READING = { warn: 17, error: 21, longest: 104 };
// Frames: a shot is drawn at its start and at its end at least, and once more when it runs long; across the film,
// about one frame for every 1.25 seconds, so the board shows what happens and not only where things sit.
export const FRAMES = { each: 2, long: 3.4, perSecond: 1 / 1.25 };
// A frame description longer than this is describing the shot, not the picture.
export const SCREEN = { landscape: 600, portrait: 480 };
// Words that make Indonesian narration sound like a textbook, with what people say instead.
const STIFF_ID = { tidak: "nggak", hanya: "cuma", mengapa: "kenapa", bagaimana: "gimana", merupakan: "itu / adalah dihilangkan", namun: "tapi", anda: "kamu", apakah: "(tanya langsung, atau: ... nggak?)", sangat: "banget", kemudian: "terus / habis itu", tersebut: "itu / tadi", yakni: "yaitu dihilangkan", dapat: "bisa", ialah: "itu", saat: "waktu / pas", ketika: "waktu / pas", seperti: "kayak (kalau santai)", telah: "udah / sudah", sebab: "soalnya / karena", agar: "biar / supaya" };
const STIFF_ID_PHRASES = { "oleh karena itu": "makanya", "di mana": "(pecah jadi dua kalimat)", "yang mana": "(pecah jadi dua kalimat)", "akan tetapi": "tapi", "dengan demikian": "jadi", "selain itu": "terus / lagi pula", "hal ini": "ini", "hal tersebut": "itu" };
const PERSONA_ID = ["gue", "gua", "gw", "lo", "lu", "elo", "elu"];
// Phrases that mark a script as machine-made or as an essay read aloud.
const TELLS = [/\bin this video\b/i, /\blet'?s dive\b/i, /\bdelve\b/i, /\bto understand (why|how|this)\b/i, /\bnot just\b.*\bbut\b/i, /\btestament\b/i, /\bit'?s worth noting\b/i, /\bpada video (kali )?ini\b/i, /\bmari kita\b/i, /\bhalo (teman|sobat|guys)\b/i, /\bbukan hanya\b.*\btetapi juga\b/i, /\bperlu diketahui\b/i];

export const plain = (text) => text.replace(/\[[^\]]*\]/g, " ").replaceAll("*", "").replace(/\s+/g, " ").trim();

// A number on screen is a claim. These helpers read the tokens out of a
// caption and look for them in the claim of the fact the shot cites; small
// numbers count in words too, because a claim often says "four", not "4".
const NUMBER_WORDS = {
  0: ["zero", "cero", "nol", "no", "without", "sin", "tanpa", "ningún", "ninguno", "ninguna"], 1: ["one", "uno", "satu"], 2: ["two", "dos", "dua"],
  3: ["three", "tres", "tiga"], 4: ["four", "cuatro", "empat"], 5: ["five", "cinco", "lima"],
  6: ["six", "seis", "enam"], 7: ["seven", "siete", "tujuh"], 8: ["eight", "ocho", "delapan"],
  9: ["nine", "nueve", "sembilan"], 10: ["ten", "diez", "sepuluh"],
};
const normalizeNumber = (raw) => raw.replaceAll(",", ".").replace(/^0+(?=\d)/, "");
// "40.000" and "40,000" are forty thousand, not forty-point-zero-zero-zero.
const compactNumber = (token) => token.replace(/[.,](?=\d{3}(?:[.,]|$))/g, "").replace(/^0+(?=\d)/, "");
export function numberTokens(text) {
  const tokens = [];
  for (const raw of String(text ?? "").match(/\d+(?:[.,]\d+)*/g) ?? []) {
    const token = normalizeNumber(raw);
    tokens.push(token);
    const compact = compactNumber(token);
    if (compact !== token) tokens.push(compact);
  }
  return tokens;
}
export function claimHasNumber(claim, token) {
  const text = String(claim ?? "");
  if (numberTokens(text).includes(token)) return true;
  if (token.includes(".")) return false;
  const value = Number(token);
  return (NUMBER_WORDS[value] ?? []).some((word) => new RegExp(`\\b${word}\\b`, "i").test(text));
}
export { NUMBER_WORDS };

// A version is not a claim: C++20, Qt 6 and ES2015 name a technology, not a count. Strip them before reading
// the numbers a shot asserts (a date such as 2026-12-15 is still a claim).
const VERSION = /\b(?:c\+\+|qt|es\d*|html\d*|css\d*|js|ts|node|python|java|go|rust|swift|kotlin|android|ios|macos|windows|linux|ubuntu|chrome|firefox|safari|opengl|webgl|vulkan|cuda|api|utf|iso|v|version|release|build|gl|gpt)\s*\d+(?:[.,]\d+)*/gi;
// "frame 0", "sheet 1/5" and a bike's 29" size point at something; they are
// references or names, not claims.
const REFERENCE = /\b(?:frame|shot|sheet|page|part|figure|step|chapter)\s+\d+(?:\s*\/\s*\d+)?/gi;
const SIZE = /\b\d+(?:\.\d+)?"/g;
export function numberClaims(text) {
  return numberTokens(String(text ?? "").replace(VERSION, " ").replace(REFERENCE, " ").replace(SIZE, " "));
}
const MAGNITUDE = /\b(juta|ribu|ratus|persen|miliar|mill[oó]n(?:es)?|mil|cien(?:tos)?|million|thousand|hundred|percent|billion)\b/i;
// A small number written out ("Four of them") is a claim too. It warns rather
// than errors: "one" and "two" are also ordinary prose ("one picture").
const SMALL_NUMBER = /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|cero|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b/i;
export function statesNumber(text) {
  return numberClaims(text).length > 0 || MAGNITUDE.test(String(text ?? ""));
}
export function statesNumberWord(text) {
  return SMALL_NUMBER.test(String(text ?? ""));
}

// ── The language a line is written in ──────────────────────────────────────
// Function words are the cheap tell: a Spanish cost row inside an English
// board carries "por", "de" or "la" even when the nouns are proper. Tokens
// that keep a capital (proper nouns, acronyms, a sentence's first word) are
// not evidence, and code, URLs and number tokens are skipped.
const STOPWORDS = {
  en: new Set("the a an of to and in is are was were that this with for on as at by from it its be been has have had not but or if when how what which who why where can could should would will may might do does did more most than then there these those their they we you your our my he she his her one two three four five about after before into over under between because while also just only very no use using used make makes".split(" ")),
  es: new Set("el la los las de del que y en un una unos unas por con para es son su sus lo como más pero sin sobre entre cuando muy ya hay este esta estos estas ese esa esos esas ser está están desde hasta porque aunque también solo puede pueden tiene tienen hace hacer donde dónde cual cuál cómo qué quien quién cuándo cuanto cuánto no se le les me te nos fue era han ha cada todo toda todos todas otro otra mientras después antes bajo contra".split(" ")),
};
// A lowercase particle inside a name ("de la Cruz", "van der Berg") is a name,
// not evidence of another language. A capital within two tokens marks it.
const NAME_PARTICLES = new Set(["de", "del", "la", "las", "los", "van", "von", "da", "di", "der", "den"]);
const startsCapital = (raw) => /^[^\p{L}]*\p{Lu}/u.test(raw ?? "");
const inName = (raw, index, tokens) =>
  NAME_PARTICLES.has(raw.toLowerCase())
  && tokens.some((near, at) => at !== index && Math.abs(at - index) <= 2 && startsCapital(near));
export function languageLeak(text, language) {
  if (language !== "en" && language !== "es") return null;
  const source = String(text ?? "");
  const other = language === "en" ? "es" : "en";
  const cleaned = source
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\S*(?:[_/@{}<>[\]|~^])\S*/g, " ")
    .replace(/\b\w*\d\w*\b/g, " ");
  const tokens = cleaned.split(/\s+/);
  let own = 0;
  let theirs = 0;
  let sample = null;
  for (const [index, raw] of tokens.entries()) {
    const word = raw.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
    if (word.length < 2) continue;
    const lower = word.toLowerCase();
    // A capital is a proper noun or the first word of a sentence, not a stopword.
    if (raw !== raw.toLowerCase()) continue;
    if (inName(raw, index, tokens)) continue;
    if (STOPWORDS[language].has(lower)) own++;
    else if (STOPWORDS[other].has(lower)) {
      theirs++;
      sample ??= lower;
    }
  }
  return theirs >= 1 && theirs > own ? { language: other, word: sample } : null;
}

// Every string that becomes a picture: the screen note, the frame notes and
// the lettering a frame draws. Voice and caption are checked beside these.
export function visualTexts(shot) {
  const texts = [];
  if (typeof shot?.screen === "string") texts.push(["screen", shot.screen]);
  for (const frame of shot?.frames ?? []) {
    if (typeof frame.note === "string") texts.push(["frame note", frame.note]);
    for (const thing of frame.draw ?? []) {
      if (typeof thing?.text === "string") texts.push(["frame text", thing.text]);
    }
  }
  return texts;
}

// The numbers a viewer actually reads: the lettering a frame draws, and text
// quoted in the screen note. The rest of a screen note is production prose
// (pixel sizes, coordinates, opacities), not a claim.
export function visualClaims(shot) {
  const claims = [];
  for (const [field, text] of visualTexts(shot)) {
    if (field === "frame text") claims.push([field, text]);
    else if (field === "screen") {
      // Keep the closing quote: a 29" size is a name, and the number stripper needs the inch mark.
      for (const match of String(text).matchAll(/(['"])(.*?)\1/g)) claims.push([field, match[2] + match[1]]);
    }
  }
  return claims;
}

// Fact status: a count may only include active facts, and a "pass/proven"
// line may not cite one the pack itself records as failed.
const FACT_STATUS = ["active", "dormant", "conflict"];
const PACK_STATUS = ["pass", "fail", "known_gap", "neutral"];
const NON_ACTIVE = new Set(["dormant", "conflict"]);
const PACK_BAD = new Set(["fail", "known_gap"]);
const NUMBER_WORD = /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|cero|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b/gi;
// "works" and "passes" are ordinary production prose ("the camera works as it
// passes out of frame"): only the claims a script or a caption actually makes.
const PASS_CLAIM = /\b(proves?|proven|passed|pass|verified|zero errors?|no errors?|0 errors?|demuestra|demuestran|pasa|pasan|aprobado|cero errores|sin errores)\b/i;
export function promiseCounts(text) {
  return [...numberClaims(text), ...(String(text ?? "").match(NUMBER_WORD) ?? []).map((word) => word.toLowerCase())];
}

// The gate. Every rule in references/storyboard.md that can be decided from
// the document alone. `take` is the voice document (or null); `template` is
// the parsed template.json (or null when the storyboard names one that is not
// there). Returns the report and the values the board needs.
export function checkStoryboard(sb, { take = null, template = null } = {}) {
  const errors = [];
  const warns = [];
  const err = (where, text) => errors.push(`${where}: ${text}`);
  const warn = (where, text) => warns.push(`${where}: ${text}`);
  const need = (obj, key, where, min = 1) => {
    const value = obj?.[key];
    if (typeof value !== "string" || value.trim().length < min) err(where, `"${key}" is missing or too thin (needs at least ${min} characters)`);
  };
  // Narration. A film that speaks is cut to one continuous take (kit/audio/voice.mjs): once the take exists, the
  // storyboard's times are the take's. Before that, a shot's length is only a plan.
  const [W, H] = (sb.format ?? "1920x1080").split("x").map(Number);
  const portrait = H > W;
  const cutToTake = take?.version === 2 && Boolean(take.pieces);

  for (const key of ["title", "question", "audience", "promise", "language"]) need(sb, key, "storyboard", key === "promise" ? 30 : 2);
  if (!(sb.duration > 0)) err("storyboard", '"duration" in seconds is missing');
  if (!(W > 0 && H > 0) || W % 2 || H % 2) err("storyboard", `"format" must be like "1920x1080" (landscape) or "1080x1920" (portrait); got "${sb.format}"`);
  const narrated = (sb.shots ?? []).some((shot) => shot.voice);
  if (narrated && !sb.voice?.voice_id) err("storyboard", 'shots have "voice" lines but the storyboard names no voice: add "voice": { "voice_id", "name", "model", "language" }');
  if (take && take.version !== 2 && narrated) warn("storyboard", "the narration was recorded line by line (the old way): perform the script as one take with kit/audio/voice.mjs");

  // ── The script, read as a listener hears it ────────────────────────────────
  // These catch what makes narration sound written or machine-made. They cannot hear it: a person still has to.
  if (narrated) {
    const lines = (sb.shots ?? []).filter((shot) => shot.voice).map((shot) => ({ id: shot.id, text: plain(shot.voice) }));
    const script = lines.map((line) => line.text).join(" ");
    const sentences = script.split(/(?<=[.!?…])\s+/).filter(Boolean);
    const count = (text) => text.split(/\s+/).filter(Boolean).length;
    const indonesian = (sb.voice?.language ?? sb.language) === "id";
    const longest = indonesian ? 18 : 22;
    for (const sentence of sentences) if (count(sentence) > longest) warn("script", `a sentence of ${count(sentence)} words is too long to follow by ear (keep under ${longest}): "${sentence.slice(0, 60)}..."`);
    // Captions read aloud: three short sentences in a row, none leaning on the one before.
    for (let i = 2; i < sentences.length; i++) {
      if ([sentences[i - 2], sentences[i - 1], sentences[i]].every((sentence) => count(sentence) <= 5)) {
        warn("script", `three clipped sentences in a row sound like captions read aloud: join them or let one lean on the last ("${sentences[i - 2]} ${sentences[i - 1]} ${sentences[i]}")`);
        break;
      }
    }
    if (!/\?/.test(sentences.slice(0, 2).join(" "))) warn("script", "the script does not open on a question: the first two sentences should raise the one question the film answers");
    for (const line of lines) {
      if (/\d/.test(line.text)) warn(`shot ${line.id}`, `the spoken line has digits ("${line.text.match(/\S*\d\S*/)[0]}"): write numbers the way they are said, in words, and round them`);
      for (const tell of TELLS) if (tell.test(line.text)) warn(`shot ${line.id}`, `"${line.text.match(tell)[0]}" marks the script as an essay or as machine-made: say the specific thing instead`);
      if (indonesian) {
        const words = line.text.toLowerCase().replace(/[^\p{L}\s-]/gu, " ").split(/\s+/);
        for (const word of words) {
          if (STIFF_ID[word]) warn(`shot ${line.id}`, `"${word}" is written Indonesian; said aloud it is usually "${STIFF_ID[word]}"`);
          if (PERSONA_ID.includes(word)) warn(`shot ${line.id}`, `"${word}" belongs to a creator with a persona; a narrator with no face says "kamu" or "kita"`);
        }
        // "di mana" and "yang mana" are stiff as relative words ("rumah di mana ..."), plain speech as questions
        // ("energinya disimpan di mana?"): a sentence ending in "?" keeps them.
        const told = (line.text.toLowerCase().match(/[^.!?]+[.!?]*/g) ?? []).filter((sentence) => !sentence.trim().endsWith("?")).join(" ");
        for (const [phrase, instead] of Object.entries(STIFF_ID_PHRASES)) {
          const where = phrase === "di mana" || phrase === "yang mana" ? told : line.text.toLowerCase();
          if (where.includes(phrase)) warn(`shot ${line.id}`, `"${phrase}" is written Indonesian; said aloud: ${instead}`);
        }
      }
    }
    const total = count(script);
    if (cutToTake) {
      const first = take.lines[lines[0].id];
      const last = take.lines[lines.at(-1).id];
      const wpm = total / ((last.to - first.from) / 60);
      const [slow, fast] = indonesian ? [105, 165] : [120, 175];
      if (wpm < slow || wpm > fast) warn("script", `the take runs at ${wpm.toFixed(0)} words a minute (explaining sits between ${slow} and ${fast}): ${wpm > fast ? "it will feel rushed" : "it will drag"}`);
      if (take.agreement != null && take.agreement < 0.9) warn("script", `only ${(take.agreement * 100).toFixed(0)}% of the script aligned with the take: listen to ${(take.missed ?? []).slice(0, 8).join(", ")}`);
    }
    // The cuts are placed on word times shared out by word length, not heard
    // from the audio: the review has to say someone listened to the take.
    if (cutToTake && take.estimated) warn("storyboard", "the take's word times were estimated from the script, not transcribed: the cuts are approximate — listen to the take before shipping, and record that in the review");
    // On screen, the narration's own words again: harder to follow, not easier.
    if (!portrait) for (const shot of sb.shots ?? []) if (shot.voice && shot.caption && plain(shot.caption).toLowerCase() === plain(shot.voice).toLowerCase() && count(plain(shot.caption)) > 5) warn(`shot ${shot.id}`, "the caption repeats the spoken line word for word: make it the key phrase (three or four words), or leave it out");
  }
  // The visual template the film is made in (templates/<key>/): the board shows it, and its lines are the look.
  if (sb.template) {
    if (!template) err("storyboard", `"template": "${sb.template}" is not a visual template here: copy templates/ into the workspace (kit/tools/new.mjs does) or pick one from templates/catalog.json`);
    else {
      if (template.defaults?.format && sb.format && template.defaults.format !== sb.format) warn("storyboard", `the ${template.name} template's films are ${template.defaults.format}; this one is ${sb.format}: fine when the person asked for it`);
      if (template.status === "concept") warn("storyboard", `${template.name} is a concept template: no sample film has been checked against its lines yet, so compare the first stills with templates/${sb.template}/golden/ and its template.md line by line (kit/tools/lookmatch.mjs)`);
    }
  } else warn("storyboard", '"template" is missing: the film gets the house look (graphite, glass, metal type). Name the visual template the person asked for (templates/catalog.json)');
  if (!sb.look?.accent) err("storyboard", '"look.accent" is missing: the one colour that carries the point');
  need(sb.look ?? {}, "mood", "look", 20);
  if (!sb.music?.bpm) warn("storyboard", '"music.bpm" is missing: cuts cannot be checked against the beat');
  const facts = new Map((sb.facts ?? []).map((fact) => [fact.id, fact]));
  const notActive = [];
  for (const fact of sb.facts ?? []) {
    need(fact, "claim", `fact ${fact.id}`, 12);
    need(fact, "source", `fact ${fact.id}`, 8);
    if (fact.status != null && !FACT_STATUS.includes(fact.status)) err(`fact ${fact.id}`, `"status" must be one of ${FACT_STATUS.join(", ")}; got "${fact.status}"`);
    if (fact.pack_status != null && !PACK_STATUS.includes(fact.pack_status)) err(`fact ${fact.id}`, `"pack_status" must be one of ${PACK_STATUS.join(", ")}; got "${fact.pack_status}"`);
    if (NON_ACTIVE.has(fact.status)) notActive.push(fact);
  }
  if (facts.size === 0) err("storyboard", "no facts: an explainer states what it claims and where each claim comes from");
  // A promise counts what the film will show: a dormant or conflicting fact may not be part of that count.
  const counts = promiseCounts(sb.promise);
  if (counts.length && notActive.length) {
    err("storyboard", `the promise states a count ("${counts[0]}") but fact ${notActive[0].id} is ${notActive[0].status}: a count may include only active facts`);
  }
  const acts = new Map((sb.acts ?? []).map((act) => [act.id, act]));
  for (const act of sb.acts ?? []) {
    need(act, "title", `act ${act.id}`, 2);
    need(act, "goal", `act ${act.id}`, 20);
  }
  if (acts.size < 3) err("storyboard", "fewer than three acts: a hook, the explanation and a recap are the minimum");

  const shots = sb.shots ?? [];
  // A film that shows real things in 3D builds them from a reference: each model names where its shape comes from
  // and the parts a viewer would see in a teardown (references/detail.md).
  const CAMERA_TYPES = ["object3d", "macro"];
  const modelled = shots.filter((shot) => CAMERA_TYPES.includes(shot.type));
  // Storyboards written before this standard ("standard" below 2) get warnings, not errors.
  const strict = (sb.standard ?? 1) >= 2;
  const must = strict ? err : warn;
  if (modelled.length) {
    const models = sb.models ?? [];
    if (!models.length) must("storyboard", '3D shots but no "models": list each real object you build, its reference and its parts (references/detail.md)');
    for (const model of models) {
      const where = `model ${model.name ?? "?"}`;
      need(model, "name", where, 2);
      need(model, "reference", where, 15);
      if (!(typeof model.variant === "string" && model.variant.trim().length >= 12)) must(where, '"variant" is missing: which real version you replicate, and why (the one your viewer knows, by their language and place)');
      if (!(typeof model.looks === "string" && model.looks.trim().length >= 20)) must(where, '"looks" is missing: the colours, materials, markings and proportions you saw in the reference photos');
      // A replica is built from technical drawings (shape and parts) and photographs (colour and finish), never from a
      // guess: the board waits until someone has looked at both.
      const listed = (key) => (Array.isArray(model[key]) ? model[key].filter((p) => typeof p === "string" && p.trim()) : []);
      if (!listed("blueprints").length) ((sb.standard ?? 1) >= 3 ? err : warn)(where, '"blueprints" is empty: find the technical drawings first (blueprint, dimensional drawing, exploded view, parts list, cross-section, patent figures), look at them, and list each one; the model and the storyboard are built from them (references/detail.md)');
      if (!listed("photos").length) warn(where, '"photos" is empty: the drawings give the shape; list the photographs you took colour, finish and markings from, or ask the person for some');
      // A mechanism is shown on the board as its drawing shows it: the blueprint itself, placed in the frame.
      const placed = shots.some((shot) => (shot.frames ?? []).some((fr) => fr.from || (fr.draw ?? []).some((thing) => "blueprint" in thing)));
      if (listed("blueprints").length && !placed) warn(where, 'no frame shows a blueprint: put the drawing itself in the mechanism shots ({ "blueprint": "file", "at": [x, y, w, h], "crop": [...] }), or trace it exactly and name the drawing in the frame\'s "from"');
      // Every part the drawings show is either drawn somewhere in the film or listed as left out, with why.
      const said = JSON.stringify(shots.map((shot) => [shot.screen, shot.camera, shot.motion, shot.caption, shot.voice, shot.frames])).toLowerCase();
      const skipped = listed("notShown").join(" ").toLowerCase();
      for (const part of Array.isArray(model.parts) ? model.parts : []) {
        const name = String(part).toLowerCase().replace(/\(.*?\)/g, "").split(/[:,;]/)[0].trim();
        const key = name.split(/\s+/).filter((w) => w.length > 3).slice(0, 2);
        if (key.length && !key.some((w) => said.includes(w)) && !key.some((w) => skipped.includes(w))) warn(where, `part "${name}" is in the model sheet but no shot shows or names it: draw it where it matters, or list it in "notShown" with why`);
      }
      if (typeof model.looks === "string" && /assum|guess|unverified|belum dicek|asumsi/i.test(model.looks)) warn(where, '"looks" still holds assumptions: confirm them from a photo, or ask the person, before you build the model');
      if (!Array.isArray(model.parts) || model.parts.length < 5) must(where, '"parts" needs at least five named parts, as a teardown or cross-section shows them');
    }
  }
  const used = new Set();
  let previousEnd = 0;
  let frameCount = 0;
  shots.forEach((shot, i) => {
    const where = `shot ${shot.id ?? i + 1}`;
    need(shot, "id", where);
    if (!acts.has(shot.act)) err(where, `act "${shot.act}" is not one of the storyboard's acts`);
    if (!TYPES.includes(shot.type)) err(where, `type "${shot.type}" is not one of ${TYPES.join(", ")}`);
    for (const [key, min] of Object.entries(MIN)) need(shot, key, where, min);
    const screenLimit = portrait ? SCREEN.portrait : SCREEN.landscape;
    if (typeof shot.screen === "string" && shot.screen.length > screenLimit) warn(where, `the "screen" description is ${shot.screen.length} characters (keep a frame note under ${screenLimit}): say what the frame shows, not the whole shot`);
    if (i < shots.length - 1) need(shot, "carries", where, 8);
    if (CAMERA_TYPES.includes(shot.type) && !(typeof shot.camera === "string" && shot.camera.trim().length >= 30)) must(where, '"camera" is missing or too thin: where the camera starts and ends, the lens and what is in focus (references/detail.md)');
    if (i >= 1 && shot.camera && shots[i - 1].camera && shot.camera.trim() === shots[i - 1].camera.trim()) warn(where, "the same camera move as the shot before: change the angle or the move");
    if (Math.abs(shot.start - previousEnd) > 1e-3) err(where, `starts at ${shot.start} but the shot before ends at ${previousEnd}: no gaps, no overlaps`);
    const dur = shot.end - shot.start;
    if (dur < SHOT.shortest) err(where, `${dur.toFixed(2)} s is too short to read (minimum ${SHOT.shortest} s)`);
    if (dur > SHOT.longest) err(where, `${dur.toFixed(2)} s is too long without a new picture (maximum ${SHOT.longest} s): split it`);
    previousEnd = shot.end;
    // A spoken line. Once the film is cut to its take, the shot's length is the line's and there is nothing to fit.
    if (shot.voice) {
      if (!cutToTake) {
        const speed = plain(shot.voice).length / Math.max(0.3, dur - 0.3);
        if (speed > 27) err(where, `the spoken line is ${plain(shot.voice).length} characters for a ${dur.toFixed(1)} s shot: no voice speaks that fast (the take will set the real length)`);
      }
      // A number is a claim, whether said, captioned or drawn; a version token is not.
      if (statesNumber(shot.voice) && !(shot.facts?.length > 0)) err(where, "the spoken line states a number but the shot cites no fact");
      else if (statesNumberWord(shot.voice) && !(shot.facts?.length > 0)) warn(where, "the spoken line states a number in words but the shot cites no fact: cite the row that carries it, or say it another way");
    }
    // Captions are read, so they get a reading-speed check. (A shot with no caption shows its spoken line instead.)
    if (shot.caption) {
      const text = shot.caption.replaceAll("*", "");
      const speed = text.length / Math.max(0.5, dur - 0.5);
      if (text.length > READING.longest) err(where, `caption is ${text.length} characters (maximum ${READING.longest}): it will not fit two lines`);
      if (speed > READING.error) err(where, `caption needs ${speed.toFixed(0)} characters a second (maximum ${READING.error}): shorten it or lengthen the shot`);
      else if (speed > READING.warn) warn(where, `caption needs ${speed.toFixed(0)} characters a second (comfortable is under ${READING.warn})`);
      // A number on screen is a claim: it has to point at a fact.
      if (statesNumber(text) && !(shot.facts?.length > 0)) err(where, "the caption states a number but the shot cites no fact");
      else if (statesNumberWord(text) && !(shot.facts?.length > 0)) warn(where, "the caption states a number in words but the shot cites no fact: cite the row that carries it, or say it another way");
    }
    for (const id of shot.facts ?? []) {
      if (!facts.has(id)) err(where, `cites fact "${id}", which is not in the fact sheet`);
      used.add(id);
    }
    // Every string that becomes a picture must be in the film's language, and a number in the lettering is a claim too.
    for (const [field, text] of visualTexts(shot)) {
      const leak = languageLeak(text, sb.language);
      if (leak) err(where, `the ${field} looks ${leak.language === "en" ? "English" : "Spanish"} in a film written in ${sb.language} ("${leak.word}"): write it in ${sb.language}`);
    }
    for (const [field, text] of visualClaims(shot)) {
      if (statesNumber(text) && !(shot.facts?.length > 0)) {
        const token = numberClaims(text)[0];
        err(where, `the ${field} states a number${token ? ` ("${token}")` : ""} but the shot cites no fact`);
      } else if (statesNumberWord(text) && !(shot.facts?.length > 0)) {
        warn(where, `the ${field} states a number in words but the shot cites no fact: cite the row that carries it, or say it another way`);
      }
    }
    for (const [field, text] of [["voice", shot.voice], ["caption", shot.caption]]) {
      const leak = languageLeak(text, sb.language);
      if (leak) err(where, `the ${field} looks ${leak.language === "en" ? "English" : "Spanish"} in a film written in ${sb.language} ("${leak.word}"): write it in ${sb.language}`);
    }
    // A claim of success may not lean on a fact the pack records as failed or as a known gap.
    // Only what a viewer hears or reads is checked: production prose in "screen"
    // and in frame notes ("the camera works…") is not a claim about the film.
    const claimedPass = PASS_CLAIM.test([shot.voice, shot.caption, ...visualClaims(shot).map(([, text]) => text)].filter(Boolean).join(" "));
    if (claimedPass) {
      const failed = (shot.facts ?? []).map((id) => facts.get(id)).filter((fact) => fact && PACK_BAD.has(fact.pack_status));
      if (failed.length) err(where, `claims that it works while fact ${failed[0].id} has pack_status "${failed[0].pack_status}": say what failed, or drop the claim`);
    }
    // The citation is the hard rule; the claim carrying the number is the
    // check a person did by hand in the series. Warn, because a claim may
    // state the same figure in words or in another unit.
    if (facts.size && shot.facts?.length) {
      const claims = shot.facts.map((id) => facts.get(id)?.claim ?? "").join(" ");
      const check = (label, body) => {
        for (const token of new Set(numberClaims(body))) {
          if (!claimHasNumber(claims, token)) warn(where, `the ${label}'s number "${token}" is not in the claim of the fact(s) it cites (${shot.facts.join(", ")}): say which row carries it`);
        }
      };
      if (shot.caption) check("caption", shot.caption);
      for (const [field, text] of visualClaims(shot)) check(field, text);
    }
    // The frames: the shot drawn, more than once, in the frame's own coordinates.
    const frames = shot.frames ?? [];
    frameCount += frames.length;
    const wanted = dur >= FRAMES.long ? FRAMES.each + 1 : FRAMES.each;
    if (frames.length < wanted) err(where, `has ${frames.length} drawn frame(s): a ${dur.toFixed(1)} s shot needs at least ${wanted} (how it starts, what happens, how it ends)`);
    frames.forEach((frame, k) => {
      const at = `${where} frame ${k + 1}`;
      need(frame, "note", at, 20);
      if (!(frame.at >= 0 && frame.at <= 1)) err(at, '"at" must say where in the shot this frame is, from 0 (its start) to 1 (its end)');
      if (!(frame.draw?.length >= 2)) err(at, "draws fewer than two things: sketch the subject and what is around it");
      for (const thing of frame.draw ?? []) {
        const kind = Object.keys(thing)[0];
        if (!THINGS.includes(kind)) err(at, `draws something the sketcher does not know: ${JSON.stringify(thing).slice(0, 60)}`);
        else if (kind === "text") warn(at, 'uses "text" as a thing, which draws nothing: write { "label": [x, y], "text": "..." }');
        else if (!["camera", "cut", "path", "blueprint"].includes(kind) && !Array.isArray(thing[kind])) err(at, `"${kind}" needs its numbers in a list, like { "${kind}": [x, y, ...] }; got ${JSON.stringify(thing[kind]).slice(0, 40)}`);
      }
      if (k > 0 && !(frame.at > frames[k - 1].at)) err(at, "comes before the frame before it");
    });
    // Cuts sit on the music's grid when there is one.
    if (sb.music?.beat && i > 0 && !narrated) {
      const off = (((shot.start - (sb.music.offset ?? 0)) % sb.music.beat) + sb.music.beat) % sb.music.beat;
      if (Math.min(off, sb.music.beat - off) > 0.05) warn(where, `starts ${Math.min(off, sb.music.beat - off).toFixed(2)} s off the beat`);
    }
    if (i >= 2 && shots[i - 1].type === shot.type && shots[i - 2].type === shot.type) err(where, `third "${shot.type}" shot in a row: change the kind of picture`);
  });
  if (shots.length && Math.abs(previousEnd - sb.duration) > 1e-3) err("storyboard", `the last shot ends at ${previousEnd} but the film is ${sb.duration} s`);
  if (shots.length && shots[0].start !== 0) err("storyboard", "the first shot must start at 0");
  // Before a narrated film has its take, its length is a guess: the counts are checked, but only as warnings.
  const guessed = narrated && !cutToTake;
  const countRule = guessed ? (where, text) => warn(where, `${text} (judged on the planned length; the take sets the real one)`) : err;
  const fewest = Math.ceil(sb.duration / SHOT.average);
  // In a narrated film the lines set the shots: a shot short of the average is a warning there (each shot's own
  // length is still checked, and so is the number of drawn frames), not a reason to split a line in two.
  const shotRule = narrated ? (where, text) => warn(where, `${text}: if a shot holds one picture too long, give it a second frame or split its line`) : countRule;
  if (shots.length < fewest) shotRule("storyboard", `${shots.length} shots for ${sb.duration} s: at least ${fewest} are needed (one new picture about every ${SHOT.average} s)`);
  const fewestFrames = Math.ceil(sb.duration * FRAMES.perSecond);
  if (frameCount < fewestFrames) countRule("storyboard", `${frameCount} drawn frames for ${sb.duration} s: at least ${fewestFrames} are needed (about one every 1.25 s)`);
  if (new Set(shots.map((shot) => shot.type)).size < 4) err("storyboard", "fewer than four kinds of shot: vary the picture (type, 3D, diagram, chart, macro, wide...)");
  // A shot made of type says its line itself; every other shot needs a caption.
  const spoken = shots.filter((shot) => !["type", "endcard"].includes(shot.type));
  if (spoken.length && spoken.filter((shot) => shot.caption || shot.voice).length / spoken.length < 0.85) err("storyboard", "fewer than 85% of the shots that are not type carry a caption: the film must explain itself with the sound off");
  // A short made to loop ends by running into its own start: its last line leads into its first, its last picture
  // into its first. It has no endcard and no silent poster (references/narration.md, "The loop").
  if (sb.loop) {
    const where = "loop";
    if (typeof sb.loop !== "object") err(where, '"loop" is an object: { "line": how the last line runs into the first, "picture": how the last frame becomes the first }');
    else {
      need(sb.loop, "line", where, 20);
      need(sb.loop, "picture", where, 20);
    }
    const last = shots.at(-1);
    if (last && !last.voice && narrated) err(where, `the last shot ${last.id} is silent: in a loop the last words run into the first, so the film ends while someone is speaking`);
    if (last?.type === "endcard") err(where, "an endcard stops the loop: end on the picture the film opens with");
    // In a film that speaks the words are its voice; in a captions-only film, its captions.
    const said = (shot) => (narrated ? shot.voice : shot.caption)?.replaceAll("*", "").trim();
    const firstWord = said(shots[0] ?? {})?.split(/\s+/)[0];
    const lastLine = [...shots].reverse().map(said).find(Boolean);
    if (!narrated && last && !said(last)) warn(where, `the last shot ${last.id} has no caption: in a captions-only loop the last words on screen lead into the first`);
    if (lastLine && /[.!?]["')\]]*$/.test(lastLine)) warn(where, `the last line ends on "${lastLine.slice(-12)}": a full stop closes the loop; end it open, so it runs on into "${firstWord ?? "the first line"}"`);
  } else {
    if (shots.length && !["recap", "endcard"].includes(shots.at(-1).type)) err("storyboard", 'the last shot must be a "recap" or an "endcard"');
    if (shots.length && !shots.some((shot) => shot.type === "recap")) err("storyboard", "no recap shot: say again, in one frame, what the viewer now knows");
    if (portrait && narrated) warn("storyboard", 'a portrait short that does not loop: shorts are replayed, so make the end run into the start ("loop", references/narration.md)');
  }
  for (const act of acts.keys()) if (!shots.some((shot) => shot.act === act)) err(`act ${act}`, "has no shots");
  for (const id of facts.keys()) if (!used.has(id)) warn(`fact ${id}`, "is never cited by a shot");

  return { errors, warns, shots, facts, acts, frameCount, narrated, cutToTake, W, H, portrait };
}
