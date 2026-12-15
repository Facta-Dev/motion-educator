// A visual template (templates/<key>/template.json) is a kit asset, not a
// film document, but its schema lives in SQLite like every other contract.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { validateDoc } from "./store.mjs";

export function findTemplate(film, key) {
  let dir = film;
  for (let i = 0; i < 5; i++, dir = dirname(dir)) {
    const file = join(dir, "templates", key, "template.json");
    if (existsSync(file)) return { file, body: JSON.parse(readFileSync(file, "utf8")) };
  }
  return null;
}

// The template's body and its schema verdict. `template` is null when the
// storyboard names no template.
export function readTemplate(film, key) {
  if (!key) return null;
  const found = findTemplate(film, key);
  if (!found) return { file: null, body: null, ok: false, errors: [`${key}: template not found`] };
  const { ok, errors } = validateDoc(film, "template", found.body);
  return { ...found, ok, errors };
}
