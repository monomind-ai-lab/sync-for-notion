import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "./load.mjs";

const { parseNote, parseNotion, comparableNotion } = await load("src/convert/blocks.ts");
const { splitBlocks, joinBlocks } = await load("src/convert/split.ts");
const { mergeIntoNote, planNotionUpdate, diffBlocks, visibleBlocks } = await load("src/convert/merge.ts");

const toNotion = (note) => planNotionUpdate(parseNotion(""), parseNote(note)).fullText;
const toNote = (notion, note = "") => mergeIntoNote(parseNote(note), parseNotion(notion), (block) => block.raw);
const same = (note, notion) => { const d = diffBlocks(visibleBlocks(parseNote(note)), visibleBlocks(parseNotion(notion))); return { left: d.onlyLeft.map((b) => b.key), right: d.onlyRight.map((b) => b.key) }; };
const none = { left: [], right: [] };

// The left side is what was sent to a real Notion page; the right side is exactly what Notion returned.
const NOTE = "First paragraph.\nSecond line right after.\n\nThird after blank. See [[Other Note]] and [[Folder/Note|alias]] and [[Note#Heading]].\n\n![[Embedded note]]\n\n#tag and #nested/tag here\n\n- item one\n\t- nested tab\n\t\t- deep\n- item two\n  - two-space nested\n    - four-space nested\n\n1. one\n2. two\n\n- [ ] todo\n- [x] done\n\n> quote line one\n> quote line two\n\n#### H4\n##### H5\n\nText with *em*, _em2_, **bold**, ~~strike~~, `code`, a * b, 3 < 4, snake_case_word, 50% ^block-id\n\n%% obsidian comment %%\n\n---\n\n```js\nconst a = 1;\n\nconst b = [[x]];\n```\n\n| A | B |\n| --- | --- |\n| 1 | [[Note\\|x]] |\n\nInline $x^2$ math\n\n[link](https://example.com) https://example.org\n\nLast.\n";
const OLD_NOTION = "First paragraph.<br />Second line right after.\n\nThird after blank. See \\[\\[Other Note\\]\\] and \\[\\[Folder/Note\\|alias\\]\\] and \\[\\[Note#Heading\\]\\].\n\n!\\[\\[Embedded note\\]\\]\n\n#tag and #nested/tag here\n\n- item one\n  - nested tab\n    - deep\n- item two\n  - two-space nested\n    - four-space nested\n\n1. one\n2. two\n\n- [ ] todo\n- [x] done\n\n> quote line one<br />quote line two\n\n#### H4\n\n#### H5\n\nText with <i>em</i>, <i>em2</i>, <b>bold</b>, <s>strike</s>, <code>code</code>, a \\* b, 3 \\< 4, snake\\_case\\_word, 50% \\^block-id\n\n%% obsidian comment %%\n\n---\n\n```javascript\nconst a = 1;\n\nconst b = [[x]];\n```\n\n| A | B |\n| --- | --- |\n| 1 | \\[\\[Note\\|x\\]\\] |\n\nInline $x^2$ math\n\n[link](https://example.com) [https://example.org](https://example.org)\n\nLast.\n";

// Comments are no longer sent, but a page made by an earlier version can still hold one.
const NOTION = OLD_NOTION.replace("%% obsidian comment %%\n\n", "");

test("splitting keeps every byte", () => {
  for (const text of [NOTE, NOTION, "", "\n\n", "a", "a\n", "\n- a\n\n  b\n- c\n\n\nd  \n\n", "```\nopen", "- a\n\t```js\n\tx\n\n\ty\n\t```\n- b", "<toggle>\nx\n\n<toggle>\ny\n</toggle>\n</toggle>\nz"]) assert.equal(joinBlocks(splitBlocks(text)), text);
});

test("a real Notion round trip counts as unchanged", () => assert.deepEqual(same(NOTE, NOTION), none));

test("a pull with no real change leaves the note exactly as it was", () => assert.equal(toNote(NOTION, NOTE), NOTE));

test("a Notion edit changes only its own line in the note", () => {
  assert.equal(toNote(NOTION.replace("item two", "item 2 <b>new</b>").replace("Last.", "Last!"), NOTE), NOTE.replace("item two", "item 2 **new**").replace("Last.", "Last!"));
});

test("a pull into an empty note gives clean Obsidian Markdown", () => {
  const note = toNote(NOTION);
  assert.match(note, /See \[\[Other Note\]\] and \[\[Folder\/Note\|alias\]\] and \[\[Note#Heading\]\]\./);
  assert.match(note, /\n!\[\[Embedded note\]\]\n/);
  assert.match(note, /- item one\n\t- nested tab\n\t\t- deep\n- item two/);
  assert.match(note, /\*em\*, \*em2\*, \*\*bold\*\*, ~~strike~~, `code`, a \* b, 3 < 4, snake_case_word, 50% \^block-id/);
  assert.match(note, /\| 1 \| \[\[Note\\\|x\]\] \|/);
  assert.match(note, /> quote line one\n> quote line two/);
  assert.deepEqual(same(note, NOTION), none);
});

test("a note edit sends only the changed block", () => {
  const plan = planNotionUpdate(parseNotion(NOTION), parseNote(NOTE.replace("Last.", "Last, edited.").replace("- item two", "- item two b")));
  assert.equal(plan.mode, "edit");
  assert.deepEqual(plan.edits, [{ oldText: "- item two", newText: "- item two b" }, { oldText: "Last.", newText: "Last, edited." }]);
});

test("inserts and deletions are anchored on a neighbour", () => {
  const page = parseNotion("a\n\nb\n\nc");
  assert.deepEqual(planNotionUpdate(page, parseNote("a\n\nnew\n\nb\n\nc")).edits, [{ oldText: "a", newText: "a\n\nnew" }]);
  assert.deepEqual(planNotionUpdate(page, parseNote("a\n\nc")).edits, [{ oldText: "a\n\nb", newText: "a" }]);
  assert.equal(planNotionUpdate(page, parseNote("start\n\na\n\nb\n\nc")).fullText, "start\n\na\n\nb\n\nc");
});

test("every planned edit reproduces the target when applied in order", () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const words = ["a", "b", "- x", "- y", "# h", "same", "same", "> q", "1. n", "\t- deep"];
  for (let round = 0; round < 3000; round += 1) {
    const make = () => Array.from({ length: 1 + random(8) }, () => words[random(words.length)]).join("\n\n");
    const page = parseNotion(toNotion(make()));
    const note = parseNote(make());
    const plan = planNotionUpdate(page, note);
    let text = page.blocks.map((block, index) => (index ? block.gap : "") + block.raw).join("");
    for (const edit of plan.edits) { assert.equal(text.split(edit.oldText).length, 2); text = text.replace(edit.oldText, () => edit.newText); }
    if (plan.mode === "edit") assert.equal(text, plan.fullText);
    assert.deepEqual(diffBlocks(note.blocks, parseNotion(plan.fullText).blocks).onlyLeft.map((b) => b.key), []);
  }
});

test("callouts survive both directions, including styles Obsidian lacks", () => {
  const note = "> [!warning] Careful\n> Body with [[Link]]\n>\n> - one\n> - two\n";
  const notion = toNotion(note);
  assert.equal(notion, '<callout icon="⚠️" color="orange_bg">\n<b>Careful</b>\n\nBody with \\[\\[Link\\]\\]\n\n- one\n- two\n</callout>');
  assert.equal(toNote(notion, note), note);
  assert.equal(toNote(notion), note);
  const custom = '<callout icon="🎉" color="pink_bg">\nParty\n</callout>';
  assert.equal(toNote(custom), "> [!note|🎉 pink_bg]\n> Party\n");
  assert.equal(toNotion(toNote(custom)), custom);
  assert.deepEqual(same("> [!tldr]- Folded\n> x", toNotion("> [!tldr]- Folded\n> x")), none);
});

test("highlights, footnotes, HTML and dollar amounts are not mistaken for markup", () => {
  assert.equal(toNotion("==hi== and [^1] costs $5 and $6 <div>x</div>"), '<span color="yellow_bg">hi</span> and \\[\\^1\\] costs \\$5 and \\$6 x');
  assert.equal(toNote('<span color="yellow_bg">hi</span> and \\[\\^1\\] costs \\$5 and \\$6 \\<div>x\\</div>'), "==hi== and [^1] costs $5 and $6 <div>x</div>\n");
  assert.equal(toNotion("`<b> $x ==y==`"), "`<b> $x ==y==`");
});

test("text that only looks like markup in Notion stays literal", () => {
  assert.equal(toNote("\\*not italic\\*"), "\\*not italic\\*\n");
  assert.notDeepEqual(same("*not italic*", "\\*not italic\\*"), none);
});

test("Notion-only blocks pass through and are never rewritten by other edits", () => {
  const notion = 'Intro\n\n<toggle heading="h2">\nMore\n\n- inside\n</toggle>\n\n<pdf source="https://prod-files-secure.s3.us-west-2.amazonaws.com/a/b/x.pdf?X-Amz-Date=1">Doc</pdf>\n\nEnd';
  const note = toNote(notion);
  assert.match(note, /> \[!toggle\|h2\]- More\n> - inside\n/);
  const plan = planNotionUpdate(parseNotion(notion.replace("Date=1", "Date=2")), parseNote(note.replace("End", "The end")));
  assert.deepEqual(plan.edits, [{ oldText: "End", newText: "The end" }]);
  assert.throws(() => planNotionUpdate(parseNotion(notion), parseNote(note.replace(/<pdf.*pdf>/, "gone"))), /only Notion can hold/);
});

test("fresh link signatures and new comments are not edits", () => {
  const url = "https://prod-files-secure.s3.us-west-2.amazonaws.com/a/b/x.png";
  assert.equal(comparableNotion(`![c](${url}?X=1)`), comparableNotion(`![c](${url}?X=2)`));
  assert.equal(comparableNotion('see <span discussion-urls="discussion://1">this</span>'), "see this");
  assert.notEqual(comparableNotion("![c](https://a.com/x.png?v=1)"), comparableNotion("![c](https://a.com/x.png?v=2)"));
});

test("nested list styles and numbered parents are indented the way Notion needs", () => {
  assert.equal(toNotion("1. a\n    - b\n        - c\n2. d"), "1. a\n   - b\n     - c\n2. d");
  assert.equal(toNotion("* a\n    * b\n+ c"), "- a\n  - b\n- c");
  assert.equal(toNotion("- a\n  more\n- b"), "- a\n  more\n- b");
});

// Shapes observed on a real Notion page.
test("Notion's own spellings are recognised", () => {
  const pairs = [
    ["```\nplain\n```", "```txt\nplain\n```"], ["~~~python\nx = 1\n~~~", "```py\nx = 1\n```"], ["> a\n>\n> b", "<quote>\na\n\nb\n</quote>"],
    ["- item\n\n  ```js\n  in list\n  ```\n\n  para in item\n- next", "- item\n  ```javascript\n  in list\n  ```\n\n  <p>\n  para in item\n  </p>\n- next"],
    ["see http://x.y/a_b_c?d=e_f&g=1", "see [http://x.y/a\\_b\\_c?d=e\\_f&g=1](http://x.y/a_b_c?d=e_f&g=1)"], [":smile:", "\\:smile\\:"],
    ["- c\n  more c", "- c<br />more c"], ["| a |\n|:-:|\n| `c\\|d` |", "| a |\n| --- |\n| <code>c\\|d</code> |"]
  ];
  for (const [note, notion] of pairs) { assert.deepEqual(same(note, notion), none, note); assert.deepEqual(same(toNote(notion), notion), none, notion); }
});

test("code is sent in a form Notion reads correctly", () => {
  assert.equal(toNotion("```\nx\n```"), "```txt\nx\n```");
  assert.equal(toNotion("````\nfour\n````"), "```txt\nfour\n```");
  assert.equal(toNotion("~~~md\n```\ninner\n```\n~~~"), "````md\n```\ninner\n```\n````");
  assert.equal(toNotion("```js\nnever closed"), "```js\nnever closed\n```");
  assert.equal(toNotion("    indented"), "```txt\nindented\n```");
  assert.equal(toNotion("| a |\n| - |\n| `x\\|y` |"), "| a |\n| --- |\n| <code>x\\|y</code> |");
  assert.equal(toNote("```txt\nx\n```"), "```\nx\n```\n");
  assert.equal(toNotion("- a\n  ```\n  x\n\n  y\n  ```\n  b"), "- a\n  ```txt\n  x\n\n  y\n  ```\n  b");
});

// Exactly what Notion returned after each of these formats was written to a real page.
const RICH = '```mermaid\ngraph TD\n  A[Start] --> B{OK?}\n  B -->|yes| C["Done<br/>now"]\n```\n\n```c++\nint a;\n```\n\n```m\nint c;\n```\n\n- item\n  $$\n  x^2\n  $$\n\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n\n  > quote in item\n\n  <callout icon="🔥" color="green_bg">\n  in item\n  </callout>\n- next\n  ```mermaid\n  graph LR\n    A --> B\n  ```\n\n<quote>\nquote\n\n```mermaid\ngraph LR\n  A --> B\n```\n\n- x\n- y\n</quote>\n\n<callout icon="🔥" color="green_bg">\n<b>Title</b>\n\n```mermaid\ngraph LR\n  A --> B\n```\n\n$$\ny\n$$\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n<callout icon="✅" color="green_bg">\nnested\n</callout>\n</callout>\n\n<toggle>\nToggle title <b>b</b>\n\nbody\n\n- li\n\n<toggle>\ninner\n\ndeep\n</toggle>\n</toggle>\n\n<toggle heading="h2" color="blue">\nHead toggle\n\nbody\n</toggle>\n\n<columns>\n<column>\nleft\n\n- l\n</column>\n<column ratio="30">\nright\n</column>\n</columns>\n\n<i><b>both</b></i> and <b>bold with </b><b><code>code</code></b><b> and </b>[<b>link</b>](https://example.com) H2O\n\n<span color="red">red</span> <span color="blue_bg">bluebg</span> <u>under</u> <date start="2026-01-05" /> x\n\n<video source="https://www.youtube.com/watch?v=dQw4w9WgXcQ">\nvid\n</video>\n\n<embed source="https://example.com/x">\nemb\n</embed>\n\n<bookmark source="https://example.com/">\nbm\n</bookmark>\n\n<h2 color="blue">\nBlue head\n</h2>\n\n<p color="red">\nRed para\n</p>\n\n<ul>\n<li color="green">\ngreen li\n</li>\n</ul>\n\n<quote color="blue">\nblue q\n</quote>\n\n<table header-row="true" header-column="true">\n<tr>\n<td>\nh\n</td>\n<td>\ni\n</td>\n</tr>\n<tr color="red_bg">\n<td>\n1\n</td>\n<td>\n<b>2</b>\n</td>\n</tr>\n</table>\n\n<ul>\n<li>\n<p />\n\n```javascript\nfirst\n```\n</li>\n<li>\na\n\n![pic](https://example.com/a.png)\n</li>\n<li>\n<b>bold </b><i><b>mixed</b></i><b> end</b> and <i>it </i><i><b>bo</b></i><i> al</i> and <s>s </s><s><b>b</b></s>\n</li>\n</ul>\n\n[<b>bl</b>](https://example.com/a) [x ](https://example.com/b)[<code>c</code>](https://example.com/b)[ ](https://example.com/b)[<b>y</b>](https://example.com/b)\n\n<toggle>\n<p />\n\nonly body\n</toggle>\n\n<table>\n<tr>\n<td>\na\\|b\n</td>\n<td>\nc<br />d\n</td>\n</tr>\n</table>\n\nH₂O <mention url="https://app.notion.com/p/441fe11b7ba781c59227cbbdcfa4571b">Some page</mention>\n\nEnd';

test("every Notion format becomes something Obsidian shows, and survives the way back", () => {
  const note = toNote(RICH);
  if (process.env.SHOW) console.log(note, "\n=======\n", toNotion(note));
  assert.deepEqual(same(note, RICH), none);
  assert.equal(toNote(RICH, note), note);
  const back = toNotion(note);
  assert.deepEqual(same(note, back), none);
  assert.equal(toNote(back), note);
  assert.doesNotMatch(note.replace(/<\/?(?:span|date|u|br|iframe)\b[^>]*>/g, "").replace("Done<br/>", ""), /<\/?[a-z]/);
});

test("formats typed in Obsidian reach Notion as the matching block", () => {
  const cases = [
    ["```dataview\nLIST\n```", "```txt\nLIST\n```"], ["```zsh\nls\n```", "```bash\nls\n```"], ["Sum $$x^2$$ here", "Sum $x^2$ here"],
    ["$$a+b$$", "$$\na+b\n$$"], ["H<sub>2</sub>O and x<sup>2</sup>", "H₂O and x²"], ["<mark>hi</mark> <strong>b</strong>", '<span color="yellow_bg">hi</span> <b>b</b>'],
    ["![clip](https://youtu.be/abc)", '<video source="https://youtu.be/abc">\nclip\n</video>'], ['<iframe src="https://a.com/x"></iframe>', '<embed source="https://a.com/x" />'],
    ["<details><summary>More</summary>\n\nHidden **text**\n\n</details>", "<toggle>\nMore\n\nHidden **text**\n</toggle>"],
    ["> [!toggle]- Title\n> - a", "<toggle>\nTitle\n\n- a\n</toggle>"], ["- a\n\t```mermaid\n\tgraph LR\n\t  A --> B\n\t```", "- a\n  ```mermaid\n  graph LR\n    A --> B\n  ```"], ["a | b\n--|--\n1 | 2", "| a | b |\n| --- | --- |\n| 1 | 2 |"],
    ["- step\n  $$\n  x\n  $$\n- > [!tip] T\n  > b", '- step\n  $$\n  x\n  $$\n- <callout icon="🔥" color="green_bg">\n  <b>T</b>\n\n  b\n  </callout>']
  ];
  for (const [note, notion] of cases) { assert.equal(toNotion(note), notion); assert.deepEqual(same(note, notion), none, note); assert.equal(toNote(notion, `${note}\n`), `${note}\n`); }
});

test("mixed styles come back whole from the pieces Notion returns", () => {
  assert.equal(toNote("<b>a </b><i><b>b</b></i><b> c</b>"), "**a *b* c**\n");
  assert.equal(toNote("<b>bold </b>next <b>x:</b>y"), "**bold** next <b>x:</b>y\n");
  assert.deepEqual(same("[**x**](https://a.com)", "[<b>x</b>](https://a.com)"), none);
  assert.deepEqual(same("**a *b* c**", "<b>a </b><i><b>b</b></i><b> c</b>"), none);
  assert.notDeepEqual(same("**a** b", "<b>a b</b>"), none);
  let seed = 3;
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const wrap = { b: (t) => `<b>${t}</b>`, i: (t) => `<i>${t}</i>`, s: (t) => `<s>${t}</s>`, c: (t) => `<span color="red">${t}</span>`, a: (t) => `[${t}](https://a.com/b_c)` };
  for (let round = 0; round < 3000; round += 1) {
    const notion = `x ${Array.from({ length: 1 + random(5) }, () => ["a", "b", "i", "s", "c"].filter(() => random(3) === 0).reduceRight((text, style) => wrap[style](text), ["one", "two ", " three", "<code>c</code>", "dot."][random(5)])).join("")} y`;
    const note = toNote(notion);
    assert.deepEqual(same(note, notion), none, `${notion} => ${note}`);
  }
});

test("comments stay in the note and never reach Notion", () => {
  const note = "%% top %%\n\na\n\n%%\nlong\n\ncomment\n%%\n\nb\n\n<!-- c -->\n";
  assert.equal(toNotion(note), "a\n\nb");
  assert.deepEqual(same(note, "a\n\nb"), none);
  assert.equal(toNote("a\n\nb", note), note);
  assert.equal(toNote("a\n\nB", note), note.replace("\nb\n", "\nB\n"));
  assert.equal(toNote("a\n\nnew\n\nb", note).includes("long\n\ncomment"), true);
  assert.equal(toNote("z", note).match(/top|long|<!--/g).length, 3);
  assert.equal(toNote(`${toNotion("%% x %% text")}`), "%% x %% text\n");
});

test("code edited in Notion keeps the language the note gave it", () => {
  assert.equal(toNote("```txt\nLIST b\n```", "```dataview\nLIST a\n```\n"), "```dataview\nLIST b\n```\n");
  assert.equal(toNote("```python\ny\n```", "```js\nx\n```\n"), "```python\ny\n```\n");
});

test("a list Notion holds as one block is replaced as a whole", () => {
  const page = 'Top\n\n<ul>\n<li color="green">\none\n</li>\n<li>\ntwo\n\n- deep\n</li>\n</ul>\n\nEnd';
  const note = toNote(page);
  assert.equal(note, 'Top\n\n- <span color="green">one</span>\n- two\n\t- deep\n\nEnd\n');
  assert.equal(planNotionUpdate(parseNotion(page), parseNote(note)).mode, "none");
  const plan = planNotionUpdate(parseNotion(page), parseNote(note.replace("two", "2")));
  assert.equal(plan.fullText, 'Top\n\n- <span color="green">one</span>\n- 2\n  - deep\n\nEnd');
  assert.equal(planNotionUpdate(parseNotion(page), parseNote(note.replace("End", "Fin"))).fullText, page.replace("End", "Fin"));
});

test("a note with every format matches the page Notion made from it", () => {
  const [note, page] = ["typed-in-obsidian", "returned-by-notion"].map((name) => readFileSync(new URL(`samples/${name}.md`, import.meta.url), "utf8"));
  assert.deepEqual(same(note, page), none);
  assert.equal(toNote(page, note), note);
  assert.equal(toNote(page.replace("Bob: Hi", "Bob: Hello").replace("hidden", "shown"), note), note.replace("Bob: Hi", "Bob: Hello").replace("> hidden\n>\n> | a | b |\n> | --- | --- |\n> | 1 | `x\\|y` |", "> shown\n>\n> | a | b |\n> | --- | --- |\n> | 1 | `x\\|y` |"));
});
