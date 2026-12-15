// Reads and writes a film's documents through the registry, with a file
// fallback for films that do not belong to a project yet (the smoke test and
// a freshly scaffolded film). The database is the source of truth; the file is
// refreshed on every write as a compatibility export for external tools.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const kit = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const registry = join(kit, "tools", "registry.py");

export const DOC_FILES = {
  storyboard: "storyboard.json",
  cues: "cues.json",
  voice: "voice/voice.json",
  words: "voice/words.json",
  take: "voice/take.json",
};

function dbArgs(film) {
  let dir = resolve(film);
  for (;;) {
    const candidate = join(dir, ".motion", "registry.db");
    if (existsSync(candidate)) return ["--db", candidate];
    const up = dirname(dir);
    if (up === dir) return [];
    dir = up;
  }
}

function call(args, input, film) {
  return spawnSync("python3", [registry, ...dbArgs(film), ...args], { input, encoding: "utf8" });
}

export function getDoc(film, kind) {
  const result = call(["doc", "get", film, kind], null, film);
  if (result.status === 0 && result.stdout.trim()) return JSON.parse(result.stdout);
  const file = join(film, DOC_FILES[kind]);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  return null;
}

export function getDocMeta(film, kind) {
  const result = call(["doc", "list", film], null, film);
  if (result.status !== 0) return null;
  const line = result.stdout.split("\n").find((row) => row.startsWith(`${kind} `));
  if (!line) return null;
  const [, version, sha] = line.trim().split(/\s+/);
  return { version: Number(version.replace("v", "")), sha };
}

export function putDoc(film, kind, body, { expect, note } = {}) {
  const raw = `${JSON.stringify(body, null, 2)}\n`;
  const args = ["doc", "put", film, kind];
  if (expect !== undefined) args.push("--expect-version", String(expect));
  if (note) args.push("--note", note);
  const result = call(args, raw, film);
  if (result.status !== 0) {
    const error = (result.stderr || "").trim();
    // A schema or version rejection is a real error: never bless it into a file.
    if (/does not match its schema|not valid JSON|is at version|expected/i.test(error)) {
      throw new Error(error);
    }
    // No project owns the film yet (a scratch copy, the smoke test): file only.
    const file = join(film, DOC_FILES[kind]);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, raw);
    return { version: null, file: true };
  }
  const file = join(film, DOC_FILES[kind]);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, raw);
  const version = Number((result.stdout.match(/\bv(\d+)/) ?? [])[1] ?? 0);
  return { version, file: false };
}

// Validate a document body against the current schema in SQLite. The schema
// body lives in the database; no schema file is read here.
export function validateDoc(film, kind, body) {
  const result = call(["schema", "validate", kind], `${JSON.stringify(body)}\n`, film);
  if (result.status === 0) return { ok: true, errors: [] };
  return { ok: false, errors: (result.stderr || result.stdout || "validation failed").trim().split("\n").filter(Boolean) };
}

export function syncFilm(film, project) {
  const args = ["film", "sync", film];
  if (project) args.push("--project", project);
  return call(args, null, film);
}

export function importDocs(film, project) {
  const args = ["doc", "import", film];
  if (project) args.push("--project", project);
  return call(args, null, film);
}

export function exportDocs(film, project) {
  const args = ["doc", "export", film];
  if (project) args.push("--project", project);
  return call(args, null, film);
}
