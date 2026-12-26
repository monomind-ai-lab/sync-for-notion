// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
import { Modal, Setting, type App } from "obsidian";
import type { DiffLine } from "../convert/diff";
import { parsePageId } from "../notion/client";
import type { Difference } from "../sync/engine";

/** Longer comparisons would slow Obsidian down, and nobody reads them in a dialog. */
const LINES_SHOWN = 400;

/** Shows what differs, and asks which version to keep. */
export class CompareDialog extends Modal {
  constructor(app: App, private readonly options: {
    title: string; message: string; legend: [removed: string, added: string]; difference: Difference;
    keepNote: string; keepNotion: string; choose: (keep: "note" | "notion") => void;
  }) {
    super(app);
  }

  onOpen(): void {
    const { title, message, legend, difference, keepNote, keepNotion, choose } = this.options;
    this.setTitle(title);
    this.modalEl.addClass("monomind-sync-for-notion-compare");
    this.contentEl.createEl("p", { text: message });
    showDifference(this.contentEl, difference, legend);
    this.contentEl.createEl("p", { cls: "setting-item-description", text: "If text would be lost, a copy of the version you replace is saved in the plugin's backups folder." });
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Not now").onClick(() => this.close()))
      .addButton((button) => button.setButtonText(keepNote).onClick(() => { this.close(); choose("note"); }))
      .addButton((button) => button.setButtonText(keepNotion).onClick(() => { this.close(); choose("notion"); }));
  }

  onClose(): void { this.contentEl.empty(); }
}

export interface PastChange { time: number; difference: Difference; }

/** Lists what automatic syncs already brought in from Notion. */
export class ChangesDialog extends Modal {
  constructor(app: App, private readonly changes: PastChange[]) { super(app); }

  onOpen(): void {
    this.setTitle("Changes from Notion");
    this.modalEl.addClass("monomind-sync-for-notion-compare");
    this.contentEl.createEl("p", { text: "Keep synced has already brought these changes into the note." });
    for (const { time, difference } of [...this.changes].reverse()) {
      this.contentEl.createDiv({ cls: "monomind-sync-for-notion-when", text: new Date(time).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) });
      showDifference(this.contentEl, difference, ["Removed", "Added"]);
    }
    new Setting(this.contentEl).addButton((button) => button.setButtonText("Close").onClick(() => this.close()));
  }

  onClose(): void { this.contentEl.empty(); }
}

export function showCounts(parent: HTMLElement, added: number, removed: number): void {
  const counts = parent.createSpan({ cls: "monomind-sync-for-notion-counts", attr: { "aria-label": `${added} lines added, ${removed} lines removed` } });
  counts.createSpan({ cls: "is-added", text: `+${added}` });
  counts.createSpan({ cls: "is-removed", text: `\u2212${removed}` });
}

function showDifference(parent: HTMLElement, difference: Difference, [removed, added]: [string, string]): void {
  const legend = parent.createDiv({ cls: "monomind-sync-for-notion-legend" });
  legend.createSpan({ cls: "is-removed", text: `\u2212 ${removed}` });
  legend.createSpan({ cls: "is-added", text: `+ ${added}` });
  const box = parent.createDiv({ cls: "monomind-sync-for-notion-diff" });
  const titles: DiffLine[] = difference.titles ? [
    { kind: "removed", parts: [{ text: `Title: ${difference.titles.note}`, changed: false }] },
    { kind: "added", parts: [{ text: `Title: ${difference.titles.notion}`, changed: false }] }
  ] : [];
  const lines = [...titles, ...difference.lines];
  for (const line of lines.slice(0, LINES_SHOWN)) {
    const row = box.createDiv({ cls: `monomind-sync-for-notion-line is-${line.kind}` });
    row.createSpan({ cls: "monomind-sync-for-notion-sign", text: { same: "", added: "+", removed: "\u2212", gap: "⋯" }[line.kind] });
    const text = row.createSpan({ cls: "monomind-sync-for-notion-words" });
    for (const part of line.parts) if (part.changed) text.createEl("mark", { text: part.text }); else text.appendText(part.text);
  }
  if (lines.length > LINES_SHOWN) parent.createDiv({ cls: "setting-item-description", text: `And ${lines.length - LINES_SHOWN} more lines.` });
  if (!lines.length) box.createDiv({ cls: "monomind-sync-for-notion-line", text: "The text is the same. Only the formatting differs." });
}

export class PageLinkDialog extends Modal {
  constructor(app: App, private readonly options: { title: string; message: string; action: string; submit: (pageId: string) => void }) {
    super(app);
  }

  onOpen(): void {
    this.setTitle(this.options.title);
    this.contentEl.createEl("p", { text: this.options.message });
    let value = "";
    const error = createDiv({ cls: "monomind-sync-for-notion-problem", attr: { role: "alert" } });
    const submit = (): void => {
      const pageId = parsePageId(value);
      if (!pageId) { error.setText("That doesn't look like a Notion page link. In Notion, choose Share, then Copy link."); return; }
      this.close();
      this.options.submit(pageId);
    };
    new Setting(this.contentEl).setName("Notion page link").addText((text) => {
      text.setPlaceholder("https://www.notion.so/...").onChange((next) => { value = next; });
      text.inputEl.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.isComposing) submit(); });
      window.setTimeout(() => text.inputEl.focus(), 0);
    });
    this.contentEl.append(error);
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) => button.setButtonText(this.options.action).setCta().onClick(submit));
  }

  onClose(): void { this.contentEl.empty(); }
}
