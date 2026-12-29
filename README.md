![Monomind Sync for Notion: one note, two workspaces](docs/cover.png)

# Monomind Sync for Notion

Sync single Obsidian notes with Notion pages, when you want to. Push a note to Notion, pull it back, or keep the two in sync. Nothing happens to a note until you choose it, and there is no vault-wide sync.

Made by **[monomind](https://monomind.one)**. Free and open source. [More plugins from us](https://obsidian.monomind.one).

## What it does

A small bar at the top of each note has the controls:

- **Push** sends the note to its Notion page. The first push creates the page.
- **Pull** shows what changed in Notion, with plus and minus lines, and brings it into the note once you agree.
- **Keep synced** watches this one note and its page, and carries later edits both ways while Obsidian is open. If text was removed or replaced in Notion, the bar shows how many lines, and your note stays as it is until you accept. You can change when it asks in the settings.
- **Link to page** connects a note to a page you already have. The command **Pull a Notion page into a new note** starts from the Notion side.

You can also right-click any note in the file explorer to push, pull or link it. To push several notes at once, select them first and right-click the selection.

Only the parts that changed are edited, so the rest of your note keeps its exact formatting. Notion often writes the same thing differently, such as `*` instead of `_` for italics. The plugin doesn't count that as a change, so the plus and minus lines show only what someone edited. If both sides changed since the last sync, the plugin shows you the differences and asks which version to keep. It saves a copy of the version you replace in the `backups` folder inside the plugin's own folder, and keeps the latest 50.

If you delete the page in Notion, your note stays as it is. The bar tells you that the page is in Notion's trash or can't be found, and lets you create a new page or unlink the note. Deleting a note in Obsidian doesn't delete its Notion page either.

## Setup

You need Obsidian 1.11.4 or later on a computer, and a Notion account.

The plugin's settings walk you through these steps:

1. Open [Notion's connections page](https://app.notion.com/developers/connections). Under **Build**, choose **Internal connections**, then **Create a new connection**. Only workspace owners can do this.
2. In the connection's **Configuration** tab, check that it can read, update and insert content, and copy the token. In Obsidian, open **Settings → Monomind Sync for Notion**, paste it and choose **Save**.
3. Share what you want to sync. In Notion, open a page or database, choose **••• → Connections → Add connection**, and pick your connection. Everything inside a shared page is shared too.
4. Open a note and choose **Push to Notion**. Search for the page or database it should go into, or paste its link.

If your new pages always go to the same place, set it as the default in the settings. You can still choose **Push elsewhere** for a single note.

A note pushed into a database becomes a page there. Its name fills the title, and the other properties are left for you to fill in.

## What syncs

Formatting is converted both ways, whether you push, pull or keep a note synced.

| Obsidian | Notion |
| --- | --- |
| Headings, lists, tasks, quotes, tables, links | The same |
| Bold, italic, strikethrough, highlights, underline | The same |
| Mermaid charts, code, math | Mermaid and code blocks, equations |
| Callouts, also nested ones | Callouts with a matching icon and color |
| `> [!toggle]- Title` or `<details>` | Toggles and toggle headings |
| `> [!columns]` holding `> > [!column]` | Columns, shown side by side in Obsidian |
| `![](YouTube link)`, `<iframe>` | Videos and embeds |
| Images on their own line | Images |
| Colored text | Text and background colors |

Some things only exist on one side:

- Wikilinks, note embeds, tags and footnotes appear in Notion as plain text, such as `[[Roadmap]]`, and keep working in Obsidian.
- Comments (`%% like this %%`) on their own lines stay in your note and are not sent.
- Code in a language Notion doesn't know, such as `dataview`, is sent as plain text. Your note keeps its language.
- Bookmarks, child pages and databases become links in your note. Uploaded PDFs and other files stay in Notion and appear as tags.
- If you edit a colored Notion table in Obsidian, its colors and column widths are lost. Tables you don't edit keep them.
- Headings 5 and 6 become heading 4 in Notion.
- The note's properties are not sent to Notion. The plugin adds two of its own: `notion_page` and `notion_keep_synced`.
- Pictures from your vault inside a sentence, list or callout stay as text.
- Mobile is not supported yet.

## Network use and privacy

The plugin talks to Notion's servers (`api.notion.com`, and the file addresses Notion gives out for images) to read and write the pages you link, and to check whether the page of a note you have open was changed or deleted. It has no servers of its own, no telemetry and no ads. Your token is kept in Obsidian's secret storage, not in your vault.

Notion's own terms apply to what you store there. This project is not affiliated with Notion or Obsidian.

## License and credit

Copyright © 2026 Monomind. Released as source-available under the [PolyForm Shield License 1.0.0](LICENSE): the source is viewable here, non-competing use and modification are permitted, and competing products may not reuse or rebrand it. The [NOTICE](NOTICE) credit request still applies as a courtesy.

Versions tagged 0.5.5 and earlier were published under GPL-3.0 (with the section 7(b) notice term). Those tagged versions remain available under GPL-3.0 — you can build on them under its terms, as long as you keep that license and pass it on.

If you build on the older GPL-3.0 versions, please also name Monomind and link to this repository in your README or on your website. This is a request, not a license condition.

## Thanks

To [LLM Wiki Sync](https://github.com/jiho-0629/llm-wiki-sync) by jiho-0629, whose work showed how useful careful syncing between Obsidian and Notion can be. This plugin is separate code.

## Development
![Monomind Sync for Notion: one note, two workspaces](docs/cover.png)

# Monomind Sync for Notion

Sync single Obsidian notes with Notion pages, when you want to. Push a note to Notion, pull it back, or keep the two in sync. Nothing happens to a note until you choose it, and there is no vault-wide sync.

Made by **[monomind](https://monomind.one)**. Free and open source. [More plugins from us](https://obsidian.monomind.one).

## What it does

A small bar at the top of each note has the controls:

- **Push** sends the note to its Notion page. The first push creates the page.
- **Pull** shows what changed in Notion, with plus and minus lines, and brings it into the note once you agree.
- **Keep synced** watches this one note and its page, and carries later edits both ways while Obsidian is open. If text was removed or replaced in Notion, the bar shows how many lines, and your note stays as it is until you accept. You can change when it asks in the settings.
- **Link to page** connects a note to a page you already have. The command **Pull a Notion page into a new note** starts from the Notion side.

You can also right-click any note in the file explorer to push, pull or link it. To push several notes at once, select them first and right-click the selection.

Only the parts that changed are edited, so the rest of your note keeps its exact formatting. Notion often writes the same thing differently, such as `*` instead of `_` for italics. The plugin doesn't count that as a change, so the plus and minus lines show only what someone edited. If both sides changed since the last sync, the plugin shows you the differences and asks which version to keep. It saves a copy of the version you replace in the `backups` folder inside the plugin's own folder, and keeps the latest 50.

If you delete the page in Notion, your note stays as it is. The bar tells you that the page is in Notion's trash or can't be found, and lets you create a new page or unlink the note. Deleting a note in Obsidian doesn't delete its Notion page either.

## Setup

You need Obsidian 1.11.4 or later on a computer, and a Notion account.

The plugin's settings walk you through these steps:

1. Open [Notion's connections page](https://app.notion.com/developers/connections). Under **Build**, choose **Internal connections**, then **Create a new connection**. Only workspace owners can do this.
2. In the connection's **Configuration** tab, check that it can read, update and insert content, and copy the token. In Obsidian, open **Settings → Monomind Sync for Notion**, paste it and choose **Save**.
3. Share what you want to sync. In Notion, open a page or database, choose **••• → Connections → Add connection**, and pick your connection. Everything inside a shared page is shared too.
4. Open a note and choose **Push to Notion**. Search for the page or database it should go into, or paste its link.

If your new pages always go to the same place, set it as the default in the settings. You can still choose **Push elsewhere** for a single note.

A note pushed into a database becomes a page there. Its name fills the title, and the other properties are left for you to fill in.

## What syncs

Formatting is converted both ways, whether you push, pull or keep a note synced.

| Obsidian | Notion |
| --- | --- |
| Headings, lists, tasks, quotes, tables, links | The same |
| Bold, italic, strikethrough, highlights, underline | The same |
| Mermaid charts, code, math | Mermaid and code blocks, equations |
| Callouts, also nested ones | Callouts with a matching icon and color |
| `> [!toggle]- Title` or `<details>` | Toggles and toggle headings |
| `> [!columns]` holding `> > [!column]` | Columns, shown side by side in Obsidian |
| `![](YouTube link)`, `<iframe>` | Videos and embeds |
| Images on their own line | Images |
| Colored text | Text and background colors |

Some things only exist on one side:

- Wikilinks, note embeds, tags and footnotes appear in Notion as plain text, such as `[[Roadmap]]`, and keep working in Obsidian.
- Comments (`%% like this %%`) on their own lines stay in your note and are not sent.
- Code in a language Notion doesn't know, such as `dataview`, is sent as plain text. Your note keeps its language.
- Bookmarks, child pages and databases become links in your note. Uploaded PDFs and other files stay in Notion and appear as tags.
- If you edit a colored Notion table in Obsidian, its colors and column widths are lost. Tables you don't edit keep them.
- Headings 5 and 6 become heading 4 in Notion.
- The note's properties are not sent to Notion. The plugin adds two of its own: `notion_page` and `notion_keep_synced`.
- Pictures from your vault inside a sentence, list or callout stay as text.
- Mobile is not supported yet.

## Network use and privacy

The plugin talks to Notion's servers (`api.notion.com`, and the file addresses Notion gives out for images) to read and write the pages you link, and to check whether the page of a note you have open was changed or deleted. It has no servers of its own, no telemetry and no ads. Your token is kept in Obsidian's secret storage, not in your vault.

Notion's own terms apply to what you store there. This project is not affiliated with Notion or Obsidian.

## License and credit

Copyright © 2026 Monomind. Released as source-available under the [PolyForm Shield License 1.0.0](LICENSE): the source is viewable here, non-competing use and modification are permitted, and competing products may not reuse or rebrand it. The [NOTICE](NOTICE) credit request still applies as a courtesy.

Versions tagged 0.5.5 and earlier were published under GPL-3.0 (with the section 7(b) notice term). Those tagged versions remain available under GPL-3.0 — you can build on them under its terms, as long as you keep that license and pass it on.

If you build on the older GPL-3.0 versions, please also name Monomind and link to this repository in your README or on your website. This is a request, not a license condition.

## Thanks

To [LLM Wiki Sync](https://github.com/jiho-0629/llm-wiki-sync) by jiho-0629, whose work showed how useful careful syncing between Obsidian and Notion can be. This plugin is separate code.

## Development

```
npm install
npm test
npm run lint
npm run build
```

The build writes `main.js`. Copy it with `manifest.json` and `styles.css` to `.obsidian/plugins/monomind-sync-for-notion/` in a test vault.

## More from monomind

- [monomind](https://monomind.one) — our studio site.
- [More plugins from us](https://obsidian.monomind.one).

```
npm install
npm test
npm run lint
npm run build
```

The build writes `main.js`. Copy it with `manifest.json` and `styles.css` to `.obsidian/plugins/monomind-sync-for-notion/` in a test vault.

## More from monomind

- [monomind](https://monomind.one) — our studio site.
- [More plugins from us](https://obsidian.monomind.one).
