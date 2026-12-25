import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { NotionClient, parsePageId } = await load("src/notion/client.ts", { requestUrl: () => { throw new Error("no network in tests"); } });
const { splitProperties, titleToFileName } = await load("src/sync/vault.ts", { MarkdownView: class {}, TFile: class {}, normalizePath: (p) => p, requestUrl: () => {} });
const { AutoSync, JobQueue } = await load("src/sync/auto.ts");

const ID = "441fe11b-7ba7-81c5-9227-cbbdcfa4571b";
const HEX = ID.replace(/-/g, "");

test("page links are read in every common form", () => {
  for (const link of [ID, HEX, `https://www.notion.so/ws/My-Decade-${HEX}?pvs=4`, `https://app.notion.com/p/${HEX}?pvs=204`, `notion.so/${HEX}#abc`,
    `https://www.notion.so/ws/${"a".repeat(32)}?v=${"b".repeat(32)}&p=${HEX}&pm=s`]) assert.equal(parsePageId(link), ID, link);
  for (const link of ["", "hello", `https://evil.com/${HEX}`, "https://www.notion.so/Short-title"]) assert.equal(parsePageId(link), null, link);
});

const answer = (status, json = {}, headers = {}) => ({ status, json, headers, text: JSON.stringify(json) });
function client(...answers) {
  const sent = []; const waits = [];
  const c = new NotionClient(() => "token", async (request) => { sent.push(request); return answers.shift(); }, async (ms) => { waits.push(ms); });
  return { c, sent, waits };
}

test("rate limits are waited out, but failed writes are not repeated", async () => {
  const limited = client(answer(429, {}, { "Retry-After": "3" }), answer(200, { markdown: "x" }));
  assert.equal((await limited.c.replaceBody(ID, "x")).markdown, "x");
  assert.deepEqual(limited.waits, [3000]);
  const broken = client(answer(502), answer(200));
  await assert.rejects(broken.c.replaceBody(ID, "x"), /502/);
  assert.equal(broken.sent.length, 1);
});

test("titles are read from ordinary and database pages, and errors are explained", async () => {
  const page = client(answer(200, { id: ID, in_trash: false, last_edited_time: "t", properties: { Tags: { type: "multi_select" }, Name: { type: "title", title: [{ plain_text: "A" }, { plain_text: "B" }] } } }));
  assert.equal((await page.c.getPage(ID)).title, "AB");
  await assert.rejects(client(answer(404)).c.getPage(ID), /add your connection/);
  await assert.rejects(client(answer(200, { markdown: "", warnings: [{ code: "no_match" }] })).c.editBody(ID, []), /part of the change/);
});

test("requests ask for Notion's current Markdown format", async () => {
  const w = client(answer(200, { markdown: "" }), answer(200, { markdown: "" }));
  await w.c.getBody(ID); await w.c.editBody(ID, [{ oldText: "a", newText: "b" }]);
  assert.match(w.sent[0].url, /markdown_version=v2/);
  assert.deepEqual(JSON.parse(w.sent[1].body), { type: "update_content", update_content: { content_updates: [{ old_str: "a", new_str: "b" }] }, markdown_version: "v2" });
});

test("properties are kept apart from the note text", () => {
  assert.deepEqual(splitProperties("---\na: 1\n---\n\nbody"), { properties: "---\na: 1\n---\n", body: "\nbody" });
  assert.deepEqual(splitProperties("---\n---\nbody"), { properties: "---\n---\n", body: "body" });
  assert.deepEqual(splitProperties("text\n---\nx\n---\n"), { properties: "", body: "text\n---\nx\n---\n" });
  assert.equal(titleToFileName("Q1: plan/draft?"), "Q1 plan draft");
  assert.equal(titleToFileName("..."), "Untitled");
});

test("automatic sync waits for a pause and only touches kept notes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  globalThis.window = globalThis;
  const synced = [];
  const auto = new AutoSync({ notes: () => ["kept", "typing"], isKept: (n) => n !== "other", sync: async (n) => { synced.push(n); } }, 5000);
  auto.edited("typing"); auto.edited("other");
  t.mock.timers.tick(4000); auto.edited("typing"); t.mock.timers.tick(4000);
  await auto.checkAll();
  assert.deepEqual(synced, ["kept"]);
  t.mock.timers.tick(1000);
  assert.deepEqual(synced, ["kept", "typing"]);
  auto.stop(); auto.edited("kept"); t.mock.timers.tick(9000);
  assert.equal(synced.length, 2);
});

test("queued jobs never overlap, and a failure does not block the next", async () => {
  const queue = new JobQueue(); const order = [];
  const first = queue.add(async () => { order.push("a"); await null; order.push("b"); throw new Error("x"); });
  const second = queue.add(async () => { order.push("c"); });
  await assert.rejects(first); await second;
  assert.deepEqual(order, ["a", "b", "c"]);
});

const title = (text) => [{ plain_text: text }];
const row = (name, parent) => ({ id: name, in_trash: false, parent: { type: parent }, properties: { Name: { type: "title", title: title(name) } } });

test("new pages can go into a page or a database", async () => {
  const w = client(answer(200, { id: ID }), answer(200, { id: ID }));
  await w.c.createPage({ kind: "page", id: "p1" }, "T", "x");
  await w.c.createPage({ kind: "database", id: "d1" }, "T", "x");
  assert.deepEqual(w.sent.map((r) => JSON.parse(r.body).parent), [{ type: "page_id", page_id: "p1" }, { type: "data_source_id", data_source_id: "d1" }]);
  assert.deepEqual(Object.keys(JSON.parse(w.sent[1].body).properties), ["title"]);
});

const NOT_A_PAGE = { code: "validation_error", message: `Provided ID ${ID} is a database, not a page. Use the retrieve database API instead.` };

test("a database link leads to its data sources", async () => {
  const one = client(answer(400, NOT_A_PAGE), answer(200, { title: title("Tasks"), data_sources: [{ id: "d1", name: "Tasks" }] }));
  assert.deepEqual(await one.c.placesAt(ID), [{ kind: "database", id: "d1", title: "Tasks" }]);
  assert.match(one.sent[1].url, /\/databases\//);
  const two = client(answer(400, NOT_A_PAGE), answer(200, { title: title("Work"), data_sources: [{ id: "d1", name: "Tasks" }, { id: "d2", name: "Projects" }] }));
  assert.deepEqual((await two.c.placesAt(ID)).map((p) => p.title), ["Work / Tasks", "Work / Projects"]);
  await assert.rejects(client(answer(400, NOT_A_PAGE), answer(200, { title: [], data_sources: [] })).c.placesAt(ID), /original database/);
  await assert.rejects(client(answer(404), answer(404)).c.placesAt(ID), /add your connection/);
  await assert.rejects(client(answer(401)).c.placesAt(ID), /didn't accept the token/);
  await assert.rejects(client(answer(400, NOT_A_PAGE)).c.getPage(ID), /opens a whole database/);
});

test("search lists databases first, database rows last, and leaves out the trash", async () => {
  const w = client(
    answer(200, { results: [{ id: "d", title: title("Tasks") }, { id: "gone", in_trash: true, title: title("Old") }] }),
    answer(200, { results: [row("a row", "data_source_id"), row("a page", "page_id"), row("top", "workspace")] }));
  assert.deepEqual((await w.c.findPlaces("t")).map((p) => `${p.kind} ${p.title}`), ["database Tasks", "page a page", "page top", "page a row"]);
  assert.deepEqual(w.sent.map((r) => JSON.parse(r.body).filter.value), ["data_source", "page"]);
});
