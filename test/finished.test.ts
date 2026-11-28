import { test } from "node:test";
import assert from "node:assert/strict";
import { isFinished } from "../server/text.ts";

test("finished: last line is done/failed/resolved or bare idle", () => {
  assert.equal(isFinished("Did the thing.\n\ndone: PR https://x/1"), true);
  assert.equal(isFinished("failed: tests red\n"), true);
  assert.equal(isFinished("resolved: nothing to do"), true);
  assert.equal(isFinished("idle"), true);
});
test("not finished: working, blocked, needs-decision, empty, done mid-text", () => {
  assert.equal(isFinished("x\nworking: step 2"), false);
  assert.equal(isFinished("blocked: no creds"), false);
  assert.equal(isFinished("needs-decision: A or B?"), false);
  assert.equal(isFinished(""), false);
  assert.equal(isFinished("done: early\nworking: more"), false);
  assert.equal(isFinished("Reply idle later on"), false);
});
