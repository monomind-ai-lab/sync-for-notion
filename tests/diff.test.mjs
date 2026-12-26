import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { diffText } = await load("src/convert/diff.ts");
const show = (diff) => diff.lines.map((line) => ({ same: " ", added: "+", removed: "-", gap: "~" })[line.kind] + line.parts.map((part) => part.changed ? `[${part.text}]` : part.text).join(""));

test("changed lines mark the words that differ", () => {
  const diff = diffText("Launch on Monday at noon.\n", "Launch on Friday at noon.\n");
  assert.deepEqual(show(diff), ["-Launch on [Monday] at noon.", "+Launch on [Friday] at noon."]);
  assert.equal(diff.losesText, true);
});

test("adding words or lines loses nothing, removing either does", () => {
  assert.equal(diffText("a plan", "a good plan, soon\nnew").losesText, false);
  assert.equal(diffText("a good plan", "a plan").losesText, true);
  assert.equal(diffText("one\ntwo", "one").losesText, true);
  assert.equal(diffText("one\n\n\ntwo", "one\ntwo").lines.length, 0);
});

test("unrelated lines are shown whole, and long unchanged stretches are left out", () => {
  assert.deepEqual(show(diffText("cats", "weather")), ["-cats", "+weather"]);
  const lines = Array.from({ length: 12 }, (_value, index) => `line ${index}`);
  assert.deepEqual(show(diffText(lines.join("\n"), [...lines, "end"].join("\n"))), ["~", " line 10", " line 11", "+end"]);
});
