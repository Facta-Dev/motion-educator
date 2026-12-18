// Reads and writes a film's documents through the registry, with a file
// fallback for films that do not belong to a project yet (the smoke test and
// a freshly scaffolded film). The database is the source of truth: a
// successful write does not refresh a file. `doc export` materialises one for
// an external tool or a delivery.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// One kit resolution: MOTION_KIT names the skill root (the folder holding kit/) or the kit
// itself when a workspace holds an older copy; every tool call goes through the same
// registry.py. The workspace's kit/engine is still what the film's page loads, so
// doctor.mjs compares the two.
const namedKit = process.env.MOTION_KIT ? resolve(process.env.MOTION_KIT) : null;
const kit = namedKit ? (existsSync(join(namedKit, "kit", "engine", "motion.js")) ? join(namedKit, "kit") : namedKit) : resolve(dirname(fileURLToPath(import.meta.url)), "..");
// A named kit that does not hold the registry is a broken deployment, not a
// film without a project: fail here instead of silently falling back to files.
if (namedKit && !existsSync(join(kit, "tools", "registry.py"))) {
  throw new Error(`MOTION_KIT (${namedKit}) does not name a kit: ${join(kit, "tools", "registry.py")} is missing; point it at the skill root (the folder holding kit/) or at kit/ itself`);
}
const registry = join(kit, "tools", "registry.py");

/** @typedef {"storyboard"|"cues"|"voice"|"words"|"take"} DocumentKind */
/** @typedef {{version:number|null, file:boolean}} PutResult */
/** @typedef {{ok:boolean, errors:string[]}} Validation */
/** @typedef {{version:number, sha:string}} DocMeta */
/** @typedef {import("../engine/motion.js").Storyboard | import("../engine/motion.js").CueSheet | import("../engine/motion.js").VoicePlan | Record<string, any>} Document */

/** @type {Record<DocumentKind, string>} */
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

// A registered film (one under a project with a .motion/registry.db) is
// SQLite-only: the database is the source of truth, never a neighbouring JSON.
// Only a scratch film with no project database at all uses the files.
export const hasProjectDatabase = (film) => dbArgs(film).length > 0;

function call(args, input, film) {
  return spawnSync("python3", [registry, ...dbArgs(film), ...args], { input, encoding: "utf8" });
}

function failure(what, result) {
  const detail = (result.stderr || result.stdout || result.error?.message || `exit ${result.status}`).trim();
  return new Error(`registry: ${what}: ${detail}`);
}

// `doc get` fails both for a database error and for a missing document. Only
// the second is a null: ask the list, which fails too on a database error.
function missingDocument(film, kind) {
  const result = call(["doc", "list", film], null, film);
  return result.status === 0 && !result.stdout.split("\n").some((line) => line.startsWith(`${kind} `));
}

/**
 * The current document: the registry first, the compatibility file when the
 * film does not belong to a project.
 * @param {string} film
 * @param {DocumentKind} kind
 * @returns {Document | null}
 */
export function getDoc(film, kind) {
  if (!hasProjectDatabase(film)) {
    const file = join(film, DOC_FILES[kind]);
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  }
  const result = call(["doc", "get", film, kind], null, film);
  if (result.status === 0) return result.stdout.trim() ? JSON.parse(result.stdout) : null;
  if (missingDocument(film, kind)) return null;
  throw failure(`could not read ${kind} for ${film}`, result);
}

/**
 * @param {string} film
 * @param {DocumentKind} kind
 * @returns {DocMeta | null}
 */
export function getDocMeta(film, kind) {
  if (!hasProjectDatabase(film)) return null;
  const result = call(["doc", "list", film], null, film);
  if (result.status !== 0) throw failure(`could not list documents for ${film}`, result);
  const line = result.stdout.split("\n").find((row) => row.startsWith(`${kind} `));
  if (!line) return null;
  const [, version, sha] = line.trim().split(/\s+/);
  return { version: Number(version.replace("v", "")), sha };
}

/**
 * Write a document. A schema or version rejection throws; a film outside any
 * project falls back to its compatibility file.
 * @param {string} film
 * @param {DocumentKind} kind
 * @param {Document} body
 * @param {{expect?:number, note?:string}} [options]
 * @returns {PutResult}
 */
export function putDoc(film, kind, body, { expect, note } = {}) {
  const raw = `${JSON.stringify(body, null, 2)}\n`;
  // A scratch film with no project database at all has no other store.
  if (!hasProjectDatabase(film)) {
    const file = join(film, DOC_FILES[kind]);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, raw);
    return { version: null, file: true };
  }
  const args = ["doc", "put", film, kind];
  if (expect !== undefined) args.push("--expect-version", String(expect));
  if (note) args.push("--note", note);
  const result = call(args, raw, film);
  // SQLite is the only store for a registered film: a schema rejection, a
  // version conflict or a database error throws. Never write a divergent file.
  if (result.status !== 0) throw failure(`could not write ${kind} for ${film}`, result);
  const version = Number((result.stdout.match(/\bv(\d+)/) ?? [])[1] ?? 0);
  return { version, file: false };
}

// Validate a document body against the current schema in SQLite. The schema
// body lives in the database; no schema file is read here.
/**
 * @param {string} film
 * @param {DocumentKind} kind
 * @param {Document} body
 * @returns {Validation}
 */
export function validateDoc(film, kind, body) {
  const result = call(["schema", "validate", kind], `${JSON.stringify(body)}\n`, film);
  if (result.status === 0) return { ok: true, errors: [] };
  return { ok: false, errors: (result.stderr || result.stdout || "validation failed").trim().split("\n").filter(Boolean) };
}

/**
 * @param {string} film
 * @param {string} [project]
 * @returns {import("node:child_process").SpawnSyncReturns<string>}
 */
export function syncFilm(film, project) {
  const args = ["film", "sync", film];
  if (project) args.push("--project", project);
  return call(args, null, film);
}

/**
 * @param {string} film
 * @param {string} [project]
 * @returns {import("node:child_process").SpawnSyncReturns<string>}
 */
export function importDocs(film, project) {
  const args = ["doc", "import", film];
  if (project) args.push("--project", project);
  return call(args, null, film);
}

/**
 * @param {string} film
 * @param {string} [project]
 * @returns {import("node:child_process").SpawnSyncReturns<string>}
 */
export function exportDocs(film, project) {
  const args = ["doc", "export", film];
  if (project) args.push("--project", project);
  return call(args, null, film);
}
