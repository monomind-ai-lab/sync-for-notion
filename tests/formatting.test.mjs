// The "many-styles" samples are a note and what Notion really returned for it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "./load.mjs";

const { parseNote, parseNotion } = await load("src/convert/blocks.ts");
const { mergeIntoNote } = await load("src/convert/merge.ts");
const { diffText } = await load("src/convert/diff.ts");
const { applySettled, findSettled } = await load("src/convert/settled.ts");

const note = readFileSync("tests/samples/many-styles-typed.md", "utf8");
const returned = readFileSync("tests/samples/many-styles-returned.md", "utf8");
const settled = findSettled(parseNote(note), parseNotion(returned));
const pulled = (notion, from = note, runs = settled) => {
  const sides = applySettled(parseNote(from), parseNotion(notion), runs);
  return mergeIntoNote(sides.note, sides.notion, (block) => block.converted);
};

test("what Notion does to a note's formatting is not a change", () => {
  assert.equal(pulled(returned), note);
});

test("one edit in Notion shows as one changed line, whatever the note's style", () => {
  for (const place of ["start, <i>", "Star bullet", "Another with", "Second<br />", "Lead", "in quote", "Upper case", "Body", "Text\n", "brackets", "Footnote here", "the map", "const a", "TABLE", "tab child", "Loose second", "Half done", "Level five", "indented"]) {
    assert.equal(returned.split(place).length, 2, place);
    const next = pulled(returned.replace(place, () => `NEW ${place}`));
    const diff = diffText(note, next);
    assert.deepEqual([diff.added, diff.removed, diff.losesText], [1, 1, false], `${place}: ${JSON.stringify(diff.lines)}`);
    assert.equal(next.replace("NEW ", ""), note, place);
  }
});

test("formatting that a person changes in Notion still shows", () => {
  const bold = diffText(note, pulled(returned.replace("Loose item", "Loose <b>item</b>")));
  assert.deepEqual([bold.added, bold.removed], [1, 1]);
  assert.match(pulled(returned.replace("<i>under italics</i>", "under italics")), /start, under italics, \*star italics\*, __strong__/);
  assert.match(pulled(returned.replace("- [ ] Open task", "- [x] Open task")), /- \[x\] Open task/);
});

test("adding or removing blocks in Notion leaves the blocks around them as they were", () => {
  assert.equal(pulled(returned.replace("- Star bullet\n", "- Brand new\n- Star NEW bullet\n")), note.replace("* Star bullet\n", "- Brand new\n* Star NEW bullet\n"));
  assert.equal(pulled(returned.replace("#### Level six\n\n", "")), note.replace("###### Level six\n\n", ""));
});

test("blocks that Notion splits, joins or drops are remembered together", () => {
  const typed = "one\n\nA;B\n\ntwo\n\nlost\n\nC\n\nD\n\nend\n";
  const held = "one\n\nA\n\nB\n\ntwo\n\nC+D\n\nend";
  const runs = findSettled(parseNote(typed), parseNotion(held));
  assert.equal(pulled(held, typed, runs), typed);
  assert.equal(pulled(held.replace("end", "end now"), typed, runs), typed.replace("end", "end now"));
  assert.equal(pulled(held.replace("B", "B2"), typed, runs), typed.replace("A;B", "A\n\nB2"));
});

test("a long table keeps every row that was not edited", () => {
  const rows = Array.from({ length: 200 }, (_value, index) => index);
  const typed = `a | b | c\n--|--|--\n${rows.map((index) => `${index} | _it ${index}_ | __b__`).join("\n")}\n`;
  const held = `| a | b | c |\n| --- | --- | --- |\n${rows.map((index) => `| ${index} | <i>it ${index}</i> | <b>b</b> |`).join("\n")}`;
  assert.equal(pulled(held.replace("<b>b</b> |\n| 71 ", "<b>new b</b> |\n| 71 "), typed, []), typed.replace("70 | _it 70_ | __b__", "70 | _it 70_ | __new b__"));
});
