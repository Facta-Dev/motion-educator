// The decisions check.mjs makes from one ffprobe/ffmpeg run, as pure
// functions, so they can be tested without rendering a film.
//
// A container that has no `nb_frames` gives no count: the length times the
// frame rate is a derived number, not a mismatch, so it is labelled and the
// "frame count does not match the length" line is not printed for it.
export function frameCount(stream = {}, duration = 0, fps = 0) {
  const reported = Number(stream?.nb_frames);
  const counted = Number.isFinite(reported) && reported > 0;
  const frames = counted ? reported : Math.round(duration * fps);
  const note = counted && Math.abs(frames - duration * fps) >= 1.5
    ? "  <- frame count does not match the length"
    : "";
  return { frames, counted, note };
}

// ffmpeg's decode problems, with the wording different builds use. Ordinary
// progress and stream lines are not problems.
const DECODE_PROBLEM = /invalid|error|corrupt|non-existing|failed|not found/i;

export function decodeProblems(stderr, limit = 8) {
  return String(stderr ?? "")
    .split("\n")
    .filter((line) => DECODE_PROBLEM.test(line))
    .slice(0, limit)
    .join("\n");
}
