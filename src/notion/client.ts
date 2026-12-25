// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
import { requestUrl, type RequestUrlParam, type RequestUrlResponse } from "obsidian";

const API = "https://api.notion.com/v1";
const API_VERSION = "2026-03-11";
const MARKDOWN_VERSION = "v2";
const MAX_ATTEMPTS = 4;

export class NotionError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "NotionError";
  }
}

export interface NotionPage {
  id: string;
  title: string;
  url: string;
  /** Rounded to the minute by Notion. */
  editedAt: string;
  inTrash: boolean;
}

export interface NotionBody { markdown: string; complete: boolean; }

export interface NotionImageBlock { id: string; url: string; }

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const asObject = (value: unknown): Json => isObject(value) ? value : {};
const asString = (value: unknown): string => typeof value === "string" ? value : "";
const asList = (value: unknown): Json[] => Array.isArray(value) ? value.filter(isObject) : [];

export type Transport = (request: RequestUrlParam) => Promise<Pick<RequestUrlResponse, "status" | "headers" | "json" | "text">>;

export class NotionClient {
  constructor(
    private readonly token: () => string,
    private readonly send: Transport = (request) => requestUrl(request),
    private readonly wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms))
  ) {}

  async getPage(pageId: string): Promise<NotionPage> {
    return readPage(await this.call("GET", `/pages/${pageId}`));
  }

  async getBody(pageId: string): Promise<NotionBody> {
    return readBody(await this.call("GET", `/pages/${pageId}/markdown?markdown_version=${MARKDOWN_VERSION}`));
  }

  async createPage(parentId: string, title: string, markdown: string): Promise<NotionPage> {
    return readPage(await this.call("POST", "/pages", {
      parent: { type: "page_id", page_id: parentId },
      properties: { title: titleValue(title) },
      ...(markdown.trim() ? { markdown, markdown_version: MARKDOWN_VERSION } : {})
    }));
  }

  /** "title" is the fixed id of the title property, so this also works for pages inside databases. */
  async setTitle(pageId: string, title: string): Promise<void> {
    await this.call("PATCH", `/pages/${pageId}`, { properties: { title: titleValue(title) } });
  }

  async replaceBody(pageId: string, markdown: string): Promise<NotionBody> {
    return this.changeBody(pageId, { type: "replace_content", replace_content: { new_str: markdown } });
  }

  async editBody(pageId: string, edits: Array<{ oldText: string; newText: string }>): Promise<NotionBody> {
    return this.changeBody(pageId, {
      type: "update_content",
      update_content: { content_updates: edits.map((edit) => ({ old_str: edit.oldText, new_str: edit.newText })) }
    });
  }

  private async changeBody(pageId: string, change: Json): Promise<NotionBody> {
    const response = await this.call("PATCH", `/pages/${pageId}/markdown`, { ...change, markdown_version: MARKDOWN_VERSION });
    const missed = asList(response.warnings).find((warning) => warning.code === "no_match");
    if (missed) throw new NotionError(409, "no_match", "Notion could only apply part of the change because the page was edited at the same time. Check both versions before syncing again.");
    return readBody(response);
  }

  async uploadImage(name: string, type: string, bytes: ArrayBuffer): Promise<string> {
    const upload = await this.call("POST", "/file_uploads", { filename: name, content_type: type });
    const id = asString(upload.id);
    const boundary = `----page-sync-${crypto.randomUUID()}`;
    const text = new TextEncoder();
    const head = text.encode(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name.replace(/["\\\r\n]/g, "-")}"\r\nContent-Type: ${type}\r\n\r\n`);
    const foot = text.encode(`\r\n--${boundary}--\r\n`);
    const form = new Uint8Array(head.length + bytes.byteLength + foot.length);
    form.set(head);
    form.set(new Uint8Array(bytes), head.length);
    form.set(foot, head.length + bytes.byteLength);
    const sent = await this.request("POST", `/file_uploads/${id}/send`, form.buffer, `multipart/form-data; boundary=${boundary}`);
    if (sent.status !== "uploaded") throw new NotionError(500, "upload_failed", `Notion did not finish uploading ${name}.`);
    return id;
  }

  /** Images at the top level of a page. */
  async listImages(pageId: string): Promise<NotionImageBlock[]> {
    const images: NotionImageBlock[] = [];
    let cursor = "";
    do {
      const page = await this.call("GET", `/blocks/${pageId}/children?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ""}`);
      for (const block of asList(page.results)) {
        if (block.type !== "image") continue;
        const image = asObject(block.image);
        images.push({ id: asString(block.id), url: asString(asObject(image.file).url) || asString(asObject(image.external).url) });
      }
      cursor = page.has_more === true ? asString(page.next_cursor) : "";
    } while (cursor);
    return images;
  }

  async setImageFile(blockId: string, uploadId: string): Promise<void> {
    await this.call("PATCH", `/blocks/${blockId}`, { image: { file_upload: { id: uploadId } } });
  }

  async deleteBlock(blockId: string): Promise<void> {
    await this.call("DELETE", `/blocks/${blockId}`);
  }

  private call(method: string, path: string, body?: Json): Promise<Json> {
    return this.request(method, path, body ? JSON.stringify(body) : undefined, body ? "application/json" : undefined);
  }

  private async request(method: string, path: string, body?: string | ArrayBuffer, contentType?: string): Promise<Json> {
    const token = this.token();
    if (!token) throw new NotionError(401, "no_token", "Add your Notion token in the plugin settings first.");
    for (let attempt = 1; ; attempt += 1) {
      const response = await this.send({
        url: API + path,
        method,
        headers: { Authorization: `Bearer ${token}`, "Notion-Version": API_VERSION },
        ...(contentType ? { contentType } : {}),
        ...(body === undefined ? {} : { body }),
        throw: false
      });
      if (response.status >= 200 && response.status < 300) return asObject(response.json);
      // A rate-limited request was never applied. Server errors are only safe to repeat when reading.
      const repeatable = response.status === 429 || response.status === 529 || (response.status >= 500 && method === "GET");
      if (repeatable && attempt < MAX_ATTEMPTS) {
        const header = Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === "retry-after")?.[1];
        await this.wait(Math.min(60, Number(header) || 2 ** (attempt - 1)) * 1000);
        continue;
      }
      throw describeError(response);
    }
  }
}

function describeError(response: { status: number; json: unknown; text: string }): NotionError {
  let details: Json = {};
  try { details = asObject(response.json); } catch { /* Gateways answer with HTML. */ }
  const code = asString(details.code);
  const message = asString(details.message);
  if (response.status === 401) return new NotionError(401, code, "Notion rejected the token. Check it in the plugin settings.");
  if (response.status === 403) return new NotionError(403, code, "The Notion connection is not allowed to do this. Give it permission to read, update and insert content.");
  if (response.status === 404) return new NotionError(404, code, "Notion can't find this page. In Notion, open the page's ••• menu, choose Connections, and add your connection.");
  if (response.status === 429) return new NotionError(429, code, "Notion is limiting requests right now. Try again in a minute.");
  return new NotionError(response.status, code, message ? `Notion said: ${message}` : `Notion answered with error ${response.status}.`);
}

const titleValue = (title: string): Json => ({ title: [{ type: "text", text: { content: title } }] });

function readPage(page: Json): NotionPage {
  const property = Object.values(asObject(page.properties)).map(asObject).find((value) => value.type === "title" || Array.isArray(value.title));
  return {
    id: asString(page.id),
    title: asList(property?.title).map((part) => asString(part.plain_text) || asString(asObject(part.text).content)).join(""),
    url: asString(page.url),
    editedAt: asString(page.last_edited_time),
    inTrash: page.in_trash === true || page.archived === true
  };
}

const readBody = (body: Json): NotionBody => ({ markdown: asString(body.markdown), complete: body.truncated !== true });

/** Accepts a page link in any of Notion's formats, or a bare page id. */
export function parsePageId(input: string): string | null {
  const text = input.trim();
  const plain = /^[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}$/i;
  let candidate = "";
  if (plain.test(text)) candidate = text;
  else {
    let url: URL;
    try { url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`); } catch { return null; }
    if (!/(^|\.)notion\.(?:so|com|site)$/i.test(url.hostname)) return null;
    // A page opened over a database is named in the "p" parameter.
    const overlay = url.searchParams.get("p") ?? "";
    const last = url.pathname.split("/").filter(Boolean).pop() ?? "";
    candidate = plain.test(overlay) ? overlay : /(?:^|-)([0-9a-f]{32})$/i.exec(last)?.[1] ?? (plain.test(last.slice(-36)) ? last.slice(-36) : "");
  }
  const hex = candidate.replace(/-/g, "").toLowerCase();
  return hex.length === 32 ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` : null;
}
