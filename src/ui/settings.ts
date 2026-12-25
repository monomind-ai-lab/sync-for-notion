// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
import { PluginSettingTab, SecretComponent, Setting, type App } from "obsidian";
import { parsePageId } from "../notion/client";
import type MonomindSyncPlugin from "../main";
import type { SyncRecord } from "../sync/engine";

export interface PluginSettings {
  /** Name of the secret that holds the token, not the token itself. */
  tokenSecret: string;
  parentPage: string;
  checkSeconds: number;
  showBar: "all" | "linked";
  records: Record<string, SyncRecord>;
}

export const DEFAULT_SETTINGS: PluginSettings = { tokenSecret: "", parentPage: "", checkSeconds: 60, showBar: "all", records: {} };

export class PageSyncSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: MonomindSyncPlugin) { super(app, plugin); }

  display(): void {
    const { containerEl, plugin } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Notion token")
      .setDesc("Create an internal connection at notion.so/profile/integrations, then save its token here. Obsidian keeps it in secret storage, outside your vault.")
      .addComponent((element) => new SecretComponent(this.app, element)
        .setValue(plugin.settings.tokenSecret)
        .onChange((value) => { plugin.settings.tokenSecret = value ?? ""; void plugin.saveSettings(); }));

    const parentHelp = "Notes you push for the first time are created inside this Notion page. Add your connection to it from the page's ••• menu.";
    const parent = new Setting(containerEl)
      .setName("Parent page for new pages")
      .setDesc(parentHelp)
      .addText((text) => text
        .setPlaceholder("https://www.notion.so/...")
        .setValue(plugin.settings.parentPage)
        .onChange((value) => {
          plugin.settings.parentPage = value.trim();
          void plugin.saveSettings();
          parent.setDesc(value.trim() && !parsePageId(value) ? "This is not a Notion page link. In Notion, choose Share, then Copy link." : parentHelp);
        }));

    const check = new Setting(containerEl)
      .setName("Check the connection")
      .setDesc("Tests the token and the parent page.")
      .addButton((button) => button.setButtonText("Check").onClick(async () => {
        button.setDisabled(true);
        check.setDesc("Checking…");
        check.setDesc(await plugin.checkConnection());
        button.setDisabled(false);
      }));

    new Setting(containerEl)
      .setName("Check Notion for changes")
      .setDesc("How often notes with keep synced turned on look for edits made in Notion. Only runs while Obsidian is open.")
      .addDropdown((dropdown) => dropdown
        .addOptions({ "30": "Every 30 seconds", "60": "Every minute", "300": "Every 5 minutes", "900": "Every 15 minutes" })
        .setValue(String(plugin.settings.checkSeconds))
        .onChange((value) => { plugin.settings.checkSeconds = Number(value); void plugin.saveSettings(); plugin.scheduleChecks(); }));

    new Setting(containerEl)
      .setName("Show the sync bar on")
      .addDropdown((dropdown) => dropdown
        .addOptions({ all: "Every note", linked: "Notes linked to Notion" })
        .setValue(plugin.settings.showBar)
        .onChange((value) => { plugin.settings.showBar = value === "linked" ? "linked" : "all"; void plugin.saveSettings(); plugin.refreshBars(); }));

    // These are the program's Appropriate Legal Notices. See NOTICE before changing them.
    new Setting(containerEl).setName("About").setHeading();
    new Setting(containerEl)
      .setName("Monomind Sync for Notion")
      .setDesc("Copyright © 2026 Monomind. Free software under the GNU General Public License, version 3, with no warranty. You may share and change it under that license. Copies and modified versions must keep this credit to Monomind.");
  }
}
