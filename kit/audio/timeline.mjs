// The cut: where every shot sits in the film, from the take's word times.
// Pure arithmetic, so it can be tested without audio or a registry.
// A shot starts LEAD before its first word; the film's first word comes at
// FIRST; a pause the performer held longer than PAUSE is shortened to it; the
// film runs TAIL past the last word when no silent shot follows. A film that
// loops runs only a breath past its last word.
export const round = (n) => Math.round(n * 1000) / 1000;

// The duration budget: what the script is expected to run at the measured pace, against the film's target.
export function projectedSeconds(words, wpm) {
  return wpm > 0 ? (words / wpm) * 60 : Infinity;
}

export function durationBudget({ words, wpm, maxSeconds, waiver = null }) {
  const projected = projectedSeconds(words, wpm);
  if (!(maxSeconds > 0) || !Number.isFinite(projected)) {
    return { projected, maxSeconds, over: false, waived: false, waiver };
  }
  const over = projected > maxSeconds;
  return { projected, maxSeconds, over, waived: over && Boolean(waiver), waiver };
}

export function cutOf(sb) {
  return { first: 0.15, lead: 0.1, pause: sb.voice?.max_pause ?? 0.75, tail: sb.loop ? 0.3 : 0.9 };
}

// The take plays through unbroken wherever one line follows another; it is only opened up at a silent beat, a hold,
// or a pause the performer held too long.
export function buildTimeline({ manifest, shots, cut }) {
  const L = manifest.lines;
  const pieces = [];
  const times = {};
  const stretch = {}; // which stretch of the take each line is in
  let film = 0; // where the film is
  let piece = null; // the stretch of take now playing: { from, to, at }
  let last = null; // the last speaking shot
  const order = shots.filter((shot) => L[shot.id]).map((shot) => shot.id);
  const after = (id) => L[order[order.indexOf(id) + 1]];
  // A stretch ends a little after its last word and the next begins a little before its first: never more than
  // half the performer's pause each, so two stretches cannot hold the same sound.
  const close = (id, keep) => {
    const room = after(id) ? Math.max(0, after(id).from - L[id].to) : 0.5;
    piece.to = Math.min(manifest.take.duration, L[id].to + (keep ?? Math.min(0.18, room / 2)));
    pieces.push(piece);
    const end = piece.at + (piece.to - piece.from);
    piece = null;
    return end;
  };
  const open = (line, wordAt, keep) => {
    const room = last ? Math.max(0, line.from - L[last].to) : line.from;
    const pre = keep ?? Math.min(0.12, room / 2);
    piece = { from: line.from - pre, at: wordAt - pre };
  };
  for (const shot of shots) {
    const line = L[shot.id];
    if (!line) {
      // A silent beat: the take stops for as long as the shot was given.
      const length = Math.max(0.4, shot.end - shot.start || 1.5);
      if (piece) film = Math.max(film, close(last));
      times[shot.id] = { start: film, end: film + length };
      film += length;
      continue;
    }
    if (!piece) {
      // The take starts, or resumes after a silent beat: the first word comes FIRST (or LEAD) after the cut.
      open(line, film + (last === null && film === 0 ? cut.first : cut.lead));
      if (piece.at < film) piece.at = film;
      times[shot.id] = { start: film };
    } else {
      const gap = line.from - L[last].to;
      const extra = shots.find((s) => s.id === last).hold ?? 0;
      if (gap > cut.pause + 0.05 || extra > 0) {
        // A pause held too long becomes PAUSE; a hold adds its silence. The take is opened in the middle of the pause.
        const keep = Math.min(gap, cut.pause) / 2;
        const end = close(last, keep);
        open(line, end + extra + keep, keep);
      }
      // The cut to this shot falls just before its first word.
      const start = piece.at + (line.from - piece.from) - Math.min(cut.lead, Math.max(0.02, Math.min(gap, cut.pause) / 2));
      times[last].end = start;
      times[shot.id] = { start };
    }
    stretch[shot.id] = piece;
    film = piece.at + (line.to - piece.from);
    last = shot.id;
    // A speaking shot ends where the next one starts; until one does, it ends after its last word.
    const next = shots[shots.indexOf(shot) + 1];
    times[shot.id].end = film + (next && !L[next.id] ? 0.3 : cut.tail) + (shot.hold ?? 0);
    if (next && !L[next.id]) film = times[shot.id].end;
  }
  if (piece) close(last, 0.25);
  const duration = times[shots.at(-1).id].end;
  // Each line's words in the film's own time, for captions that keep step with the voice.
  const said = {};
  for (const shot of shots) {
    const line = L[shot.id];
    if (!line) continue;
    const shift = stretch[shot.id].at - stretch[shot.id].from;
    said[shot.id] = { from: round(line.from + shift), to: round(line.to + shift), words: line.words.map(([a, b, w]) => [round(a + shift), round(b + shift), w]) };
  }
  for (const p of pieces) Object.assign(p, { from: round(p.from), to: round(p.to), at: round(p.at) });
  for (const t of Object.values(times)) Object.assign(t, { start: round(t.start), end: round(t.end) });
  return { pieces, times, said, duration: round(duration) };
}

// Retime a storyboard without mutating the document that was read.
export function applyTimes(board, plan) {
  return {
    ...board,
    duration: plan.duration,
    shots: board.shots.map((shot) => ({ ...shot, ...plan.times[shot.id] })),
  };
}
