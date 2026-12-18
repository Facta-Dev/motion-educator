// What check.mjs decides from the probe, without rendering a film.
//   node --test kit/tools/test_check_rules.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { decodeProblems, frameCount } from "./check-rules.mjs";

test("the container's frame count is used when it is there", () => {
  const result = frameCount({ nb_frames: "720" }, 12, 60);
  assert.equal(result.counted, true);
  assert.equal(result.frames, 720);
  assert.equal(result.note, "");
});

test("a container with no frame count is marked derived, not a mismatch", () => {
  for (const nb_frames of [undefined, null, "", "N/A", "0"]) {
    const result = frameCount({ nb_frames }, 12, 60);
    assert.equal(result.counted, false, `nb_frames=${nb_frames}`);
    assert.equal(result.frames, 720);
    assert.equal(result.note, "");
  }
});

test("a reported count that does not match the length is named", () => {
  assert.match(frameCount({ nb_frames: "700" }, 12, 60).note, /does not match the length/);
});

test("a decode problem is caught with every wording ffmpeg uses", () => {
  const stderr = [
    "ffmpeg version 7.0",
    "  Stream #0:0 -> #0:0 (h264 (native) -> wrapped_avframe (native))",
    "[h264 @ 0x1] Invalid data found when processing input",
    "[h264 @ 0x1] non-existing PPS 0 referenced",
    "[in#0 @ 0x1] Error opening input: No such file or directory",
    "[h264 @ 0x1] decode_slice_header error",
    "[h264 @ 0x1] Failed to decode frame",
  ].join("\n");
  const found = decodeProblems(stderr).split("\n");
  assert.equal(found.length, 5);
  assert.equal(decodeProblems(stderr, 2).split("\n").length, 2);
});

test("progress and stream lines are not decode problems", () => {
  const clean = "frame= 120 fps=0.0 q=-0.0 size=0KiB time=00:00:02.00 bitrate=0.0kbits/s\n[out#0/null @ 0x1] video:1KiB audio:0KiB";
  assert.equal(decodeProblems(clean), "");
});
