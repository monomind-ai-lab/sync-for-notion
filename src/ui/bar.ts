// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
import { MarkdownView, Menu, setIcon, setTooltip, type TFile } from "obsidian";
import type MonomindSyncPlugin from "../main";
import type { Difference } from "../sync/engine";
import { showCounts } from "./dialogs";

export type NoteStatus =
  | { kind: "idle" }
  | { kind: "working"; text: string }
  | { kind: "ask"; text: string; difference: Difference }
  | { kind: "error"; text: string }
  /** The linked Notion page was deleted or can no longer be opened. */
  | { kind: "gone"; text: string; inTrash: boolean };

const sum = (numbers: number[]): number => numbers.reduce((total, number) => total + number, 0);

/** The strip of sync controls above a note. */
export class SyncBar {
  private readonly bars = new Map<MarkdownView, HTMLElement>();

  constructor(private readonly plugin: MonomindSyncPlugin) {}

  refresh(): void {
    const open = new Set<MarkdownView>();
    for (const leaf of this.plugin.app.workspace.getLeavesOfType("markdown")) {
      if (!(leaf.view instanceof MarkdownView)) continue;
      const view = leaf.view;
      const note = view.file;
      if (!note || (this.plugin.settings.showBar === "linked" && !this.plugin.notes.linkedPage(note))) continue;
      open.add(view);
      let bar = this.bars.get(view);
      if (!bar?.isConnected) {
        bar?.remove();
        bar = createDiv({ cls: "monomind-sync-for-notion-bar" });
        view.contentEl.before(bar);
        this.bars.set(view, bar);
      }
      this.draw(bar, note);
    }
    for (const [view, bar] of this.bars) {
      if (open.has(view)) continue;
      bar.remove();
      this.bars.delete(view);
    }
  }

  remove(): void {
    for (const bar of this.bars.values()) bar.remove();
    this.bars.clear();
  }

  private draw(bar: HTMLElement, note: TFile): void {
    const plugin = this.plugin;
    const linked = plugin.notes.linkedPage(note) !== null;
    const status = plugin.statusOf(note);
    const busy = status.kind === "working";
    // Redrawing would drop keyboard focus, so skip it when nothing visible changed.
    const text = status.kind === "idle" ? plugin.describeSync(note) : status.text;
    const kept = plugin.notes.isKeptSynced(note);
    const signature = JSON.stringify([note.path, linked, status.kind, text, kept, plugin.settings.defaultPlace?.title,
      status.kind === "ask" ? [status.difference.added, status.difference.removed] : null, plugin.changesOf(note).map((change) => change.time)]);
    if (bar.dataset.signature === signature) return;
    bar.dataset.signature = signature;
    bar.empty();
    bar.toggleClass("is-linked", linked);

    const label = bar.createDiv({ cls: `monomind-sync-for-notion-status is-${status.kind}`, attr: { role: "status" } });
    setIcon(label.createSpan({ cls: "monomind-sync-for-notion-icon" }), { idle: linked ? "cloud" : "cloud-off", working: "refresh-cw", ask: "git-compare", error: "alert-triangle", gone: "file-x" }[status.kind]);
    label.createSpan({ text: status.kind === "gone" ? status.inTrash ? "Notion page is in the trash. Your note is safe." : "Notion page not found. Your note is safe." : text, cls: "monomind-sync-for-notion-text" });
    setTooltip(label, status.kind === "gone" ? `${text} Restore the page in Notion, create a new one, or unlink this note.` : text);

    if (status.kind === "ask") showCounts(label, status.difference.added, status.difference.removed);

    const button = (name: string, tip: string, action: () => void, primary = false): HTMLButtonElement => {
      const element = bar.createEl("button", { text: name, cls: primary ? "mod-cta" : "" });
      element.disabled = busy;
      setTooltip(element, tip);
      element.addEventListener("click", action);
      return element;
    };
    if (!linked) {
      button("Push to Notion", plugin.settings.defaultPlace ? `Create a page in "${plugin.settings.defaultPlace.title || "Untitled"}"` : "Create a Notion page from this note. You choose where it goes.", () => void plugin.push(note));
      if (plugin.settings.defaultPlace) button("Push elsewhere", "Search for a Notion page or database, or paste its link", () => void plugin.pushToChosenPlace(note));
      button("Link to page", "Connect this note to a page you already have in Notion", () => plugin.openLinkDialog(note));
      return;
    }
    if (status.kind === "gone") {
      if (status.inTrash) button("Open in Notion", "Restore the page from Notion's trash", () => plugin.openInNotion(note));
      button("Check again", "Look for the page in Notion again", () => void plugin.checkPage(note));
      button("Create new page", "Put this note in a new Notion page. You choose where it goes.", () => plugin.replacePage(note));
      button("Unlink", "Keep the note and stop connecting it to Notion", () => void plugin.unlink(note));
      return;
    }
    if (status.kind === "ask") button("Review", "See what was added and removed, and choose what to keep", () => void plugin.review(note), true);
    const past = plugin.changesOf(note);
    if (past.length) {
      const seen = button("Notion changes", "See what Keep synced brought in from Notion", () => plugin.showChanges(note));
      showCounts(seen, sum(past.map((change) => change.difference.added)), sum(past.map((change) => change.difference.removed)));
    }
    button("Push", "Send this note to Notion", () => void plugin.push(note));
    button("Pull", "Bring the Notion page into this note", () => void plugin.pull(note));

    const toggle = bar.createEl("label", { cls: "monomind-sync-for-notion-toggle" });
    const input = toggle.createEl("input", { type: "checkbox" });
    input.checked = kept;
    input.addEventListener("change", () => void plugin.setKeepSynced(note, input.checked));
    toggle.createSpan({ text: "Keep synced" });
    setTooltip(toggle, "Sync later changes on either side automatically");

    const more = bar.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "More Notion actions" } });
    setIcon(more, "more-horizontal");
    more.addEventListener("click", (event) => {
      const menu = new Menu();
      menu.addItem((item) => item.setTitle("Open in Notion").setIcon("external-link").onClick(() => plugin.openInNotion(note)));
      menu.addItem((item) => item.setTitle("Unlink from Notion").setIcon("unlink").onClick(() => void plugin.unlink(note)));
      menu.showAtMouseEvent(event);
    });
  }
}
