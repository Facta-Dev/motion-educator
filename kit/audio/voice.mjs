// The narration. A film that speaks is written as one script, performed as one take, and cut to that take:
// the voice is never chopped into sentences and re-spaced, because a voice that restarts on every line is the
// first thing a listener hears as fake.
//
//   node kit/audio/voice.mjs films/NAME                  status: the script, the take, how well they agree, the cut
//   node kit/audio/voice.mjs films/NAME --script         the text to perform, as JSON (the whole take and each shot's part)
//   node kit/audio/voice.mjs films/NAME --take AUDIO --words WORDS
//                                                        take in a performance: AUDIO is a file or an https URL, WORDS the
//                                                        time of every word in it (a transcription with word times: a file
//                                                        or an https URL)
//   node kit/audio/voice.mjs films/NAME --generate       perform it with the ElevenLabs API (ELEVENLABS_API_KEY), which
//                                                        returns the take and its word times together
//   node kit/audio/voice.mjs films/NAME --generate --vertex
//                                                        perform it once with Gemini TTS on Vertex (ADC or
//                                                        LANDINGS_VERTEX_SA), then time its words with Speech-to-Text
//   node kit/audio/voice.mjs films/NAME --generate --vertex --chunk-acts
//                                                        perform a long script a few acts at a time (--chunks 3,
//                                                        --join 0.35), join the chunks with small silences; the take
//                                                        records its chunks and joins
//   node kit/audio/voice.mjs films/NAME --transcribe     time the words of the take already in voice/take.mp3
//                                                        (no new TTS charge); --estimate-words when STT is unavailable
//                                                        needs --accept-estimate, which records the guess in the document
//   node kit/audio/voice.mjs films/NAME --retime         set every shot's start and end in storyboard.json from the take
//
// In storyboard.json each speaking shot has "voice": its part of the script, in order. Read one after another the
// parts are the script. A shot with no "voice" is a silent beat and keeps the length it was given; "hold": seconds
// on a speaking shot adds silence after its line. The storyboard names the voice once:
//   "voice": { "voice_id": "...", "name": "...", "model": "eleven_v3", "language": "id" }
//
// --take and --generate end by retiming. After that the storyboard's times are the take's: a shot starts just before
// its first word. Exit code 1 when there is no take, the script changed since it was performed, or the storyboard's
// times are not the take's.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { estimateWordTimes, estimatedGate, joinOffsets, languageCodeFor, performVertex, planActChunks, rateFromMime, takeProblems, transcribeWords } from "./vertex.mjs";
import { getDoc, putDoc } from "../tools/store.mjs";
import { applyTimes, buildTimeline, cutOf, durationBudget, round } from "./timeline.mjs";
import { cli } from "../tools/cli.mjs";

const { args, has, flag } = cli();
const film = resolve(args.find((arg, i) => !arg.startsWith("--") && !["--take", "--words"].includes(args[i - 1]) && existsSync(arg)) ?? ".");
const sb = getDoc(film, "storyboard");
if (!sb) throw new Error("pass the film's folder (the one with its storyboard document)");
const dir = join(film, "voice");
let manifest = getDoc(film, "voice");
if (manifest && manifest.invalidated) manifest = null;
let chunked = null;
const vertex = has("--vertex");
const estimate = has("--estimate-words");
const acceptEstimate = has("--accept-estimate");
if (has("--chunk-acts") && !(has("--generate") && vertex)) {
  throw new Error("--chunk-acts needs --generate --vertex: it performs one act-sized take at a time on Vertex");
}

// How the cut sits on the voice (kit/audio/timeline.mjs).
const cut = cutOf(sb);
const timeline = () => buildTimeline({ manifest, shots, cut });

// ── The script ─────────────────────────────────────────────────────────────
const shots = sb.shots ?? [];
const speaking = shots.filter((shot) => typeof shot.voice === "string" && shot.voice.trim());
// What is performed keeps its direction tags ([warmly], [pause]); what is read and matched does not.
const plain = (text) => text.replace(/\[[^\]]*\]/g, " ").replaceAll("*", "").replace(/\s+/g, " ").trim();
const tokensOf = (text) => plain(text).split(" ").filter(Boolean);
const key = (word) => word.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
// One take, a paragraph an act: a new act is a new breath.
function takeText() {
  let text = "";
  let act = null;
  for (const shot of speaking) {
    text += text ? (shot.act !== act ? "\n\n" : " ") : "";
    text += shot.voice.replaceAll("*", "").trim();
    act = shot.act;
  }
  return sb.voice?.direction ? `${sb.voice.direction} ${text}` : text;
}
// The text Vertex speaks: no ElevenLabs delivery tags and no direction line (they are not spoken there).
function vertexTakeText() {
  let text = "";
  let act = null;
  for (const shot of speaking) {
    text += text ? (shot.act !== act ? "\n\n" : " ") : "";
    text += shot.voice.replaceAll("*", "").replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
    act = shot.act;
  }
  return text.trim();
}
const secondsOf = (file) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).toString());
// Gemini TTS returns raw PCM (audio/L16) or WAV; the film wants one mp3 named take.mp3. It is encoded to a
// neighbour and renamed, so a failed encode leaves the take that was already there untouched.
function writeTake({ audio, mime }, outFile) {
  mkdirSync(dir, { recursive: true });
  const scratch = join(dir, `.incoming-take.${process.pid}`);
  const next = join(dir, `.incoming-take.${process.pid}.mp3`);
  writeFileSync(scratch, audio);
  const wav = !mime || /wav/i.test(mime);
  const input = wav ? ["-i", scratch] : ["-f", "s16le", "-ar", String(rateFromMime(mime)), "-ac", "1", "-i", scratch];
  const encoded = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...input, "-ac", "1", "-ar", "24000", "-c:a", "libmp3lame", "-b:a", "128k", next], { encoding: "utf8" });
  if (encoded.status !== 0) {
    rmSync(next, { force: true });
    // The TTS audio was paid for: keep the raw bytes where a person can encode them by hand.
    throw new Error(`could not write the take: ${(encoded.stderr || "").slice(0, 300)}; the TTS audio is kept at ${scratch}`);
  }
  rmSync(scratch, { force: true });
  renameSync(next, outFile);
  return outFile;
}

// A long script performed a few acts at a time (the provider caps one take
// near 640 s / 10 MiB and reports no error). Each chunk is one Vertex call;
// the chunks are joined with small silences and the take records where each
// sits, so a later reader knows the narration was not performed in one call.
async function performVertexChunks(outFile) {
  const chunks = planActChunks(sb, { chunks: Number(flag("--chunks") ?? 3) });
  if (chunks.length < 2) return null;
  const joinSeconds = Number(flag("--join") ?? 0.35);
  const scratch = join(dir, `.chunks-${process.pid}`);
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  const parts = [];
  let first = null;
  try {
    for (const [index, chunk] of chunks.entries()) {
      const performed = await performVertex({ text: chunk.text, voice: sb.voice });
      first ??= performed;
      const wav = !performed.mime || /wav/i.test(performed.mime);
      const raw = join(scratch, `raw-${index}.${wav ? "wav" : "pcm"}`);
      writeFileSync(raw, performed.audio);
      const out = join(scratch, `chunk-${index}.wav`);
      const input = wav ? ["-i", raw] : ["-f", "s16le", "-ar", String(rateFromMime(performed.mime)), "-ac", "1", "-i", raw];
      const encoded = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...input, "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", out], { encoding: "utf8" });
      if (encoded.status !== 0) throw new Error(`could not encode act chunk ${index}: ${(encoded.stderr || "").slice(0, 300)}`);
      parts.push({ file: out, duration: secondsOf(out), acts: chunk.acts, words: chunk.words });
      console.log(`act chunk ${index + 1}/${chunks.length}: ${chunk.acts.join("+")}, ${chunk.words} words, ${parts.at(-1).duration.toFixed(1)} s`);
    }
    const silence = join(scratch, "silence.wav");
    let made = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", String(joinSeconds), "-c:a", "pcm_s16le", silence], { encoding: "utf8" });
    if (made.status !== 0) throw new Error(`could not make the join silence: ${(made.stderr || "").slice(0, 300)}`);
    const sequence = [];
    parts.forEach((part, index) => {
      if (index) sequence.push(silence);
      sequence.push(part.file);
    });
    const list = join(scratch, "list.txt");
    writeFileSync(list, `${sequence.map((file) => `file '${file}'`).join("\n")}\n`);
    const combined = join(scratch, "combined.wav");
    made = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list, "-c:a", "pcm_s16le", combined], { encoding: "utf8" });
    if (made.status !== 0) throw new Error(`could not join the act chunks: ${(made.stderr || "").slice(0, 300)}`);
    writeTake({ audio: readFileSync(combined), mime: "audio/wav" }, outFile);
    const offsets = joinOffsets(parts.map((part) => part.duration), joinSeconds);
    return {
      model: first.model,
      voiceName: first.voiceName,
      languageCode: first.languageCode,
      chunks: parts.map((part, index) => ({ acts: part.acts, words: part.words, ...offsets.chunks[index] })),
      joins: Array.from({ length: Math.max(0, parts.length - 1) }, () => joinSeconds),
      duration: offsets.duration,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
// What makes a take stale: other words, another voice or model, or another provider. Not where the acts fall:
// that only moves a breath. A Vertex film speaks the stripped text (no tags, no direction), so editing those does
// not stale its take. The provider prefix is present only for films that name one, so old takes keep their hash.
const providerKey = () => (sb.voice?.provider ? `${sb.voice.provider}\n${sb.voice.language_code ?? ""}\n` : "");
function sha() {
  const body = sb.voice?.provider === "vertex"
    ? `${providerKey()}${sb.voice?.voice_id ?? ""}\n${sb.voice?.model ?? ""}\n${vertexTakeText()}`
    : `${sb.voice?.voice_id ?? ""}\n${sb.voice?.model ?? ""}\n${sb.voice?.direction ?? ""}\n${speaking.map((shot) => shot.voice.replaceAll("*", "").trim()).join(" ")}`;
  return createHash("sha256").update(body).digest("hex").slice(0, 16);
}

if (has("--script")) {
  const script = sb.voice?.provider === "vertex" ? vertexTakeText() : takeText();
  console.log(JSON.stringify({ voice: sb.voice ?? null, characters: script.length, take: script, shots: speaking.map((shot) => ({ id: shot.id, text: shot.voice })) }, null, 2));
  process.exit(0);
}

// ── Taking in a performance ────────────────────────────────────────────────
async function bring(source, name) {
  mkdirSync(dir, { recursive: true });
  const local = join(dir, name);
  if (/^https:\/\//.test(source)) {
    // curl first: it honours a proxy set in the environment, which Node's own fetch does not.
    if (spawnSync("curl", ["-fsSL", "--max-time", "180", "-o", local, source]).status !== 0) {
      const response = await fetch(source);
      if (!response.ok) throw new Error(`could not fetch ${name}: ${response.status}`);
      writeFileSync(local, Buffer.from(await response.arrayBuffer()));
    }
  } else if (resolve(source) !== local) copyFileSync(source, local);
  return local;
}
// Word times arrive in several shapes: { words: [{ text, start, end, type }] } from a transcription, a bare list of
// the same, or [[start, end, word], ...].
function parseWords(data) {
  const list = Array.isArray(data) ? data : (data.words ?? data.transcripts?.[0]?.words ?? []);
  return list
    .map((w) => (Array.isArray(w) ? { start: w[0], end: w[1], text: w[2] } : { start: w.start ?? w.start_time, end: w.end ?? w.end_time, text: w.text ?? w.word, type: w.type }))
    // A delivery tag such as [warmly] can come back in the list as if it were a word; it was not said.
    .filter((w) => w.text?.trim() && !/^\[.*\]$/.test(w.text.trim()) && (w.type ?? "word") === "word" && Number.isFinite(w.start) && Number.isFinite(w.end));
}

function readWords(file) {
  return parseWords(JSON.parse(readFileSync(file, "utf8")));
}
// Lines the heard words up with the written ones (longest common run of matching words), then gives every written
// word a time: its own where it was heard, otherwise shared out between its neighbours by length.
function align(heard) {
  const written = speaking.flatMap((shot) => tokensOf(shot.voice).map((word) => ({ shot: shot.id, word })));
  const a = written.map((w) => key(w.word));
  const b = heard.map((w) => key(w.text));
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) table[i][j] = a[i] && a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  let i = 0;
  let j = 0;
  let matched = 0;
  while (i < a.length && j < b.length) {
    if (a[i] && a[i] === b[j]) {
      Object.assign(written[i], { start: heard[j].start, end: heard[j].end, heard: true });
      matched++;
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  }
  // Fill the words that were not heard as written (a number read out, a name said another way).
  for (let k = 0; k < written.length; k++) {
    if (written[k].heard) continue;
    let end = k;
    while (end < written.length && !written[end].heard) end++;
    const from = k > 0 ? written[k - 1].end : (heard[0]?.start ?? 0);
    const to = end < written.length ? written[end].start : (heard.at(-1)?.end ?? from);
    const size = written.slice(k, end).reduce((n, w) => n + w.word.length + 1, 0);
    let run = 0;
    for (let m = k; m < end; m++) {
      written[m].start = from + ((to - from) * run) / size;
      run += written[m].word.length + 1;
      written[m].end = from + ((to - from) * run) / size;
    }
    k = end;
  }
  // What was said that is not in the script, and what is in the script that was not heard: the places to listen to.
  const missed = written.filter((w) => !w.heard).map((w) => w.word);
  return { written, matched, missed, agreement: written.length ? matched / written.length : 0 };
}

function store(takeFile, heard, source) {
  const duration = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", takeFile]).toString());
  const bytes = statSync(takeFile).size;
  const { written, missed, agreement } = align(heard);
  // The provider caps a take and returns no error; a take at the cap, or far shorter than its words need,
  // is a truncated take. Never cut a film to it.
  const problems = takeProblems({ duration, bytes, words: written.length, wpm: Number(sb.voice?.wpm ?? 140) });
  if (problems.length) throw new Error(`the take cannot be used:\n  ${problems.join("\n  ")}`);
  const lines = {};
  for (const shot of speaking) {
    const mine = written.filter((w) => w.shot === shot.id);
    lines[shot.id] = { text: shot.voice, from: round(mine[0].start), to: round(mine.at(-1).end), words: mine.map((w) => [round(w.start), round(w.end), w.word]) };
  }
  manifest = { version: 2, voice: sb.voice ?? null, sha: sha(), source, take: { file: "take.mp3", duration: round(duration) }, agreement: round(agreement), missed, lines };
}

if (has("--take")) {
  const takeFile = await bring(flag("--take"), "take.mp3");
  if (!flag("--words")) throw new Error("--take needs --words: the time of every word in the take (transcribe it with word times, then pass that file or URL)");
  const wordsFile = await bring(flag("--words"), "words.json");
  const wordsDoc = JSON.parse(readFileSync(wordsFile, "utf8"));
  putDoc(film, "words", wordsDoc);
  store(takeFile, parseWords(wordsDoc), "take and transcription");
}

// ── Vertex AI: one Gemini TTS take, then its word times ────────────────────
if (has("--transcribe") || (has("--generate") && vertex)) {
  if (!speaking.length) throw new Error("this film has no spoken lines: there is nothing to transcribe");
  const takeFile = join(dir, "take.mp3");
  if (has("--generate")) {
    if (sb.voice?.provider !== "vertex") throw new Error('--vertex needs the storyboard to name the provider: "voice": { "provider": "vertex", "voice_id": "Kore", "model": "gemini-2.5-flash-preview-tts", "language": "..." }');
    let performed;
    if (has("--chunk-acts")) {
      chunked = await performVertexChunks(takeFile);
    }
    if (!chunked) {
      performed = await performVertex({ text: vertexTakeText(), voice: sb.voice });
      writeTake(performed, takeFile);
    } else {
      performed = chunked;
    }
    // What this take was performed from, for the recovery path (--transcribe): the manifest is about to be
    // invalidated, and a script edited between the TTS and the word times must not be blessed silently.
    putDoc(film, "take", {
      sha: sha(), model: performed.model, voice: performed.voiceName, languageCode: performed.languageCode,
      ...(chunked ? { chunks: chunked.chunks, joins: chunked.joins } : {}),
    });
    // The old cut describes the old take: until the new word times land, there is no manifest to trust.
    putDoc(film, "voice", { version: 0, invalidated: true, sha: sha() });
    manifest = null;
  } else if (!existsSync(takeFile)) {
    throw new Error("--transcribe needs a take at voice/take.mp3: run --generate (or --generate --vertex) first");
  } else if (manifest?.version === 2 && manifest.sha !== sha()) {
    throw new Error("the script or the voice changed after this take was performed: perform it again (--generate or --generate --vertex) instead of timing the old take");
  } else if (!manifest && getDoc(film, "take")) {
    const mark = getDoc(film, "take");
    if (mark.sha && mark.sha !== sha()) throw new Error("the script or the voice changed after this take was performed: perform it again (--generate or --generate --vertex) instead of timing the old take");
  }
  let heard;
  let estimated = estimate;
  if (estimated) {
    // A guess between words places the cut but did not hear the take: importing it takes an explicit yes.
    const refusal = estimatedGate({ estimated, accepted: acceptEstimate });
    if (refusal) throw new Error(refusal);
    heard = estimateWordTimes(vertexTakeText(), secondsOf(takeFile));
  } else {
    try {
      heard = await transcribeWords({ take: takeFile, duration: secondsOf(takeFile), languageCode: sb.voice?.language_code || languageCodeFor(sb.voice?.language) });
    } catch (error) {
      throw new Error(`the take is saved at voice/take.mp3, but its word times failed: ${error.message}\nEnable Speech-to-Text and run "node kit/audio/voice.mjs ${film} --transcribe" (no new TTS charge), or "… --transcribe --estimate-words" to cut on approximate times.`);
    }
  }
  const fromVertex = sb.voice?.provider === "vertex";
  const voiceSource = fromVertex ? "Vertex TTS" : "the saved take";
  putDoc(film, "words", { words: heard });
  store(takeFile, heard, estimated ? `${voiceSource}, word times estimated from the script` : `${voiceSource} and Speech-to-Text`);
  if (fromVertex) manifest.provider = "vertex";
  if (chunked) Object.assign(manifest, { chunks: chunked.chunks, joins: chunked.joins });
  manifest.estimated = estimated;
  if (estimated) {
    manifest.agreement = null;
    // The document carries the waiver, so a review can see the cut was not heard.
    manifest.estimated_accepted = acceptEstimate;
  }
} else if (has("--generate")) {
  if (sb.voice?.provider === "vertex") throw new Error("this film's voice is on Vertex: run --generate --vertex (or --transcribe)");
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) throw new Error("--generate needs ELEVENLABS_API_KEY; without a key, perform the text from --script with a speech connector and hand it back with --take and --words");
  if (!sb.voice?.voice_id) throw new Error('the storyboard names no voice: add "voice": { "voice_id": "..." }');
  const body = { text: takeText(), model_id: sb.voice.model ?? "eleven_v3", ...(sb.voice.language ? { language_code: sb.voice.language } : {}), ...(sb.voice.settings ? { voice_settings: sb.voice.settings } : {}) };
  // Through curl: it honours a proxy set in the environment, which Node's own fetch does not. The key goes in on
  // curl's standard input, never on its command line.
  mkdirSync(dir, { recursive: true });
  const reply = join(dir, ".reply.json");
  const bodyFile = join(dir, ".request.json");
  writeFileSync(bodyFile, JSON.stringify(body));
  const call = spawnSync(
    "curl",
    ["-sS", "--max-time", "300", "-o", reply, "-w", "%{http_code}", "-X", "POST", "-H", "@-", "-H", "content-type: application/json", "--data-binary", `@${bodyFile}`, `https://api.elevenlabs.io/v1/text-to-speech/${sb.voice.voice_id}/with-timestamps?output_format=mp3_44100_128`],
    { input: `xi-api-key: ${apiKey}\n`, encoding: "utf8" },
  );
  rmSync(bodyFile, { force: true });
  const status = Number(call.stdout);
  const text = existsSync(reply) ? readFileSync(reply, "utf8") : "";
  rmSync(reply, { force: true });
  if (call.status !== 0 || status !== 200) throw new Error(`ElevenLabs answered ${status || call.stderr.trim()}: ${text.slice(0, 300)}`);
  const data = JSON.parse(text);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "take.mp3"), Buffer.from(data.audio_base64, "base64"));
  // The time of every word, from the time of every character it was given.
  const heard = [];
  const a = data.alignment ?? data.normalized_alignment;
  let word = "";
  let from = 0;
  let depth = 0;
  a?.characters?.forEach((ch, i) => {
    if (ch === "[") depth++;
    if (depth === 0 && !/\s/.test(ch)) {
      if (!word) from = a.character_start_times_seconds[i];
      word += ch;
    } else if (word) {
      heard.push({ text: word, start: from, end: a.character_end_times_seconds[i - 1] });
      word = "";
    }
    if (ch === "]") depth = Math.max(0, depth - 1);
  });
  if (word) heard.push({ text: word, start: from, end: a.character_end_times_seconds.at(-1) });
  putDoc(film, "words", { words: heard.map((w) => ({ ...w, type: "word" })) });
  store(join(dir, "take.mp3"), heard, "ElevenLabs API with timestamps");
}

// ── The cut: every shot's time, from the take ──────────────────────────────

// Subtitles for the platform's own captions: one cue a shot, in the film's time.
function writeSubtitles(plan) {
  const stamp = (t) => {
    const ms = Math.round(t * 1000);
    const pad = (n, size = 2) => String(n).padStart(size, "0");
    return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
  };
  const cues = speaking.map((shot, i) => {
    const from = plan.said[shot.id].from;
    const next = speaking[i + 1];
    // A cue ends just before the next one starts, so no two cues overlap.
    const to = next ? Math.max(from + 0.05, plan.said[next.id].from - 0.01) : plan.said[shot.id].to + 0.15;
    return `${i + 1}\n${stamp(from)} --> ${stamp(to)}\n${plain(shot.voice)}\n`;
  });
  writeFileSync(join(dir, "subtitles.srt"), cues.join("\n"));
}

function retime() {
  const plan = timeline();
  Object.assign(manifest, { pieces: plan.pieces, film: plan.said, duration: plan.duration });
  mkdirSync(dir, { recursive: true });
  putDoc(film, "voice", manifest);
  putDoc(film, "storyboard", applyTimes(getDoc(film, "storyboard"), plan));
  for (const shot of shots) Object.assign(shot, plan.times[shot.id]);
  sb.duration = plan.duration;
  writeSubtitles(plan);
  return plan;
}

// Shots split, joined or renamed after the take, with the words unchanged: the take still fits, so match its words
// to the shots again before cutting.
if (manifest?.version === 2 && has("--retime") && speaking.some((shot) => !manifest.lines[shot.id])) {
  const wordsDoc = getDoc(film, "words");
  if (!wordsDoc) throw new Error("the shots changed since the take and the words document is missing: hand the take back with --take and --words");
  const kept = { provider: manifest.provider, estimated: manifest.estimated, accepted: manifest.estimated_accepted, chunks: manifest.chunks, joins: manifest.joins };
  store(join(dir, manifest.take.file), parseWords(wordsDoc), manifest.source);
  if (kept.provider) manifest.provider = kept.provider;
  if (kept.accepted) manifest.estimated_accepted = true;
  if (kept.chunks) Object.assign(manifest, { chunks: kept.chunks, joins: kept.joins });
  if (kept.estimated) {
    manifest.estimated = true;
    manifest.agreement = null;
  }
}

if (manifest?.version === 2 && (has("--take") || has("--generate") || has("--transcribe") || has("--retime"))) {
  const plan = retime();
  console.log(`retimed: ${shots.length} shots, ${plan.duration.toFixed(2)} s, the take in ${plan.pieces.length} stretch(es)`);
  for (const junk of [".incoming-take", ".incoming-words"]) rmSync(join(dir, junk), { force: true });
}

// ── Status ─────────────────────────────────────────────────────────────────
let bad = 0;
const problem = (text) => {
  bad++;
  console.log(`  FIX  ${text}`);
};
if (!speaking.length) {
  console.log("no shot has a voice line: this film explains with captions only");
  process.exit(0);
}
const text = takeText();
const words = speaking.reduce((n, shot) => n + tokensOf(shot.voice).length, 0);
console.log(`script: ${speaking.length} speaking shots, ${words} words, ${text.length} characters${sb.voice?.name ? `, voice ${sb.voice.name}` : ""}${sb.voice?.model ? ` (${sb.voice.model})` : ""}${sb.voice?.provider ? `, ${sb.voice.provider}` : ""}`);
if (!manifest || manifest.version !== 2) {
  problem(manifest ? "this film was recorded line by line (the old way): perform the whole script as one take (--script, then --take and --words, or --generate)" : "no take yet: perform the script (--script, then --take and --words, or --generate)");
} else {
  if (manifest.sha !== sha()) problem("the script or the voice changed after the take was performed: perform it again");
  const spoken = manifest.lines[speaking.at(-1).id].to - manifest.lines[speaking[0].id].from;
  // The word times come from the speech service itself (or a transcription of its audio): matching them says the
  // alignment worked, not that every word was pronounced well. Only a person listening can say that.
  if (manifest.provider) console.log(`source: ${manifest.provider}${manifest.estimated ? " (estimated word times)" : ""}`);
  if (manifest.estimated) {
    console.log(`take:   ${manifest.take.duration.toFixed(2)} s, ${(words / (spoken / 60)).toFixed(0)} words a minute; word times estimated from the script, not transcribed (the cuts are approximate — listen before delivering)`);
  } else {
    console.log(`take:   ${manifest.take.duration.toFixed(2)} s, ${(words / (spoken / 60)).toFixed(0)} words a minute, ${(manifest.agreement * 100).toFixed(0)}% of the script aligned with the take (not a pronunciation check)`);
  }
  const takePath = join(dir, manifest.take.file ?? "take.mp3");
  if (!existsSync(takePath)) problem("the take file the manifest names is missing: perform the script again");
  else {
    const onDisk = secondsOf(takePath);
    if (Math.abs(onDisk - manifest.take.duration) > 0.1) problem(`the take on disk is ${onDisk.toFixed(2)} s, but the manifest describes ${manifest.take.duration.toFixed(2)} s: run --transcribe (or perform it again)`);
  }
  if (manifest.missed?.length) console.log(`        not heard as written (listen to these): ${manifest.missed.slice(0, 16).join(" ")}${manifest.missed.length > 16 ? " ..." : ""}`);
  // The duration budget: projected from the words at the measured pace, unless a waiver is recorded.
  const maxSeconds = Number(sb.max_seconds ?? sb.voice?.max_seconds ?? 0);
  if (maxSeconds > 0) {
    const measured = words / (spoken / 60);
    const waiver = sb.budget_waiver ?? sb.voice?.budget_waiver ?? null;
    const budget = durationBudget({ words, wpm: measured, maxSeconds, waiver });
    if (budget.over && !budget.waived) {
      problem(`projected ${budget.projected.toFixed(0)} s at ${measured.toFixed(0)} wpm exceeds the ${maxSeconds} s budget: cut the script, or record a waiver (storyboard "budget_waiver")`);
    } else if (budget.over) {
      console.log(`budget: projected ${budget.projected.toFixed(0)} s over ${maxSeconds} s, waived: ${waiver}`);
    }
  }
  if (manifest.agreement != null && manifest.agreement < 0.8) problem("less than 80% of the script was heard as written: the take may have gone wrong, or the word times belong to another take");
  if (!manifest.pieces) problem("the take has not been cut: run --retime");
  else {
    const plan = timeline();
    const drift = shots.some((shot) => Math.abs(shot.start - plan.times[shot.id].start) > 0.02 || Math.abs(shot.end - plan.times[shot.id].end) > 0.02);
    if (drift) problem("the storyboard's times are not the take's (it was rewritten after the take): run --retime");
    for (const shot of shots) {
      const line = manifest.lines[shot.id];
      const t = plan.times[shot.id];
      console.log(`${shot.id.padEnd(5)} ${t.start.toFixed(2).padStart(6)} → ${t.end.toFixed(2).padStart(6)}  ${(t.end - t.start).toFixed(2).padStart(5)} s  ${line ? plain(line.text).slice(0, 64) : "(silent)"}`);
    }
    console.log(`film:   ${plan.duration.toFixed(2)} s`);
  }
}
process.exit(bad ? 1 : 0);
