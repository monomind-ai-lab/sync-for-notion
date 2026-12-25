// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
import { SuggestModal, type App } from "obsidian";
import { parsePageId, type NotionClient, type NotionPlace } from "../notion/client";
import { explain } from "./errors";

const TYPING_PAUSE = 250;

/** Lets the user search for a Notion page or database, or paste a link to one. */
export class PlacePicker extends SuggestModal<NotionPlace> {
  private newest: Promise<NotionPlace[]> = Promise.resolve([]);
  private turn = 0;
  private readonly status: HTMLElement;

  constructor(app: App, private readonly client: NotionClient, question: string, private readonly choose: (place: NotionPlace) => void) {
    super(app);
    this.setPlaceholder("Search pages and databases, or paste a Notion link");
    this.setInstructions([{ command: "↑↓", purpose: "to move" }, { command: "↵", purpose: "to choose" }, { command: "esc", purpose: "to cancel" }]);
    this.resultContainerEl.before(createDiv({ cls: "monomind-sync-for-notion-question", text: question }));
    this.status = createDiv({ cls: "monomind-sync-for-notion-hint", attr: { role: "status" } });
    this.resultContainerEl.after(this.status);
    this.emptyStateText = "";
  }

  getSuggestions(query: string): Promise<NotionPlace[]> {
    const turn = ++this.turn;
    this.status.setText("Looking in Notion…");
    this.newest = new Promise((resolve) => window.setTimeout(resolve, query ? TYPING_PAUSE : 0))
      // An older search gives the newest answer, so results never go back in time.
      .then(() => turn === this.turn ? this.find(query.trim(), turn) : this.newest);
    return this.newest;
  }

  private async find(query: string, turn: number): Promise<NotionPlace[]> {
    let places: NotionPlace[] = [];
    let message: string;
    try {
      const id = parsePageId(query);
      places = id ? await this.client.placesAt(id) : await this.client.findPlaces(query);
      message = places.length ? "Not listed? Share it with your connection in Notion: open it, then choose ••• → Connections."
        : query ? "Nothing with that name. The plugin only sees what you share with your connection. In Notion, open the page or database, then choose ••• → Connections."
          : "The plugin can't see any pages yet. In Notion, open a page or database, then choose ••• → Connections and add your connection.";
    } catch (error) { message = explain(error); }
    if (turn === this.turn) this.status.setText(message);
    return places;
  }

  renderSuggestion(place: NotionPlace, element: HTMLElement): void {
    element.createDiv({ text: place.title || "Untitled" });
    element.createEl("small", { text: place.kind === "database" ? "Database" : "Page", cls: "monomind-sync-for-notion-kind" });
  }

  onChooseSuggestion(place: NotionPlace): void { this.choose(place); }
}
