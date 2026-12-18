// Vertex AI audio for the narration: one Gemini TTS take, and the time of every word from Speech-to-Text.
// The film keeps its contract: the script is performed once, in one call, and the picture is cut to that take.
//
//   performVertex({ text, voice })     -> { audio, mime, model, voiceName, languageCode }
//       Vertex AI generateContent with a Gemini TTS model and a prebuilt voice. One call for the whole script.
//       voice.model names the model (default gemini-2.5-flash-preview-tts) and voice.voice_id the prebuilt
//       voice (e.g. Kore) — never an ElevenLabs id. Auth: LANDINGS_VERTEX_SA (service account json) or
//       Application Default Credentials; project from auth / LANDINGS_VERTEX_PROJECT / GOOGLE_CLOUD_PROJECT /
//       gcloud; location from LANDINGS_VERTEX_LOCATION (default "global").
//   transcribeWords({ take, duration, languageCode }) -> [{ text, start, end }]
//       Google Cloud Speech-to-Text v1. The API refuses inline audio over 60 s, so a longer take is cut at
//       silences into <=50 s chunks and each chunk is recognized with word offsets, the times shifted back
//       onto the take's clock. Same credentials as Vertex.
//   estimateWordTimes(text, duration) -> [{ text, start, end }]
//       The explicit fallback when Speech-to-Text is unavailable: times shared out by word length. It is a
//       guess between words, marked as such in voice.json; the film cuts on it only when asked (--estimate-words).
//
// No CLI here: kit/audio/voice.mjs orchestrates and owns the take, the manifest and the cut.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const env = (name) => process.env[name]?.trim() || undefined;

// BCP-47 for the speech services. The storyboard's `language` stays the two-letter code the checker knows.
export function languageCodeFor(language) {
  if (!language) return "en-US";
  if (language.includes("-")) return language;
  const usual = { id: "id-ID", en: "en-US", es: "es-US" };
  if (usual[language]) return usual[language];
  // Intl knows the region the code normally belongs to (ja -> ja-JP, ko -> ko-KR, zh -> zh-CN), which is what
  // the speech services expect; uppercasing the language code invents locales like ja-JA that do not exist.
  try {
    const locale = new Intl.Locale(language).maximize();
    return locale.region ? `${locale.language}-${locale.region}` : language;
  } catch {
    return language;
  }
}

// audio/L16;codec=pcm;rate=24000 is raw PCM, not a container: the sample rate comes from the mime.
export function rateFromMime(mime = "") {
  return Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24000);
}

// The audio of a generateContent reply, or the reason there is none (a blocked prompt, a cut-off candidate).
// A reply can carry audio and still have stopped early at the output limit: that audio is a truncated take,
// not a short one, and must never be written as the narration.
export function audioFromResponse(payload) {
  const candidate = payload?.candidates?.[0] ?? {};
  const finish = candidate.finishReason;
  for (const part of candidate.content?.parts ?? []) {
    const inline = part.inlineData ?? part.inline_data ?? {};
    if (inline.data) {
      if (finish && finish !== "STOP") throw new Error(`Vertex returned audio but the model stopped early (${finish}): the take is cut off, perform it again`);
      return { audio: Buffer.from(inline.data, "base64"), mime: String(inline.mimeType ?? inline.mime_type ?? "") };
    }
  }
  const reason = payload?.promptFeedback?.blockReason ?? finish ?? "no audio in the response";
  throw new Error(`Vertex returned no audio (${reason})`);
}

let cached = null; // { token, project, until }
async function vertexContext() {
  if (cached && Date.now() < cached.until) return cached;
  // Imported here, not at module load: a workspace that never uses Vertex does not need the package.
  let GoogleAuth;
  try {
    ({ GoogleAuth } = await import("google-auth-library"));
  } catch {
    throw new Error("Vertex needs google-auth-library in the workspace: run npm install (it is in package.json)");
  }
  const keyFile = env("LANDINGS_VERTEX_SA");
  const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"], ...(keyFile ? { keyFile } : {}) });
  const client = await auth.getClient();
  const { token } = await client.getAccessToken();
  // User ADC needs a quota project on APIs whose URL carries none (Speech-to-Text); service accounts do not.
  const quotaProject = typeof auth.getQuotaProjectId === "function" ? await auth.getQuotaProjectId().catch(() => undefined) : undefined;
  let project = await auth.getProjectId().catch(() => undefined) ?? env("LANDINGS_VERTEX_PROJECT") ?? env("GOOGLE_CLOUD_PROJECT") ?? env("GCLOUD_PROJECT");
  if (!project) {
    const gcloud = spawnSync("gcloud", ["config", "get-value", "project"], { encoding: "utf8" });
    project = gcloud.status === 0 ? gcloud.stdout.trim() || undefined : undefined;
  }
  if (!token) throw new Error("no Google access token: set LANDINGS_VERTEX_SA or run gcloud auth application-default login");
  if (!project) throw new Error("no Google Cloud project: set LANDINGS_VERTEX_PROJECT or GOOGLE_CLOUD_PROJECT, or configure gcloud");
  cached = { token, project, quotaProject, until: Date.now() + 45 * 60 * 1000 };
  return cached;
}

// Only 429 is retried by default: a 5xx can arrive after a take was generated and billed, so the caller decides.
async function call(url, headers, body, what, { timeoutMs = 600000, retry = [429] } = {}) {
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      // A long take can be generated and billed even when the connection dies: do not retry blind.
      throw new Error(`${what} did not answer (${error.message}); if it was a take, it may still have been generated and billed`);
    }
    const text = await response.text();
    if (response.ok) {
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`${what} returned a non-JSON answer: ${text.slice(0, 200)}`);
      }
    }
    if (retry.includes(response.status) && attempt < 2) {
      await new Promise((done) => setTimeout(done, 3000 * (attempt + 1)));
      continue;
    }
    throw new Error(`${what} answered ${response.status}: ${text.slice(0, 300)}`);
  }
}

export async function performVertex({ text, voice = {} }) {
  const model = String(voice.model ?? "").trim() || "gemini-2.5-flash-preview-tts";
  if (/^eleven[_-]/i.test(model)) throw new Error(`voice.model is "${model}" (ElevenLabs): a Vertex film names a Gemini TTS model, e.g. "gemini-2.5-flash-preview-tts"`);
  const voiceName = String(voice.voice_id ?? "").trim();
  if (!voiceName) throw new Error('the storyboard names no voice: add "voice": { "provider": "vertex", "voice_id": "Kore", "model": "gemini-2.5-flash-preview-tts", "language": "..." }');
  if (/^[0-9A-Za-z]{20}$/.test(voiceName)) throw new Error(`voice.voice_id "${voiceName}" looks like an ElevenLabs id: on Vertex it is a Gemini prebuilt voice name (Kore, Puck, Charon, ...)`);
  const languageCode = String(voice.language_code ?? "").trim() || languageCodeFor(voice.language);
  const { token, project, quotaProject } = await vertexContext();
  const location = env("LANDINGS_VERTEX_LOCATION") ?? env("VERTEX_LOCATION") ?? "global";
  const host = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`;
  const url = `https://${host}/v1/projects/${project}/locations/${location}/publishers/google/models/${model}:generateContent`;
  const body = {
    contents: [{ role: "user", parts: [{ text }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } }, languageCode },
    },
  };
  const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };
  if (quotaProject) headers["x-goog-user-project"] = quotaProject;
  const payload = await call(url, headers, body, "Vertex TTS");
  const { audio, mime } = audioFromResponse(payload);
  return { audio, mime, model, voiceName, languageCode };
}

// ── The take limits ────────────────────────────────────────────────────────
// Gemini TTS returns a hard-capped take (655.05 s / 10,482,092 bytes in the
// Season 3 incident) without an error. A take at the cap, or far shorter than
// the script needs, is a truncated take, never a narration. The floor is
// measured at 180 wpm, the gate's fast bound: an energetic read at ~175 wpm
// is legitimate narration, not a cut-off take.
export const TAKE = { seconds: 640, bytes: 10 * 1024 * 1024, minRatio: 0.7, wpm: 180 };

export function takeProblems({ duration, bytes, words = 0, wpm = TAKE.wpm }) {
  const problems = [];
  if (!(duration > 0)) problems.push("the take has no duration");
  if (duration >= TAKE.seconds) problems.push(`the take is ${duration.toFixed(1)} s: the provider caps it at ${TAKE.seconds} s (split the script at act boundaries)`);
  if (bytes >= TAKE.bytes) problems.push(`the take is ${(bytes / (1024 * 1024)).toFixed(1)} MiB: the provider caps it at 10 MiB (split the script at act boundaries)`);
  if (words > 0 && duration > 0 && wpm > 0) {
    const expected = (words / wpm) * 60;
    if (duration < expected * TAKE.minRatio) {
      problems.push(`the take is ${duration.toFixed(1)} s but ${words} words at ${wpm} wpm needs about ${expected.toFixed(0)} s: under ${Math.round(TAKE.minRatio * 100)}% of the script, so the take is cut off`);
    }
  }
  return problems;
}

// An estimated take is a guess between words: it is never imported silently.
export function estimatedGate({ estimated, accepted }) {
  if (estimated && !accepted) {
    return "word times estimated from the script: pass --accept-estimate to cut on approximate times (recorded in the voice document)";
  }
  return null;
}

// ── A long script, performed a few acts at a time ─────────────────────────
// One take over the provider's cap is truncated, and a take that fails after
// six minutes loses the work. The script is split at act boundaries into a
// few contiguous groups whose longest group is as small as possible; the
// narration and its order are unchanged.
export function planActChunks(sb, { chunks = 3 } = {}) {
  const plain = (text) => String(text ?? "").replace(/\[[^\]]*\]/g, " ").replaceAll("*", "").replace(/\s+/g, " ").trim();
  const wordsOf = (group) => group.shots.reduce((n, shot) => n + plain(shot.voice).split(" ").filter(Boolean).length, 0);
  const groups = [];
  for (const shot of sb.shots ?? []) {
    if (typeof shot.voice !== "string" || !shot.voice.trim()) continue;
    const last = groups.at(-1);
    if (last && last.act === shot.act) last.shots.push(shot);
    else groups.push({ act: shot.act, shots: [shot] });
  }
  if (!groups.length) return [];
  const wanted = Math.max(1, Math.min(chunks, groups.length));
  let best = { max: Infinity, bounds: [] };
  const choose = (start, left, acc) => {
    if (left === 1) {
      const bounds = [...acc, groups.length];
      let max = 0;
      for (let i = 1; i < bounds.length; i++) {
        let words = 0;
        for (let j = bounds[i - 1]; j < bounds[i]; j++) words += wordsOf(groups[j]);
        max = Math.max(max, words);
      }
      if (max < best.max) best = { max, bounds };
      return;
    }
    for (let i = start; i <= groups.length - left + 1; i++) choose(i + 1, left - 1, [...acc, i]);
  };
  choose(1, wanted, [0]);
  const planned = [];
  for (let i = 1; i < best.bounds.length; i++) {
    const acts = groups.slice(best.bounds[i - 1], best.bounds[i]);
    planned.push({
      text: acts.map((group) => group.shots.map((shot) => plain(shot.voice)).join(" ")).join("\n\n"),
      words: acts.reduce((n, group) => n + wordsOf(group), 0),
      acts: acts.map((group) => group.act),
    });
  }
  return planned;
}

// Where each chunk sits on the joined take's clock, and the take's length.
export function joinOffsets(durations, join = 0.35) {
  let at = 0;
  const chunks = durations.map((duration, index) => {
    const from = at;
    at += duration + (index < durations.length - 1 ? join : 0);
    return { from, to: from + duration };
  });
  return { chunks, duration: at };
}

export function offsetWords(words, start) {
  return words.map((word) => ({ ...word, start: word.start + start, end: word.end + start }));
}

// ── Speech-to-Text: the word times for the take ────────────────────────────
const CHUNK = 25; // seconds; the API refuses inline audio over 60 s, so stay clear of it
const parseSeconds = (value) => {
  const text = String(value ?? "").trim().replace(/s$/, "");
  return text ? Number(text) : NaN;
};

function silencesIn(take) {
  const probe = spawnSync("ffmpeg", ["-hide_banner", "-i", take, "-af", "silencedetect=n=-35dB:d=0.15", "-f", "null", "-"], { encoding: "utf8" });
  const found = [];
  let opened = null;
  for (const line of (probe.stderr ?? "").split("\n")) {
    const start = /silence_start:\s*(-?[\d.]+)/.exec(line);
    const end = /silence_end:\s*([\d.]+)/.exec(line);
    if (start) opened = Math.max(0, Number(start[1]));
    if (end && opened !== null) {
      found.push([opened, Number(end[1])]);
      opened = null;
    }
  }
  return found;
}

// Cut the take into spans of at most CHUNK seconds, preferring the middle of a silence near the cut. A span
// that lies entirely inside a detected silence is marked and never sent to the API.
function spansOf(take, duration) {
  const silences = silencesIn(take);
  const spans = [];
  let start = 0;
  while (duration - start > CHUNK) {
    const target = start + CHUNK * 0.9;
    const candidates = silences
      .map(([a, b]) => (a + b) / 2)
      .filter((at) => at > start + 10 && at < start + CHUNK)
      .sort((a, b) => Math.abs(a - target) - Math.abs(b - target));
    const cut = candidates[0] ?? target;
    spans.push({ from: start, to: cut });
    start = cut;
  }
  spans.push({ from: start, to: duration });
  return spans.map((span) => ({ ...span, silent: silences.some(([a, b]) => a <= span.from + 0.05 && b >= span.to - 0.05) }));
}

async function recognize(file, languageCode) {
  const { token, quotaProject } = await vertexContext();
  const body = {
    config: {
      encoding: "MP3",
      sampleRateHertz: 24000,
      languageCode,
      enableWordTimeOffsets: true,
      enableAutomaticPunctuation: true,
      model: "latest_long",
    },
    audio: { content: readFileSync(file).toString("base64") },
  };
  const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };
  if (quotaProject) headers["x-goog-user-project"] = quotaProject;
  const data = await call("https://speech.googleapis.com/v1/speech:recognize", headers, body, "Speech-to-Text", { timeoutMs: 300000, retry: [429, 500, 502, 503] });
  const words = [];
  for (const result of data.results ?? []) {
    for (const word of result.alternatives?.[0]?.words ?? []) {
      const start = parseSeconds(word.startTime);
      const end = parseSeconds(word.endTime);
      if (word.word && Number.isFinite(start) && Number.isFinite(end)) words.push({ text: word.word, start, end, type: "word" });
    }
  }
  return words;
}

// A 25 s chunk that fails is retried with backoff before the take is
// declared untimed: a transient 5xx on one chunk must not cost the take.
async function recognizeWithRetry(file, languageCode, attempt = 0) {
  try {
    return await recognize(file, languageCode);
  } catch (error) {
    if (attempt >= 2) throw error;
    await new Promise((done) => setTimeout(done, 1500 * (attempt + 1)));
    return recognizeWithRetry(file, languageCode, attempt + 1);
  }
}

export async function transcribeWords({ take, duration, languageCode }) {
  const spans = spansOf(take, duration);
  const scratch = join(take, "..", `.stt-${process.pid}`);
  // Partial words survive a failure: the chunks already heard are not paid for twice.
  const partial = join(take, "..", ".stt-partial.json");
  rmSync(scratch, { recursive: true, force: true });
  rmSync(partial, { force: true });
  mkdirSync(scratch, { recursive: true });
  const words = [];
  let failure = null;
  try {
    for (const [index, span] of spans.entries()) {
      if (span.silent) continue;
      const { from, to } = span;
      // Always re-cut, even a single span: the API is told MP3 at 24 kHz, and the take on disk may be 44.1 kHz
      // (an ElevenLabs take) or another container (a take handed in with --take).
      const file = join(scratch, `chunk-${String(index).padStart(2, "0")}.mp3`);
      const cut = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(from), "-t", String(to - from), "-i", take, "-ac", "1", "-ar", "24000", "-c:a", "libmp3lame", "-b:a", "128k", file], { encoding: "utf8" });
      if (cut.status !== 0) throw new Error(`could not cut the take at ${from.toFixed(1)} s: ${(cut.stderr ?? "").slice(0, 200)}`);
      const heard = await recognizeWithRetry(file, languageCode);
      for (const word of heard) {
        word.start += from;
        word.end += from;
        words.push(word);
      }
      writeFileSync(partial, `${JSON.stringify({ take, heard_until: to, words }, null, 1)}\n`);
    }
  } catch (error) {
    failure = error;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (failure) {
    throw new Error(`${failure.message}; ${words.length} word(s) kept in ${partial}`);
  }
  rmSync(partial, { force: true });
  if (!words.length) throw new Error("Speech-to-Text returned no words");
  return words;
}

// ── The fallback when Speech-to-Text is not available ──────────────────────
// Times shared out by word length, punctuation getting a small pause. Good enough to place a cut, not to
// claim the word was heard there: voice.json records the take as estimated.
export function estimateWordTimes(text, duration) {
  const tokens = String(text).split(/\s+/).filter(Boolean);
  if (!tokens.length) throw new Error("the script is empty: there is nothing to time");
  const weights = tokens.map((word) => {
    const letters = word.replace(/[^\p{L}\p{N}]/gu, "").length;
    const pause = /[.!?…]["')\]]*$/.test(word) ? 5 : /[,;:—–]["')\]]*$/.test(word) ? 2 : 0;
    return Math.max(1, letters) + 1 + pause;
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let at = 0;
  return tokens.map((word, i) => {
    const start = at;
    at += (duration * weights[i]) / total;
    return { text: word, start, end: i === tokens.length - 1 ? duration : at, type: "word" };
  });
}
