// Round-trips a document through a project database, and proves a schema
// rejection is not silently written to a file.
//   node --test kit/tools/test_store.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getDoc, getDocMeta, hasProjectDatabase, putDoc } from "./store.mjs";

const kit = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const registry = join(kit, "tools", "registry.py");
const run = (...args) => spawnSync("python3", [registry, ...args], { encoding: "utf8" });

test("store round-trips a document through the project database", () => {
  const root = mkdtempSync(join(tmpdir(), "motion-store-"));
  const db = join(root, ".motion", "registry.db");
  assert.equal(run("--db", db, "setup", "demo", "--root", root).status, 0);
  const film = join(root, "films", "series-e07-en");
  assert.equal(run("--db", db, "film", "add", film, "--project", "demo",
    "--episode", "7", "--language", "en").status, 0);

  const storyboard = {
    title: "Demo", duration: 12, fps: 60,
    shots: [{ id: "s01", type: "type", start: 0, end: 12 }],
  };
  assert.equal(putDoc(film, "storyboard", storyboard).version, 1);
  assert.equal(getDoc(film, "storyboard").title, "Demo");
  assert.equal(existsSync(join(film, "storyboard.json")), false, "a database write must not refresh a JSON export");
  assert.equal(putDoc(film, "storyboard", { ...storyboard, title: "Demo 2" }).version, 2);
  assert.deepEqual(getDoc(film, "storyboard").title, "Demo 2");

  assert.throws(
    () => putDoc(film, "storyboard", { title: "Broken", shots: [{ id: "s01" }] }),
    /schema/,
  );
  assert.equal(getDoc(film, "storyboard").title, "Demo 2");
});

test("a registered film reads and writes only SQLite", () => {
  const root = mkdtempSync(join(tmpdir(), "motion-db-only-"));
  // A registry that cannot be opened is a database error, not an unregistered film.
  mkdirSync(join(root, ".motion", "registry.db"), { recursive: true });
  const film = join(root, "films", "series-e07-en");
  mkdirSync(film, { recursive: true });
  assert.equal(hasProjectDatabase(film), true);
  const file = join(film, "storyboard.json");
  writeFileSync(file, JSON.stringify({ title: "file copy", shots: [] }));

  assert.throws(() => getDoc(film, "storyboard"), /registry: could not read storyboard/);
  assert.throws(() => getDocMeta(film, "storyboard"), /registry: could not list documents/);
  assert.throws(() => putDoc(film, "storyboard", { title: "written" }), /registry: could not write storyboard/);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).title, "file copy", "a registered film never rewrites its file");

  // A missing document is not an error, but the answer is null, never the file.
  rmSync(file);
  assert.throws(() => putDoc(film, "storyboard", { title: "written" }), /could not write/);
  assert.equal(existsSync(file), false, "a registered film never creates a compatibility file");
});

test("an unregistered scratch film still round-trips through its files", () => {
  const film = mkdtempSync(join(tmpdir(), "motion-scratch-"));
  assert.equal(hasProjectDatabase(film), false);
  assert.equal(getDoc(film, "storyboard"), null);
  assert.deepEqual(putDoc(film, "storyboard", { title: "Scratch", shots: [] }),
    { version: null, file: true });
  assert.equal(getDoc(film, "storyboard").title, "Scratch");
  assert.equal(getDocMeta(film, "storyboard"), null, "only a database has document metadata");
});

test("a MOTION_KIT that does not hold the registry fails at load", () => {
  // A broken deployment must not silently fall back to the compatibility files.
  const broken = mkdtempSync(join(tmpdir(), "motion-kit-"));
  const result = spawnSync(
    "node",
    ["--input-type=module", "-e", `import(${JSON.stringify(pathToFileURL(join(kit, "tools", "store.mjs")).href)})`],
    { encoding: "utf8", env: { ...process.env, MOTION_KIT: broken } },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /MOTION_KIT .* does not name a kit/);
});
