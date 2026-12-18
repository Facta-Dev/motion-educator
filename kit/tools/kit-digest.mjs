// One digest of a kit checkout: every tool, engine and asset file under it.
// Python bytecode is not part of the kit: a `__pycache__` written by running
// registry.py must not make a correct checkout look like a different one.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const SKIP = new Set(["node_modules", "lib", ".DS_Store", "__pycache__"]);

export function kitDigest(root) {
  const hash = createHash("md5");
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP.has(entry.name) || entry.name.endsWith(".pyc")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) hash.update(relative(root, path)).update(readFileSync(path));
    }
  };
  walk(root);
  return hash.digest("hex");
}
