// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
import { PluginSettingTab, Setting, type App } from "obsidian";
import type { NotionPlace } from "../notion/client";
import type MonomindSyncPlugin from "../main";
import type { AskPolicy, SyncRecord } from "../sync/engine";
import { explain } from "./errors";
import { PlacePicker } from "./places";

export interface PluginSettings {
  /** Name of the secret that holds the token, not the token itself. */
  tokenSecret: string;
  /** Where new pages go. When empty, the user is asked each time. */
  defaultPlace: NotionPlace | null;
  checkSeconds: number;
  /** Which changes from Notion a kept-synced note waits with until the user has seen them. */
  askBefore: AskPolicy;
  showBar: "all" | "linked";
  records: Record<string, SyncRecord>;
}

export const DEFAULT_SETTINGS: PluginSettings = { tokenSecret: "", defaultPlace: null, checkSeconds: 60, askBefore: "removed", showBar: "all", records: {} };

const CONNECTIONS_PAGE = "https://app.notion.com/developers/connections";
const NOTION_GUIDE = "https://developers.notion.com/guides/get-started/internal-connections";
const TOKEN_SECRET = "monomind-sync-for-notion-token";
const NAMES_SHOWN = 4;

type Tone = "plain" | "good" | "bad";

export class PageSyncSettingTab extends PluginSettingTab {
  private checks = 0;
  private replacingToken = false;

  constructor(app: App, private readonly plugin: MonomindSyncPlugin) { super(app, plugin); }

  display(): void {
    const { containerEl, plugin } = this;
    const connected = plugin.hasToken();
    containerEl.empty();
    containerEl.createEl("p", { text: "Send single notes to Notion, bring pages back, or keep the two in sync. Connect Notion once with the steps below. After that, the controls are at the top of each note." });

    // Step 1
    new Setting(containerEl).setName("Step 1: create a connection in Notion").setHeading();
    new Setting(containerEl)
      .setName("Open Notion's connections page")
      .setDesc("A connection is Notion's name for the key that lets this plugin in. It's free, and you make it once.")
      .addButton((button) => {
        button.setButtonText("Open Notion").onClick(() => window.open(CONNECTIONS_PAGE));
        if (!connected) button.setCta();
      });
    const create = this.guide("How to create it", !connected);
    this.steps(create, [
      "On the page that opens, find **Build** in the sidebar and choose **Internal connections**.",
      "Choose **Create a new connection**. Name it **Obsidian** and pick the workspace you want to sync with.",
      "Open the connection's **Configuration** tab. Check that it can **read**, **update** and **insert** content.",
      "On the same tab, copy the token. It works like a password, so don't share it."
    ]);
    const owner = create.createEl("p", { text: "Notion only lets workspace owners create connections. If you don't own the workspace, ask an owner to do this step. " });
    owner.createEl("a", { text: "Read Notion's own guide", href: NOTION_GUIDE });

    // Step 2
    new Setting(containerEl).setName("Step 2: save the token").setHeading();
    const token = new Setting(containerEl).setName(connected && !this.replacingToken ? "Token saved" : "Paste the token here");
    if (connected && !this.replacingToken) {
      token.addButton((button) => button.setButtonText("Replace token").onClick(() => { this.replacingToken = true; this.display(); }));
    } else {
      token.setDesc("Obsidian keeps it in its secret storage, not in your vault.");
      let value = "";
      const save = (): void => { if (value.trim()) void this.saveToken(value.trim()); };
      token.addText((text) => {
        text.setPlaceholder("Paste your token").onChange((next) => { value = next; });
        text.inputEl.type = "password";
        text.inputEl.setAttribute("aria-label", "Notion token");
        text.inputEl.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.isComposing) save(); });
      });
      token.addButton((button) => button.setButtonText("Save").onClick(save));
      if (connected) token.addButton((button) => button.setButtonText("Cancel").onClick(() => { this.replacingToken = false; this.display(); }));
    }

    // Step 3
    new Setting(containerEl).setName("Step 3: choose what the plugin can see").setHeading();
    const access = new Setting(containerEl)
      .setName("Share pages or databases with your connection")
      .setDesc(connected ? "" : "A new connection can't see anything in Notion until you share something with it. Finish step 2 first.");
    if (connected) access.addButton((button) => button.setButtonText("Check again").onClick(() => void this.check(token, access, share)));
    const share = this.guide("How to share", !connected);
    share.createEl("p", { text: "To share one page or database:" });
    this.steps(share, [
      "Open it in Notion and choose **•••** at the top right.",
      "Choose **Connections**, then **Add connection**.",
      "Search for the name from step 1, such as **Obsidian**, select it and confirm."
    ]);
    share.createEl("p", { text: "To share several at once:" });
    this.steps(share, [
      "Go back to your connection on Notion's connections page and open its **Content access** tab.",
      "Choose **Edit access**, then select the pages and databases."
    ]);
    share.createEl("p", { text: "Sharing a page also shares everything inside it, so one top-level page can be enough. If a page only shows a linked view of a database, share the original database." });

    // Step 4
    new Setting(containerEl).setName("Step 4: decide where new pages go (optional)").setHeading();
    const place = plugin.settings.defaultPlace;
    const target = new Setting(containerEl)
      .setName(place ? `New pages go into "${place.title || "Untitled"}"` : "Ask me each time")
      .setDesc(place?.kind === "database"
        ? "Each note you push for the first time becomes a new page in this database. The note's name fills the title, and you can fill in the other properties in Notion."
        : place ? "Each note you push for the first time becomes a new page inside this one."
          : "When you push a note for the first time, you choose a page or database for it. If you always use the same one, set it here to skip the question.");
    if (place) target.addButton((button) => button.setButtonText("Ask me each time").onClick(() => void this.savePlace(null)));
    target.addButton((button) => button.setButtonText(place ? "Change" : "Choose a place").setDisabled(!connected).onClick(() =>
      new PlacePicker(this.app, plugin.client, "Where should new pages go?", (next) => void this.savePlace(next)).open()));
    containerEl.createEl("p", { cls: "setting-item-description", text: "This only affects new pages, and you can still pick another place for a note with Push elsewhere. Notes that already have a Notion page stay linked to it." });

    new Setting(containerEl).setName("Using the bar on a note").setHeading();
    const uses = containerEl.createEl("ul", { cls: "monomind-sync-for-notion-steps" });
    for (const line of [
      "**Push to Notion** creates a Notion page from the note and links the two.",
      "**Link to page** connects the note to a page you already have.",
      "**Push** sends the note's changes to Notion. **Pull** shows what changed in Notion, then brings it into the note.",
      "**Keep synced** does both for that note automatically. It asks you first if text was removed or replaced in Notion, or if both sides changed."
    ]) this.rich(uses.createEl("li"), line);

    new Setting(containerEl).setName("Preferences").setHeading();
    new Setting(containerEl)
      .setName("Look for changes in Notion")
      .setDesc("How often to check the pages of notes that have Keep synced turned on. Your own edits in Obsidian go to Notion a few seconds after you stop typing. Both only happen while Obsidian is open.")
      .addDropdown((dropdown) => dropdown
        .addOptions({ "30": "Every 30 seconds", "60": "Every minute", "300": "Every 5 minutes", "900": "Every 15 minutes" })
        .setValue(String(plugin.settings.checkSeconds))
        .onChange((value) => { plugin.settings.checkSeconds = Number(value); void plugin.saveSettings(); plugin.scheduleChecks(); }));
    new Setting(containerEl)
      .setName("Show me Notion's changes first")
      .setDesc("For notes with Keep synced turned on. The bar shows how many lines were added and removed, and the note stays as it is until you accept. Changes that come in without asking can still be seen from the bar.")
      .addDropdown((dropdown) => dropdown
        .addOptions({ removed: "When text was removed or replaced", always: "For every change", never: "Never, sync right away" })
        .setValue(plugin.settings.askBefore)
        .onChange((value) => { plugin.settings.askBefore = value as AskPolicy; void plugin.saveSettings(); }));
    new Setting(containerEl)
      .setName("Show the bar on")
      .setDesc("If you hide it on notes that aren't in Notion yet, you can still push them from the command palette or the file menu.")
      .addDropdown((dropdown) => dropdown
        .addOptions({ all: "Every note", linked: "Notes linked to Notion" })
        .setValue(plugin.settings.showBar)
        .onChange((value) => { plugin.settings.showBar = value === "linked" ? "linked" : "all"; void plugin.saveSettings(); plugin.refreshBars(); }));

    // These are the program's Appropriate Legal Notices. See NOTICE before changing them.
    new Setting(containerEl).setName("About").setHeading();
    new Setting(containerEl)
      .setName("Monomind Sync for Notion")
      .setDesc("Copyright © 2026 Monomind. Free software under the GNU General Public License, version 3, with no warranty. You may share and change it under that license. Copies and modified versions must keep this credit to Monomind.");

    if (connected) void this.check(token, access, share);
  }

  hide(): void { this.checks += 1; this.replacingToken = false; }

  /** Tests the token, then lists what it can reach, and says what to do about any problem. */
  private async check(token: Setting, access: Setting, share: HTMLDetailsElement): Promise<void> {
    const turn = ++this.checks;
    this.report(token, "Checking the token…");
    this.report(access, "Checking what the plugin can see…");
    try {
      const { name, workspace } = await this.plugin.client.getConnection();
      if (turn !== this.checks) return;
      this.report(token, `Connected${workspace ? ` to ${workspace}` : ""}${name ? ` as "${name}"` : ""}.`, "good");
    } catch (error) {
      if (turn !== this.checks) return;
      this.report(token, explain(error), "bad");
      this.report(access, "This can be checked once the token works.");
      return;
    }
    try {
      const places = await this.plugin.client.findPlaces();
      if (turn !== this.checks) return;
      share.open = !places.length;
      if (!places.length) { this.report(access, "The plugin can't see anything yet. Share a page or database as shown below, then check again.", "bad"); return; }
      const names = places.slice(0, NAMES_SHOWN).map((place) => `"${place.title || "Untitled"}"`).join(", ");
      this.report(access, `The plugin can see ${names}${places.length > NAMES_SHOWN ? " and more" : ""}.`, "good");
    } catch (error) {
      if (turn === this.checks) this.report(access, explain(error), "bad");
    }
  }

  private report(setting: Setting, text: string, tone: Tone = "plain"): void {
    setting.setDesc(text);
    setting.descEl.toggleClass("monomind-sync-for-notion-good", tone === "good");
    setting.descEl.toggleClass("monomind-sync-for-notion-problem", tone === "bad");
  }

  private async saveToken(value: string): Promise<void> {
    this.app.secretStorage.setSecret(TOKEN_SECRET, value);
    this.plugin.settings.tokenSecret = TOKEN_SECRET;
    this.replacingToken = false;
    await this.plugin.saveSettings();
    this.display();
  }

  private async savePlace(place: NotionPlace | null): Promise<void> {
    this.plugin.settings.defaultPlace = place;
    await this.plugin.saveSettings();
    this.plugin.refreshBars();
    this.display();
  }

  private guide(summary: string, open: boolean): HTMLDetailsElement {
    const details = this.containerEl.createEl("details", { cls: "monomind-sync-for-notion-guide" });
    details.open = open;
    details.createEl("summary", { text: summary });
    return details;
  }

  private steps(parent: HTMLElement, lines: string[]): void {
    const list = parent.createEl("ol", { cls: "monomind-sync-for-notion-steps" });
    for (const line of lines) this.rich(list.createEl("li"), line);
  }

  /** Shows **text** in bold. */
  private rich(element: HTMLElement, line: string): void {
    line.split("**").forEach((part, index) => { if (index % 2) element.createEl("strong", { text: part }); else element.appendText(part); });
  }
}
