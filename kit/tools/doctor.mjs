// Checks that this machine can make a film, and says what to do about anything it cannot.
//
//   node kit/tools/doctor.mjs
//
// Exit code 1 when something a film needs is missing. Things marked "optional" only limit what you can do.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const kit = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = dirname(kit);
let failed = 0;
const ok = (name, detail = "") => console.log(`  ok       ${name}${detail ? `  ${detail}` : ""}`);
const missing = (name, fix) => {
  failed++;
  console.log(`  MISSING  ${name}\n           ${fix}`);
};
const optional = (name, fix) => console.log(`  optional ${name}\n           ${fix}`);
const run = (cmd, args) => {
  const result = spawnSync(cmd, args, { encoding: "utf8" });
  return result.status === 0 ? (result.stdout || result.stderr).trim() : null;
};

console.log("Motion Educator: environment check");
// One kit identity: the version and a digest of the tool layer, so two checkouts cannot be mixed silently.
const kitDigest = (root) => {
  const hash = createHash("md5");
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === "node_modules" || entry.name === "lib" || entry.name === ".DS_Store") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) hash.update(relative(root, path)).update(readFileSync(path));
    }
  };
  walk(root);
  return hash.digest("hex");
};
let version = "?";
try {
  version = JSON.parse(readFileSync(join(workspace, "package.json"), "utf8")).version ?? "?";
} catch {}
const kitMd5 = kitDigest(kit);
console.log(`  ok       kit ${version} md5 ${kitMd5}  ${kit}`);
if (process.env.MOTION_KIT) {
  const named = resolve(process.env.MOTION_KIT);
  const namedKit = existsSync(join(named, "kit", "engine", "motion.js")) ? join(named, "kit") : named;
  if (!existsSync(join(namedKit, "engine", "motion.js"))) {
    missing(`MOTION_KIT does not name a kit (${named})`, "set MOTION_KIT to the skill root (the folder holding kit/) or to kit/ itself");
  } else if (kitDigest(namedKit) !== kitMd5) {
    missing("the kit these tools run from does not match MOTION_KIT", `copy ${namedKit} over ${kit} (new.mjs does when it creates the workspace), or unset MOTION_KIT`);
  } else {
    ok("MOTION_KIT", namedKit);
  }
}
const node = Number(process.versions.node.split(".")[0]);
if (node >= 22) ok("Node", process.versions.node);
else missing(`Node 22 or newer (this is ${process.versions.node})`, "install Node 22+ (the kit's engines field requires it) from https://nodejs.org or your package manager");

const ffmpeg = run("ffmpeg", ["-version"]);
if (ffmpeg && run("ffprobe", ["-version"])) ok("FFmpeg", ffmpeg.split("\n")[0].replace("ffmpeg version ", "").split(" ")[0]);
else missing("FFmpeg and ffprobe on PATH", "install FFmpeg (apt install ffmpeg, brew install ffmpeg)");
if (ffmpeg && !/--enable-libx264/.test(ffmpeg)) missing("FFmpeg with libx264", "install an FFmpeg build that has the x264 encoder (brew install ffmpeg, apt install ffmpeg)");
const encoders = ffmpeg ? (run("ffmpeg", ["-hide_banner", "-encoders"]) ?? "") : "";
for (const [codec, label, fix] of [["libx264", "H.264", "brew install ffmpeg / apt install ffmpeg (a build with x264)"], ["aac", "AAC audio", "brew install ffmpeg / apt install ffmpeg (a build with the native AAC encoder)"], ["libmp3lame", "MP3 audio", "brew install ffmpeg / apt install ffmpeg (a build with LAME)"]]) {
  if (ffmpeg && !new RegExp(`\\b${codec}\\b`).test(encoders)) missing(`FFmpeg encoder ${label} (${codec})`, fix);
}
const filters = ffmpeg ? (run("ffmpeg", ["-hide_banner", "-filters"]) ?? "") : "";
if (ffmpeg && !/\bebur128\b/.test(filters)) missing("FFmpeg filter ebur128 (loudness)", "brew install ffmpeg / apt install ffmpeg (a build with ebur128)");

const numpy = run("python3", ["-c", "import numpy; print(numpy.__version__)"]);
if (numpy) ok("Python 3 with numpy", numpy);
else missing("Python 3 with numpy (the sound mixer)", "python3 -m pip install numpy   (or: pip install numpy in the Python 3 that runs mix.py)");

let packagesOk = true;
try {
  const pkg = JSON.parse(readFileSync(join(workspace, "package.json"), "utf8"));
  for (const dep of Object.keys(pkg.dependencies ?? {}).sort()) {
    if (!existsSync(join(workspace, "node_modules", dep))) {
      packagesOk = false;
      missing(`npm package ${dep}`, `run "npm install" in ${workspace}`);
    }
  }
} catch {
  packagesOk = false;
  missing("package.json in the workspace", "run new.mjs, or npm install in the workspace");
}
if (packagesOk) ok("npm packages", "every dependency in package.json is installed, including the fonts");

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch {
  missing("Playwright", 'run "npm install -D playwright && npx playwright install chromium"');
}
if (chromium) {
  try {
    // The renderer's one way to draw: the GPU, else Mesa lavapipe (render.mjs). Check the same here.
    const lvp = ["/usr/share/vulkan/icd.d/lvp_icd.json", "/etc/vulkan/icd.d/lvp_icd.json"].find(existsSync);
    const gpu = process.platform === "darwin" || process.platform === "win32" || existsSync("/dev/nvidia0") || (existsSync("/dev/dri") && readdirSync("/dev/dri").some((n) => n.startsWith("renderD")));
    if (!gpu && !lvp) missing("a GPU or Mesa lavapipe", "apt install mesa-vulkan-drivers   (software Vulkan: the renderer needs it on a machine with no GPU)");
    const browser = await chromium.launch(
      gpu || !lvp
        ? { args: ["--ignore-gpu-blocklist", "--enable-gpu", "--use-gl=angle"] }
        : { args: ["--ignore-gpu-blocklist", "--use-gl=angle", "--use-angle=vulkan", "--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan", "--disable-vulkan-surface"], env: { ...process.env, VK_ICD_FILENAMES: lvp } },
    );
    const page = await browser.newPage();
    const gl = await page.evaluate(() => {
      const context = document.createElement("canvas").getContext("webgl2");
      if (!context) return null;
      const info = context.getExtension("WEBGL_debug_renderer_info");
      return info ? context.getParameter(info.UNMASKED_RENDERER_WEBGL) : "WebGL2";
    });
    await browser.close();
    if (gl) ok("Chromium with WebGL2", /llvmpipe/i.test(gl) ? "on Mesa lavapipe (no GPU): heavy 3D about a second a frame" : /swiftshader/i.test(gl) ? "on SwiftShader, which the renderer does not use: install a GPU driver or mesa-vulkan-drivers" : `on the GPU: ${gl.slice(0, 60)}`);
    else missing("WebGL2 in headless Chromium", "the stage and 3D layers need it; try a newer Chromium");
  } catch (error) {
    missing("a Chromium that Playwright can launch", `npx playwright install chromium   (${String(error.message).split("\n")[0]})`);
  }
}

const lib = join(kit, "audio", "lib");
const count = (folder) => (existsSync(join(lib, folder)) ? readdirSync(join(lib, folder)).filter((file) => file.endsWith(".mp3")).length : 0);
if (count("sfx") >= 40 && count("music") >= 3) ok("sound library", `${count("sfx")} effects, ${count("music")} music tracks`);
else optional("sound library not downloaded", "bash kit/audio/fetch.sh   (music and effects; a film can still be rendered silent)");

if (process.env.ELEVENLABS_API_KEY) ok("ELEVENLABS_API_KEY", "narration can be generated with kit/audio/voice.mjs --generate");
else optional("no ELEVENLABS_API_KEY", "narration is then performed through a speech connector and handed in with kit/audio/voice.mjs --take (see references/voice.md)");

try {
  const hand = execFileSync("fc-list", [":family"], { encoding: "utf8" });
  if (!/emoji/i.test(hand)) optional("no emoji font installed", "emoji in a film would render as boxes; films in this kit do not use them");
} catch {}

console.log(failed ? `\n${failed} thing(s) missing: fix them, then run this again.` : "\nReady to make a film.");
process.exit(failed ? 1 : 0);
