import test from "node:test";
import assert from "node:assert/strict";
import { combine, nextState, samplePages } from "./hotlink-health";

test("a healthy answer clears any earlier failure and switches the address back on", () => {
  assert.deepEqual(nextState({ fails: 1, off: true }, "ok"), { fails: 0, off: false, repair: false });
});

test("a source that is merely busy changes nothing", () => {
  assert.deepEqual(nextState({ fails: 1, off: false }, "unknown"), { fails: 1, off: false, repair: false });
  assert.deepEqual(nextState({ fails: 0, off: true }, "unknown"), { fails: 0, off: true, repair: false });
});

test("the first 'broken' only counts; the second one repairs", () => {
  assert.deepEqual(nextState({ fails: 0, off: false }, "broken"), { fails: 1, off: false, repair: false });
  assert.deepEqual(nextState({ fails: 1, off: false }, "broken"), { fails: 2, off: false, repair: true });
});

test("a switched-off chapter that is still broken looks for another source again", () => {
  assert.equal(nextState({ fails: 2, off: true }, "broken").repair, true);
});

test("one missing page makes the chapter broken; a mix of fine and unknown stays unknown", () => {
  assert.equal(combine(["ok", "broken", "ok"]), "broken");
  assert.equal(combine(["ok", "ok", "ok"]), "ok");
  assert.equal(combine(["ok", "unknown", "ok"]), "unknown");
  assert.equal(combine([]), "unknown");
});

test("the pages tested are the first, the middle and the last", () => {
  assert.deepEqual(samplePages(1), [1]);
  assert.deepEqual(samplePages(2), [1, 2]);
  assert.deepEqual(samplePages(9), [1, 5, 9]);
  assert.deepEqual(samplePages(0), []);
});
