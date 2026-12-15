// The shared reader keeps each tool's flags and positional shape.
//   node --test kit/tools/test_cli.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { cli } from "./cli.mjs";

test("a bare word is the positional, before or after flags", () => {
  assert.equal(cli(["films/x"]).positional(), "films/x");
  assert.equal(cli(["--force", "films/x"]).positional(), "films/x");
  assert.equal(cli(["films/x", "--force"]).positional(), "films/x");
});

test("a valued flag's argument is not mistaken for the film", () => {
  const { positional } = cli(["--out", "elsewhere", "films/x"]);
  assert.equal(positional({ valued: ["--out"] }), "films/x");
  const voice = cli(["--take", "take.mp3", "--words", "words.json", "films/x"]);
  assert.equal(voice.positional({ valued: ["--take", "--words"] }), "films/x");
});

test("has and flag read the argument after a flag", () => {
  const { has, flag } = cli(["--only", "12-16", "--force"]);
  assert.equal(has("--force"), true);
  assert.equal(has("--draft"), false);
  assert.equal(flag("--only"), "12-16");
  assert.equal(flag("--jobs", "4"), "4");
});

test("accept narrows the positional without changing flags", () => {
  const { positional } = cli(["not-a-film", "--template", "glass"]);
  assert.equal(positional({ valued: ["--template"], accept: (arg) => arg === "film" }), undefined);
  assert.equal(cli(["film"]).positional({ accept: (arg) => arg === "film" }), "film");
});
