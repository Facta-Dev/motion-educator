// The whole pipeline for one film, in order, stopping at the first step that fails.
//
//   node kit/tools/make.mjs films/NAME              storyboard check, voice check, render, mix, measure, share copy, social pack
//   node kit/tools/make.mjs films/NAME --draft      the same at 30 fps, for a first look
//   node kit/tools/make.mjs films/NAME --only 12-16 re-render only the segments that touch 12 s to 16 s, then the rest
//   node kit/tools/make.mjs films/NAME --jobs 2     render with two browsers (when the machine is shared)
//   node kit/tools/make.mjs films/NAME --link URL    the link the social copies point at
//   node kit/tools/make.mjs films/NAME --dry-run     print the steps and commands, run nothing
//
// It does not replace looking: stills while building, the contact sheets it writes, and a reviewer who did not
// build the film (references/review.md).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exportDocs, getDoc, importDocs, syncFilm } from "./store.mjs";
import { cli } from "./cli.mjs";

const { args, has, flag } = cli();
const film = resolve(args.find((arg) => !arg.startsWith("--") && existsSync(arg)) ?? ".");
const kit = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const name = basename(film);
const draft = has("--draft");
const dryRun = has("--dry-run");
const only = has("--only") ? ["--only", flag("--only")] : [];
// Passed on to the renderer as given.
const jobs = has("--jobs") ? ["--jobs", flag("--jobs")] : [];
const link = has("--link") ? ["--link", flag("--link")] : [];
// Capture any file a builder or a person edited into the database before reading it.
if (!dryRun) {
  syncFilm(film);
  importDocs(film);
}
const sb = getDoc(film, "storyboard");
if (!sb) throw new Error("pass the film's folder (the one with its storyboard document)");
const began = Date.now();

let steps = 0;
const show = (arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg);
function step(title, cmd, cmdArgs) {
  steps++;
  console.log(`\n── ${title} ${"─".repeat(Math.max(4, 66 - title.length))}`);
  if (dryRun) {
    console.log(`   ${[cmd, ...cmdArgs].map(show).join(" ")}`);
    return;
  }
  const result = spawnSync(cmd, cmdArgs, { stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`\nstopped at "${title}". Fix it and run make again: finished segments are reused.`);
    process.exit(result.status ?? 1);
  }
}

step("storyboard", "node", [join(kit, "tools", "storyboard.mjs"), film]);
if ((sb.shots ?? []).some((shot) => shot.voice)) step("narration", "node", [join(kit, "audio", "voice.mjs"), film]);
step(draft ? "render (draft, 30 fps)" : "render", "node", [join(kit, "tools", "render.mjs"), film, ...(draft ? ["--fps", "30"] : []), ...only, ...jobs]);
if (getDoc(film, "cues")) {
  step("mix", "python3", [join(kit, "audio", "mix.py"), film]);
  step("mix (music and voice only)", "python3", [join(kit, "audio", "mix.py"), film, "--no-sfx", "--out", join(film, "out", `${name}-music-only.mp4`)]);
}
step("measure", "node", [join(kit, "tools", "check.mjs"), film]);
const finished = existsSync(join(film, "out", `${name}.mp4`)) ? join(film, "out", `${name}.mp4`) : join(film, "out", "picture.mp4");
const share = join(film, "out", `${name}-share.mp4`);
step("share copy", "ffmpeg", ["-y", "-loglevel", "error", "-i", finished, "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", share]);
step("social pack", "node", [join(kit, "tools", "social.mjs"), film, ...link]);
if (dryRun) {
  console.log(`\ndry run: ${steps} step(s), nothing was run`);
  process.exit(0);
}
const registry = spawnSync("python3", [join(kit, "tools", "registry.py"), "film", "sync", film], { stdio: "inherit" });
if (registry.status !== 0) console.warn("\nregistry: film not synced (add a project with kit/tools/registry.py project add)");
console.log(`\ndone in ${((Date.now() - began) / 60000).toFixed(1)} min\n  master  ${finished}\n  share   ${share}\n  social  ${join(film, "social")}\n  sheets  ${join(film, "out", "sheets")}  <- look at every one`);
