// The storyboard gate. Checks a film's storyboard.json against the standard in references/storyboard.md and draws it
// as a board a person can read: every shot as a row of pencil frames, drawn in the real frame's coordinates, beside
// everything the shot must do. A contact sheet of all the frames in order comes first.
//
//   node kit/tools/storyboard.mjs films/NAME            check, and write films/NAME/storyboard.html
//   node kit/tools/storyboard.mjs films/NAME --png      also write storyboard/storyboard-01.png ... (needs Playwright)
//
// Exit code 1 when a rule is broken. Nothing is built until this passes and the person has seen the board.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sketch } from "./sketch.mjs";
import { getDoc, validateDoc } from "./store.mjs";
import { checkStoryboard } from "./storyboard-gate.mjs";
import { findTemplate } from "./template.mjs";
import { cli } from "./cli.mjs";

const { args, has } = cli();
const film = resolve(args.find((arg) => !arg.startsWith("--")) ?? ".");
const sb = getDoc(film, "storyboard");
if (!sb) throw new Error(`no storyboard document in ${film} (registry or storyboard.json)`);

// ── The standard ───────────────────────────────────────────────────────────
// The rules live in storyboard-gate.mjs so they can be tested without a film.
const take = getDoc(film, "voice");
const template = sb.template ? (findTemplate(film, sb.template)?.body ?? null) : null;
const { errors, warns, shots, facts, acts, frameCount, narrated, cutToTake, W, H, portrait } = checkStoryboard(sb, { take, template });
// The cue sheet is a contract too: a malformed one fails here, before a render.
const cues = getDoc(film, "cues");
if (cues) {
  const verdict = validateDoc(film, "cues", cues);
  for (const problem of verdict.errors) errors.push(`cues.json: ${problem}`);
}

// ── The board ──────────────────────────────────────────────────────────────
const esc = (text) => String(text ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const rich = (text) => esc(text).replace(/\*([^*]+)\*/g, "<b>$1</b>");
const time = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, "0")}`;
const accent = esc(sb.look?.accent ?? "#ffb90e");
let number = 0;
const all = [];
const frameOf = (shot, frame, k) => {
  number++;
  const at = shot.start + (shot.end - shot.start) * frame.at;
  const svg = sketch(frame, `${shot.id}-${k}`, { width: W, height: H, lang: sb.language, base: film });
  all.push({ n: number, shot, at, svg, frame });
  return `<figure><div class="pic">${svg}</div><figcaption><span>frame ${number} · ${time(at)}</span>${esc(frame.note)}</figcaption></figure>`;
};
const row = (shot, i) => `
  <article class="shot">
    <header><b>${esc(shot.id)}</b><span class="t">${time(shot.start)} → ${time(shot.end)} · ${(shot.end - shot.start).toFixed(2)} s</span><em class="ty">${esc(shot.type)}</em><em>${esc(acts.get(shot.act)?.title ?? shot.act)}</em>
      ${shot.caption ? `<q>${rich(shot.caption)}</q>` : shot.voice ? "<q class='none'>the spoken line is the caption</q>" : "<q class='none'>no caption: the lettering in the frame is the line</q>"}<i>${i + 1} / ${shots.length}</i></header>
    <div class="body">
      <div class="frames n${(shot.frames ?? []).length}">${(shot.frames ?? []).map((frame, k) => frameOf(shot, frame, k)).join("")}</div>
      <dl>
        ${shot.voice ? `<dt>Voice</dt><dd class="say">${esc(shot.voice)}${cutToTake && take.film?.[shot.id] ? ` <u>${(take.film[shot.id].to - take.film[shot.id].from).toFixed(1)} s</u>` : " <u>not performed yet</u>"}</dd>` : ""}
        <dt>Teaches</dt><dd>${esc(shot.teaches)}</dd>
        <dt>On screen</dt><dd>${esc(shot.screen)}</dd>
        ${shot.camera ? `<dt>Camera</dt><dd>${esc(shot.camera)}</dd>` : ""}
        <dt>Motion</dt><dd>${esc(shot.motion)}</dd>
        <dt>Carries on</dt><dd>${esc(shot.carries ?? "the film ends here")}</dd>
        <dt>Transition</dt><dd>${esc(shot.transition)}</dd>
        <dt>Sound</dt><dd>${esc(shot.sound)}</dd>
        <dt>Check</dt><dd>${esc(shot.check)}</dd>
        ${shot.facts?.length ? `<dt>Facts</dt><dd>${shot.facts.map((id) => `<u>${esc(id)}</u>`).join(" ")}</dd>` : ""}
      </dl>
    </div>
  </article>`;
const PER_PAGE = 3;
const rows = shots.map(row);
const pages = [];
for (let i = 0; i < rows.length; i += PER_PAGE) pages.push(rows.slice(i, i + PER_PAGE).join(""));
const SHEET = portrait ? 36 : 24;
const sheets = [];
for (let i = 0; i < all.length; i += SHEET) {
  sheets.push(
    all
      .slice(i, i + SHEET)
      .map((f) => `<figure><div class="pic">${f.svg}</div><figcaption><span>${f.n} · ${esc(f.shot.id)} · ${time(f.at)}</span>${f.shot.caption && f.frame === f.shot.frames[0] ? rich(f.shot.caption) : ""}</figcaption></figure>`)
      .join(""),
  );
}
const actBar = [...acts.values()]
  .map((act) => {
    const mine = shots.filter((shot) => shot.act === act.id);
    if (!mine.length) return "";
    const span = mine.at(-1).end - mine[0].start;
    return `<div style="flex:${span}"><b>${esc(act.title)}</b><span>${time(mine[0].start)} · ${span.toFixed(1)} s · ${mine.length} shots</span><p>${esc(act.goal)}</p></div>`;
  })
  .join("");
// The lettering in the frames is a handwriting face from the workspace's packages, when it is installed.
let workspace = film;
while (!existsSync(join(workspace, "node_modules")) && dirname(workspace) !== workspace) workspace = dirname(workspace);
const hand = join(workspace, "node_modules/@fontsource/patrick-hand/files/patrick-hand-latin-400-normal.woff2");
const face = existsSync(hand) ? `@font-face{font-family:"Hand";src:url("${relative(film, hand).split("\\").join("/")}") format("woff2")}` : "";
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(sb.title)} · storyboard</title><style>
  ${face}
  *{box-sizing:border-box;margin:0;padding:0}body{background:#09090a;color:#ededf0;font:400 15px/1.45 ui-sans-serif,system-ui,sans-serif;padding:40px;width:1920px}
  .page{width:1840px;padding:8px 0 40px;break-after:page}h1{font:650 46px/1.1 ui-sans-serif,system-ui;letter-spacing:-.03em}h1 small{display:block;margin-top:10px;color:#a9a9b0;font:400 22px/1.3 ui-sans-serif,system-ui;letter-spacing:0}
  .meta{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin:28px 0}.meta div{padding:16px 18px;border:1px solid #26262a;border-radius:14px;background:#111113}.meta b{display:block;margin-bottom:6px;color:#85858d;font:600 11px/1 ui-monospace,monospace;letter-spacing:.14em;text-transform:uppercase}
  .sw{display:inline-block;width:16px;height:16px;margin-right:8px;border-radius:50%;vertical-align:-3px}
  .acts{display:flex;gap:6px;margin:10px 0 28px}.acts div{min-width:0;padding:14px 16px;border-radius:12px;background:#151517;border-top:3px solid ${accent}}.acts b{display:block;font-size:17px}.acts span{color:#85858d;font:500 12px/1.6 ui-monospace,monospace}.acts p{margin-top:6px;color:#a9a9b0;font-size:13px}
  table{width:100%;border-collapse:collapse;margin-bottom:8px}td,th{padding:9px 12px;border-bottom:1px solid #222226;text-align:left;vertical-align:top}th{color:#85858d;font:600 11px/1 ui-monospace,monospace;letter-spacing:.14em;text-transform:uppercase}td:first-child{color:${accent};font:600 13px/1.5 ui-monospace,monospace;white-space:nowrap}
  .sketch{display:block;width:100%;border-radius:8px}.sketch .hand{font-family:"Hand","Comic Sans MS",ui-sans-serif,sans-serif}
  figure{min-width:0}.pic{position:relative}.pic>b{position:absolute;left:8px;top:8px;min-width:30px;padding:4px 8px;border-radius:8px;background:#26262b;color:#fff;font:650 14px/1.2 ui-monospace,monospace;text-align:center}
  figcaption{margin-top:7px;color:#c9c9cf;font-size:13px;line-height:1.35}figcaption span{display:block;color:${accent};font:600 12px/1.5 ui-monospace,monospace}figcaption b{color:${accent}}
  .sheet{display:grid;grid-template-columns:repeat(${portrait ? 12 : 6},1fr);gap:16px 14px}dd.say{color:#fff;font-size:14.5px;font-style:italic}
  .shot{margin-bottom:22px;border:1px solid #26262a;border-radius:16px;background:#111113;overflow:hidden}
  .shot header{display:flex;align-items:center;gap:12px;padding:13px 18px;border-bottom:1px solid #222226}.shot header>b{color:${accent};font:650 20px/1 ui-monospace,monospace}.shot .t{color:#a9a9b0;font:500 13px/1 ui-monospace,monospace}
  .shot em{font-style:normal;padding:4px 10px;border-radius:99px;background:#1d1d20;color:#a9a9b0;font-size:12px}.shot em.ty{background:${accent}22;color:${accent}}.shot header i{margin-left:auto;color:#55555c;font:500 12px/1 ui-monospace,monospace;font-style:normal}
  .shot q{quotes:"“" "”";margin-left:10px;font:550 19px/1.3 ui-sans-serif,system-ui}.shot q b{color:${accent}}.shot q.none{color:#6b6b72;font:italic 400 14px/1.3 ui-sans-serif,system-ui;quotes:none}
  .body{display:grid;grid-template-columns:1fr 470px;gap:20px;padding:16px 18px 18px}.frames{display:grid;gap:12px;align-content:start}.frames.n2{grid-template-columns:repeat(2,1fr)}.frames.n3{grid-template-columns:repeat(3,1fr)}.frames.n4{grid-template-columns:repeat(4,1fr)}
  ${portrait ? ".body{grid-template-columns:auto 1fr}.frames,.frames.n2,.frames.n3,.frames.n4{grid-template-columns:repeat(4,230px)}dl{grid-template-columns:96px 1fr}dd{font-size:14.5px}" : ""}
  dl{display:grid;grid-template-columns:86px 1fr;gap:6px 12px;align-content:start}dt{color:#85858d;font:600 10.5px/1.7 ui-monospace,monospace;letter-spacing:.12em;text-transform:uppercase}dd{color:#d5d5da;font-size:13px}dd u{text-decoration:none;padding:2px 7px;border-radius:6px;background:#1d1d20;color:${accent};font:600 12px/1 ui-monospace,monospace}
  .report{margin:18px 0;padding:14px 18px;border-radius:12px;font:500 14px/1.6 ui-monospace,monospace}.ok{background:#12251a;color:#7fe0a8}.bad{background:#2a1512;color:#f7a898}.warn{background:#2a2412;color:#f1d48a}
  h2{margin:26px 0 12px;font:650 22px/1 ui-sans-serif,system-ui}h2 small{margin-left:12px;color:#85858d;font:400 14px/1 ui-sans-serif,system-ui}
</style></head><body>
<section class="page">
  <h1>${esc(sb.title)}<small>${esc(sb.question)}</small></h1>
  <div class="meta">
    <div><b>Promise</b>${esc(sb.promise)}</div><div><b>Audience</b>${esc(sb.audience)}</div>
    <div><b>Length</b>${sb.duration} s · ${shots.length} shots · ${frameCount} drawn frames · ${W}×${H} · ${sb.fps ?? 60} fps · ${esc(sb.language)}${narrated ? ` · voice: ${esc(sb.voice?.name ?? sb.voice?.voice_id ?? "?")}` : " · captions only"}</div>
    <div><b>Look</b>${template ? `${esc(template.name)} template (${esc(template.mode)}) · ` : ""}<span class="sw" style="background:${accent}"></span>${accent}${sb.look?.accent2 ? ` <span class="sw" style="background:${esc(sb.look.accent2)};margin-left:10px"></span>${esc(sb.look.accent2)}` : ""}<br>${esc(sb.look?.mood)}</div>
  </div>
  <div class="report ${errors.length ? "bad" : "ok"}">${errors.length ? `${errors.length} rule(s) broken:<br>${errors.map(esc).join("<br>")}` : `The storyboard passes the standard: ${shots.length} shots, ${frameCount} drawn frames, ${facts.size} facts, ${acts.size} acts.`}</div>
  ${warns.length ? `<div class="report warn">${warns.length} to look at:<br>${warns.map(esc).join("<br>")}</div>` : ""}
  <h2>Acts</h2><div class="acts">${actBar}</div>
  <h2>Fact sheet</h2><table><tr><th>Id</th><th>Claim</th><th>Source</th></tr>${[...facts.values()].map((fact) => `<tr><td>${esc(fact.id)}</td><td>${esc(fact.claim)}</td><td>${esc(fact.source)}</td></tr>`).join("")}</table>
  ${sb.music ? `<h2>Music</h2><p>${esc(sb.music.track ?? "")} · ${sb.music.bpm ?? "?"} BPM · ${esc(sb.music.note ?? "")}</p>` : ""}
</section>
${sheets.map((cells, i) => `<section class="page"><h2>The film in frames<small>${i + 1} of ${sheets.length} · blue pencil marks the camera and what moves</small></h2><div class="sheet">${cells}</div></section>`).join("\n")}
${pages.map((cards) => `<section class="page">${cards}</section>`).join("\n")}
</body></html>`;
writeFileSync(join(film, "storyboard.html"), html);

for (const line of errors) console.error(`error  ${line}`);
for (const line of warns) console.warn(`warn   ${line}`);
// --why: the rule, the shot and the document values behind every warning.
if (has("--why")) {
  console.log("why each warning fired:");
  for (const line of warns) {
    const shot = shots.find((candidate) => line.startsWith(`shot ${candidate.id}:`));
    console.log(`  rule   ${line.replace(/^[^:]+: /, "")}`);
    console.log(`  shot   ${shot?.id ?? line.split(":")[0]}`);
    if (shot) console.log(`         at ${shot.start.toFixed(2)}-${shot.end.toFixed(2)} s · screen ${String(shot.screen ?? "").length} chars · caption ${String(shot.caption ?? "").length} · voice ${String(shot.voice ?? "").length} · ${(shot.frames ?? []).length} frames`);
    else console.log(`         measured: ${facts.size} facts · ${acts.size} acts · ${frameCount} frames · ${sb.duration} s`);
  }
}
console.log(`${shots.length} shots, ${frameCount} frames, ${sb.duration} s, ${errors.length} errors, ${warns.length} warnings -> ${join(film, "storyboard.html")}`);

if (has("--png")) {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const dir = join(film, "storyboard");
  mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1200 }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(join(film, "storyboard.html")).href);
  await page.evaluate(() => document.fonts.ready);
  const sections = await page.locator(".page").all();
  for (const [i, section] of sections.entries()) {
    const file = join(dir, `storyboard-${String(i + 1).padStart(2, "0")}.png`);
    await section.screenshot({ path: file });
    // A board is pencil on paper: 96 colours hold it, at a third of the size (FFmpeg, which the kit needs anyway).
    // Without FFmpeg the full-colour page stays.
    const small = `${file}.pal.png`;
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", file, "-vf", "split[a][b];[a]palettegen=max_colors=96:stats_mode=full[p];[b][p]paletteuse=dither=none", "-pix_fmt", "pal8", small]);
    if (r.status === 0 && existsSync(small)) renameSync(small, file);
  }
  await browser.close();
  console.log(`${sections.length} pages in ${dir}`);
}
process.exit(errors.length ? 1 : 0);
