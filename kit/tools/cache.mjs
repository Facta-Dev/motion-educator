// What a rendered segment is made from, and which film files do not count.
// The fingerprint is the cache key: change any input and the segment is
// rebuilt; change a cue sheet or an export and it is reused.
import { createHash } from "node:crypto";

// Files under the film folder that the picture is not made from. The
// storyboard is hashed as a document version instead (see below); cues and
// media feed the sound, not the picture.
export function skipsFilmFile(name) {
  return ["out", "storyboard", "source", "social", "voice", "node_modules"].includes(name)
    || /^cues\.|^storyboard\.json$|^storyboard\.html$|^events\.json$|\.mp3$|\.wav$|\.py$|\.md$|\.srt$|\.vtt$|^\./.test(name);
}

// Hash [name, content] pairs in order: a changed file or a renamed one changes
// the digest.
const updateFiles = (hash, files) => {
  for (const [name, content] of files) hash.update(name).update(content);
  return hash;
};

// `files` is an ordered list of [name, content] pairs from the film, engine,
// css and template folders. `storyboard` and `voice` are { version, sha } from
// the registry, or null when the film has no document (the file is then in
// `files`). The voice cut changes when captions appear, so it is an input.
// The components of the key, so --cache-report can say which one changed.
export function componentHashes({ filmFiles = [], engineFiles = [], cssFiles = [], templateFiles = [], storyboard = null, voice = null, format, fps, segment = 4, raw = false }) {
  const group = (files) => updateFiles(createHash("sha256"), files).digest("hex");
  return {
    film: group(filmFiles),
    engine: group(engineFiles),
    css: group(cssFiles),
    template: group(templateFiles),
    storyboard: storyboard ? `${storyboard.version}:${storyboard.sha}` : "",
    voice: voice ? `${voice.version}:${voice.sha}` : "",
    settings: `${format}@${fps}/${segment}${raw ? "raw" : ""}`,
  };
}

export function readComponents(text) {
  const parts = {};
  for (const line of String(text ?? "").split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) parts[line.slice(0, at)] = line.slice(at + 1);
  }
  return parts;
}

export function writeComponents(components) {
  return `${Object.entries(components).map(([key, value]) => `${key}=${value}`).join("\n")}\n`;
}

export function changedComponents(before, after) {
  return Object.keys(after).filter((key) => before?.[key] !== after[key]);
}

export function sourceFingerprint({ files = [], storyboard = null, voice = null, format, fps, segment = 4, raw = false }) {
  const hash = updateFiles(createHash("sha256"), files);
  if (storyboard) hash.update(`storyboard:${storyboard.version}:${storyboard.sha}`);
  if (voice) hash.update(`voice:${voice.version}:${voice.sha}`);
  hash.update(`${format}@${fps}/${segment}${raw ? "raw" : ""}`);
  return hash.digest("hex");
}

// ── Per-segment keys ──────────────────────────────────────────────────────
// A segment is made from the engine and look (global), the shots that overlap
// its window and the voice timings of those shots. Changing a shot at 60 s
// therefore invalidates the segments around 60 s and leaves the rest alone.
// A document rewritten with the same values must never change a key, so
// objects are serialised with sorted keys.
const stable = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
      : item);

export function segmentFingerprint({ index, segment = 4, filmFiles = [], engineFiles = [], cssFiles = [], templateFiles = [], storyboard = null, voice = null, format, fps, raw = false }) {
  const hash = createHash("sha256");
  hash.update(`${format}@${fps}/${segment}${raw ? "raw" : ""}`);
  for (const files of [filmFiles, engineFiles, cssFiles, templateFiles]) updateFiles(hash, files);
  const sb = storyboard ?? {};
  // Look, template, caption style, subtitles and the act rail are the whole
  // film's finish, not one shot's: changing any of them changes every frame.
  const acts = (sb.acts ?? []).map((act) => ({ id: act.id ?? null, title: act.title ?? null, rail: act.rail ?? null }));
  hash.update(stable({
    template: sb.template ?? null,
    look: sb.look ?? null,
    clock: sb.clock ?? null,
    seed: sb.seed ?? null,
    captions: sb.captions ?? null,
    subtitles: sb.subtitles ?? null,
    acts,
  }));
  const from = index * segment;
  const to = from + segment;
  const shots = (sb.shots ?? []).filter((shot) => shot.end > from && shot.start < to);
  hash.update(stable(shots));
  if (voice) {
    const lines = voice.lines ?? {};
    const picked = {};
    for (const shot of shots) if (lines[shot.id]) picked[shot.id] = lines[shot.id];
    // A stretch of the take plays at `at` in the film and lasts to-from.
    const pieces = (voice.pieces ?? []).filter((piece) =>
      Number.isFinite(piece.at) && Number.isFinite(piece.from) && Number.isFinite(piece.to)
        ? piece.at + (piece.to - piece.from) > from && piece.at < to
        : false);
    hash.update(stable({ lines: picked, pieces }));
  }
  return hash.digest("hex");
}

// The key of every segment of a film.
export function segmentKeys({ segments, ...options }) {
  return Array.from({ length: segments }, (_, index) => segmentFingerprint({ ...options, index }));
}

// Segments whose stamp is not the current key, or whose file is missing.
// Rendering concatenates only when this is empty: a mixed generation is the
// E16 splice.
export function staleSegments({ keys, stamps = [], files = [] }) {
  return keys.map((key, index) => (files[index] && stamps[index] === key ? -1 : index)).filter((index) => index >= 0);
}

// Which segments a render must draw: those touched by --only, or every stale
// one. A missing file is always drawn. --only never stamps a segment it did
// not render.
export function wantedSegments({ keys, stamps = [], files = [], segment = 4, only = null, force = false }) {
  const wanted = [];
  keys.forEach((key, index) => {
    const touches = only
      ? only.some(([a, b]) => index * segment < b && (index + 1) * segment > a)
      : force || !files[index] || stamps[index] !== key;
    if (touches || !files[index]) wanted.push(index);
  });
  return wanted;
}
