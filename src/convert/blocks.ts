// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Gives every block both an Obsidian and a Notion spelling, plus a key that is equal when they mean the same.
import { languageForNotion, languageForObsidian, sameLanguage } from "./languages";
import { canonicalInline, inlineToNotion, inlineToObsidian, unwrapDiscussions } from "./inline";
import { splitBlocks, type BlockKind, type ListInfo, type RawBlock } from "./split";

export interface ImageRef {
  /** Vault link target for a local image, or the URL for one hosted elsewhere. */
  target: string;
  caption: string;
  local: boolean;
}

export interface Block {
  kind: BlockKind;
  gap: string;
  /** Exact source text of this block. */
  raw: string;
  /** The block in the other app's Markdown. */
  converted: string;
  key: string;
  /** True when rewriting the block could lose content that only Notion holds. */
  fragile: boolean;
  image?: ImageRef;
  /** Set when Notion holds several list items in one block, which can only be replaced as a whole. */
  group?: number;
}

export interface ParsedBody { blocks: Block[]; tail: string; }

/** Finds the key for an image, so an uploaded copy is recognised as the same picture. */
export type ImageKey = (image: ImageRef) => string;

const CALLOUTS: Array<[type: string, icon: string, color: string]> = [
  ["note", "✏️", "blue_bg"], ["abstract", "📋", "blue_bg"], ["info", "ℹ️", "blue_bg"], ["todo", "☑️", "blue_bg"],
  ["tip", "🔥", "green_bg"], ["success", "✅", "green_bg"], ["question", "❓", "yellow_bg"], ["warning", "⚠️", "orange_bg"],
  ["failure", "❌", "red_bg"], ["danger", "⚡", "red_bg"], ["bug", "🐞", "red_bg"], ["example", "🧪", "purple_bg"], ["quote", "💬", "gray_bg"]
];
const CALLOUT_ALIASES: Record<string, string> = {
  summary: "abstract", tldr: "abstract", hint: "tip", important: "tip", check: "success", done: "success", help: "question",
  faq: "question", caution: "warning", attention: "warning", fail: "failure", missing: "failure", error: "danger", cite: "quote"
};
/** Callout types that stand for Notion blocks Markdown has no word for. */
const CONTAINERS = ["toggle", "columns", "column", "tabs", "tab", "synced"];
const NOTION_ICON = /^(?:icons\/[\w/-]+|:[\w-]+:)$/;
const NOTION_FILE = /^https:\/\/(?:[^/]*\.amazonaws\.com|file\.notion\.so|[^/]*\.notion-static\.com|[^/]*\.notionusercontent\.com)\//;
const FRAGILE = /<unknown\b|<(?:synced-block|synced-block-reference|meeting-notes|custom-block|external_object_instance|database|page|folder)\b|(?:source="|\]\()https:\/\/(?:[^/"\s)]*\.amazonaws\.com|file\.notion\.so|[^/"\s)]*\.notion-static\.com|[^/"\s)]*\.notionusercontent\.com)\//;

export const isNotionFile = (url: string): boolean => NOTION_FILE.test(url);

/** Notion signs file links afresh on every request; only the path identifies the file. */
export function stripSignedQueries(text: string): string {
  return text.replace(/(https:\/\/[^\s()<>"?]+)\?[^\s()<>"]*/g, (match, base: string) => NOTION_FILE.test(base) ? base : match);
}

/** Text used to notice a change in Notion, ignoring link signatures and comment anchors. */
export const comparableNotion = (text: string): string =>
  unwrapDiscussions(stripSignedQueries(text.replace(/\r\n?/g, "\n"))).trim();

export const comparableNote = (text: string): string => text.replace(/\r\n?/g, "\n").trim();

export function parseNote(body: string, imageKey: ImageKey = defaultImageKey): ParsedBody {
  const { blocks, tail } = splitBlocks(body.replace(/\r\n?/g, "\n"));
  return {
    tail,
    blocks: blocks.map((block) => {
      const image = block.kind === "image" ? parseImage(block.raw) : undefined;
      return { kind: block.kind, gap: block.gap, raw: block.raw, converted: toNotion(block, image), key: noteKey(block, image, imageKey), fragile: false, image };
    })
  };
}

export function parseNotion(body: string, imageKey: ImageKey = defaultImageKey): ParsedBody {
  const { blocks, tail } = splitBlocks(body.replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, ""));
  return {
    tail,
    blocks: blocks.flatMap((block, index): Block[] => {
      const fragile = FRAGILE.test(block.raw);
      const items = block.kind === "tag" ? tagListItems(block.raw) : null;
      if (items) {
        return items.map((list, at) => ({
          kind: "list", gap: at ? "" : block.gap, raw: at ? "" : block.raw, converted: writeItem(list), key: listKey(list), fragile: fragile && !at, group: index
        }));
      }
      const image = block.kind === "image" ? parseImage(block.raw) : undefined;
      const converted = toObsidian(block);
      if (block.kind === "list") return [{ kind: "list", gap: block.gap, raw: block.raw, converted, key: listKey({ ...block.list!, text: itemToObsidian(block.list!.text) }), fragile }];
      // The key is taken from the Obsidian spelling, so both sides are compared in one dialect.
      const parts = splitBlocks(converted).blocks;
      if (converted && parts.length === 1 && converted !== block.raw) return [{ kind: parts[0].kind, gap: block.gap, raw: block.raw, converted, key: noteKey(parts[0], image, imageKey), fragile, image }];
      const text = converted ? block.raw : "";
      return [{ kind: block.kind, gap: block.gap, raw: block.raw, converted: text, key: noteKey({ ...block, raw: text }, image, imageKey), fragile, image }];
    })
  };
}

const defaultImageKey: ImageKey = (image) => stripSignedQueries(image.target);

/** Web pages that Obsidian shows in place when they are written like an image. */
const VIDEO_PAGE = /^https:\/\/(?:(?:www\.|m\.)?youtube\.com\/(?:watch|embed|shorts|live)|youtu\.be\/)/;
const POST_PAGE = /^https:\/\/(?:www\.)?(?:twitter|x)\.com\/\w+\/status\//;

export function parseImage(raw: string): ImageRef | undefined {
  const wiki = /^\s*!\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]\s*$/.exec(raw);
  if (wiki) return { target: wiki[1].replace(/\\$/, "").trim(), caption: imageCaption(wiki[2] ?? ""), local: true };
  const markdown = /^\s*!\[([^\]\n]*)\]\((?:<([^>\n]+)>|(\S+?))(?:\s+"[^"\n]*")?\)\s*$/.exec(raw);
  if (!markdown) return undefined;
  const target = markdown[2] ?? markdown[3];
  if (VIDEO_PAGE.test(target) || POST_PAGE.test(target)) return undefined;
  const local = !/^[a-z][a-z0-9+.-]*:/i.test(target);
  return { target: local ? safeDecode(target) : target, caption: imageCaption(markdown[1]), local };
}

/** Obsidian keeps an image's display size where a caption would go. */
const imageCaption = (text: string): string => text.split("|").filter((part) => !/^\s*\d+(?:x\d+)?\s*$/.test(part)).join("|").trim();

function safeDecode(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

// ---------------------------------------------------------------- Obsidian to Notion

function toNotion(block: RawBlock, image?: ImageRef): string {
  switch (block.kind) {
    case "heading": return block.raw.replace(/^#{5,6}(?=\s)/, "####").replace(/^(#+\s+)([\s\S]*)$/, (_match, mark: string, text: string) => mark + inlineToNotion(text));
    case "list": return listToNotion(block.list!);
    case "quote": return quoteToNotion(block.raw);
    case "math": return `$$\n${mathBody(block.raw)}\n$$`;
    case "code": return codeToNotion(block.raw);
    case "table": return block.raw.split("\n").map((line, index) => piped(index === 1 ? cells(line).map((cell) => cell.replace(/-+/, "---")).join(" | ") : inlineToNotion(line.trim(), { table: true }))).join("\n");
    case "image": return image ? image.local ? block.raw : `![${image.caption}](${image.target})` : pageEmbedToNotion(block.raw);
    case "para": return inlineToNotion(block.raw.split("\n").map((line) => line.trimStart()).join("\n"));
    case "comment": return "";
    case "tag": return htmlToNotion(block.raw);
    default: return block.raw;
  }
}

const piped = (line: string): string => {
  const row = line.trim();
  return `${row.startsWith("|") ? "" : "| "}${row}${/(?<!\\)\|$/.test(row) ? "" : " |"}`;
};

/** A list item is a line of text that can be followed by other blocks. */
function itemBlocks(text: string): RawBlock[] {
  const [first] = splitBlocks(text).blocks;
  if (first && ["code", "math", "quote", "table", "tag"].includes(first.kind)) return splitBlocks(text).blocks;
  // The letter keeps the first line from being read as anything but text.
  const blocks = splitBlocks(`x${text}`).blocks;
  return [{ ...blocks[0], kind: "para", raw: blocks[0].raw.slice(1) }, ...blocks.slice(1)];
}

function convertItem(text: string, convert: (block: RawBlock) => string): string {
  return itemBlocks(text).filter((block) => block.kind !== "comment").map((block, index) =>
    (index ? ["code", "para", "math"].includes(block.kind) ? block.gap || "\n" : "\n\n" : "") + convert(block)).join("");
}

function listToNotion(list: ListInfo): string {
  const indent = " ".repeat(list.parentWidths.reduce((total, width) => total + width, 0));
  const marker = /^\d/.test(list.marker) ? list.marker.replace(")", ".") : "-";
  const inner = " ".repeat(marker.length + 1);
  const [first, ...rest] = convertItem(list.text, nestedBlockToNotion).split("\n");
  return [`${indent}${marker} ${first}`, ...rest.map((line) => line ? indent + inner + line : "")].join("\n");
}

function pageEmbedToNotion(raw: string): string {
  const [, caption, url] = /!\[([^\]\n]*)\]\(<?([^\s)>]+)/.exec(raw) ?? [];
  if (!url) return raw;
  return media(VIDEO_PAGE.test(url) ? "video" : "embed", url, imageCaption(caption));
}

const media = (tag: string, url: string, caption: string): string =>
  caption ? `<${tag} source="${url}">\n${inlineToNotion(caption)}\n</${tag}>` : `<${tag} source="${url}" />`;

const attribute = (tag: string, name: string): string => new RegExp(`\\s${name}="([^"]*)"`).exec(/^<[^>]*>/.exec(tag)?.[0] ?? "")?.[1] ?? "";

/** HTML blocks that Obsidian shows and Notion has a block for. Notion's own tags stay as they are. */
function htmlToNotion(raw: string): string {
  const name = /^<([\w-]+)/.exec(raw)?.[1] ?? "";
  const source = attribute(raw, "src");
  if (name === "iframe" && source) return media("embed", source, unescapeHtml(attribute(raw, "title")));
  if ((name === "video" || name === "audio") && source) return media(name, source, unescapeHtml(attribute(raw, "title")));
  if (name === "details") return quoteToNotion(detailsToCallout(raw));
  return raw;
}

function detailsToCallout(raw: string): string {
  const [, title, body] = /^<details[^>]*>\s*(?:<summary>([\s\S]*?)<\/summary>)?([\s\S]*?)(?:<\/details>\s*)?$/.exec(raw)!;
  return callout("toggle", "-", (title ?? "").replace(/\s+/g, " ").trim(), body.trim());
}

const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/\n/g, " ");
const unescapeHtml = (text: string): string => text.replace(/&lt;/g, "<").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

const unquote = (raw: string): string => raw.split("\n").map((line) => line.replace(/^>[ \t]?/, "")).join("\n");
const quote = (text: string): string => text.split("\n").map((line) => line ? `> ${line}` : ">").join("\n");

function quoteToNotion(raw: string): string {
  const [first, ...rest] = unquote(raw).split("\n");
  const head = /^\[!([^\]|]+)(?:\|([^\]]*))?\][+-]?[ \t]*(.*)$/.exec(first);
  if (!head) return quote(nestedToNotion(unquote(raw)));
  const type = head[1].trim().toLowerCase();
  const container = containerToNotion(type, head[2]?.trim() ?? "", head[3].trim(), rest.join("\n"));
  if (container) return container;
  const style = CALLOUTS.find(([name]) => name === (CALLOUT_ALIASES[type] ?? type)) ?? CALLOUTS[0];
  const custom = /^(\S+)(?: (\w+))?$/.exec(head[2]?.trim() ?? "");
  const useCustom = custom && (/\p{Extended_Pictographic}/u.test(custom[1]) || NOTION_ICON.test(custom[1]));
  const icon = useCustom ? custom[1] : style[1];
  const color = useCustom ? custom[2] : style[2];
  const body = nestedToNotion(rest.join("\n")).trim();
  const title = head[3].trim() ? `<b>${inlineToNotion(head[3].trim().replace(/^\*\*(.+)\*\*$/, "$1"))}</b>` : "";
  return `<callout icon="${icon}"${color ? ` color="${color}"` : ""}>\n${[title, body].filter(Boolean).join("\n\n")}\n</callout>`;
}

/** Toggles, columns and tabs have no Markdown of their own, so notes hold them as callouts of these types. */
function containerToNotion(type: string, details: string, title: string, body: string): string | null {
  if (type === "columns" || type === "tabs") {
    const inner = type === "columns" ? "column" : "tab";
    const parts = splitBlocks(body).blocks;
    if (!parts.length || parts.some((part) => part.kind !== "quote" || !new RegExp(`^>\\s*\\[!${inner}[|\\]]`, "i").test(part.raw))) return null;
    return `<${type}>\n${parts.map((part) => quoteToNotion(part.raw)).join("\n")}\n</${type}>`;
  }
  const content = nestedToNotion(body).trim();
  if (type === "column") return `<column${/^\d+(?:\.\d+)?$/.test(details) ? ` ratio="${details}"` : ""}>\n${content || "<p />"}\n</column>`;
  if (type !== "toggle" && type !== "tab") return null;
  const level = /\bh[1-4]\b/.exec(details)?.[0];
  const color = /\b(?:gray|brown|orange|yellow|green|blue|purple|pink|red)(?:_bg)?\b/.exec(details)?.[0];
  const attributes = type === "toggle" ? `${level ? ` heading="${level}"` : ""}${color ? ` color="${color}"` : ""}` : "";
  return `<${type}${attributes}>\n${[title ? inlineToNotion(title) : "<p />", content].filter(Boolean).join("\n\n")}\n</${type}>`;
}

/** Converts a complete Markdown fragment that sits inside a quote or callout. */
function nestedToNotion(text: string): string {
  return joinConverted(splitBlocks(text).blocks.filter((block) => block.kind !== "comment").map((block) => ({ kind: block.kind, text: nestedBlockToNotion(block) })));
}

/** Pictures from the vault can only be uploaded when they stand on their own in the note. */
function nestedBlockToNotion(block: RawBlock): string {
  const image = block.kind === "image" ? parseImage(block.raw) : undefined;
  return image?.local ? inlineToNotion(block.raw.trim()) : toNotion(block, image);
}

const mathBody = (raw: string): string => raw.trim().replace(/^\$\$/, "").replace(/\$\$$/, "").trim();

const unindentCode = (raw: string): string => raw.split("\n").map((line) => line.replace(/^(?: {4}|\t)/, "")).join("\n");

function codeToNotion(raw: string): string {
  const { language, code } = readCode(raw);
  const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const mark = "`".repeat(longest + 1);
  // Without a language, Notion guesses one.
  return `${mark}${languageForNotion(language)}\n${code}\n${mark}`;
}

/** Keeps the note's own way of marking code when it changes in Notion, which may not know the language and has no indented code. */
export function keepCodeStyle(before: string, after: string): string {
  if (!/^[ \t]*(?:`{3}|~{3})/.test(before)) {
    const { language, code } = readCode(after);
    return language && language !== "txt" ? after : code.split("\n").map((line) => line ? `${/^\t/.test(before) ? "\t" : "    "}${line}` : "").join("\n");
  }
  const [old, next] = [readCode(before).language, readCode(after).language];
  return old && languageForNotion(old) !== next && (sameLanguage(old) === sameLanguage(next) || (!next && languageForNotion(old) === "txt"))
    ? after.replace(/^(`{3,}|~{3,})[^\n]*/, `$1${old}`) : after;
}

/** Lines of code are indented along with their fence. */
function withoutIndent(line: string, indent: string): string {
  let at = 0;
  while (at < indent.length && (line[at] === " " || line[at] === "\t")) at += 1;
  return line.slice(at);
}

/** Reads fenced code, code whose fence is never closed, and code made by indenting. */
function readCode(raw: string): { language: string; code: string } {
  const lines = raw.split("\n");
  const open = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(lines[0]);
  if (!open) return { language: "", code: unindentCode(raw) };
  const closed = lines.length > 1 && new RegExp(`^[ \\t]*\\${open[2][0]}{${open[2].length},}[ \\t]*$`).test(lines[lines.length - 1]);
  return { language: open[3].trim().split(/\s+/)[0], code: lines.slice(1, closed ? -1 : undefined).map((line) => withoutIndent(line, open[1])).join("\n") };
}

// ---------------------------------------------------------------- Notion to Obsidian

function toObsidian(block: RawBlock): string {
  switch (block.kind) {
    case "heading": return block.raw.replace(/^(#+\s+)([\s\S]*)$/, (_match, mark: string, text: string) => mark + inlineToObsidian(text));
    case "list": return writeItem({ ...block.list!, text: itemToObsidian(block.list!.text) });
    case "quote": return quote(nestedToObsidian(unquote(block.raw)));
    case "table": return block.raw.split("\n").map((line, index) => index === 1 ? line : inlineToObsidian(line, { table: true })).join("\n");
    case "para": return breaks(inlineToObsidian(block.raw));
    case "tag": return tagToObsidian(block.raw);
    case "code": return block.raw.replace(/^(`{3,}|~{3,})([^\n]*)/, (_match, mark: string, language: string) => mark + languageForObsidian(language.trim()));
    default: return block.raw;
  }
}

/** Notion wraps later paragraphs of a list item in a tag. */
const unwrapParagraphs = (text: string): string => text.replace(/\n+<p>\n([\s\S]*?)\n<\/p>/g, "\n\n$1");

const breaks = (text: string): string => text.replace(/<br\s*\/?>/g, "\n").replace(/\\\n/g, "\n");

/** The text of a Notion list item in Obsidian's Markdown. */
const itemToObsidian = (text: string): string => convertItem(unwrapParagraphs(text), toObsidian);

function writeItem(list: ListInfo): string {
  const indent = "\t".repeat(list.depth);
  const [first, ...rest] = list.text.split("\n");
  return [`${indent}${list.marker} ${first}`, ...rest.map((line) => line ? `${indent}${" ".repeat(list.marker.length + 1)}${line}` : "")].join("\n");
}

const colored = (text: string, color: string): string => color && text ? `<span color="${color}">${text}</span>` : text;

/** Notion writes a list with tags when an item has a color or no text. Returns null if Markdown can't hold it. */
function tagListItems(raw: string, depth = 0): ListInfo[] | null {
  const outer = /^<(ul|ol|todo)\b([^>]*)>\n([\s\S]*)\n<\/\1>\s*$/.exec(raw);
  if (!outer) return null;
  const single = outer[1] === "todo";
  const parts = single ? [raw] : splitBlocks(outer[3]).blocks.map((block) => block.raw);
  const items: ListInfo[] = [];
  for (const [index, part] of parts.entries()) {
    const item = /^<(li|todo)\b([^>]*)>\n([\s\S]*)\n<\/\1>\s*$/.exec(part);
    if (!item) return null;
    const color = /\bcolor="([^"]*)"/.exec(item[2])?.[1] ?? "";
    const [title, ...blocks] = splitBlocks(item[3]).blocks;
    const box = item[1] === "todo" ? `[${item[2].includes('checked="true"') ? "x" : " "}] ` : "";
    const texts: string[] = [];
    const children: ListInfo[] = [];
    if (title?.kind !== "para" && title?.raw.trim() !== "<p />") return null;
    texts.push(box + (title.kind === "para" ? colored(toObsidian(title), color) : ""));
    for (const block of blocks) {
      const nested = block.kind === "list" ? [{ ...block.list!, depth: depth + 1 + block.list!.depth, text: itemToObsidian(block.list!.text) }]
        : block.kind === "tag" ? tagListItems(block.raw, depth + 1) : null;
      if (nested) children.push(...nested);
      else if (children.length || /^<(?:ul|ol|todo)\b/.test(block.raw)) return null;
      else texts.push(toObsidian(block));
    }
    items.push({ depth, marker: outer[1] === "ol" ? `${index + 1}.` : "-", parentWidths: [], text: texts.filter(Boolean).join("\n\n") }, ...children);
  }
  return items;
}

/** Notion's tables with colors, widths or a header column. */
function tagTableToObsidian(raw: string): string | null {
  const rows = [...raw.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...row[1].matchAll(/<(t[hd])\b[^>]*?(?:\/>|>([\s\S]*?)<\/\1>)/g)].map((cell) => (cell[2] ?? "").trim().replace(/^<p \/>$/, "")));
  if (!rows.length || rows.some((row) => row.length !== rows[0].length || row.some((cell) => cell.includes("\n")))) return null;
  const lines = rows.map((row) => `| ${row.map((cell) => inlineToObsidian(cell, { table: true })).join(" | ")} |`);
  return [lines[0], `|${" --- |".repeat(rows[0].length)}`, ...lines.slice(1)].join("\n");
}

const callout = (type: string, fold: string, title: string, body: string): string =>
  [`> [!${type}]${fold}${title ? ` ${title}` : ""}`, ...(body ? [quote(body)] : [])].join("\n");

const LINKED = /^<(page|folder|database|bookmark|pdf|file|external_object_instance|embed|video|audio|image)\b[^>]*?(?:\/>|>\s*([\s\S]*?)\s*<\/\1>)\s*$/;

/** Blocks that point somewhere: shown in place where Obsidian can, and as a link where it can't. */
function linkedToObsidian(raw: string): string | null {
  const match = LINKED.exec(raw);
  if (!match) return null;
  const source = attribute(raw, "source") || attribute(raw, "url");
  // Links to uploaded files stop working after an hour, so those blocks stay as they are.
  if (!/^https?:\/\/[^\s()<>]+$/.test(source) || isNotionFile(source) || /\n/.test(match[2] ?? "")) return null;
  const caption = inlineToObsidian(match[2] ?? "");
  const plain = caption.replace(/[[\]|]/g, " ").trim();
  if (match[1] === "image" || (match[1] === "video" && VIDEO_PAGE.test(source)) || (match[1] === "embed" && POST_PAGE.test(source))) return `![${plain}](${source})`;
  if (match[1] === "embed") return `<iframe src="${source}"${caption ? ` title="${escapeHtml(caption)}"` : ""} width="100%" height="400"></iframe>`;
  if (match[1] === "video" || match[1] === "audio") return `<${match[1]} src="${source}"${caption ? ` title="${escapeHtml(caption)}"` : ""} controls></${match[1]}>`;
  return `[${plain || source}](${source})`;
}

function tagToObsidian(raw: string): string {
  if (/^<p\s*\/>$/.test(raw.trim())) return "";
  const plain = /^<(p|quote|h[1-4])((?:\s+color="[^"]*")?)>\n([\s\S]*?)\n<\/\1>\s*$/.exec(raw);
  if (plain) {
    const color = attribute(raw, "color");
    const [first, ...rest] = splitBlocks(plain[3]).blocks;
    const parts = first?.kind === "para" && color ? [{ kind: first.kind, text: colored(toObsidian(first), color) }, ...rest.map((block) => ({ kind: block.kind, text: toObsidian(block) }))] : null;
    const text = parts ? joinConverted(parts) : nestedToObsidian(plain[3]);
    if (plain[1] === "quote") return quote(text);
    return plain[1] === "p" ? text : `${"#".repeat(Number(plain[1][1]))} ${text.replace(/\n/g, " ")}`;
  }
  const container = /^<(toggle|tab|columns|tabs|column|synced-block|synced-block-reference)\b([^>]*)>\n([\s\S]*)\n<\/\1>\s*$/.exec(raw);
  if (container) return containerToObsidian(container[1], container[2], container[3]) ?? raw;
  if (/^<table[\s>]/.test(raw)) return tagTableToObsidian(raw) ?? raw;
  const equation = /^<equation\b[^>]*>\s*([\s\S]*?)\s*<\/equation>\s*$/.exec(raw);
  if (equation) return `$$\n${equation[1]}\n$$`;
  const linked = linkedToObsidian(raw);
  if (linked) return linked;
  const box = /^<callout\b([^>]*)>\n?([\s\S]*?)\n?<\/callout>\s*$/.exec(raw);
  if (!box) return raw;
  const icon = /\bicon="([^"]*)"/.exec(box[1])?.[1] ?? "";
  const color = /\bcolor="([^"]*)"/.exec(box[1])?.[1] ?? "";
  if (/\s(?!icon=|color=)[\w-]+=/.test(box[1].replace(/"[^"]*"/g, '""')) || (icon && !/^\p{Extended_Pictographic}[\p{Extended_Pictographic}\u{FE0F}\u{200D}\p{Emoji_Modifier}]*$/u.test(icon) && !NOTION_ICON.test(icon))) return raw;
  const known = CALLOUTS.find((style) => style[1].replace(/\uFE0F/g, "") === icon.replace(/\uFE0F/g, "") && style[2] === color);
  const { blocks } = splitBlocks(box[2]);
  let title = "";
  // A title with several styles comes back in pieces, so it is recognised after they are joined.
  const first = blocks[0]?.kind === "para" ? inlineToObsidian(blocks[0].raw.trim()) : "";
  if (/^\*\*[^\n]+\*\*$/.test(first) && !first.slice(2, -2).includes("**")) {
    title = first.slice(2, -2);
    blocks.shift();
  }
  const type = known ? known[0] : icon ? `note|${icon}${color ? ` ${color}` : ""}` : "note";
  const body = joinConverted(blocks.map((block) => ({ kind: block.kind, text: toObsidian(block) })));
  return callout(type, "", title, body);
}

function containerToObsidian(tag: string, attributes: string, inner: string): string | null {
  const blocks = splitBlocks(inner).blocks;
  if (tag.startsWith("synced")) return callout("synced", "", "Synced block", nestedToObsidian(inner));
  if (tag === "columns" || tag === "tabs") {
    return blocks.every((block) => new RegExp(`^<${tag.slice(0, -1)}[\\s>]`).test(block.raw)) ? callout(tag, "", "", nestedToObsidian(inner)) : null;
  }
  if (tag === "column") return callout(`column${/ratio="([\d.]+)"/.test(attributes) ? `|${/ratio="([\d.]+)"/.exec(attributes)![1]}` : ""}`, "", "", nestedToObsidian(inner));
  if (/\s(?!heading=|color=)[\w-]+=/.test(attributes)) return null;
  const details = [/heading="(h[1-4])"/.exec(attributes)?.[1], /color="(\w+)"/.exec(attributes)?.[1]].filter(Boolean).join(" ");
  const [title, ...rest] = blocks;
  const named = title?.kind === "para" && !/<br|\n/.test(title.raw);
  const body = named || title?.raw.trim() === "<p />" ? rest : blocks;
  return callout(tag + (details ? `|${details}` : ""), tag === "toggle" ? "-" : "", named ? inlineToObsidian(title.raw) : "",
    joinConverted(body.map((block) => ({ kind: block.kind, text: toObsidian(block) }))));
}

function nestedToObsidian(text: string): string {
  return joinConverted(splitBlocks(text).blocks.map((block) => ({ kind: block.kind, text: toObsidian(block) })).filter((part) => part.text));
}

export function joinConverted(parts: Array<{ kind: BlockKind; text: string }>): string {
  return parts.map((part, index) => (index ? defaultGap(parts[index - 1].kind, part.kind) : "") + part.text).join("");
}

export const defaultGap = (previous: BlockKind, next: BlockKind): string => previous === "list" && next === "list" ? "\n" : "\n\n";

// ---------------------------------------------------------------- Comparison keys

function noteKey(block: RawBlock, image: ImageRef | undefined, imageKey: ImageKey): string {
  switch (block.kind) {
    case "heading": {
      const [, mark, text] = /^(#+)\s*([\s\S]*?)(?:\s+#+)?\s*$/.exec(block.raw)!;
      return `h${Math.min(mark.length, 4)}:${canonicalInline(text)}`;
    }
    case "list": return listKey(block.list!);
    case "comment": return `comment:${block.raw}`;
    case "code": {
      const { language, code } = readCode(block.raw);
      return `code:${sameLanguage(language)}:${code.replace(/[ \t]+$/gm, "")}`;
    }
    case "math": return `math:${mathBody(block.raw)}`;
    case "table": return `table:${block.raw.split("\n").map((line, index) => cells(line).map((cell) =>
      index === 1 ? "-" : canonicalInline(cell, true).replace(/\n/g, "<br>")).join("|")).join("\n")}`;
    case "rule": return "rule";
    case "image": return `image:${image ? `${imageKey(image)}:${image.caption}` : block.raw.trim()}`;
    case "quote": {
      const text = unquote(block.raw);
      const head = /^\[!([^\]]+)\][+-]?[ \t]*(.*)/.exec(text);
      if (!head) return `quote:${nestedKey(text)}`;
      const type = head[1].trim().toLowerCase();
      const title = head[2].trim().replace(/^\*\*(.+)\*\*$/, "$1");
      const shown = CALLOUT_ALIASES[type] ?? (type.includes("|") || CONTAINERS.includes(type) || CALLOUTS.some(([name]) => name === type) ? type : "note");
      return `callout:${shown.replace(/\uFE0F/g, "")}:${canonicalInline(title)}:${nestedKey(text.split("\n").slice(1).join("\n"))}`;
    }
    case "tag": return tagKey(block.raw);
    default: return `p:${canonicalInline(block.raw)}`;
  }
}

/** HTML that has a Notion block is compared by what it shows, whatever its size or extra attributes. */
function tagKey(raw: string): string {
  const name = /^<([\w-]+)/.exec(raw)?.[1] ?? "";
  if (name === "details") return noteKey({ kind: "quote", gap: "", raw: detailsToCallout(raw) }, undefined, defaultImageKey);
  const source = ["iframe", "video", "audio"].includes(name) ? attribute(raw, "src") : "";
  if (source) return `${name}:${source}:${unescapeHtml(attribute(raw, "title"))}`;
  return `tag:${comparableNotion(raw).replace(/\s+/g, " ")}`;
}

function nestedKey(text: string): string {
  return splitBlocks(text).blocks.filter((block) => block.kind !== "comment").map((block) => noteKey(block, block.kind === "image" ? parseImage(block.raw) : undefined, defaultImageKey)).join("\u0001");
}

function listKey(list: ListInfo): string {
  const body = itemBlocks(list.text).filter((block) => block.kind !== "comment")
    .map((block) => block.kind === "para" ? canonicalInline(block.raw) : noteKey(block, block.kind === "image" ? parseImage(block.raw) : undefined, defaultImageKey)).filter(Boolean);
  return `li:${list.depth}:${/^\d/.test(list.marker) ? "1" : "-"}:${body.join("\n").replace(/\n+/g, "\n").trim()}`;
}

function cells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return inner.split(/(?<!\\)\|/).map((cell) => cell.trim());
}
