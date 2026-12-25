// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
import { Modal, Setting, type App } from "obsidian";
import { parsePageId } from "../notion/client";
import type { Difference } from "../sync/engine";

const SHOWN = 6;

export class CompareDialog extends Modal {
  constructor(app: App, private readonly options: { title: string; message: string; difference: Difference; choose: (keep: "note" | "notion") => void }) {
    super(app);
  }

  onOpen(): void {
    const { title, message, difference, choose } = this.options;
    this.setTitle(title);
    this.modalEl.addClass("monomind-sync-for-notion-compare");
    this.contentEl.createEl("p", { text: message });
    const columns = this.contentEl.createDiv({ cls: "monomind-sync-for-notion-columns" });
    this.column(columns, "Only in Obsidian", difference.noteTitle, difference.inNote, difference.noteTitle !== difference.notionTitle);
    this.column(columns, "Only in Notion", difference.notionTitle, difference.inNotion, difference.noteTitle !== difference.notionTitle);
    this.contentEl.createEl("p", { cls: "setting-item-description", text: "A copy of the version you replace is saved in the plugin's backups folder." });
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) => button.setButtonText("Keep Notion version").onClick(() => { this.close(); choose("notion"); }))
      .addButton((button) => button.setButtonText("Keep Obsidian version").onClick(() => { this.close(); choose("note"); }));
  }

  private column(parent: HTMLElement, heading: string, title: string, parts: string[], showTitle: boolean): void {
    const column = parent.createDiv({ cls: "monomind-sync-for-notion-column" });
    column.createDiv({ text: heading, cls: "monomind-sync-for-notion-column-title" });
    if (showTitle) column.createDiv({ text: `Title: ${title}`, cls: "monomind-sync-for-notion-part" });
    for (const part of parts.slice(0, SHOWN)) column.createDiv({ text: part.length > 400 ? `${part.slice(0, 400)}…` : part, cls: "monomind-sync-for-notion-part" });
    if (parts.length > SHOWN) column.createDiv({ text: `And ${parts.length - SHOWN} more`, cls: "setting-item-description" });
    if (!parts.length && !showTitle) column.createDiv({ text: "Nothing extra", cls: "setting-item-description" });
  }

  onClose(): void { this.contentEl.empty(); }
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
