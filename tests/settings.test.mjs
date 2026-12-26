import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./load.mjs";

const secrets = {};
const app = { secretStorage: { setSecret: (name, value) => { secrets[name] = value; } } };
const { PageSyncSettingTab, DEFAULT_SETTINGS } = await load("src/ui/settings.ts", {
  PluginSettingTab: class { constructor(app) { this.app = app; } update() { this.updates = (this.updates ?? 0) + 1; } },
  SuggestModal: class {}, Modal: class {}, FuzzySuggestModal: class {},
  requireApiVersion: () => true
});

function open() {
  const calls = [];
  const settings = structuredClone(DEFAULT_SETTINGS);
  const plugin = { settings, calls, hasToken: () => false, saveSettings: async () => { calls.push("save"); }, scheduleChecks: () => calls.push("checks"), refreshBars: () => calls.push("bars") };
  return { tab: new PageSyncSettingTab(app, plugin), plugin };
}
const rows = (tab) => tab.getSettingDefinitions().flatMap((section) => section.items);

test("Obsidian's search can find each setting, and only settings", () => {
  const found = rows(open().tab).filter((row) => row.searchable !== false).map((row) => row.name);
  for (const name of ["Notion token", "Share pages or databases with your connection", "Default place for new pages", "Look for changes in Notion", "Show me Notion's changes first", "Show the bar on"]) assert.ok(found.includes(name), name);
  assert.equal(new Set(found).size, found.length);
});

test("each dropdown shows its saved value as one of its options", () => {
  const { tab } = open();
  const choices = rows(tab).filter((row) => row.control);
  assert.equal(choices.length, 3);
  for (const { control } of choices) assert.ok(Object.hasOwn(control.options, tab.getControlValue(control.key)), control.key);
});

test("changing a dropdown saves it in the form the plugin uses", async () => {
  const { tab, plugin } = open();
  await tab.setControlValue("checkSeconds", "300");
  await tab.setControlValue("showBar", "linked");
  await tab.setControlValue("askBefore", "always");
  await tab.setControlValue("records", "x");
  assert.equal(plugin.settings.checkSeconds, 300);
  assert.equal(plugin.settings.showBar, "linked");
  assert.equal(plugin.settings.askBefore, "always");
  assert.deepEqual(plugin.settings.records, {});
  assert.deepEqual(plugin.calls, ["save", "checks", "save", "bars", "save"]);
});

test("the token goes to secret storage and never into the settings file", async () => {
  const { tab, plugin } = open();
  await tab.saveToken("ntn_example");
  assert.deepEqual(Object.values(secrets), ["ntn_example"]);
  assert.ok(!JSON.stringify(plugin.settings).includes("ntn_example"));
  assert.equal(tab.updates, 1);
});
