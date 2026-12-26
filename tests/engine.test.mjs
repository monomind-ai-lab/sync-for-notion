import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { SyncEngine } = await load("src/sync/engine.ts");
const MINUTE = 60_000;

/** A Notion stand-in: stores Markdown, reformats it like Notion does and rounds edit times to the minute. */
function setup() {
  let clock = Date.parse("2026-12-25T10:00:10Z");
  let files = 0;
  const pages = new Map();
  const uploads = new Map();
  const log = [];
  const tidy = (text) => text.replace(/\(c\)/g, "©").replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").trim();
  const touch = (page) => { page.editedAt = new Date(Math.floor(clock / MINUTE) * MINUTE).toISOString(); };
  const sign = (text) => text.replace(/(amazonaws\.com\/[^\s)?]+)/g, `$1?sig=${++files}`);
  const imagesOf = (page) => [...page.text.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => ({ id: m[1], url: m[1] }));
  const notion = {
    async getPage(id) { const p = pages.get(id); if (!p) throw Object.assign(new Error("not found"), { status: 404 }); return { id, title: p.title, url: "", editedAt: p.editedAt, inTrash: Boolean(p.inTrash) }; },
    async getBody(id) { return { markdown: sign(pages.get(id).text), complete: !pages.get(id).huge }; },
    async createPage(parent, title, markdown) { const id = `page${pages.size}`; const p = { title, text: tidy(markdown) }; touch(p); pages.set(id, p); return notion.getPage(id); },
    async setTitle(id, title) { log.push("title"); pages.get(id).title = title; touch(pages.get(id)); },
    async replaceBody(id, text) { log.push("replace"); pages.get(id).text = tidy(text); touch(pages.get(id)); return notion.getBody(id); },
    async editBody(id, edits) {
      log.push("edit");
      const p = pages.get(id);
      for (const e of edits) { assert.equal(p.text.split(e.oldText).length, 2, `one match for ${e.oldText}`); p.text = p.text.replace(e.oldText, () => e.newText); }
      p.text = tidy(p.text); touch(p);
      const answer = await notion.getBody(id);
      notion.afterEdit?.(p); notion.afterEdit = null;
      return answer;
    },
    async uploadImage(name) { const id = `up${uploads.size}`; uploads.set(id, name); return id; },
    async listImages(id) { return imagesOf(pages.get(id)); },
    async setImageFile(block, upload) { for (const p of pages.values()) p.text = p.text.replace(block, `https://s3.us-west-2.amazonaws.com/${upload}/${uploads.get(upload)}`); },
    async deleteBlock(block) { for (const p of pages.values()) p.text = p.text.split("\n\n").filter((part) => !part.includes(block)).join("\n\n"); }
  };
  const vaultImages = new Map();
  const backups = [];
  const describe = (path) => vaultImages.has(path) ? { path, name: path.split("/").pop(), type: "image/png", modified: vaultImages.get(path), size: 10 } : null;
  const store = {
    others: [],
    async read(n) { return { title: n.title, body: n.body }; },
    async pageId(n) { return n.page ?? null; },
    async link(n, id) { n.page = id; },
    othersLinkedTo: () => store.others,
    async writeBody(n, expected, next) { store.beforeWrite?.(n); store.beforeWrite = null; if (n.body !== expected) return false; n.body = next; return true; },
    async rename(n, title) { n.title = title.replace(/[:/]/g, " "); return n.title; },
    findImage: (_n, target) => describe(target),
    async readImage() { return new ArrayBuffer(10); },
    async saveImage(_n, url) { const path = `files/${new URL(url).pathname.split("/").pop()}`; vaultImages.set(path, 1); return describe(path); },
    async backup(title, side, text) { backups.push({ title, side, text }); }
  };
  const records = new Map();
  const policy = { askBefore: "never" };
  const engine = new SyncEngine(store, notion, { get: (id) => records.get(id) ?? null, save: async (r) => { records.set(r.pageId, structuredClone(r)); } }, () => policy.askBefore, () => clock);
  const editNotion = (id, change) => { Object.assign(pages.get(id), change); touch(pages.get(id)); };
  return { policy, engine, notion, pages, records, log, store, backups, vaultImages, editNotion, later: (ms) => { clock += ms; } };
}

async function linked(body = "one\n\ntwo **bold**\n\nthree\n") {
  const world = setup();
  const note = { title: "Note", body };
  assert.equal((await world.engine.create(note, { kind: "page", id: "parent", title: "" })).kind, "created");
  world.later(10 * MINUTE);
  assert.equal((await world.engine.sync(note, "auto")).kind, "unchanged");
  world.log.length = 0;
  return { ...world, note, page: () => world.pages.get(note.page) };
}

test("a note edit goes up as a small edit and then settles", async () => {
  const w = await linked();
  w.note.body = w.note.body.replace("three", "3");
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "pushed");
  assert.equal(w.page().text, "one\n\ntwo <b>bold</b>\n\n3");
  assert.deepEqual(w.log, ["edit"]);
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "unchanged");
  assert.deepEqual(w.log, ["edit"]);
});

test("a Notion edit comes down and leaves other lines alone", async () => {
  const w = await linked();
  w.editNotion(w.note.page, { text: "one\n\ntwo <b>bold</b>\n\nthree\n\nfour" });
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "pulled");
  assert.equal(w.note.body, "one\n\ntwo **bold**\n\nthree\n\nfour\n");
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "unchanged");
  assert.deepEqual(w.log, []);
});

test("edits on both sides are never overwritten without a choice", async () => {
  const w = await linked();
  w.note.body = "mine\n";
  w.editNotion(w.note.page, { text: "theirs" });
  for (const mode of ["auto", "push", "pull"]) {
    const result = await w.engine.sync(w.note, mode);
    assert.equal(result.kind, "ask"); assert.equal(result.reason, "both-changed");
    assert.deepEqual(result.difference.lines.map((l) => [l.kind, l.parts[0].text]), [["removed", "mine"], ["added", "theirs"]]);
  }
  assert.equal((await w.engine.sync(w.note, "auto", true)).kind, "ask");
  assert.equal(w.note.body, "mine\n"); assert.equal(w.page().text, "theirs");
  assert.equal((await w.engine.sync(w.note, "push", true)).kind, "pushed");
  assert.equal(w.page().text, "mine"); assert.equal(w.backups[0].side, "Notion"); assert.equal(w.backups[0].text, "theirs");
});

test("keeping the Notion version backs up the note", async () => {
  const w = await linked();
  w.note.body = "mine\n";
  w.editNotion(w.note.page, { text: "theirs" });
  assert.equal((await w.engine.sync(w.note, "pull", true)).kind, "pulled");
  assert.equal(w.note.body, "theirs\n"); assert.deepEqual(w.backups, [{ title: "Note", side: "Obsidian", text: "mine\n" }]);
});

test("the same edit on both sides is not a conflict", async () => {
  const w = await linked();
  w.note.body = "one\n\ntwo **bold**\n\nTHREE\n";
  w.editNotion(w.note.page, { text: "one\n\ntwo <b>bold</b>\n\nTHREE" });
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "unchanged");
});

test("pushing over newer Notion edits, or pulling over newer note edits, asks first", async () => {
  const w = await linked();
  w.editNotion(w.note.page, { text: "theirs" });
  assert.equal((await w.engine.sync(w.note, "push")).reason, "notion-newer");
  const v = await linked();
  v.note.body = "mine";
  assert.equal((await v.engine.sync(v.note, "pull")).reason, "note-newer");
});

test("typing while a pull is running stops the pull", async () => {
  const w = await linked();
  w.editNotion(w.note.page, { text: "theirs" });
  w.store.beforeWrite = (n) => { n.body = "typed\n"; };
  await assert.rejects(w.engine.sync(w.note, "auto"), /edited while it was syncing/);
  assert.equal(w.note.body, "typed\n");
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "ask");
});

test("a Notion edit made during a push is picked up afterwards", async () => {
  const w = await linked();
  w.note.body = w.note.body.replace("three", "3");
  w.notion.afterEdit = (p) => { p.text += "\n\nadded in Notion"; };
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "pushed");
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "pulled");
  assert.match(w.note.body, /3\n\nadded in Notion/);
});

test("two Notion edits within the same minute are both noticed", async () => {
  const w = await linked();
  w.editNotion(w.note.page, { text: "first" });
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "pulled");
  w.later(20_000);
  w.editNotion(w.note.page, { text: "second" });
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "pulled");
  assert.equal(w.note.body, "second\n");
});

test("an emptied side is not copied over automatically", async () => {
  const w = await linked();
  w.note.body = "";
  assert.equal((await w.engine.sync(w.note, "auto")).reason, "emptied");
  const v = await linked();
  v.editNotion(v.note.page, { text: "" });
  assert.equal((await v.engine.sync(v.note, "auto")).reason, "emptied");
  assert.match(v.note.body, /one/);
});

test("pulling an emptied page, or pushing an emptied note, asks first and keeps a copy", async () => {
  const w = await linked();
  const before = w.note.body;
  w.editNotion(w.note.page, { text: "" });
  assert.equal((await w.engine.sync(w.note, "pull")).reason, "emptied");
  assert.equal(w.note.body, before);
  await w.engine.sync(w.note, "pull", true);
  assert.equal(w.note.body.trim(), "");
  assert.deepEqual(w.backups, [{ title: "Note", side: "Obsidian", text: before }]);
  const v = await linked();
  v.note.body = "";
  assert.equal((await v.engine.sync(v.note, "push")).reason, "emptied");
  assert.match(v.page().text, /one/);
});

test("a deleted page never changes the note, and the note can get a new page", async () => {
  for (const [remove, inTrash] of [[(w) => { w.page().inTrash = true; }, true], [(w) => { w.pages.delete(w.note.page); }, false]]) {
    const w = await linked();
    const before = structuredClone(w.note);
    await w.engine.look(w.note);
    await assert.rejects(w.engine.recreate(w.note, { kind: "page", id: "p", title: "" }), /available again/);
    remove(w);
    for (const [mode, force] of [["auto", false], ["push", false], ["pull", false], ["push", true], ["pull", true]]) {
      await assert.rejects(w.engine.sync(w.note, mode, force), (error) => error.inTrash === inTrash);
    }
    await assert.rejects(w.engine.look(w.note), (error) => error.inTrash === inTrash);
    assert.deepEqual(w.note, before);
    w.pages.set("filler", { text: "" });
    assert.equal((await w.engine.recreate(w.note, { kind: "page", id: "p", title: "" })).kind, "created");
    assert.notEqual(w.note.page, before.page);
    assert.equal(w.note.body, before.body);
    assert.equal((await w.engine.sync(w.note, "auto")).kind, "unchanged");
  }
});

test("a pull shows Notion's changes first, and applies only the version that was shown", async () => {
  const w = await linked();
  const before = w.note.body;
  w.editNotion(w.note.page, { text: "one\n\ntwo <b>bold</b>\n\nfour" });
  const ask = await w.engine.sync(w.note, "pull");
  assert.equal(ask.reason, "incoming");
  assert.deepEqual([ask.difference.added, ask.difference.removed, ask.difference.losesText], [1, 1, true]);
  assert.equal(w.note.body, before);
  w.editNotion(w.note.page, { text: "one" });
  const again = await w.engine.sync(w.note, "pull", true, ask.difference.notionHash);
  assert.equal(again.reason, "incoming"); assert.equal(again.difference.removed, 2);
  assert.equal(w.note.body, before);
  assert.equal((await w.engine.sync(w.note, "pull", true, again.difference.notionHash)).kind, "pulled");
  assert.equal(w.note.body.trim(), "one");
  assert.deepEqual(w.backups, [{ title: "Note", side: "Obsidian", text: before }]);
});

test("a kept-synced note takes additions and waits with removals", async () => {
  const w = await linked("one two\n\nthree\n");
  w.policy.askBefore = "removed";
  w.editNotion(w.note.page, { text: "one big two\n\nthree\n\nfour" });
  const added = await w.engine.sync(w.note, "auto");
  assert.equal(added.kind, "pulled"); assert.equal(added.difference.losesText, false);
  assert.equal(w.note.body, "one big two\n\nthree\n\nfour\n");
  w.later(5 * MINUTE);
  w.editNotion(w.note.page, { text: "one two\n\nthree\n\nfour" });
  assert.equal((await w.engine.sync(w.note, "auto")).reason, "incoming");
  assert.match(w.note.body, /big/);
  assert.equal((await w.engine.sync(w.note, "push", true)).kind, "pushed");
  assert.match(w.page().text, /big/);
  w.later(5 * MINUTE);
  w.editNotion(w.note.page, { title: "Other" });
  const renamed = await w.engine.sync(w.note, "auto");
  assert.deepEqual(renamed.difference.titles, { note: "Note", notion: "Other" });
  await w.engine.sync(w.note, "push", true);
  w.policy.askBefore = "always";
  w.later(5 * MINUTE);
  w.editNotion(w.note.page, { text: `${w.page().text}\n\nfive` });
  assert.equal((await w.engine.sync(w.note, "auto")).reason, "incoming");
});

test("looking reports Notion's changes and leaves both sides alone", async () => {
  const w = await linked();
  const before = structuredClone(w.note);
  assert.equal(await w.engine.look(w.note), null);
  w.note.body += "\nlocal\n";
  assert.equal(await w.engine.look(w.note), null);
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "pushed");
  w.note.body = before.body; await w.engine.sync(w.note, "auto");
  w.later(5 * MINUTE); w.log.length = 0;
  w.editNotion(w.note.page, { text: "one\n\ntwo <b>bold</b>" });
  assert.equal((await w.engine.look(w.note)).reason, "incoming");
  w.note.body += "\nlocal\n";
  assert.equal((await w.engine.look(w.note)).reason, "both-changed");
  assert.equal(w.note.body, `${before.body}\nlocal\n`);
  assert.deepEqual(w.log, []);
});

test("text that Notion saves differently never shows up as a change", async () => {
  const w = await linked("(c) Monomind\n\ntwo\n\nthree\n");
  assert.match(w.page().text, /©/);
  w.editNotion(w.note.page, { text: w.page().text.replace("two", "two more") });
  const ask = await w.engine.sync(w.note, "pull");
  assert.deepEqual([ask.difference.added, ask.difference.removed], [1, 1]);
  await w.engine.sync(w.note, "pull", true);
  assert.equal(w.note.body, "(c) Monomind\n\ntwo more\n\nthree\n");
  w.note.body = w.note.body.replace("three", "four"); w.log.length = 0;
  const pushed = await w.engine.sync(w.note, "push");
  assert.deepEqual(pushed.altered, []); assert.match(w.page().text, /©[^]*two more[^]*four/);
  w.editNotion(w.note.page, { text: w.page().text.replace("© Monomind", "© Someone") });
  assert.equal((await w.engine.sync(w.note, "pull")).difference.removed, 1);
});

test("records from older versions learn what Notion saved differently", async () => {
  for (const first of ["auto", "look"]) {
    const w = await linked("(c) Monomind\n\ntwo\n");
    const record = w.records.get(w.note.page);
    delete record.settled;
    w.later(10 * MINUTE);
    if (first === "auto") await w.engine.sync(w.note, "auto"); else await w.engine.look(w.note);
    assert.equal(w.records.get(w.note.page).settled.length, 1);
    w.editNotion(w.note.page, { text: `${w.page().text}\n\nnew` });
    assert.equal((await w.engine.look(w.note)).difference.removed, 0);
  }
});

test("titles follow renames, and unusual Notion titles survive a push", async () => {
  const w = await linked();
  w.note.title = "Renamed";
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "pushed");
  assert.equal(w.page().title, "Renamed");
  w.editNotion(w.note.page, { title: "Q1: plan" });
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "pulled");
  assert.equal(w.note.title, "Q1  plan");
  w.note.body += "\nmore\n";
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "pushed");
  assert.equal(w.page().title, "Q1: plan");
});

test("trashed, oversized and doubly linked pages are left alone", async () => {
  const w = await linked();
  w.note.body = "x"; w.page().inTrash = true;
  await assert.rejects(w.engine.sync(w.note, "auto"), /trash/);
  w.page().inTrash = false; w.page().huge = true;
  await assert.rejects(w.engine.sync(w.note, "auto"), /too large/);
  w.page().huge = false; w.store.others = ["Copy.md"];
  await assert.rejects(w.engine.sync(w.note, "auto"), /Copy\.md/);
  assert.deepEqual(w.log, []);
});

test("linking an empty note pulls, and linking different content asks", async () => {
  const w = setup();
  await w.notion.createPage("p", "Page", "content");
  const empty = { title: "Page", body: "", page: "page0" };
  assert.equal((await w.engine.sync(empty, "auto")).kind, "pulled"); assert.equal(empty.body, "content\n");
  w.records.clear();
  assert.equal((await w.engine.sync({ title: "Page", body: "other", page: "page0" }, "auto")).reason, "first-link");
});

test("images are uploaded, kept, added and removed", async () => {
  const w = setup();
  w.vaultImages.set("a.png", 1); w.vaultImages.set("b.png", 1);
  const note = { title: "Pics", body: "start\n\n![[a.png|300]]\n\nend\n" };
  await w.engine.create(note, { kind: "page", id: "parent", title: "" });
  const page = w.pages.get(note.page);
  assert.equal(page.text, "start\n\n![](https://s3.us-west-2.amazonaws.com/up0/a.png)\n\nend");
  w.later(10 * MINUTE);
  assert.equal((await w.engine.sync(note, "auto")).kind, "unchanged");
  note.body = "start\n\n![[a.png|300]]\n\nend changed\n\n![[b.png|A caption]]\n";
  assert.equal((await w.engine.sync(note, "auto")).kind, "pushed");
  assert.equal(page.text, "start\n\n![](https://s3.us-west-2.amazonaws.com/up0/a.png)\n\nend changed\n\n![A caption](https://s3.us-west-2.amazonaws.com/up1/b.png)");
  note.body = "start\n\nend changed\n\n![[b.png|A caption]]\n";
  assert.equal((await w.engine.sync(note, "auto")).kind, "pushed");
  assert.equal(page.text, "start\n\nend changed\n\n![A caption](https://s3.us-west-2.amazonaws.com/up1/b.png)");
  assert.equal((await w.engine.sync(note, "auto")).kind, "unchanged");
});

test("an image added in Notion is saved to the vault, and the note can still be edited after", async () => {
  const w = await linked("one\n");
  w.editNotion(w.note.page, { text: "one\n\n![Cat](https://s3.us-west-2.amazonaws.com/x/cat.png)" });
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "pulled");
  assert.equal(w.note.body, "one\n\n![[files/cat.png|Cat]]\n");
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "unchanged");
  w.note.body = "one more\n\n![[files/cat.png|Cat]]\n";
  assert.equal((await w.engine.sync(w.note, "auto")).kind, "pushed");
  assert.equal(w.page().text, "one more\n\n![Cat](https://s3.us-west-2.amazonaws.com/x/cat.png)");
});
