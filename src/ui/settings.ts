// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
import { PluginSettingTab, SettingGroup, requireApiVersion, type App, type Setting, type SettingDefinition, type SettingDefinitionGroup } from "obsidian";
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

/** The settings that are plain choices. Everything else on the page is drawn by hand. */
type Choice = "checkSeconds" | "askBefore" | "showBar";
type Row = SettingDefinition<Choice>;
interface Section extends SettingDefinitionGroup<Choice> { items: Row[] }

/**
 * Obsidian 1.13 and later draws this page from getSettingDefinitions(), which also makes it searchable, and never calls
 * display(). Older versions call display(), which draws the same definitions, so there is one description of the page.
 *
 * Obsidian keeps the definitions and draws them again later, so anything that can change is read inside render().
 */
export class PageSyncSettingTab extends PluginSettingTab {
  private checks = 0;
  private replacingToken = false;
  private tokenRow: Setting | null = null;
  private accessRow: Setting | null = null;
  private shareGuide: HTMLDetailsElement | null = null;

  constructor(app: App, private readonly plugin: MonomindSyncPlugin) { super(app, plugin); }

  getSettingDefinitions(): Section[] {
    const { plugin } = this;
    return [
      {
        type: "group", id: "intro",
        items: [this.block("Introduction", (el) => {
          el.createEl("p", { text: "Send single notes to Notion, bring pages back, or keep the two in sync. Connect Notion once with the steps below. After that, the controls are at the top of each note." });
        })]
      },
      {
        type: "group", heading: "Step 1: create a connection in Notion",
        items: [
          {
            name: "Open Notion's connections page",
            desc: "A connection is Notion's name for the key that lets this plugin in. It's free, and you make it once.",
            render: (setting) => {
              setting.addButton((button) => {
                button.setButtonText("Open Notion").onClick(() => window.open(CONNECTIONS_PAGE));
                if (!plugin.hasToken()) button.setCta();
              });
            }
          },
          this.guide("How to create it", (create) => {
            this.steps(create, [
              "On the page that opens, find **Build** in the sidebar and choose **Internal connections**.",
              "Choose **Create a new connection**. Name it **Obsidian** and pick the workspace you want to sync with.",
              "Open the connection's **Configuration** tab. Check that it can **read**, **update** and **insert** content.",
              "On the same tab, copy the token. It works like a password, so don't share it."
            ]);
            const owner = create.createEl("p", { text: "Notion only lets workspace owners create connections. If you don't own the workspace, ask an owner to do this step. " });
            owner.createEl("a", { text: "Read Notion's own guide", href: NOTION_GUIDE });
          })
        ]
      },
      {
        type: "group", heading: "Step 2: save the token",
        items: [{ name: "Notion token", aliases: ["Connect to Notion", "Secret", "Replace token"], render: (setting) => this.drawToken(setting) }]
      },
      {
        type: "group", heading: "Step 3: choose what the plugin can see",
        items: [
          { name: "Share pages or databases with your connection", aliases: ["Access", "Check again"], render: (setting) => this.drawAccess(setting) },
          this.guide("How to share", (share) => {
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
            // This row is the last one that the check reports to.
            if (plugin.hasToken()) void this.check(share);
          })
        ]
      },
      {
        type: "group", heading: "Step 4: decide where new pages go (optional)",
        items: [
          { name: "Default place for new pages", aliases: ["Parent page", "Database", "Destination", "Ask me each time"], render: (setting) => this.drawPlace(setting) },
          this.block("About new pages", (el) => {
            el.createEl("p", { cls: "setting-item-description", text: "This only affects new pages, and you can still pick another place for a note with Push elsewhere. Notes that already have a Notion page stay linked to it." });
          })
        ]
      },
      {
        type: "group", heading: "Using the bar on a note",
        items: [this.block("What the buttons do", (el) => {
          const uses = el.createEl("ul", { cls: "monomind-sync-for-notion-steps" });
          for (const line of [
            "**Push to Notion** creates a Notion page from the note and links the two.",
            "**Link to page** connects the note to a page you already have.",
            "**Push** sends the note's changes to Notion. **Pull** shows what changed in Notion, then brings it into the note.",
            "**Keep synced** does both for that note automatically. It asks you first if text was removed or replaced in Notion, or if both sides changed."
          ]) this.rich(uses.createEl("li"), line);
        })]
      },
      {
        type: "group", heading: "Preferences",
        items: [
          {
            name: "Look for changes in Notion",
            desc: "How often to check the pages of notes that have Keep synced turned on. Your own edits in Obsidian go to Notion a few seconds after you stop typing. Both only happen while Obsidian is open.",
            control: { type: "dropdown", key: "checkSeconds", options: { "30": "Every 30 seconds", "60": "Every minute", "300": "Every 5 minutes", "900": "Every 15 minutes" } }
          },
          {
            name: "Show me Notion's changes first",
            desc: "For notes with Keep synced turned on. The bar shows how many lines were added and removed, and the note stays as it is until you accept. Changes that come in without asking can still be seen from the bar.",
            control: { type: "dropdown", key: "askBefore", options: { removed: "When text was removed or replaced", always: "For every change", never: "Never, sync right away" } }
          },
          {
            name: "Show the bar on",
            desc: "If you hide it on notes that aren't in Notion yet, you can still push them from the command palette or the file menu.",
            control: { type: "dropdown", key: "showBar", options: { all: "Every note", linked: "Notes linked to Notion" } }
          }
        ]
      },
      {
        // These are the program's Appropriate Legal Notices. See NOTICE before changing them.
        type: "group", heading: "About",
        items: [{
          name: "Monomind Sync for Notion",
          desc: "Copyright © 2026 Monomind. Free software under the GNU General Public License, version 3, with no warranty. You may share and change it under that license. Copies and modified versions must keep this credit to Monomind."
        }]
      }
    ];
  }

  /** The value a dropdown shows. Dropdowns only hold text. */
  getControlValue(key: string): string { return String(this.plugin.settings[key as Choice]); }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const { plugin } = this;
    const chosen = String(value);
    if (key === "checkSeconds") plugin.settings.checkSeconds = Number(chosen);
    else if (key === "askBefore") plugin.settings.askBefore = chosen as AskPolicy;
    else if (key === "showBar") plugin.settings.showBar = chosen === "linked" ? "linked" : "all";
    else return;
    await plugin.saveSettings();
    if (key === "checkSeconds") plugin.scheduleChecks();
    if (key === "showBar") plugin.refreshBars();
  }

  /** Only called by Obsidian versions before 1.13. */
  display(): void { this.drawForOlderVersions(); }

  private drawForOlderVersions(): void {
    this.containerEl.empty();
    for (const section of this.getSettingDefinitions()) {
      const group = new SettingGroup(this.containerEl);
      if (section.heading) group.setHeading(section.heading);
      for (const row of section.items) group.addSetting((setting) => {
        setting.setName(row.name).setDesc(row.desc ?? "");
        if (row.render) row.render(setting, group);
        const control = row.control;
        if (control?.type === "dropdown") setting.addDropdown((dropdown) => dropdown
          .addOptions(control.options)
          .setValue(this.getControlValue(control.key))
          .onChange((value) => void this.setControlValue(control.key, value)));
      });
    }
  }

  private redraw(): void {
    if (requireApiVersion("1.13.0")) this.update(); else this.drawForOlderVersions();
  }

  private drawToken(setting: Setting): void {
    this.tokenRow = setting;
    if (this.plugin.hasToken() && !this.replacingToken) {
      this.report(setting.setName("Token saved"), "");
      setting.addButton((button) => button.setButtonText("Replace token").onClick(() => { this.replacingToken = true; this.redraw(); }));
      return;
    }
    this.report(setting.setName("Paste the token here"), "Obsidian keeps it in its secret storage, not in your vault.");
    let value = "";
    const save = (): void => { if (value.trim()) void this.saveToken(value.trim()); };
    setting.addText((text) => {
      text.setPlaceholder("Paste your token").onChange((next) => { value = next; });
      text.inputEl.type = "password";
      text.inputEl.setAttribute("aria-label", "Notion token");
      text.inputEl.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.isComposing) save(); });
    });
    setting.addButton((button) => button.setButtonText("Save").onClick(save));
    if (this.plugin.hasToken()) setting.addButton((button) => button.setButtonText("Cancel").onClick(() => { this.replacingToken = false; this.redraw(); }));
  }

  private drawAccess(setting: Setting): void {
    this.accessRow = setting;
    const connected = this.plugin.hasToken();
    this.report(setting, connected ? "" : "A new connection can't see anything in Notion until you share something with it. Finish step 2 first.");
    if (connected) setting.addButton((button) => button.setButtonText("Check again").onClick(() => void this.check()));
  }

  private drawPlace(setting: Setting): void {
    const { plugin } = this;
    const place = plugin.settings.defaultPlace;
    setting
      .setName(place ? `New pages go into "${place.title || "Untitled"}"` : "Ask me each time")
      .setDesc(place?.kind === "database"
        ? "Each note you push for the first time becomes a new page in this database. The note's name fills the title, and you can fill in the other properties in Notion."
        : place ? "Each note you push for the first time becomes a new page inside this one."
          : "When you push a note for the first time, you choose a page or database for it. If you always use the same one, set it here to skip the question.");
    if (place) setting.addButton((button) => button.setButtonText("Ask me each time").onClick(() => void this.savePlace(null)));
    setting.addButton((button) => button.setButtonText(place ? "Change" : "Choose a place").setDisabled(!plugin.hasToken()).onClick(() =>
      new PlacePicker(this.app, plugin.client, "Where should new pages go?", (next) => void this.savePlace(next)).open()));
  }

  hide(): void { this.checks += 1; this.replacingToken = false; }

  /** Tests the token, then lists what it can reach, and says what to do about any problem. */
  private async check(share = this.shareGuide): Promise<void> {
    const { tokenRow: token, accessRow: access } = this;
    if (!token || !access) return;
    this.shareGuide = share;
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
      if (share) share.open = !places.length;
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
    this.redraw();
  }

  private async savePlace(place: NotionPlace | null): Promise<void> {
    this.plugin.settings.defaultPlace = place;
    await this.plugin.saveSettings();
    this.plugin.refreshBars();
    this.redraw();
  }

  /** A row that holds text of its own instead of a name and a control. */
  private block(name: string, fill: (el: HTMLElement) => void, searchable = false): Row {
    return {
      name, searchable,
      render: (setting) => {
        // Obsidian reuses the row when it draws the page again, so what was added has to be taken out.
        const el = setting.settingEl.createDiv({ cls: "monomind-sync-for-notion-block" });
        setting.settingEl.addClass("monomind-sync-for-notion-wide");
        fill(el);
        return () => { el.remove(); setting.settingEl.removeClass("monomind-sync-for-notion-wide"); };
      }
    };
  }

  /** Instructions that are open until a token is saved. */
  private guide(summary: string, fill: (details: HTMLDetailsElement) => void): Row {
    return this.block(summary, (el) => {
      const details = el.createEl("details", { cls: "monomind-sync-for-notion-guide" });
      details.open = !this.plugin.hasToken();
      details.createEl("summary", { text: summary });
      fill(details);
    }, true);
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
