// Measure the rendered layout at key shots: a caption that spills out of its
// pill or the frame, a panel whose rows are clipped by overflow: hidden.
// The eye still decides whether it looks right; this says where to look.
//
//   node kit/tools/layout.mjs films/NAME [--shots 0.25,0.75]
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize, relative, resolve } from "node:path";
import { cli } from "./cli.mjs";
import { getDoc } from "./store.mjs";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".json": "application/json", ".mp3": "audio/mpeg" };

function workspaceOf(film) {
  let dir = film;
  for (;;) {
    if (existsSync(join(dir, "kit", "engine", "motion.js"))) return dir;
    const up = dirname(dir);
    if (up === dir) throw new Error("no kit/ folder above the film");
    dir = up;
  }
}

export async function layoutReport(film, { fractions = [0.25, 0.75] } = {}) {
  const plan = getDoc(film, "storyboard");
  if (!plan?.shots?.length) throw new Error("no storyboard document");
  const workspace = workspaceOf(film);
  const [W, H] = (plan.format ?? "1920x1080").split("x").map(Number);
  const server = createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);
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
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  const url = `http://127.0.0.1:${server.address().port}/${relative(workspace, film).split("\\").join("/")}/index.html`;
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch();
  const issues = [];
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    await page.goto(url);
    const until = Date.now() + 120000;
    while (!(await page.evaluate(() => Boolean(window.__ready)))) {
      if (Date.now() > until) throw new Error("the film did not get ready in 120 s");
      await new Promise((wait) => setTimeout(wait, 100));
    }
    for (const shot of plan.shots) {
      for (const fraction of fractions) {
        const at = shot.start + (shot.end - shot.start) * fraction;
        await page.evaluate((t) => (window.__seek ? window.__seek(t) : (window.__timelines.root.time(t), window.__frame())), at);
        const found = await page.evaluate(() => {
          const root = document.querySelector("#root")?.getBoundingClientRect() ?? { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
          const seen = [];
          const check = (el, kind) => {
            const style = getComputedStyle(el);
            if (style.visibility === "hidden" || Number(style.opacity) <= 0.01 || el.offsetParent === null) return;
            const box = el.getBoundingClientRect();
            if (!box.width || !box.height) return;
            // Only a box that hides its overflow can clip. A pop caption lets the
            // text run a little past its intrinsic box and still draws it.
            const hides = style.overflowX !== "visible" || style.overflowY !== "visible";
            const clipped = hides && (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2);
            const outside = box.left < root.left - 1 || box.right > root.right + 1 || box.top < root.top - 1 || box.bottom > root.bottom + 1;
            if (!clipped && !outside) return;
            seen.push({
              kind,
              shot: el.dataset.shot || el.closest("[data-shot]")?.dataset.shot || "",
              text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
              clipped,
              outside,
              box: [Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)],
              content: [el.scrollWidth, el.scrollHeight],
            });
          };
          document.querySelectorAll("#captions .caption").forEach((el) => check(el, "caption"));
          document.querySelectorAll(".panel, .prow, .card, table, td, th").forEach((el) => check(el, "box"));
          return seen;
        });
        for (const issue of found) issues.push({ ...issue, shot: issue.shot || shot.id, at });
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
  // One report per element: the first time it is seen is enough.
  const unique = new Map();
  for (const issue of issues) {
    const key = `${issue.shot}|${issue.kind}|${issue.box.join(",")}|${issue.clipped}|${issue.outside}`;
    if (!unique.has(key)) unique.set(key, issue);
  }
  return [...unique.values()];
}

const main = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (main) {
  const { positional, flag } = cli();
  const film = resolve(positional() ?? ".");
  const fractions = (flag("--shots") ?? "0.25,0.75").split(",").map(Number);
  const issues = await layoutReport(film, { fractions });
  if (!issues.length) console.log("layout: captions and panels fit at the sampled shots");
  for (const issue of issues) {
    console.log(`${issue.shot} @ ${issue.at.toFixed(2)}s: ${issue.kind} ${issue.clipped ? "clipped" : ""}${issue.clipped && issue.outside ? " and " : ""}${issue.outside ? "outside the frame" : ""} (${issue.box.join("x")}; content ${issue.content.join("x")}) ${issue.text}`);
  }
  process.exit(issues.length ? 1 : 0);
}
