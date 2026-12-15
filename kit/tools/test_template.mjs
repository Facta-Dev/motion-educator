// A template asset is checked against the `template` schema in SQLite.
//   node --test kit/tools/test_template.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateDoc } from "./store.mjs";
import { readTemplate } from "./template.mjs";

const kit = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const registry = join(kit, "tools", "registry.py");
const run = (...args) => spawnSync("python3", [registry, ...args], { encoding: "utf8" });
const root = mkdtempSync(join(tmpdir(), "motion-template-"));
assert.equal(run("setup", "demo", "--root", root).status, 0);
const film = join(root, "films", "series-e01-en");
mkdirSync(film, { recursive: true });
const good = { key: "glass", name: "Graphite Glass", version: 1 };

test("a valid template passes the schema in SQLite", () => {
  assert.deepEqual(validateDoc(film, "template", good), { ok: true, errors: [] });
});

test("a template without key or version is refused with its JSON paths", () => {
  const verdict = validateDoc(film, "template", { name: "Broken" });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.errors.some((line) => /template\.key: required/.test(line)), verdict.errors.join("\n"));
  assert.ok(verdict.errors.some((line) => /template\.version: required/.test(line)), verdict.errors.join("\n"));
});

test("readTemplate finds the asset above the film and validates it", () => {
  const dir = join(root, "templates", "glass");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "template.json"), JSON.stringify(good));
  const found = readTemplate(film, "glass");
  assert.equal(found.ok, true);
  assert.equal(found.body.name, "Graphite Glass");
});

test("readTemplate reports a broken asset without throwing", () => {
  const dir = join(root, "templates", "broken");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "template.json"), JSON.stringify({ name: "Broken" }));
  const found = readTemplate(film, "broken");
  assert.equal(found.ok, false);
  assert.ok(found.errors.length > 0);
});

test("readTemplate says when the template is missing or absent", () => {
  assert.equal(readTemplate(film, null), null);
  assert.equal(readTemplate(film, "nope").ok, false);
});
