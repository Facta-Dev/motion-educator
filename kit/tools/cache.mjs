// What a rendered segment is made from, and which film files do not count.
// The fingerprint is the cache key: change any input and the segment is
// rebuilt; change a cue sheet or an export and it is reused.
import { createHash } from "node:crypto";

// Files under the film folder that the picture is not made from. The
// storyboard is hashed as a document version instead (see below); cues and
// media feed the sound, not the picture.
export function skipsFilmFile(name) {
  return ["out", "storyboard", "node_modules"].includes(name) || /^cues\.|^storyboard\.json$|^storyboard\.html$|\.mp3$|\.wav$|\.py$|^\./.test(name);
}

// `files` is an ordered list of [name, content] pairs from the film, engine,
// css and template folders. `storyboard` and `voice` are { version, sha } from
// the registry, or null when the film has no document (the file is then in
// `files`). The voice cut changes when captions appear, so it is an input.
// The components of the key, so --cache-report can say which one changed.
export function componentHashes({ filmFiles = [], engineFiles = [], cssFiles = [], templateFiles = [], storyboard = null, voice = null, format, fps, segment = 4, raw = false }) {
  const group = (files) => {
    const hash = createHash("sha256");
    for (const [name, content] of files) hash.update(name).update(content);
    return hash.digest("hex");
  };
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
  const hash = createHash("sha256");
  for (const [name, content] of files) hash.update(name).update(content);
  if (storyboard) hash.update(`storyboard:${storyboard.version}:${storyboard.sha}`);
  if (voice) hash.update(`voice:${voice.version}:${voice.sha}`);
  hash.update(`${format}@${fps}/${segment}${raw ? "raw" : ""}`);
  return hash.digest("hex");
}
