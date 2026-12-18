// Renders a film to MP4 by seeking its paused timeline one frame at a time, so no frame is ever dropped.
//
//   node kit/tools/render.mjs films/NAME                    the whole picture -> films/NAME/out/picture.mp4 (silent)
//   node kit/tools/render.mjs films/NAME --only 12-16       re-render only the segments that touch 12 s to 16 s (several: 12-16,30-34)
//   node kit/tools/render.mjs films/NAME --force            re-render every segment
//   node kit/tools/render.mjs films/NAME --stills 1,5.5     finished PNG stills at those seconds -> out/stills/
//   node kit/tools/render.mjs films/NAME --serve            serve the film to watch it live in a browser (#play)
//   --fps 30 halves the frames, --jobs 1 uses one browser, --raw skips the finishing pass, --dir writes elsewhere,
//   --cache-report says why each segment re-renders (which input changed),
//   --safe (stills only) shades the parts of the frame an app would cover.
//   node kit/tools/render.mjs films/NAME --events          writes films/NAME/events.json: what the film logged in
//   window.__events as it was built ({kind, at, end}: every line drawn, word written, ...), for cues.build.py
//
// The frame's size is the storyboard's "format": 1920x1080 unless it says otherwise (1080x1920 for a short).
//
// The picture is rendered in four-second segments, each its own file that starts on a keyframe. A fix to one shot
// re-renders its segments and the rest are reused, which is what makes a review loop affordable.
// Without --only, every segment is rendered again when anything the picture is made from has changed (the film's
// pages, scripts, styles and storyboard, its narration's timings, the kit's engine and look) and none when nothing
// has: a change to the cue sheet alone costs no rendering. An interrupted render picks up where it stopped: each
// finished segment records what it was made from.
// Needs `npm install` in the workspace, Playwright with Chromium, and FFmpeg on PATH.
import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { getDoc, getDocMeta, hasProjectDatabase } from "./store.mjs";
import { changedComponents, componentHashes, readComponents, segmentKeys, skipsFilmFile, sourceFingerprint, staleSegments, wantedSegments, writeComponents } from "./cache.mjs";
import { readTemplate } from "./template.mjs";
import { cli } from "./cli.mjs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { dirname, extname, join, normalize, relative, resolve } from "node:path";

const { args, has, flag } = cli();
const film = resolve(args.find((arg) => !arg.startsWith("--") && existsSync(join(arg, "index.html"))) ?? ".");
if (!existsSync(join(film, "index.html"))) throw new Error(`no index.html in ${film}: pass the film's folder`);
// The workspace is the nearest folder above the film that holds the kit; the film's pages load everything from it.
let workspace = film;
while (!existsSync(join(workspace, "kit", "engine", "motion.js"))) {
  const up = dirname(workspace);
  if (up === workspace) throw new Error("no kit/ folder above the film");
  workspace = up;
}
const out = resolve(flag("--dir") ?? join(film, "out"));
const fps = Number(flag("--fps") ?? 60);
const jobs = Number(flag("--jobs") ?? Math.min(4, availableParallelism()));
// One way to draw WebGL, the fastest the machine has: its GPU when there is one (any Mac or Windows machine, Linux
// with a render node or an NVIDIA card), else Mesa's lavapipe, software Vulkan that spreads each frame over every CPU
// core (measured on a heavy 1080x1920 3D frame: 1.1 s, against 7.1 s for Chromium's own software renderer, with
// the same pixels). A CPU-only Linux machine needs it installed: apt install mesa-vulkan-drivers.
const LAVAPIPE = ["/usr/share/vulkan/icd.d/lvp_icd.json", "/etc/vulkan/icd.d/lvp_icd.json"].find(existsSync);
const HAS_GPU = process.platform === "darwin" || process.platform === "win32" || existsSync("/dev/nvidia0") || (existsSync("/dev/dri") && readdirSync("/dev/dri").some((name) => name.startsWith("renderD")));
if (!HAS_GPU && !LAVAPIPE && !has("--serve")) throw new Error("no GPU and no Mesa lavapipe on this machine: install it (Debian/Ubuntu: apt install mesa-vulkan-drivers), or render on a bigger machine (kit/tools/farm.mjs)");
const GL = HAS_GPU
  ? { args: ["--ignore-gpu-blocklist", "--enable-gpu", "--use-gl=angle"], env: {} }
  : {
      args: ["--ignore-gpu-blocklist", "--use-gl=angle", "--use-angle=vulkan", "--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan", "--disable-vulkan-surface"],
      // llvmpipe draws with a thread per core; split the cores between the jobs so they do not fight.
      env: { VK_ICD_FILENAMES: LAVAPIPE, LP_NUM_THREADS: process.env.LP_NUM_THREADS ?? String(Math.max(1, Math.floor(availableParallelism() / Math.max(1, jobs)))) },
    };
const SEGMENT = Number(flag("--segment") ?? 4);
const plan = getDoc(film, "storyboard") ?? {};
// The visual template the film is made in (templates/<key>/template.json): its finishing pass and its frame steps.
// The template schema lives in SQLite (registry.py schema put template), so a broken asset fails here, not mid-render.
const template = readTemplate(film, plan.template);
if (plan.template && !template.file) throw new Error(`the storyboard names the template "${plan.template}", but ${join(workspace, "templates", plan.template, "template.json")} is missing`);
if (template && !template.ok) throw new Error(`templates/${plan.template}/template.json does not match the template schema:\n  ${template.errors.join("\n  ")}`);
const look = template?.body ?? {};
// The page's own clock (kit/engine/clock.js, from reanimate). Math.random is always seeded, so whatever a film scatters
// as it loads is the same in every browser that renders a segment. With "clock": "virtual" in the storyboard, timers,
// requestAnimationFrame, CSS and Web Animations, <video> and Date follow the film's time too.
const CLOCK = readFileSync(join(workspace, "kit", "engine", "clock.js"), "utf8").trim().replace(/;$/, "");
const virtualClock = plan.clock === "virtual";
const [W, H] = (flag("--size") ?? plan.format ?? "1920x1080").split("x").map(Number);
if (!(W > 0 && H > 0) || W % 2 || H % 2) throw new Error(`the frame size "${W}x${H}" must be two even numbers, like 1920x1080`);

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
Object.assign(TYPES, { ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".json": "application/json", ".mp3": "audio/mpeg" });
const server = createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);
  // The page asks for storyboard.json and voice/voice.json; answer from the registry so the files are not needed.
  if (pathname.endsWith("/storyboard.json")) {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(plan));
    return;
  }
  if (pathname.endsWith("/voice/voice.json")) {
    const voice = getDoc(film, "voice");
    res.writeHead(voice ? 200 : 404, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(voice ? JSON.stringify(voice) : "");
    return;
  }
  const file = normalize(join(workspace, pathname));
  if (!file.startsWith(workspace) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
  createReadStream(file).pipe(res);
});
await new Promise((ready) => server.listen(has("--serve") ? Number(flag("--port") ?? 4700) : 0, "127.0.0.1", ready));
const url = `http://127.0.0.1:${server.address().port}/${relative(workspace, film).split("\\").join("/")}/index.html`;

if (has("--serve")) {
  console.log(`${url}#play`);
} else {
  const { chromium } = createRequire(import.meta.url)("playwright");
  mkdirSync(out, { recursive: true });
  // One browser per job: pages in the same browser share a compositor and would take turns.
  async function openFilm() {
    const browser = await chromium.launch({ args: GL.args, env: { ...process.env, ...GL.env } });
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    await page.addInitScript({ content: `(${CLOCK})(${JSON.stringify({ virtual: virtualClock, seed: plan.seed ?? 1, rafHz: fps, freezeAtStart: virtualClock })});` });
    // Capture through the DevTools protocol with its fast encoder: the same JPEG bytes, a third less time.
    page.capture = await page.context().newCDPSession(page);
    const problems = [];
    page.on("pageerror", (error) => {
      problems.push(error.message);
      console.error(`page error: ${error.message}`);
    });
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      problems.push(message.text());
      console.error(`page: ${message.text()}`);
    });
    page.on("requestfailed", (request) => problems.push(`could not load ${request.url()}`));
    page.on("response", (response) => response.status() >= 400 && problems.push(`${response.status()} for ${response.url()}`));
    await page.goto(url);
    try {
      // Polled from here, not from the page: under a virtual clock the page's own timers wait for the renderer.
      const until = Date.now() + 120000;
      while (!(await page.evaluate(() => Boolean(window.__ready) && [...document.images].every((img) => img.complete)))) {
        if (Date.now() > until) throw new Error("timeout");
        await new Promise((wait) => setTimeout(wait, 100));
      }
    } catch {
      // The film never said it was ready: say why, instead of a bare timeout.
      const state = await page.evaluate(() => ({ ready: Boolean(window.__ready), images: [...document.images].filter((img) => !img.complete).map((img) => img.src) })).catch(() => null);
      await browser.close();
      throw new Error(
        `the film did not get ready in 120 s.\n${problems.length ? `What went wrong in the page:\n  ${[...new Set(problems)].slice(0, 8).join("\n  ")}` : "The page reported no error: check that film.js ends with film.finish()."}${state?.images?.length ? `\nImages still loading: ${state.images.join(", ")}` : ""}`,
      );
    }
    if (!openFilm.checked) {
      openFilm.checked = true;
      const renderer = await page.evaluate(() => {
        const c = document.createElement("canvas").getContext("webgl2");
        const info = c?.getExtension("WEBGL_debug_renderer_info");
        return c ? c.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : c.RENDERER) : "none";
      });
      const expected = HAS_GPU ? !/swiftshader|llvmpipe|software/i.test(renderer) : /llvmpipe/i.test(renderer);
      if (expected) console.log(`WebGL: ${renderer}`);
      else console.warn(`WebGL runs on "${renderer}", not on ${HAS_GPU ? "the GPU" : "lavapipe"}: rendering will be slow. Check the machine's graphics drivers.`);
    }
    return { browser, page };
  }
  const grab = async (page) => Buffer.from((await page.capture.send("Page.captureScreenshot", { format: "jpeg", quality: 98, optimizeForSpeed: true })).data, "base64");
  // Under a virtual clock the page's time only moves forward: each browser advances it to the frame's time (a segment
  // that starts at 40 s first runs the clock through the 40 s before it, without drawing them).
  const advance = (page, time) =>
    page.evaluate(async (ms) => {
      const clock = window.__mcClock;
      clock.base ??= clock.now();
      const target = clock.base + ms;
      if (target < clock.now() - 0.5) throw new Error("the virtual clock cannot run backwards: render frames in time order");
      if (target > clock.now()) await clock.advance(target - clock.now());
    }, time * 1000).then(async () => {
      // A <video> still seeking or a worker still answering holds the frame (waited out on this side's real clock).
      for (let i = 0; i < 100 && (await page.evaluate(() => window.__mcClock.busy())) > 0; i++) await new Promise((wait) => setTimeout(wait, 20));
    });
  const seek = async (page, time) => {
    if (virtualClock) await advance(page, time);
    await page.evaluate((t) => {
      if (window.__seek) window.__seek(t);
      else {
        window.__timelines.root.time(t);
        window.__frame();
      }
    }, time);
  };
  const ffmpeg = (ffmpegArgs, stdin = "ignore") => {
    const child = spawn("ffmpeg", ["-y", "-loglevel", "error", ...ffmpegArgs], { stdio: [stdin, "inherit", "inherit"] });
    const done = new Promise((ok, fail) => {
      child.on("error", fail);
      child.on("close", (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg exited with ${code}`))));
    });
    return { child, done };
  };
  // The finishing pass: highlights bloom into their surroundings (blurred at quarter size, which is far cheaper and
  // looks the same), then fine grain that changes every frame. A template sets how much of each (template.json
  // "finish"): paper and ink looks have no bloom, pixel art has neither.
  const bloom = look.finish?.bloom ?? 0.34, grainAmount = look.finish?.grain ?? 5;
  const steps = [];
  if (bloom > 0) steps.push(`format=gbrp,split[a][b];[b]scale=${W / 4}:${H / 4},curves=all='0/0 0.56/0 1/1',gblur=sigma=6.5,scale=${W}:${H}:flags=bicubic[glow];[a][glow]blend=all_mode=screen:all_opacity=${bloom}`);
  if (grainAmount > 0) steps.push(`noise=alls=${grainAmount}:allf=t`);
  const FINISH = steps.length ? `${steps.join(",")},format=yuv420p` : "";
  const finish = has("--raw") || !FINISH ? ["-pix_fmt", "yuv420p"] : ["-filter_complex", FINISH];

  // In time order: a film whose state cannot run backwards would draw a wrong frame after a seek back.
  const stills = flag("--stills")?.split(",").map(Number).sort((a, b) => a - b);
  if (has("--events")) {
    const { browser, page } = await openFilm();
    const events = await page.evaluate(() => (window.__events ?? []).slice().sort((a, b) => a.at - b.at));
    writeFileSync(join(film, "events.json"), `${JSON.stringify(events, null, 0).replaceAll("},{", "},\n{")}\n`);
    console.log(`${events.length} events -> ${join(film, "events.json")}`);
    await browser.close();
  } else if (stills) {
    const dir = flag("--dir") ? out : join(out, "stills");
    mkdirSync(dir, { recursive: true });
    const { browser, page } = await openFilm();
    if (has("--safe")) await page.evaluate(() => document.documentElement.setAttribute("data-safe", ""));
    for (const time of stills) {
      await seek(page, time);
      const raw = join(dir, `.raw-${time.toFixed(2)}.png`);
      writeFileSync(raw, Buffer.from((await page.capture.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
      const still = join(dir, `still-${time.toFixed(2).padStart(6, "0")}.png`);
      await ffmpeg(["-i", raw, ...finish, "-frames:v", "1", "-update", "1", "-pix_fmt", "rgb24", still]).done;
      unlinkSync(raw);
    }
    console.log(`${stills.length} stills in ${dir}`);
    await browser.close();
  } else {
    const first = await openFilm();
    const duration = await first.page.evaluate(() => window.__timelines.root.duration());
    const stepped = await first.page.evaluate(() => window.__stepped || 0);
    const segments = Math.ceil(duration / SEGMENT);
    const segDir = join(out, "segments");
    mkdirSync(segDir, { recursive: true });
    const file = (i) => join(segDir, `seg-${String(i).padStart(3, "0")}-${fps}.mp4`);
    // --only 12-16 or several ranges at once: --only 12-16,30-34
    const only = flag("--only")?.split(",").map((range) => range.split("-").map(Number));
    // What the picture is made from, as one fingerprint (kit/tools/cache.mjs).
    const filmFiles = [];
    const engineFiles = [];
    const cssFiles = [];
    const templateFiles = [];
    const walk = (dir, skip, into) => {
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const path = join(dir, entry.name);
        if (skip(entry.name, path)) continue;
        if (entry.isDirectory()) walk(path, skip, into);
        else if (entry.isFile()) into.push([entry.name, readFileSync(path)]);
      }
    };
    walk(film, (name) => skipsFilmFile(name), filmFiles);
    walk(join(workspace, "kit", "engine"), () => false, engineFiles);
    walk(join(workspace, "kit", "css"), () => false, cssFiles);
    if (plan.template) walk(join(workspace, "templates", plan.template), () => false, templateFiles);
    const doc = getDocMeta(film, "storyboard");
    // A registered film is rendered from its document; only a scratch film
    // falls back to the JSON file. The two are never mixed.
    if (!doc && !hasProjectDatabase(film) && existsSync(join(film, "storyboard.json"))) filmFiles.push(["storyboard.json", readFileSync(join(film, "storyboard.json"))]);
    const voiceDoc = getDocMeta(film, "voice");
    // The timing of the voice is a picture input: a retime moves the captions. The body, not just its
    // version, is hashed per segment, so a change at 60 s does not invalidate the first minute.
    const voiceBody = voiceDoc ? getDoc(film, "voice") : null;
    const components = componentHashes({ filmFiles, engineFiles, cssFiles, templateFiles, storyboard: doc, voice: voiceDoc, format: `${W}x${H}`, fps, segment: SEGMENT, raw: has("--raw") });
    const files = [...filmFiles, ...engineFiles, ...cssFiles, ...templateFiles];
    const source = sourceFingerprint({ files, storyboard: doc, voice: voiceDoc, format: `${W}x${H}`, fps, segment: SEGMENT, raw: has("--raw") });
    const stamp = join(segDir, `source-${fps}.sha`);
    // One key per segment from only the shots and voice timings that overlap it, plus the engine,
    // look, template and settings (kit/tools/cache.mjs). This is what a segment stamp holds now.
    // A file-only storyboard is replaced by its shots below, so its whole file is not a key input.
    const keyFiles = filmFiles.filter(([name]) => name !== "storyboard.json");
    const keys = segmentKeys({ segments, filmFiles: keyFiles, engineFiles, cssFiles, templateFiles, storyboard: plan, voice: voiceBody, format: `${W}x${H}`, fps, segment: SEGMENT, raw: has("--raw") });
    const stamps = Array.from({ length: segments }, (_, i) => (existsSync(`${file(i)}.sha`) ? readFileSync(`${file(i)}.sha`, "utf8").trim() : null));
    const present = Array.from({ length: segments }, (_, i) => existsSync(file(i)));
    const wanted = wantedSegments({ keys, stamps, files: present, segment: SEGMENT, only, force: has("--force") });
    const metaFile = join(segDir, `source-${fps}.meta`);
    const previous = existsSync(metaFile) ? readComponents(readFileSync(metaFile, "utf8")) : null;
    if (has("--cache-report")) {
      console.log(previous ? "cache report (inputs since the last render):" : "cache report (no previous render manifest):");
      const changed = previous ? changedComponents(previous, components) : [];
      for (let i = 0; i < segments; i++) {
        const reason = !wanted.includes(i)
          ? "reuse"
          : has("--force") ? "--force"
          : only ? "--only"
          : !existsSync(file(i)) ? "segment file missing"
          : changed.length ? `${changed.join(", ")} changed`
          : "no segment stamp";
        console.log(`  seg-${String(i).padStart(3, "0")}: ${reason}`);
      }
    }
    if (!wanted.length) console.log("nothing the picture is made from has changed: every segment is reused (--force renders them anyway)");
    const perSegment = Math.round(SEGMENT * fps);
    const total = Math.round(duration * fps);
    const encode = [...finish, "-c:v", "libx264", "-preset", "fast", "-crf", "15", "-r", String(fps)];
    const queue = [...wanted];
    let drawn = 0;
    const frames = wanted.reduce((n, i) => n + Math.min(perSegment, total - i * perSegment), 0);
    const began = Date.now();
    await Promise.all(
      Array.from({ length: Math.min(jobs, Math.max(1, queue.length)) }, async (_, job) => {
        const { browser, page } = job === 0 ? first : await openFilm();
        while (queue.length) {
          const i = queue.shift();
          const from = i * perSegment;
          const to = Math.min(total, from + perSegment);
          // JPEG at near-lossless quality: Chromium encodes it more than ten times faster than PNG for grainy frames.
          const input = ["-f", "image2pipe", "-framerate", String(fps), "-c:v", "mjpeg", "-i", "-"];
          const part = join(segDir, `part-${i}-${fps}.mp4`);
          const { child, done } = ffmpeg([...input, ...encode, part], "pipe");
          // A stepped template holds its picture between steps: a held frame is the same picture, so it is drawn
          // once and sent again (five times faster for a 12-step look at 60 fps).
          let heldAt = null, heldShot = null;
          for (let frame = from; frame < to; frame++) {
            const at = stepped > 0 ? Math.floor((frame / fps) * stepped + 1e-6) : frame;
            let shot = at === heldAt ? heldShot : null;
            if (!shot) {
              await seek(page, frame / fps);
              shot = await grab(page);
              heldAt = at;
              heldShot = shot;
            }
            if (!child.stdin.write(shot)) await new Promise((drain) => child.stdin.once("drain", drain));
            if (++drawn % 120 === 0) console.log(`${drawn} of ${frames} frames, ${((Date.now() - began) / 1000).toFixed(0)}s`);
          }
          child.stdin.end();
          await done;
          renameSync(part, file(i));
          // Only the segment this job actually drew is stamped for the current inputs.
          writeFileSync(`${file(i)}.sha`, keys[i]);
        }
        await browser.close();
      }),
    );
    writeFileSync(stamp, source);
    writeFileSync(metaFile, writeComponents(components));
    // Refuse to splice generations: every segment must have been drawn from the current inputs. --only stamps only
    // the segments it rendered, so a retime that moves later scenes names them here instead of shipping a mix.
    const after = Array.from({ length: segments }, (_, i) => (existsSync(`${file(i)}.sha`) ? readFileSync(`${file(i)}.sha`, "utf8").trim() : null));
    const stale = staleSegments({ keys, stamps: after, files: Array.from({ length: segments }, (_, i) => existsSync(file(i))) });
    if (stale.length) {
      throw new Error(
        `refusing to concat: ${stale.length} segment(s) were not rendered from the current inputs: ` +
        `${stale.map((i) => `seg-${String(i).padStart(3, "0")}`).join(", ")}. Render them (without --only) and run again.`,
      );
    }
    const list = join(segDir, "list.txt");
    writeFileSync(list, Array.from({ length: segments }, (_, i) => `file '${file(i)}'\n`).join(""));
    const picture = flag("--out") ?? join(out, "picture.mp4");
    await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", picture]).done;
    console.log(`${wanted.length} of ${segments} segments rendered (${frames} frames at ${fps} fps) -> ${picture}`);
  }
  server.close();
}
