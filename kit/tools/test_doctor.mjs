// The kit digest doctor.mjs compares between checkouts: bytecode caches are
// not part of the kit.
//   node --test kit/tools/test_doctor.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kitDigest } from "./kit-digest.mjs";

test("a Python run's bytecode does not change the kit digest", () => {
  const root = mkdtempSync(join(tmpdir(), "motion-kit-"));
  try {
    mkdirSync(join(root, "tools"));
    writeFileSync(join(root, "tools", "registry.py"), "print('a')\n");
    writeFileSync(join(root, "package.json"), "{}\n");
    const clean = kitDigest(root);
    mkdirSync(join(root, "tools", "__pycache__"));
    writeFileSync(join(root, "tools", "__pycache__", "registry.cpython-312.pyc"), "bytecode");
    writeFileSync(join(root, "tools", "loose.pyc"), "bytecode");
    assert.equal(kitDigest(root), clean);
    writeFileSync(join(root, "tools", "registry.py"), "print('b')\n");
    assert.notEqual(kitDigest(root), clean, "a real change must change the digest");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
