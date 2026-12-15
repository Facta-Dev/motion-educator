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
export function sourceFingerprint({ files = [], storyboard = null, voice = null, format, fps, segment = 4, raw = false }) {
  const hash = createHash("sha256");
  for (const [name, content] of files) hash.update(name).update(content);
  if (storyboard) hash.update(`storyboard:${storyboard.version}:${storyboard.sha}`);
  if (voice) hash.update(`voice:${voice.version}:${voice.sha}`);
  hash.update(`${format}@${fps}/${segment}${raw ? "raw" : ""}`);
  return hash.digest("hex");
}
