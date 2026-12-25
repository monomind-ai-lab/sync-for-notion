// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
import { MarkdownView, normalizePath, requestUrl, TFile, type App } from "obsidian";
import { SyncError, type LocalImage, type NoteContent, type NoteStore } from "./engine";

export const PAGE_PROPERTY = "notion_page";
export const KEEP_SYNCED_PROPERTY = "notion_keep_synced";

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml"
};
const MAX_BACKUPS = 50;

const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;

/** Properties stay in Obsidian; only the text below them is synced. */
export function splitProperties(text: string): { properties: string; body: string } {
  const properties = FRONTMATTER.exec(text)?.[0] ?? "";
  return { properties, body: text.slice(properties.length) };
}

export function titleToFileName(title: string): string {
  const name = title.replace(/[\\/:*?"<>|#^[\]\p{Cc}]+/gu, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").replace(/[. ]+$/, "").slice(0, 180).trim();
  return name || "Untitled";
}

export class VaultNotes implements NoteStore<TFile> {
  constructor(private readonly app: App, private readonly pluginDir: () => string) {}

  async read(note: TFile): Promise<NoteContent> {
    // Text still in an editor may not have reached the file yet.
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (leaf.view instanceof MarkdownView && leaf.view.file === note) await leaf.view.save();
    }
    return { title: note.basename, body: splitProperties(await this.app.vault.read(note)).body };
  }

  async pageId(note: TFile): Promise<string | null> {
    const cached = this.linkedPage(note);
    if (cached) return cached;
    // The cache trails the file for a moment after a change.
    const { properties } = splitProperties(await this.app.vault.read(note));
    return new RegExp(`^${PAGE_PROPERTY}:[ \\t]*["']?([0-9a-f-]{32,36})["']?[ \\t]*$`, "mi").exec(properties)?.[1] ?? null;
  }

  linkedPage(note: TFile): string | null {
    const value: unknown = this.app.metadataCache.getFileCache(note)?.frontmatter?.[PAGE_PROPERTY];
    return typeof value === "string" && /^[0-9a-f-]{32,36}$/i.test(value) ? value : null;
  }

  isKeptSynced(note: TFile): boolean {
    return this.linkedPage(note) !== null && this.app.metadataCache.getFileCache(note)?.frontmatter?.[KEEP_SYNCED_PROPERTY] === true;
  }

  keptSynced(): TFile[] {
    return this.app.vault.getMarkdownFiles().filter((note) => this.isKeptSynced(note));
  }

  othersLinkedTo(pageId: string, note: TFile): string[] {
    const id = plainId(pageId);
    return this.app.vault.getMarkdownFiles()
      .filter((other) => other !== note && plainId(this.linkedPage(other) ?? "") === id)
      .map((other) => other.path);
  }

  async link(note: TFile, pageId: string): Promise<void> {
    await this.app.fileManager.processFrontMatter(note, (properties: Record<string, unknown>) => { properties[PAGE_PROPERTY] = pageId; });
  }

  async unlink(note: TFile): Promise<void> {
    await this.app.fileManager.processFrontMatter(note, (properties: Record<string, unknown>) => {
      delete properties[PAGE_PROPERTY];
      delete properties[KEEP_SYNCED_PROPERTY];
    });
  }

  async setKeepSynced(note: TFile, keep: boolean): Promise<void> {
    await this.app.fileManager.processFrontMatter(note, (properties: Record<string, unknown>) => {
      if (keep) properties[KEEP_SYNCED_PROPERTY] = true;
      else delete properties[KEEP_SYNCED_PROPERTY];
    });
  }

  async writeBody(note: TFile, expected: string, next: string): Promise<boolean> {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.file === note && splitProperties(view.editor.getValue()).body !== expected) return false;
    }
    let written = false;
    await this.app.vault.process(note, (text) => {
      const { properties, body } = splitProperties(text);
      if (body !== expected) return text;
      written = true;
      return properties + next;
    });
    return written;
  }

  async rename(note: TFile, title: string): Promise<string> {
    const name = titleToFileName(title);
    if (name === note.basename) return name;
    const folder = note.parent && !note.parent.isRoot() ? `${note.parent.path}/` : "";
    let candidate = name;
    for (let count = 1; ; count += 1) {
      const taken = this.app.vault.getAbstractFileByPath(normalizePath(`${folder}${candidate}.md`));
      if (!taken || taken === note) break;
      candidate = `${name} ${count}`;
    }
    await this.app.fileManager.renameFile(note, normalizePath(`${folder}${candidate}.md`));
    return candidate;
  }

  findImage(note: TFile, target: string): LocalImage | null {
    const file = this.app.metadataCache.getFirstLinkpathDest(target, note.path) ?? this.app.vault.getFileByPath(normalizePath(target));
    return file ? describeImage(file) : null;
  }

  async readImage(path: string): Promise<ArrayBuffer> {
    const file = this.app.vault.getFileByPath(path);
    if (!file) throw new SyncError(`The image ${path} is not in your vault.`);
    return this.app.vault.readBinary(file);
  }

  async saveImage(note: TFile, url: string): Promise<LocalImage> {
    const response = await requestUrl({ url, throw: false });
    const type = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "content-type")?.[1].split(";")[0].trim().toLowerCase() ?? "";
    if (response.status !== 200 || !response.arrayBuffer.byteLength) throw new SyncError("An image could not be downloaded from Notion. Try pulling again.");
    const last = safeDecode(new URL(url).pathname.split("/").pop() ?? "");
    const dot = last.lastIndexOf(".");
    const extension = dot > 0 && IMAGE_TYPES[last.slice(dot + 1).toLowerCase()] ? last.slice(dot + 1).toLowerCase()
      : Object.keys(IMAGE_TYPES).find((key) => IMAGE_TYPES[key] === type);
    if (!extension) throw new SyncError("Notion returned a picture in a format that can't be saved.");
    const name = titleToFileName(dot > 0 ? last.slice(0, dot) : last || "Notion image");
    const path = await this.app.fileManager.getAvailablePathForAttachment(`${name}.${extension}`, note.path);
    return describeImage(await this.app.vault.createBinary(path, response.arrayBuffer));
  }

  async backup(title: string, side: "Obsidian" | "Notion", text: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    const folder = normalizePath(`${this.pluginDir()}/backups`);
    if (!await adapter.exists(folder)) await adapter.mkdir(folder);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    await adapter.write(`${folder}/${stamp} ${side} ${titleToFileName(title)}.md`, text);
    const old = (await adapter.list(folder)).files.sort().slice(0, -MAX_BACKUPS);
    for (const path of old) await adapter.remove(path);
  }
}

const describeImage = (file: TFile): LocalImage => ({
  path: file.path, name: file.name, type: IMAGE_TYPES[file.extension.toLowerCase()] ?? "", modified: file.stat.mtime, size: file.stat.size
});

export const plainId = (id: string): string => id.replace(/-/g, "").toLowerCase();

function safeDecode(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}
