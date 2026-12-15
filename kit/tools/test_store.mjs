// Round-trips a document through a project database, and proves a schema
// rejection is not silently written to a file.
//   node --test kit/tools/test_store.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getDoc, putDoc } from "./store.mjs";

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
