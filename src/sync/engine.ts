// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Decides which way a note should go, and never overwrites an edit the user has not been asked about.
import { comparableNote, comparableNotion, isNotionFile, parseNote, parseNotion, stripSignedQueries, type Block, type ImageKey, type ImageRef, type ParsedBody } from "../convert/blocks";
import { diffText, type TextDiff } from "../convert/diff";
import { alignBlocks } from "../convert/align";
import { diffBlocks, mergeIntoNote, planNotionUpdate, visibleBlocks } from "../convert/merge";
import { applySettled, findSettled, type SettledRun } from "../convert/settled";
import type { NotionBody, NotionError, NotionImageBlock, NotionPage, NotionPlace } from "../notion/client";

export interface SyncedImage { path: string; modified: number; size: number; notionFile: string; }

/** What both sides looked like when they last matched. */
export interface SyncRecord {
  pageId: string;
  noteHash: string;
  notionHash: string;
  noteTitle: string;
  notionTitle: string;
  notionEditedAt: string;
  /** When the Notion side was last read in full. */
  checkedAt: number;
  syncedAt: number;
  images: SyncedImage[];
  /** Blocks that Notion holds differently from the note. Missing in records from before version 0.5.3. */
  settled?: SettledRun[];
}

export interface NoteContent { title: string; body: string; }
export interface LocalImage { path: string; name: string; type: string; modified: number; size: number; }

/** The parts of the vault the engine needs. `Note` is whatever the vault uses to identify a note. */
export interface NoteStore<Note> {
  read(note: Note): Promise<NoteContent>;
  pageId(note: Note): Promise<string | null>;
  link(note: Note, pageId: string): Promise<void>;
  /** Other notes that claim the same Notion page. */
  othersLinkedTo(pageId: string, note: Note): string[];
  /** Writes only if the body is still `expected`. Returns false when the note changed in the meantime. */
  writeBody(note: Note, expected: string, next: string): Promise<boolean>;
  rename(note: Note, title: string): Promise<string>;
  findImage(note: Note, target: string): LocalImage | null;
  readImage(path: string): Promise<ArrayBuffer>;
  saveImage(note: Note, url: string): Promise<LocalImage>;
  backup(title: string, side: "Obsidian" | "Notion", text: string): Promise<void>;
}

export interface RecordStore {
  get(pageId: string): SyncRecord | null;
  save(record: SyncRecord): Promise<void>;
}

export interface NotionApi {
  getPage(pageId: string): Promise<NotionPage>;
  getBody(pageId: string): Promise<NotionBody>;
  createPage(place: NotionPlace, title: string, markdown: string): Promise<NotionPage>;
  setTitle(pageId: string, title: string): Promise<void>;
  replaceBody(pageId: string, markdown: string): Promise<NotionBody>;
  editBody(pageId: string, edits: Array<{ oldText: string; newText: string }>): Promise<NotionBody>;
  uploadImage(name: string, type: string, bytes: ArrayBuffer): Promise<string>;
  listImages(pageId: string): Promise<NotionImageBlock[]>;
  setImageFile(blockId: string, uploadId: string): Promise<void>;
  deleteBlock(blockId: string): Promise<void>;
}

export type SyncMode = "auto" | "push" | "pull";

/** When a kept-synced note waits for the user before taking Notion's changes. */
export type AskPolicy = "removed" | "always" | "never";

/** What would change in the note if it took Notion's version. */
export interface Difference extends TextDiff {
  /** Set when the titles differ. */
  titles: { note: string; notion: string } | null;
  /** Names the Notion version that was compared, so a later choice can't apply to something the user never saw. */
  notionHash: string;
}

export type SyncResult =
  /** `altered` lists note blocks that Notion saved differently from what was sent. `difference` is what a pull changed. */
  | { kind: "unchanged" | "pushed" | "pulled" | "created"; altered?: string[]; difference?: Difference }
  /** Continuing would overwrite something, so the user has to choose. */
  | { kind: "ask"; reason: "both-changed" | "notion-newer" | "note-newer" | "emptied" | "first-link" | "incoming"; difference: Difference };

export class SyncError extends Error {}

/** The linked page can't be reached any more. Notes are never changed because of this. */
export class PageGoneError extends SyncError {
  constructor(readonly inTrash: boolean) {
    super(inTrash ? "The Notion page is in Notion's trash. Your note has not been changed."
      : "The Notion page can't be found. It was deleted, or your connection can no longer open it. Your note has not been changed.");
  }
}

const PLACEHOLDER = "https://example.com/monomind-sync-for-notion/";
/** Notion reports edit times to the minute, so a read this close to an edit may have missed a later one. */
const EDIT_TIME_MARGIN = 120_000;

interface State<Note> {
  note: Note;
  pageId: string;
  page: NotionPage;
  content: NoteContent;
  notionText: string;
  record: SyncRecord | null;
  noteHash: string;
  notionHash: string;
  local: ParsedBody;
  remote: ParsedBody;
}

export class SyncEngine<Note> {
  constructor(
    private readonly notes: NoteStore<Note>,
    private readonly notion: NotionApi,
    private readonly records: RecordStore,
    private readonly askBefore: () => AskPolicy,
    private readonly now: () => number = Date.now
  ) {}

  /** Puts a note into Notion for the first time. */
  async create(note: Note, place: NotionPlace): Promise<SyncResult> {
    if (await this.notes.pageId(note)) throw new SyncError("This note is already linked to a Notion page.");
    return this.createPage(note, place);
  }

  /** Makes a new page for a note whose page is gone, and links the note to the new one instead. */
  async recreate(note: Note, place: NotionPlace): Promise<SyncResult> {
    const pageId = await this.notes.pageId(note);
    if (pageId && !await this.isGone(pageId)) throw new SyncError("The Notion page is available again, so no new page was created.");
    return this.createPage(note, place);
  }

  /** Finds out what changed in Notion since the last sync, without changing the note or the page. */
  async look(note: Note): Promise<Extract<SyncResult, { kind: "ask" }> | null> {
    const pageId = await this.notes.pageId(note);
    if (!pageId) return null;
    const latest = await this.reachPage(pageId);
    const record = this.records.get(pageId);
    if (!record || (record.settled && !this.isStale(record, latest) && latest.title === record.notionTitle)) return null;
    const state = await this.inspect(note, false);
    if (state === "unchanged") return null;
    if (state.notionHash === record.notionHash && state.page.title === record.notionTitle) {
      if (state.noteHash === record.noteHash) await this.rememberState(state);
      else await this.records.save({ ...record, notionEditedAt: state.page.editedAt, checkedAt: this.now() });
      return null;
    }
    const difference = describeDifference(state);
    if (!difference.lines.length && !difference.titles) return null;
    const noteChanged = state.noteHash !== record.noteHash || state.content.title !== record.noteTitle;
    return { kind: "ask", reason: noteChanged ? "both-changed" : "incoming", difference };
  }

  private async isGone(pageId: string): Promise<boolean> {
    try { await this.reachPage(pageId); return false; } catch (error) {
      if (error instanceof PageGoneError) return true;
      throw error;
    }
  }

  private async reachPage(pageId: string): Promise<NotionPage> {
    let page: NotionPage;
    try { page = await this.notion.getPage(pageId); } catch (error) {
      if ((error as Partial<NotionError>).status === 404) throw new PageGoneError(false);
      throw error;
    }
    if (page.inTrash) throw new PageGoneError(true);
    return page;
  }

  private async createPage(note: Note, place: NotionPlace): Promise<SyncResult> {
    const content = await this.notes.read(note);
    const local = parseNote(content.body);
    const pictures = await this.uploadImages(note, local.blocks);
    const text = joinNotion(local, pictures.text);
    const page = await this.notion.createPage(place, content.title, text);
    // Link first: if a later step fails, the next sync still knows which page belongs to this note.
    await this.notes.link(note, page.id);
    await this.attachImages(page.id, pictures.uploads);
    const body = await this.readBody(page.id);
    await this.remember(note, page.id, content, { ...page, title: page.title || content.title, editedAt: "" }, body, this.pairImages(note, local, body));
    return { kind: "created", altered: alteredBlocks(local, body) };
  }

  /** `seen` is the Notion version the user agreed to replace or accept. If Notion has moved on since, they are asked again. */
  async sync(note: Note, mode: SyncMode, force = false, seen = ""): Promise<SyncResult> {
    const state = await this.inspect(note, mode === "auto");
    if (state === "unchanged") return { kind: "unchanged" };
    const { record, content, page } = state;
    if (seen && seen !== state.notionHash) force = false;

    const sameBody = sameBlocks(state.local, state.remote);
    const noteChanged = !record || state.noteHash !== record.noteHash || content.title !== record.noteTitle;
    const notionChanged = !record || state.notionHash !== record.notionHash || page.title !== record.notionTitle;
    const sameTitle = record ? content.title === record.noteTitle && page.title === record.notionTitle : content.title === page.title;

    if (sameBody && (sameTitle || (record && content.title === page.title))) {
      if (noteChanged || notionChanged || !record?.settled || this.isStale(record, page)) await this.rememberState(state);
      return { kind: "unchanged" };
    }

    let direction: "push" | "pull" | null = null;
    let reason: "both-changed" | "notion-newer" | "note-newer" | "first-link" = "both-changed";
    if (!record) {
      reason = "first-link";
      if (!content.body.trim() && mode !== "push") direction = "pull";
      else if (!state.notionText.trim() && mode !== "pull") direction = "push";
    } else if (noteChanged && !notionChanged) {
      reason = "note-newer";
      if (mode !== "pull") direction = "push";
    } else if (notionChanged && !noteChanged) {
      reason = "notion-newer";
      if (mode !== "push") direction = "pull";
    } else if (!noteChanged && !notionChanged) {
      // Both match the last sync, yet differ in a way that cannot be carried over. Nothing to do.
      if (!record.settled || this.isStale(record, page)) await this.rememberState(state);
      return { kind: "unchanged" };
    }

    const difference = describeDifference(state);
    if (!direction) {
      if (!force || mode === "auto") return { kind: "ask", reason, difference };
      direction = mode;
      if (direction === "push" && notionChanged) await this.notes.backup(page.title, "Notion", state.notionText);
      if (direction === "pull" && noteChanged) await this.notes.backup(content.title, "Obsidian", content.body);
    } else {
      const [source, target] = direction === "push" ? [content.body, state.notionText] : [state.notionText, content.body];
      if (!source.trim() && target.trim()) {
        if (!force) return { kind: "ask", reason: "emptied", difference };
        if (direction === "push") await this.notes.backup(page.title, "Notion", target);
      }
      if (direction === "pull" && content.body.trim()) {
        const changes = difference.lines.length > 0 || difference.titles !== null;
        const policy = mode === "auto" ? this.askBefore() : "always";
        const loses = difference.losesText || difference.titles !== null;
        if (!force && changes && (policy === "always" || (policy === "removed" && loses))) return { kind: "ask", reason: "incoming", difference };
        if (difference.losesText) await this.notes.backup(content.title, "Obsidian", content.body);
      }
    }

    if (direction === "push") return { kind: "pushed", altered: await this.push(state, noteChanged || force) };
    await this.pull(state, notionChanged || force);
    return { kind: "pulled", difference };
  }

  private async inspect(note: Note, quick: boolean): Promise<State<Note> | "unchanged"> {
    const pageId = await this.notes.pageId(note);
    if (!pageId) throw new SyncError("This note is not linked to a Notion page yet.");
    const others = this.notes.othersLinkedTo(pageId, note);
    if (others.length) throw new SyncError(`Another note is linked to the same Notion page: ${others[0]}. Unlink one of them first.`);
    const page = await this.reachPage(pageId);
    const record = this.records.get(pageId);
    const content = await this.notes.read(note);
    const noteHash = await hash(comparableNote(content.body));
    if (quick && record?.settled && noteHash === record.noteHash && content.title === record.noteTitle && page.title === record.notionTitle && !this.isStale(record, page)) {
      return "unchanged";
    }
    const notionText = await this.readBody(pageId);
    const sides = applySettled(parseNote(content.body, this.imageKey(note, record)), parseNotion(notionText), record?.settled ?? []);
    return {
      note, pageId, page, content, notionText, record, noteHash,
      notionHash: await hash(comparableNotion(notionText)),
      local: sides.note,
      remote: sides.notion
    };
  }

  /** True when Notion may hold something newer than what was last read. */
  private isStale(record: SyncRecord, page: NotionPage): boolean {
    return page.editedAt !== record.notionEditedAt || record.checkedAt - Date.parse(page.editedAt) < EDIT_TIME_MARGIN;
  }

  private async readBody(pageId: string): Promise<string> {
    const body = await this.notion.getBody(pageId);
    if (!body.complete) throw new SyncError("This Notion page is too large to read in full, so it can't be synced safely.");
    return body.markdown;
  }

  private async push(state: State<Note>, updateTitle: boolean): Promise<string[]> {
    const { note, pageId, content, record } = state;
    // Plan once before uploading, so a page that can't be edited safely is refused without side effects.
    planNotionUpdate(state.remote, state.local);
    const pairs = alignBlocks(state.remote.blocks, state.local.blocks);
    const kept = new Set(pairs);
    const pictures = await this.uploadImages(note, state.local.blocks.filter((_block, index) => !kept.has(index)));
    const plan = planNotionUpdate(state.remote, state.local, (block) => pictures.text.get(block) ?? block.converted);

    if (plan.removedImages.length) {
      const blocks = await this.notion.listImages(pageId);
      for (const removed of plan.removedImages) {
        const file = stripSignedQueries(removed.image!.target);
        const at = blocks.findIndex((block) => stripSignedQueries(block.url) === file);
        if (at < 0) throw new SyncError("An image you removed could not be found in Notion. Remove it there, then sync again.");
        await this.notion.deleteBlock(blocks[at].id);
        blocks.splice(at, 1);
      }
    }
    let after = plan.mode === "edit" ? await this.notion.editBody(pageId, plan.edits)
      : plan.mode === "replace" ? await this.notion.replaceBody(pageId, plan.fullText) : null;
    if (pictures.uploads.size) await this.attachImages(pageId, pictures.uploads);
    if (updateTitle && content.title !== state.page.title && (!record || content.title !== record.noteTitle || state.page.title !== record.notionTitle)) {
      await this.notion.setTitle(pageId, content.title);
      state.page.title = content.title;
    }
    if (!after || !after.complete || pictures.uploads.size || plan.removedImages.length) after = { markdown: await this.readBody(pageId), complete: true };
    // The edit time is left blank on purpose: the next check then reads the page once more and catches edits made during this push.
    await this.remember(note, pageId, content, { ...state.page, editedAt: "" }, after.markdown, this.pairImages(note, state.local, after.markdown));
    return alteredBlocks(state.local, after.markdown, state.local.blocks.filter((_block, index) => kept.has(index)));
  }

  private async pull(state: State<Note>, updateTitle: boolean): Promise<void> {
    const { note, pageId, content, page, record } = state;
    const matched = new Set(alignBlocks(state.local.blocks, visibleBlocks(state.remote)));
    const texts = new Map<Block, string>();
    const images: SyncedImage[] = [];
    for (const [index, block] of visibleBlocks(state.remote).entries()) {
      if (matched.has(index) || !block.image) continue;
      const { target, caption } = block.image;
      if (!isNotionFile(target)) { texts.set(block, block.raw); continue; }
      const saved = await this.notes.saveImage(note, target);
      images.push({ path: saved.path, modified: saved.modified, size: saved.size, notionFile: stripSignedQueries(target) });
      texts.set(block, `![[${saved.path}${caption ? `|${caption.replace(/[[\]|]/g, " ")}` : ""}]]`);
    }
    const next = mergeIntoNote(state.local, state.remote, (block) => texts.get(block) ?? block.converted);
    if (next !== content.body && !await this.notes.writeBody(note, content.body, next)) {
      throw new SyncError("The note was edited while it was syncing. Nothing was overwritten, and it will be checked again.");
    }
    let title = content.title;
    if (updateTitle && page.title && page.title !== content.title && (!record || page.title !== record.notionTitle || content.title !== record.noteTitle)) {
      title = await this.notes.rename(note, page.title);
    }
    const used = parseNote(next).blocks.flatMap((block) => block.image?.local ? [this.notes.findImage(note, block.image.target)?.path] : []);
    const known = [...images, ...(record?.images ?? [])].filter((image, index, all) =>
      used.includes(image.path) && all.findIndex((other) => other.path === image.path) === index);
    await this.remember(note, pageId, { title, body: next }, page, state.notionText, known);
  }

  // ---------------------------------------------------------------- Images

  private imageKey(note: Note, record: Pick<SyncRecord, "images"> | null): ImageKey {
    return (image: ImageRef) => {
      if (!image.local) return stripSignedQueries(image.target);
      const file = this.notes.findImage(note, image.target);
      if (!file) return `missing:${image.target}`;
      const synced = record?.images.find((entry) => entry.path === file.path && entry.modified === file.modified && entry.size === file.size);
      return synced?.notionFile ?? `new:${file.path}:${file.modified}`;
    };
  }

  /** Uploads local pictures and gives each a temporary address that can be found again on the page. */
  private async uploadImages(note: Note, blocks: Block[]): Promise<{ text: Map<Block, string>; uploads: Map<string, string> }> {
    const text = new Map<Block, string>();
    const uploads = new Map<string, string>();
    for (const block of blocks) {
      if (!block.image?.local) continue;
      const file = this.notes.findImage(note, block.image.target);
      if (!file) throw new SyncError(`The image ${block.image.target} is not in your vault.`);
      if (!file.type) throw new SyncError(`Notion can't show ${file.name}. Use a PNG, JPEG, GIF, WebP or SVG image.`);
      if (file.size > 20 * 1024 * 1024) throw new SyncError(`${file.name} is larger than 20 MB, which is the most Notion accepts here.`);
      const uploadId = await this.notion.uploadImage(file.name, file.type, await this.notes.readImage(file.path));
      const address = `${PLACEHOLDER}${crypto.randomUUID()}.png`;
      uploads.set(address, uploadId);
      text.set(block, `![${block.image.caption.replace(/[[\]\\]/g, "\\$&")}](${address})`);
    }
    return { text, uploads };
  }

  private async attachImages(pageId: string, uploads: Map<string, string>): Promise<void> {
    if (!uploads.size) return;
    const placed = (await this.notion.listImages(pageId)).filter((block) => uploads.has(block.url));
    try {
      if (placed.length !== uploads.size) throw new SyncError("Notion did not keep every image in place.");
      for (const block of placed) await this.notion.setImageFile(block.id, uploads.get(block.url)!);
    } catch (error) {
      // Do not leave broken pictures behind.
      for (const block of (await this.notion.listImages(pageId)).filter((image) => uploads.has(image.url))) await this.notion.deleteBlock(block.id);
      throw error;
    }
  }

  /** Both bodies hold the same images in the same order right after a push. */
  private pairImages(note: Note, local: ParsedBody, notionText: string): SyncedImage[] {
    const here = local.blocks.filter((block) => block.image);
    const there = parseNotion(notionText).blocks.filter((block) => block.image);
    if (here.length !== there.length) return [];
    return here.flatMap((block, index) => {
      const file = block.image!.local ? this.notes.findImage(note, block.image!.target) : null;
      return file ? [{ path: file.path, modified: file.modified, size: file.size, notionFile: stripSignedQueries(there[index].image!.target) }] : [];
    });
  }

  // ---------------------------------------------------------------- Records

  private async rememberState(state: State<Note>): Promise<void> {
    const paired = this.pairImages(state.note, state.local, state.notionText);
    await this.remember(state.note, state.pageId, state.content, state.page, state.notionText, paired.length ? paired : state.record?.images ?? []);
  }

  private async remember(note: Note, pageId: string, content: NoteContent, page: NotionPage, notionText: string, images: SyncedImage[]): Promise<void> {
    const time = this.now();
    const imageKey = this.imageKey(note, { images });
    await this.records.save({
      pageId,
      noteHash: await hash(comparableNote(content.body)),
      notionHash: await hash(comparableNotion(notionText)),
      noteTitle: content.title,
      notionTitle: page.title,
      notionEditedAt: page.editedAt,
      checkedAt: time,
      syncedAt: time,
      images,
      settled: findSettled(parseNote(content.body, imageKey), parseNotion(notionText))
    });
  }
}

function joinNotion(body: ParsedBody, texts: Map<Block, string>): string {
  return planNotionUpdate({ blocks: [], tail: "" }, body, (block) => texts.get(block) ?? block.converted).fullText;
}

function sameBlocks(local: ParsedBody, remote: ParsedBody): boolean {
  const diff = diffBlocks(visibleBlocks(local), visibleBlocks(remote));
  return !diff.onlyLeft.length && !diff.onlyRight.length;
}

/** Images are compared by position elsewhere, since their address changes on upload. */
function alteredBlocks(note: ParsedBody, received: string, notSent: Block[] = []): string[] {
  return diffBlocks(visibleBlocks(note), parseNotion(received).blocks).onlyLeft.filter((block) => !block.image && !notSent.includes(block)).map((block) => block.raw);
}

function describeDifference<Note>(state: State<Note>): Difference {
  const { local, remote, content, page, record, notionHash } = state;
  const next = mergeIntoNote(local, remote, (block) => block.image && isNotionFile(block.image.target) ? `Image ${block.image.caption}`.trim() : block.converted);
  // File names can't hold every character a Notion title can, so titles that already differed are not news.
  const sameTitle = content.title === page.title || (record !== null && content.title === record.noteTitle && page.title === record.notionTitle);
  return { ...diffText(content.body, next), titles: sameTitle ? null : { note: content.title, notion: page.title }, notionHash };
}

async function hash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
