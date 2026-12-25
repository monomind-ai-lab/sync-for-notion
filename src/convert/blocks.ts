// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Gives every block both an Obsidian and a Notion spelling, plus a key that is equal when they mean the same.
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
const LANGUAGES: Record<string, string> = {
  js: "javascript", ts: "typescript", py: "python", rb: "ruby", sh: "shell", bash: "shell", zsh: "shell", yml: "yaml",
  md: "markdown", cs: "c#", cpp: "c++", txt: "", text: "", plaintext: "", "plain text": "", tex: "latex", rs: "rust", kt: "kotlin"
};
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
    blocks: blocks.map((block) => {
      const image = block.kind === "image" ? parseImage(block.raw) : undefined;
      const converted = toObsidian(block);
      // The key is taken from the Obsidian spelling, so both sides are compared in one dialect.
      const [note] = block.kind === "list" ? [{ ...block, raw: converted }] : splitBlocks(converted).blocks;
      const asNote = note ?? { ...block, raw: converted };
      const key = block.kind === "tag" && asNote.kind === "tag" ? tagKey(block.raw)
        : block.kind === "list" ? listKey(block.list!, inlineBody(unwrapParagraphs(block.list!.text), (text) => inlineToObsidian(text)))
        : noteKey(asNote, image, imageKey);
      return { kind: asNote.kind, gap: block.gap, raw: block.raw, converted, key, fragile: FRAGILE.test(block.raw), image };
    })
  };
}

const defaultImageKey: ImageKey = (image) => stripSignedQueries(image.target);

export function parseImage(raw: string): ImageRef | undefined {
  const wiki = /^\s*!\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]\s*$/.exec(raw);
  if (wiki) return { target: wiki[1].replace(/\\$/, "").trim(), caption: imageCaption(wiki[2] ?? ""), local: true };
  const markdown = /^\s*!\[([^\]\n]*)\]\((?:<([^>\n]+)>|(\S+?))(?:\s+"[^"\n]*")?\)\s*$/.exec(raw);
  if (!markdown) return undefined;
  const target = markdown[2] ?? markdown[3];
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
    case "table": return block.raw.split("\n").map((line, index) => index === 1 ? line.trim() : inlineToNotion(line.trim(), { table: true })).join("\n");
    case "image": return image && !image.local ? `![${image.caption}](${image.target})` : block.raw;
    case "para": return inlineToNotion(block.raw.split("\n").map((line) => line.trimStart()).join("\n"));
    default: return block.raw;
  }
}

/** Converts text but leaves fenced code inside it alone. */
function inlineBody(text: string, convert: (part: string) => string, code: (part: string) => string = (part) => part): string {
  return text.split(/((?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$))/).filter((_part, index) => index % 3 !== 2)
    .map((part, index) => index % 2 === 1 ? part.replace(/^\n?/, "") : convert(part))
    .reduce((whole, part, index, parts) => whole + (index % 2 === 1 ? (parts[index - 1] ? "\n" : "") + code(part) : part), "");
}

function listToNotion(list: ListInfo): string {
  const indent = " ".repeat(list.parentWidths.reduce((total, width) => total + width, 0));
  const marker = /^\d/.test(list.marker) ? list.marker.replace(")", ".") : "-";
  const inner = " ".repeat(marker.length + 1);
  const [first, ...rest] = inlineBody(list.text, (text) => inlineToNotion(text), codeToNotion).split("\n");
  return [`${indent}${marker} ${first}`, ...rest.map((line) => line ? indent + inner + line : "")].join("\n");
}

const unquote = (raw: string): string => raw.split("\n").map((line) => line.replace(/^>[ \t]?/, "")).join("\n");
const quote = (text: string): string => text.split("\n").map((line) => line ? `> ${line}` : ">").join("\n");

function quoteToNotion(raw: string): string {
  const [first, ...rest] = unquote(raw).split("\n");
  const head = /^\[!([^\]|]+)(?:\|([^\]]*))?\][+-]?[ \t]*(.*)$/.exec(first);
  if (!head) return quote(nestedToNotion(unquote(raw)));
  const type = head[1].trim().toLowerCase();
  const style = CALLOUTS.find(([name]) => name === (CALLOUT_ALIASES[type] ?? type)) ?? CALLOUTS[0];
  const custom = /^(\S+)(?: (\w+))?$/.exec(head[2]?.trim() ?? "");
  const useCustom = custom && /\p{Extended_Pictographic}/u.test(custom[1]);
  const icon = useCustom ? custom[1] : style[1];
  const color = useCustom ? custom[2] : style[2];
  const body = nestedToNotion(rest.join("\n")).trim();
  const title = head[3].trim() ? `<b>${inlineToNotion(head[3].trim().replace(/^\*\*(.+)\*\*$/, "$1"))}</b>` : "";
  return `<callout icon="${icon}"${color ? ` color="${color}"` : ""}>\n${[title, body].filter(Boolean).join("\n\n")}\n</callout>`;
}

/** Converts a complete Markdown fragment that sits inside a quote or callout. */
function nestedToNotion(text: string): string {
  const { blocks } = splitBlocks(text);
  return joinConverted(blocks.map((block) => ({ kind: block.kind, text: toNotion(block, block.kind === "image" ? parseImage(block.raw) : undefined) }))
    .map((block) => block.kind === "image" && !/^!\[[^\]]*\]\(https?:/.test(block.text) ? { ...block, text: inlineToNotion(block.text.trim()) } : block));
}

const mathBody = (raw: string): string => raw.trim().replace(/^\$\$/, "").replace(/\$\$$/, "").trim();

const unindentCode = (raw: string): string => raw.split("\n").map((line) => line.replace(/^(?: {4}|\t)/, "")).join("\n");

function codeToNotion(raw: string): string {
  const { language, code } = readCode(raw);
  const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const mark = "`".repeat(longest + 1);
  // Without a language, Notion guesses one.
  return `${mark}${language || "txt"}\n${code}\n${mark}`;
}

/** Reads fenced code, code whose fence is never closed, and code made by indenting. */
function readCode(raw: string): { language: string; code: string } {
  const lines = raw.split("\n");
  const open = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(lines[0]);
  if (!open) return { language: "", code: unindentCode(raw) };
  const closed = lines.length > 1 && new RegExp(`^[ \\t]*\\${open[2][0]}{${open[2].length},}[ \\t]*$`).test(lines[lines.length - 1]);
  return { language: open[3].trim().split(/\s+/)[0], code: lines.slice(1, closed ? -1 : undefined).join("\n") };
}

// ---------------------------------------------------------------- Notion to Obsidian

function toObsidian(block: RawBlock): string {
  switch (block.kind) {
    case "heading": return block.raw.replace(/^(#+\s+)([\s\S]*)$/, (_match, mark: string, text: string) => mark + inlineToObsidian(text));
    case "list": return listToObsidian(block.list!, "\t");
    case "quote": return quote(nestedToObsidian(unquote(block.raw)));
    case "table": return block.raw.split("\n").map((line, index) => index === 1 ? line : inlineToObsidian(line, { table: true })).join("\n");
    case "para": return breaks(inlineToObsidian(block.raw));
    case "tag": return tagToObsidian(block.raw);
    case "code": return block.raw.replace(/^(`{3,})txt(?=\n)/, "$1");
    default: return block.raw;
  }
}

/** Notion wraps later paragraphs of a list item in a tag. */
const unwrapParagraphs = (text: string): string => text.replace(/\n+<p>\n([\s\S]*?)\n<\/p>/g, "\n\n$1");

const breaks = (text: string): string => text.replace(/<br\s*\/?>/g, "\n").replace(/\\\n/g, "\n");

function listToObsidian(list: ListInfo, indentUnit: string): string {
  const indent = indentUnit.repeat(list.depth);
  const [first, ...rest] = inlineBody(unwrapParagraphs(list.text), (text) => breaks(inlineToObsidian(text))).split("\n");
  return [`${indent}${list.marker} ${first}`, ...rest.map((line) => line ? `${indent}${" ".repeat(list.marker.length + 1)}${line}` : "")].join("\n");
}

function tagToObsidian(raw: string): string {
  if (/^<p\s*\/>$/.test(raw.trim())) return "";
  const plain = /^<(p|quote)>\n([\s\S]*?)\n<\/\1>\s*$/.exec(raw);
  if (plain) return plain[1] === "quote" ? quote(nestedToObsidian(plain[2])) : nestedToObsidian(plain[2]);
  const callout = /^<callout\b([^>]*)>\n?([\s\S]*?)\n?<\/callout>\s*$/.exec(raw);
  if (!callout) return raw;
  const icon = /\bicon="([^"]*)"/.exec(callout[1])?.[1] ?? "";
  const color = /\bcolor="([^"]*)"/.exec(callout[1])?.[1] ?? "";
  if (/\s(?!icon=|color=)[\w-]+=/.test(callout[1].replace(/"[^"]*"/g, '""')) || (icon && !/^\p{Extended_Pictographic}[\p{Extended_Pictographic}\u{FE0F}\u{200D}\p{Emoji_Modifier}]*$/u.test(icon))) return raw;
  const known = CALLOUTS.find((style) => style[1].replace(/\uFE0F/g, "") === icon.replace(/\uFE0F/g, "") && style[2] === color);
  const { blocks } = splitBlocks(callout[2]);
  let title = "";
  const bold = blocks[0]?.kind === "para" ? /^(?:<b>((?:(?!<\/?b>)[^\n])+)<\/b>|\*\*([^*\n]+)\*\*)$/.exec(blocks[0].raw.trim()) : null;
  if (bold) {
    title = inlineToObsidian(bold[1] ?? bold[2]);
    blocks.shift();
  }
  const type = known ? known[0] : icon ? `note|${icon}${color ? ` ${color}` : ""}` : "note";
  const body = joinConverted(blocks.map((block) => ({ kind: block.kind, text: toObsidian(block) })));
  return [`> [!${type}]${title ? ` ${title}` : ""}`, ...(body ? [quote(body)] : [])].join("\n");
}

function nestedToObsidian(text: string): string {
  return joinConverted(splitBlocks(text).blocks.map((block) => ({ kind: block.kind, text: toObsidian(block) })));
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
    case "list": return listKey(block.list!, block.list!.text);
    case "code": {
      const { language, code } = readCode(block.raw);
      return `code:${LANGUAGES[language.toLowerCase()] ?? language.toLowerCase()}:${code.replace(/[ \t]+$/gm, "")}`;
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
      const shown = CALLOUT_ALIASES[type] ?? (type.includes("|") || CALLOUTS.some(([name]) => name === type) ? type : "note");
      return `callout:${shown.replace(/\uFE0F/g, "")}:${canonicalInline(title)}:${nestedKey(text.split("\n").slice(1).join("\n"))}`;
    }
    case "tag": return tagKey(block.raw);
    default: return `p:${canonicalInline(block.raw)}`;
  }
}

const tagKey = (raw: string): string => `tag:${comparableNotion(raw).replace(/\s+/g, " ")}`;

function nestedKey(text: string): string {
  return splitBlocks(text).blocks.map((block) => noteKey(block, block.kind === "image" ? parseImage(block.raw) : undefined, defaultImageKey)).join("\u0001");
}

function listKey(list: ListInfo, text: string): string {
  const body = inlineBody(text, (part) => canonicalInline(part), (part) => noteKey({ kind: "code", gap: "", raw: part }, undefined, defaultImageKey));
  return `li:${list.depth}:${/^\d/.test(list.marker) ? "1" : "-"}:${body.replace(/\n+/g, "\n")}`;
}

function cells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return inner.split(/(?<!\\)\|/).map((cell) => cell.trim());
}
