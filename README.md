# Monomind Sync for Notion

Sync single Obsidian notes with Notion pages, when you want to. Push a note to Notion, pull it back, or keep the two in sync. Nothing happens to a note until you choose it, and there is no vault-wide sync.

Made by **Monomind**. Free and open source.

## What it does

A small bar at the top of each note has the controls:

- **Push** sends the note to its Notion page. The first push creates the page.
- **Pull** brings the Notion page into the note.
- **Keep synced** watches this one note and its page, and carries later edits both ways while Obsidian is open.
- **Link to page** connects a note to a page you already have. The command **Pull a Notion page into a new note** starts from the Notion side.

Only the parts that changed are edited, so the rest of your note keeps its exact formatting. If both sides changed since the last sync, the plugin shows you the differences and asks which version to keep. It saves a copy of the version you replace in the `backups` folder inside the plugin's own folder, and keeps the latest 50.

## Setup

You need Obsidian 1.11.4 or later on a computer, and a Notion account.

The plugin's settings walk you through these steps:

1. Open [Notion's connections page](https://app.notion.com/developers/connections). Under **Build**, choose **Internal connections**, then **Create a new connection**. Only workspace owners can do this.
2. In the connection's **Configuration** tab, check that it can read, update and insert content, and copy the token. In Obsidian, open **Settings → Monomind Sync for Notion**, paste it and choose **Save**.
3. Share what you want to sync. In Notion, open a page or database, choose **••• → Connections → Add connection**, and pick your connection. Everything inside a shared page is shared too.
4. Open a note and choose **Push to Notion**. Search for the page or database it should go into, or paste its link.

If your new pages always go to the same place, set it as the default in the settings.

A note pushed into a database becomes a page there. Its name fills the title, and the other properties are left for you to fill in.

## What syncs

Headings, paragraphs, lists, tasks, quotes, callouts, tables, code, math, highlights, links and images that stand on their own line.

- Wikilinks and note embeds appear in Notion as plain text, such as `[[Roadmap]]`, and stay links in Obsidian.
- Content that only Notion has, such as columns or databases, is kept as tags in your note, and the plugin doesn't rewrite it.
- The note's properties are not sent to Notion. The plugin adds two of its own: `notion_page` and `notion_keep_synced`.
- Images inside a sentence, list or callout stay as text.
- Mobile is not supported yet.

## Network use and privacy

The plugin talks to Notion's servers (`api.notion.com`, and the file addresses Notion gives out for images) to read and write the pages you link. It has no servers of its own, no telemetry and no ads. Your token is kept in Obsidian's secret storage, not in your vault.

Notion's own terms apply to what you store there. This project is not affiliated with Notion or Obsidian.

## License and credit

Copyright © 2026 Monomind. Licensed under the [GNU General Public License, version 3](LICENSE), with one additional term under section 7(b), set out in [NOTICE](NOTICE): copies and modified versions must keep the credit to Monomind in their legal notices.

If you build on this project, please also name Monomind and link to this repository in your README or on your website. This is a request, not a license condition.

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
