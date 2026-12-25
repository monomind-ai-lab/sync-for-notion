// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
import { MarkdownView, Notice, Plugin, TFile } from "obsidian";
import { NotionClient, type NotionPlace } from "./notion/client";
import { AutoSync, JobQueue } from "./sync/auto";
import { SyncEngine, SyncError, type RecordStore, type SyncMode, type SyncRecord, type SyncResult } from "./sync/engine";
import { plainId, titleToFileName, VaultNotes } from "./sync/vault";
import { SyncBar, type NoteStatus } from "./ui/bar";
import { CompareDialog, PageLinkDialog } from "./ui/dialogs";
import { explain } from "./ui/errors";
import { PlacePicker } from "./ui/places";
import { DEFAULT_SETTINGS, PageSyncSettingTab, type PluginSettings } from "./ui/settings";

type Ask = Extract<SyncResult, { kind: "ask" }>;

const ASK_STATUS: Record<Ask["reason"], string> = {
  "both-changed": "Changed in both places",
  "notion-newer": "Notion has newer changes",
  "note-newer": "This note has newer changes",
  "emptied": "One side is now empty",
  "first-link": "The note and page are different"
};
const ASK_MESSAGE: Record<Ask["reason"], string> = {
  "both-changed": "This note and its Notion page were both edited since the last sync. Choose which version to keep.",
  "notion-newer": "The Notion page was edited since the last sync. Pushing now would replace those edits.",
  "note-newer": "This note was edited since the last sync. Pulling now would replace those edits.",
  "emptied": "One side has been emptied since the last sync. Choose which version to keep.",
  "first-link": "This note and the Notion page have different content. Choose which one to start from."
};

export default class MonomindSyncPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  notes!: VaultNotes;
  client!: NotionClient;
  private engine!: SyncEngine<TFile>;
  private auto!: AutoSync<TFile>;
  private bar!: SyncBar;
  private readonly queue = new JobQueue();
  private readonly statuses = new WeakMap<TFile, NoteStatus>();
  private checkTimer: number | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.notes = new VaultNotes(this.app, () => this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`);
    this.client = new NotionClient(() => this.token());
    const records: RecordStore = {
      get: (pageId) => this.settings.records[plainId(pageId)] ?? null,
      save: async (record: SyncRecord) => { this.settings.records[plainId(record.pageId)] = record; await this.saveSettings(); }
    };
    this.engine = new SyncEngine(this.notes, this.client, records);
    this.auto = new AutoSync<TFile>({
      notes: () => this.notes.keptSynced(),
      isKept: (note) => this.notes.isKeptSynced(note),
      sync: (note) => this.run(note, "auto")
    });
    this.bar = new SyncBar(this);
    this.addSettingTab(new PageSyncSettingTab(this.app, this));
    this.addCommands();

    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(this.app.workspace.on("layout-change", () => this.refreshBars()));
      this.registerEvent(this.app.workspace.on("file-open", (note) => {
        this.refreshBars();
        if (note && this.notes.isKeptSynced(note)) void this.run(note, "auto");
      }));
      this.registerEvent(this.app.metadataCache.on("changed", () => this.refreshBars()));
      this.registerEvent(this.app.vault.on("modify", (file) => { if (file instanceof TFile) this.auto.edited(file); }));
      this.registerEvent(this.app.vault.on("rename", (file) => {
        if (file instanceof TFile) { this.auto.edited(file); this.refreshBars(); }
      }));
      this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        const linked = this.notes.linkedPage(file) !== null;
        menu.addItem((item) => item.setSection("action").setTitle("Push to Notion").setIcon("cloud-upload").onClick(() => void this.push(file)));
        if (!linked && this.settings.defaultPlace) menu.addItem((item) => item.setSection("action").setTitle("Push to Notion and choose where").setIcon("folder-search").onClick(() => void this.pushToChosenPlace(file)));
        if (linked) menu.addItem((item) => item.setSection("action").setTitle("Pull from Notion").setIcon("cloud-download").onClick(() => void this.pull(file)));
      }));
      this.registerDomEvent(window, "focus", () => void this.auto.checkAll());
      this.registerInterval(window.setInterval(() => this.refreshBars(), 30_000));
      this.refreshBars();
      this.scheduleChecks();
      void this.auto.checkAll();
    });
  }

  onunload(): void {
    this.auto.stop();
    if (this.checkTimer !== null) window.clearInterval(this.checkTimer);
    this.bar.remove();
  }

  /** Another device may have synced a note and saved newer records. */
  async onExternalSettingsChange(): Promise<void> {
    await this.loadSettings();
    this.scheduleChecks();
    this.refreshBars();
  }

  async loadSettings(): Promise<void> {
    const saved = await this.loadData() as Partial<PluginSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...saved, records: { ...saved?.records } };
  }

  async saveSettings(): Promise<void> { await this.saveData(this.settings); }

  scheduleChecks(): void {
    if (this.checkTimer !== null) window.clearInterval(this.checkTimer);
    this.checkTimer = window.setInterval(() => void this.auto.checkAll(), Math.max(30, this.settings.checkSeconds) * 1000);
  }

  refreshBars(): void { this.bar.refresh(); }

  private addCommands(): void {
    const onNote = (id: string, name: string, action: (note: TFile) => void, needsLink = true): void => {
      this.addCommand({
        id, name,
        checkCallback: (checking) => {
          const note = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
          if (!note || (needsLink && !this.notes.linkedPage(note))) return false;
          if (!checking) action(note);
          return true;
        }
      });
    };
    onNote("push", "Push this note to Notion", (note) => void this.push(note), false);
    onNote("push-to-place", "Push this note to a new page in Notion and choose where", (note) => void this.pushToChosenPlace(note), false);
    onNote("pull", "Pull this note from Notion", (note) => void this.pull(note));
    onNote("toggle-keep-synced", "Turn keep synced on or off for this note", (note) => void this.setKeepSynced(note, !this.notes.isKeptSynced(note)));
    onNote("open-page", "Open this note in Notion", (note) => this.openInNotion(note));
    onNote("unlink", "Unlink this note from Notion", (note) => void this.unlink(note));
    this.addCommand({ id: "import-page", name: "Pull a Notion page into a new note", callback: () => this.openImportDialog() });
  }

  // ---------------------------------------------------------------- Actions

  async push(note: TFile): Promise<void> {
    if (await this.notes.pageId(note)) return this.run(note, "push");
    if (this.settings.defaultPlace) return this.run(note, "create", false, this.settings.defaultPlace);
    return this.pushToChosenPlace(note);
  }

  /** Asks where the note's new page should go, whatever the default is. */
  async pushToChosenPlace(note: TFile): Promise<void> {
    if (!this.hasToken()) { new Notice("Connect Notion first. The steps are in the settings for Monomind Sync for Notion."); return; }
    if (await this.notes.pageId(note)) { new Notice("This note already has a Notion page. Unlink it first to create another."); return; }
    new PlacePicker(this.app, this.client, `Where should "${note.basename}" go in Notion?`, (place) => void this.run(note, "create", false, place)).open();
  }

  hasToken(): boolean { return this.token() !== ""; }

  private token(): string {
    return this.settings.tokenSecret ? this.app.secretStorage.getSecret(this.settings.tokenSecret)?.trim() ?? "" : "";
  }

  async pull(note: TFile): Promise<void> { return this.run(note, "pull"); }

  /** Looks again before showing the comparison, since either side may have moved on. */
  async review(note: TFile): Promise<void> { return this.run(note, "review"); }

  async setKeepSynced(note: TFile, keep: boolean): Promise<void> {
    await this.notes.setKeepSynced(note, keep);
    if (keep) await this.run(note, "review");
    else { this.auto.cancel(note); this.statuses.delete(note); this.refreshBars(); }
  }

  openLinkDialog(note: TFile): void {
    new PageLinkDialog(this.app, {
      title: "Link to a Notion page",
      message: "Nothing is overwritten without asking. If the note and the page differ, you choose which version to start from.",
      action: "Link",
      submit: (pageId) => void this.linkTo(note, pageId)
    }).open();
  }

  private async linkTo(note: TFile, pageId: string): Promise<void> {
    try {
      await this.client.getPage(pageId);
      const others = this.notes.othersLinkedTo(pageId, note);
      if (others.length) throw new SyncError(`That page is already linked to ${others[0]}.`);
      await this.notes.link(note, pageId);
    } catch (error) { new Notice(explain(error)); return; }
    await this.run(note, "review");
  }

  private openImportDialog(): void {
    new PageLinkDialog(this.app, {
      title: "Pull a Notion page into a new note",
      message: "The note is created in your default folder for new notes and linked to the page.",
      action: "Pull",
      submit: (pageId) => void this.importPage(pageId)
    }).open();
  }

  private async importPage(pageId: string): Promise<void> {
    try {
      const page = await this.client.getPage(pageId);
      const name = titleToFileName(page.title);
      const folder = this.app.fileManager.getNewFileParent(this.app.workspace.getActiveFile()?.path ?? "", `${name}.md`);
      const prefix = folder.isRoot() ? "" : `${folder.path}/`;
      let path = `${prefix}${name}.md`;
      for (let count = 1; this.app.vault.getAbstractFileByPath(path); count += 1) path = `${prefix}${name} ${count}.md`;
      const existing = this.app.vault.getMarkdownFiles().find((note) => plainId(this.notes.linkedPage(note) ?? "") === plainId(pageId));
      if (existing) {
        await this.app.workspace.getLeaf().openFile(existing);
        new Notice("That page is already linked to this note.");
        return;
      }
      const note = await this.app.vault.create(path, "");
      await this.notes.link(note, pageId);
      await this.app.workspace.getLeaf().openFile(note);
      await this.run(note, "pull");
    } catch (error) { new Notice(explain(error)); }
  }

  async unlink(note: TFile): Promise<void> {
    const pageId = await this.notes.pageId(note);
    this.auto.cancel(note);
    await this.notes.unlink(note);
    if (pageId) { delete this.settings.records[plainId(pageId)]; await this.saveSettings(); }
    this.statuses.delete(note);
    this.refreshBars();
    new Notice("Unlinked. The note and the Notion page are both still there.");
  }

  openInNotion(note: TFile): void {
    const pageId = this.notes.linkedPage(note);
    if (pageId) window.open(`https://www.notion.so/${plainId(pageId)}`);
  }

  // ---------------------------------------------------------------- Running a sync

  statusOf(note: TFile): NoteStatus { return this.statuses.get(note) ?? { kind: "idle" }; }

  describeSync(note: TFile): string {
    const pageId = this.notes.linkedPage(note);
    if (!pageId) return "Not in Notion";
    const record = this.settings.records[plainId(pageId)];
    if (!record) return "Linked, not synced yet";
    const minutes = Math.floor((Date.now() - record.syncedAt) / 60_000);
    if (minutes < 1) return "Synced just now";
    if (minutes < 60) return `Synced ${minutes} min ago`;
    if (minutes < 1440) return `Synced ${Math.floor(minutes / 60)} h ago`;
    return `Synced ${new Date(record.syncedAt).toLocaleDateString()}`;
  }

  private setStatus(note: TFile, status: NoteStatus): void {
    this.statuses.set(note, status);
    this.refreshBars();
  }

  /** "review" syncs like "auto" but shows the comparison straight away when a choice is needed. */
  private async run(note: TFile, action: SyncMode | "create" | "review", force = false, place: NotionPlace | null = null): Promise<void> {
    const automatic = action === "auto";
    await this.queue.add(async () => {
      if (automatic && !this.notes.isKeptSynced(note)) return;
      const before = this.statusOf(note);
      if (!automatic) this.setStatus(note, { kind: "working", text: action === "pull" ? "Pulling from Notion" : action === "review" ? "Comparing with Notion" : "Pushing to Notion" });
      try {
        const result = action === "create" && place ? await this.engine.create(note, place)
          : await this.engine.sync(note, action === "review" || action === "create" ? "auto" : action, force);
        if (result.kind !== "ask") {
          this.setStatus(note, { kind: "idle" });
          if (result.altered?.length) {
            const first = result.altered[0].split("\n")[0].slice(0, 80);
            new Notice(`${note.basename}: pushed, but Notion saved ${result.altered.length === 1 ? "one part" : `${result.altered.length} parts`} differently, starting at "${first}". Check the page before pulling.`, 12_000);
          } else if (!automatic) new Notice({ unchanged: "Already in sync with Notion.", pushed: "Pushed to Notion.", pulled: "Pulled from Notion.", created: "Created the Notion page and linked it to this note." }[result.kind]);
          return;
        }
        const text = ASK_STATUS[result.reason];
        this.setStatus(note, { kind: "ask", text });
        if (!automatic) this.compare(note, result);
        else if (before.kind !== "ask" || before.text !== text) new Notice(`${note.basename}: ${text.toLowerCase()}. Open the note to choose a version.`);
      } catch (error) {
        const text = explain(error);
        this.setStatus(note, { kind: "error", text });
        // Automatic checks repeat, so report each problem once.
        if (!automatic || before.kind !== "error" || before.text !== text) new Notice(automatic ? `${note.basename}: ${text}` : text);
      }
    });
  }

  private compare(note: TFile, ask: Ask): void {
    new CompareDialog(this.app, {
      title: ASK_STATUS[ask.reason],
      message: ASK_MESSAGE[ask.reason],
      difference: ask.difference,
      choose: (keep) => void this.run(note, keep === "note" ? "push" : "pull", true)
    }).open();
  }
}
