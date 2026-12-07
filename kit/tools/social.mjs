// The social pack for one film: the atoms, one draft per network, a seven-day calendar and a summary.
// It reads storyboard.json (the film's own words and sourced facts), so the copy says what the film says.
//
//   node kit/tools/social.mjs films/NAME [--link URL] [--hashtags "#a,#b"] [--out DIR]
//
// make.mjs runs it last. The repurpose agents in kit/agents/ refine these drafts; every file is a DRAFT for a
// person to approve. No engagement numbers are invented and nothing is posted by this tool.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const film = resolve(args.find((arg) => !arg.startsWith("--") && existsSync(join(arg, "storyboard.json"))) ?? ".");
if (!existsSync(join(film, "storyboard.json"))) throw new Error("pass the film's folder (the one with storyboard.json)");
const sb = JSON.parse(readFileSync(join(film, "storyboard.json"), "utf8"));
const name = basename(film);
const out = resolve(flag("--out") ?? join(film, "social"));
const link = flag("--link") ?? sb.links?.[0] ?? "";
const tags = (flag("--hashtags") ?? "#ClaudeCode,#AICoding,#DevTools,#SoftwareArchitecture,#AIEngineering")
  .split(",").map((t) => t.trim()).filter(Boolean);
const lang = sb.language === "es" ? "es" : "en";
const shots = sb.shots ?? [];
const byId = new Map(shots.map((s) => [s.id, s]));
const facts = new Map((sb.facts ?? []).map((f) => [f.id, f]));
const voice = (id) => (byId.get(id)?.voice ?? "").trim();
const beats = shots.filter((s) => s.voice);
const duration = Number(sb.duration ?? 0);
const mmss = (t) => `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(Math.round(t % 60)).padStart(2, "0")}`;
const clip = (text, n) => {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1);
  return `${cut.slice(0, Math.max(0, cut.lastIndexOf(" ")))}…`;
};
// Chapters: the first shot of each act, the last dropped when it would run under ten seconds (YouTube's rule).
const chapters = [];
const seenActs = new Set();
for (const shot of shots) {
  if (seenActs.has(shot.act)) continue;
  seenActs.add(shot.act);
  chapters.push({ title: sb.acts?.find((a) => a.id === shot.act)?.title ?? shot.act, start: shot.start });
}
while (chapters.length > 3 && duration - chapters.at(-1).start < 10) chapters.pop();
const chapterText = chapters.map((c) => `${mmss(c.start)} ${c.title}`).join("\n");

const polish = (text) => lang === "es" ? String(text).replace(/([.!?]\s+)([a-záéíóúñ])/g, (_, p, c) => p + c.toUpperCase()) : String(text);
const hook = polish([voice("s01"), voice("s02")].filter(Boolean).join(" "));
const bootstrap = polish([voice("s06"), voice("s07"), voice("s08a"), voice("s08b")].filter(Boolean).join(" "));
const graphs = polish([voice("s09"), voice("s10"), voice("s10a"), voice("s10b"), voice("s11")].filter(Boolean).join(" "));
const architecture = polish([voice("s12"), voice("s13"), voice("s14"), voice("s15")].filter(Boolean).join(" "));
const tiers = polish([voice("s16"), voice("s17")].filter(Boolean).join(" "));
const cta = polish(voice("s18"));
const factLine = (id) => facts.get(id)?.claim ?? "";
const script = beats.map((s) => s.voice).join(" ");
const title = sb.title;

const T = {
  en: {
    draft: "DRAFT — for human review. No auto-posting. No invented metrics or engagement numbers.",
    atoms: "Content atoms", main: "Main argument", audience: "Audience", topic: "Topic", impact: "Impact",
    chapters: "Chapters", video: "Video", titleOptions: "Title options", description: "Description",
    what: "What you'll see", tags: "Tags", thumbnail: "Thumbnail text", community: "Community post",
    poll: "Poll", thread: "Thread", standalone: "Standalone posts", post: "Post", carousel: "Carousel",
    caption: "Caption", script: "Script", onscreen: "On-screen text", subreddits: "Subreddits",
    article: "Article", outline: "Outline", channel: "Channel update", calendar: "7-day calendar",
    summary: "Summary", reply: "Link in the reply.", comment: "Link in the first comment.", bio: "Link in the bio.",
    music: "Music: Xceed Thru Johann (Mixkit). Made with Motion Educator.",
    spec: "Spec-driven, test-driven, auditable.",
    problem: "Speed without a contract.",
    assets: "Assets",
    film: "Film", repo: "Repo",
    hookLabel: "Hook",
    questionEnd: "Which part of your Claude Code setup would you fix first?",
    tryThis: "What to try this week",
    notes: "Notes",
  },
  es: {
    draft: "BORRADOR — para revisión humana. Sin publicación automática. Sin métricas ni engagement inventados.",
    atoms: "Átomos de contenido", main: "Argumento principal", audience: "Audiencia", topic: "Tema", impact: "Impacto",
    chapters: "Capítulos", video: "Video", titleOptions: "Opciones de título", description: "Descripción",
    what: "Qué vas a ver", tags: "Tags", thumbnail: "Texto de miniatura", community: "Post de comunidad",
    poll: "Encuesta", thread: "Hilo", standalone: "Posts sueltos", post: "Post", carousel: "Carrusel",
    caption: "Caption", script: "Guion", onscreen: "Texto en pantalla", subreddits: "Subreddits",
    article: "Artículo", outline: "Estructura", channel: "Actualización de canal", calendar: "Calendario de 7 días",
    summary: "Resumen", reply: "Link en la respuesta.", comment: "Link en el primer comentario.", bio: "Link en la bio.",
    music: "Música: Xceed Thru Johann (Mixkit). Hecho con Motion Educator.",
    spec: "Spec-driven, test-driven, auditable.",
    problem: "Velocidad sin contrato.",
    assets: "Assets",
    film: "Film", repo: "Repo",
    hookLabel: "Hook",
    questionEnd: "¿Qué parte de tu setup de Claude Code arreglarías primero?",
    tryThis: "Qué probar esta semana",
    notes: "Notas",
  },
}[lang];

mkdirSync(out, { recursive: true });
const write = (file, text) => writeFileSync(join(out, file), `${text.trim()}\n`);
const head = (network) => `# ${network} — ${T.draft}\n\n> ${T.film}: **${title}** · ${duration.toFixed(1)} s\n> ${T.repo}: ${link || "(add --link)"}\n`;

// ── The atoms ──────────────────────────────────────────────────────────────
const atoms = [
  ["tldr", clip(sb.promise, 220), 5],
  ["question", clip(sb.question, 220), 4],
  ["insight", clip(bootstrap, 220), 5],
  ["stat", lang === "es" ? "0 tokens de modelo para instalar: el bootstrap es solo shell." : "0 model tokens to install: the bootstrap is shell only.", 4],
  ["stat", lang === "es" ? "16 kits de stack ejecutables en el repo." : "16 runnable stack kits in the repo.", 4],
  ["contrarian", clip(hook, 220), 5],
  ["howto", clip(cta, 220), 4],
  ["quote", title, 5],
  ["casestudy", clip(architecture, 220), 4],
  ["insight", clip(graphs, 220), 4],
];
write("atoms.md", `# ${T.atoms} — ${title}

${T.main}: ${sb.promise}
${T.audience}: ${sb.audience}
${T.topic}: ${title}

| # | Type | Atom | ${T.impact} |
|---|------|------|--------|
${atoms.map((a, i) => `| ${i + 1} | ${a[0]} | ${a[1].replaceAll("|", "\\|")} | ${a[2]} |`).join("\n")}
`);

// ── YouTube ───────────────────────────────────────────────────────────────
const ytTitle2 = clip(sb.question, 95);
const ytTitle3 = lang === "es"
  ? `El contrato operativo para Claude Code — en ${Math.round(duration)} segundos`
  : `The operating contract for Claude Code — in ${Math.round(duration)} seconds`;
write("youtube.md", `${head("YouTube")}
## ${T.video}

**${T.titleOptions}**
1. ${clip(title, 95)}
2. ${ytTitle2}
3. ${clip(ytTitle3, 95)}

**${T.description}**
${sb.question}

${sb.promise}

**${T.what}**
• ${clip(bootstrap, 260)}
• ${clip(graphs, 260)}
• ${clip(architecture, 260)}
• ${clip(tiers, 200)}

**${T.chapters}**
${chapterText}

${link ? `**${T.repo}:** ${link}` : ""}

${T.music}

**${T.tags}:** ${["claude code", "ai coding", "ai agents", "developer tools", "software architecture", "hexagonal architecture", "mvvm", "knowledge graph", "context engineering", "motion educator"].join(", ")}

**${T.thumbnail}:** ${lang === "es" ? "EL CONTRATO" : "THE CONTRACT"}

## ${T.community}

${T.questionEnd} ${lang === "es" ? "Este film de " : "This "}${Math.round(duration)} s ${lang === "es" ? "muestra el contrato que corremos en cada repo." : "film shows the contract we run on every repo."}

**${T.poll}**
1. ${lang === "es" ? "El harness" : "The harness"}
2. ${lang === "es" ? "Contexto y tokens" : "Context and tokens"}
3. ${lang === "es" ? "La arquitectura" : "The architecture"}
4. ${lang === "es" ? "Todo junto" : "All of it"}
`);

// ── X / Twitter ────────────────────────────────────────────────────────────
const thread = [
  clip(hook, 250),
  clip(sb.promise, 250),
  clip(bootstrap, 250),
  clip(graphs, 250),
  clip(architecture, 250),
  clip(tiers, 250),
  T.spec,
  clip(`${cta} ${T.film}: ${title}. ${T.reply}`, 250),
];
write("twitter.md", `${head("X / Twitter")}
## ${T.thread} (8 posts, ≤280 chars, ${tags.slice(0, 2).join(" ")})

${thread.map((p, i) => `${i + 1}/ ${p}\n(${p.length} chars)`).join("\n\n")}

${link ? `**${T.reply}** ${link}` : ""}

## ${T.standalone} (3)
1. ${clip(sb.question, 250)}
2. ${clip(bootstrap, 250)}
3. ${clip(`${cta} ${title}`, 250)}
`);

// ── LinkedIn ───────────────────────────────────────────────────────────────
write("linkedin.md", `${head("LinkedIn")}
## ${T.post} (≤3,000 chars, ${tags.slice(0, 5).join(" ")})

${clip(hook, 220)}

${clip(sb.promise, 320)}

${lang === "es" ? "Tres cosas que el contrato arregla:" : "Three things the contract fixes:"}
• ${clip(bootstrap, 220)}
• ${clip(graphs, 220)}
• ${clip(architecture, 220)}

${clip(tiers, 200)}

${clip(cta, 200)}

## ${T.carousel} (9 slides)
1. ${title}
2. ${sb.question}
3. ${T.problem}
4. ${clip(bootstrap, 180)}
5. ${clip(graphs, 180)}
6. ${clip(architecture, 180)}
7. ${clip(tiers, 160)}
8. ${T.spec}
9. ${clip(`${cta} ${T.comment}`, 180)}
${link ? `
## ${T.comment}
${link}` : ""}
`);

// ── Facebook ───────────────────────────────────────────────────────────────
write("facebook.md", `${head("Facebook")}
## ${T.post}

${clip(hook, 200)}

${clip(sb.promise, 260)}

${clip(bootstrap, 220)} ${clip(graphs, 220)} ${clip(architecture, 220)}

${clip(cta, 200)}

${T.questionEnd}

${link}

## ${T.poll}
1. ${lang === "es" ? "El harness" : "The harness"}
2. ${lang === "es" ? "Contexto y tokens" : "Context and tokens"}
3. ${lang === "es" ? "La arquitectura" : "The architecture"}
4. ${lang === "es" ? "Todo junto" : "All of it"}
`);

// ── Instagram ──────────────────────────────────────────────────────────────
write("instagram.md", `${head("Instagram")}
## ${T.caption} (Reel, first 125 chars visible)

${clip(sb.question, 120)} ${clip(sb.promise, 220)}

${clip(bootstrap, 180)}
${clip(graphs, 180)}
${clip(architecture, 180)}
${clip(cta, 180)}

${T.bio} ${tags.slice(0, 5).join(" ")}

## ${T.carousel} (8 slides)
1. ${clip(title, 60)}
2. ${clip(sb.question, 100)}
3. ${clip(bootstrap, 140)}
4. ${clip(graphs, 140)}
5. ${clip(architecture, 140)}
6. ${clip(tiers, 140)}
7. ${T.spec}
8. ${clip(`${cta} ${T.bio}`, 120)}
`);

// ── TikTok ─────────────────────────────────────────────────────────────────
write("tiktok.md", `${head("TikTok")}
## ${T.script} (30 s)

0–3 s · ${T.hookLabel}: ${clip(hook, 140)}
${T.onscreen}: ${lang === "es" ? "RÁPIDO ≠ CORRECTO" : "FAST ≠ RIGHT"}

3–8 s · ${clip(sb.question, 140)}
${T.onscreen}: ${lang === "es" ? "SIN CONTRATO, SIN DIRECCIÓN" : "NO CONTRACT, NO DIRECTION"}

8–16 s · ${clip(bootstrap, 180)}
${T.onscreen}: ${lang === "es" ? "0 TOKENS DE MODELO" : "0 MODEL TOKENS"}

16–24 s · ${clip(graphs, 140)}
${clip(architecture, 140)}
${T.onscreen}: ${lang === "es" ? "GRAFOS + ARQUITECTURA" : "GRAPHS + ARCHITECTURE"}

24–30 s · ${clip(cta, 140)} ${link ? `(${link})` : ""}
${T.onscreen}: ${lang === "es" ? "CLONÁ · BOOTSTRAP · CONSTRUÍ" : "CLONE · BOOTSTRAP · BUILD"}

## ${T.caption} (≤150)
${clip(`${cta} ${sb.promise}`, 150)}

${tags.slice(0, 4).join(" ")}
`);

// ── Threads ────────────────────────────────────────────────────────────────
const threads = [
  clip(hook, 480),
  clip(sb.promise, 480),
  clip(bootstrap, 480),
  clip(graphs, 480),
  clip(architecture, 480),
  clip(`${tiers} ${cta}`, 480),
];
write("threads.md", `${head("Threads")}
## ${T.thread} (6 posts, ≤500 chars, no hashtags)

${threads.map((p, i) => `${i + 1}/ ${p}\n(${p.length} chars)`).join("\n\n")}

## ${T.standalone} (3)
1. ${clip(sb.question, 480)}
2. ${clip(cta, 480)}
3. ${clip(tiers, 480)}
`);

// ── Reddit ─────────────────────────────────────────────────────────────────
write("reddit.md", `${head("Reddit")}
## ${T.post}

**${T.titleOptions}**
1. ${clip(lang === "es" ? "Empaquetamos el contrato de Claude Code que corremos en cada repo" : "We packaged the Claude Code contract we run on every repo", 290)}
2. ${clip(lang === "es" ? "Cómo se ve Claude Code cuando el harness, los grafos y la arquitectura no son opcionales" : "What Claude Code looks like when the harness, the graphs and the architecture are not optional", 290)}
3. ${clip(sb.question, 290)}

**${T.post}**
${lang === "es" ? "Cansados de rearmar el mismo setup de Claude Code en cada repo, lo escribimos como un contrato." : "Tired of rebuilding the same Claude Code setup on every repo, we wrote it down as a contract."}

${clip(sb.promise, 320)}

${lang === "es" ? "Lo que incluye:" : "What it includes:"}
• ${clip(bootstrap, 200)}
• ${clip(graphs, 200)}
• ${clip(architecture, 200)}
• ${clip(tiers, 160)}

${lang === "es" ? "No es un tutorial: es la capa operativa que hace que el agente consulte los índices, respete la arquitectura y gaste menos contexto. Me interesa el feedback de quienes corren varias sesiones en paralelo." : "It is not a tutorial: it is the operating layer that makes the agent consult the indexes, respect the architecture and spend less context. I would like feedback from people running several sessions in parallel."}

${T.spec}

**${T.subreddits}**
${lang === "es" ? "- r/devsarg — comunidad argentina; tono peer-to-peer.\n- r/programacion — español; evitar autopromoción.\n- r/ClaudeAI — inglés; usar el copy EN." : "- r/ClaudeAI — native audience; peer-to-peer, no promo.\n- r/AI_Agents — agents and tooling; value first.\n- r/ExperiencedDevs — discussion only; no link in the body."}
${link ? `\n## ${T.comment}\n${link}` : ""}
`);

// ── Medium ─────────────────────────────────────────────────────────────────
write("medium.md", `${head("Medium")}
## ${T.article} (1,500–3,000 words)

**${T.titleOptions}**
1. ${title}
2. ${sb.question}
3. ${lang === "es" ? "El contrato operativo: cómo hacemos que Claude Code construya lo correcto" : "The operating contract: how we make Claude Code build the right thing"}

**${T.outline}**
1. ${T.problem} — ${clip(hook, 220)}
2. ${lang === "es" ? "Un comando, cero tokens de modelo" : "One command, zero model tokens"} — ${clip(bootstrap, 260)}
3. ${lang === "es" ? "Los grafos antes que grep" : "The graphs before grep"} — ${clip(graphs, 260)}
4. ${lang === "es" ? "La arquitectura como contrato" : "Architecture as a contract"} — ${clip(architecture, 260)}
5. ${lang === "es" ? "Los niveles de modelo y la línea de costo" : "Model tiers and the cost line"} — ${clip(tiers, 220)}
6. ${lang === "es" ? "Cierre: qué medir después" : "Close: what to measure next"} — ${clip(cta, 200)}

${link ? `${T.repo}: ${link}` : ""}
`);

// ── WhatsApp ───────────────────────────────────────────────────────────────
write("whatsapp.md", `${head("WhatsApp Channel")}
## ${T.channel}

${clip(hook, 180)}

${clip(sb.promise, 240)}

${link}

**${T.poll}**
1. ${lang === "es" ? "El harness" : "The harness"}
2. ${lang === "es" ? "Contexto y tokens" : "Context and tokens"}
3. ${lang === "es" ? "La arquitectura" : "The architecture"}
4. ${lang === "es" ? "Todo junto" : "All of it"}
`);

// ── Calendar and summary ────────────────────────────────────────────────────
write("calendar.md", `# ${T.calendar} — ${title}

| Day | Channel | Asset |
|-----|---------|-------|
| 1 | YouTube + LinkedIn | ${name}-share.mp4 · youtube.md · linkedin.md |
| 2 | X + Threads | twitter.md · threads.md |
| 3 | Instagram | instagram.md · carousel |
| 4 | Reddit | reddit.md (value first, link in a comment) |
| 5 | TikTok | tiktok.md |
| 6 | Medium | medium.md |
| 7 | WhatsApp | whatsapp.md |

${T.notes}: stagger the posts; keep the link in the first comment on LinkedIn and X; no engagement numbers are promised.
`);

write("summary.md", `# ${T.summary} — ${title}

${T.draft}

| File | What it is |
|------|------------|
| atoms.md | ${T.atoms} |
| youtube.md | ${T.video} + ${T.community} |
| twitter.md | ${T.thread} + ${T.standalone} |
| linkedin.md | ${T.post} + ${T.carousel} |
| facebook.md | ${T.post} + ${T.poll} |
| instagram.md | ${T.caption} + ${T.carousel} |
| tiktok.md | ${T.script} 30 s + ${T.caption} |
| threads.md | ${T.thread} |
| reddit.md | ${T.post} + ${T.subreddits} |
| medium.md | ${T.article} ${T.outline} |
| whatsapp.md | ${T.channel} + ${T.poll} |
| calendar.md | ${T.calendar} |

**${T.assets}**: \`out/${name}-share.mp4\`, \`storyboard.html\`, \`storyboard/\`, \`voice/subtitles.srt\`.
`);

write("README.md", `# Social pack — ${title}

${T.draft}

The film: \`out/${name}-share.mp4\` (${duration.toFixed(1)} s). The board: \`storyboard.html\`.
Subtitles: \`voice/subtitles.srt\`.

The copies were generated from the film's own storyboard, script and sourced facts. The repurpose agents in
\`kit/agents/\` refine them; \`node kit/tools/social.mjs films/NAME\` regenerates this folder. Nobody posts
without a person's yes; no engagement numbers are invented.
`);

console.log(`social pack: ${out}`);
for (const file of ["atoms.md", "youtube.md", "twitter.md", "linkedin.md", "facebook.md", "instagram.md", "tiktok.md", "threads.md", "reddit.md", "medium.md", "whatsapp.md", "calendar.md", "summary.md", "README.md"]) console.log(`  ${file}`);
