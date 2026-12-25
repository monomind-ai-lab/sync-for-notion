// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Inline text conversion between Obsidian Markdown and Notion-flavored Markdown (v2).

/** Tags Notion understands. Anything else that looks like a tag is sent as literal text. */
const INLINE_TAGS = ["b", "i", "s", "u", "code", "span", "mention", "date", "br", "link-preview"];
export const BLOCK_TAGS = [
  "p", "h1", "h2", "h3", "h4", "quote", "toggle", "ul", "ol", "li", "todo", "columns", "column", "tabs", "tab",
  "mail", "callout", "equation", "table-of-contents", "image", "pdf", "file", "audio", "video", "bookmark", "embed",
  "external_object_instance", "page", "folder", "database", "synced-block", "synced-block-reference",
  "meeting-notes", "meeting-notes-section-notes", "meeting-notes-section-summary", "meeting-notes-section-transcript",
  "custom-block", "table", "colgroup", "col", "tr", "th", "td", "unknown"
];
const ANY_TAG = [...INLINE_TAGS, ...BLOCK_TAGS].sort((a, b) => b.length - a.length).join("|");
const KNOWN_TAG = new RegExp(`</?(?:${ANY_TAG})(?=[\\s/>])[^>\\n]*>`, "g");
const STARTS_KNOWN_TAG = new RegExp(`^</?(?:${ANY_TAG})(?=[\\s/>])`);

const CODE_SPAN = /(?<![\\`])(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/g;
const MATH_SPAN = /(?<![\\$])\$(?![\s$])[^$\n]*?(?<![\s\\$])\$(?![\d$])/g;
const LINK_TARGET = /\]\((?:[^()\s\\]|\\.|\([^()\s]*\))*(?:\s+"[^"\n]*")?\)/g;
const BARE_URL = /https?:\/\/[^\s<>()[\]|]+/g;

/** Swaps protected text for private-use placeholders so later rules cannot touch it. */
class Stash {
  private static count = 0;
  private readonly id = Stash.count++;
  private readonly values: string[] = [];
  put = (value: string): string => `\uE000${this.id}:${this.values.push(value) - 1}\uE001`;
  restore(text: string): string {
    // Rules can be nested, so another stash's placeholders are left for it to restore.
    const own = new RegExp(`\uE000${this.id}:(\\d+)\uE001`, "g");
    let result = text;
    while (result.search(own) >= 0) result = result.replace(own, (_match, index: string) => this.values[Number(index)]);
    return result;
  }
}

const escapeAll = (text: string): string => text.replace(/[\\`*_~$[\]<>{}|^]/g, "\\$&");
const unescapeAll = (text: string): string => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");

export function inlineToNotion(source: string, options: { table?: boolean } = {}): string {
  const stash = new Stash();
  let text = source.replace(/[\uE000\uE001]/g, "");
  // Notion misreads a pipe inside backticks in a table and can swallow the blocks around it, so use its tag there.
  text = text.replace(CODE_SPAN, (match, _ticks: string, code: string) => stash.put(options.table && code.includes("|")
    ? `<code>${escapeAll(code.replace(/\\\|/g, "|"))}</code>` : match));
  text = text.replace(MATH_SPAN, stash.put);
  // Obsidian links, embeds and footnotes have no Notion equivalent: keep them readable and reversible.
  text = text.replace(/(!?)\[\[([^\]\n]+)\]\]/g, (_match, bang: string, inner: string) =>
    stash.put(`${bang}\\[\\[${escapeAll(inner.replace(/\\\|/g, "|"))}\\]\\]`));
  text = text.replace(/\[\^([^\]\s]+)\]/g, (_match, id: string) => stash.put(`\\[\\^${escapeAll(id)}\\]`));
  text = text.replace(/!\[([^\]\n]*)\](?=\()/g, (_match, alt: string) => stash.put(`!\\[${escapeAll(alt)}\\]`));
  text = text.replace(/<https?:\/\/[^\s>]+>/g, stash.put);
  text = text.replace(LINK_TARGET, stash.put);
  text = text.replace(BARE_URL, stash.put);
  text = text.replace(/<br\s*\/?>/gi, () => stash.put("<br />"));
  text = text.replace(KNOWN_TAG, stash.put);
  text = text.replace(/(?<!\\)<(?=[A-Za-z/!?])/g, "\\<");
  text = text.replace(/==(?=\S)([^=\n]*[^=\s])==/g, '<span color="yellow_bg">$1</span>');
  text = text.replace(/(?<!\\)\$/g, "\\$");
  return stash.restore(text);
}

export function inlineToObsidian(source: string, options: { table?: boolean } = {}): string {
  const stash = new Stash();
  let text = source.replace(/[\uE000\uE001]/g, "");
  text = text.replace(CODE_SPAN, stash.put);
  text = text.replace(/<code>([\s\S]*?)<\/code>/g, (_match, inner: string) => {
    const code = unescapeAll(inner);
    const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(longest + 1);
    const pad = /^`|`$/.test(code) ? " " : "";
    return stash.put(`${fence}${pad}${options.table ? code.replace(/\|/g, "\\|") : code}${pad}${fence}`);
  });
  text = text.replace(MATH_SPAN, stash.put);
  text = text.replace(/(!?)\\\[\\\[((?:\\.|[^\\\]\n])+?)\\\]\\\]/g, (_match, bang: string, inner: string) => {
    const target = unescapeAll(inner);
    return stash.put(`${bang}[[${options.table ? target.replace(/\|/g, "\\|") : target}]]`);
  });
  text = text.replace(/\\\[\\\^((?:\\.|[^\\\]\s])+?)\\\]/g, (_match, id: string) => stash.put(`[^${unescapeAll(id)}]`));
  text = text.replace(/!\\\[((?:\\.|[^\\\]\n])*?)\\\]\(/g, (_match, alt: string) => `${stash.put(`![${unescapeAll(alt)}]`)}(`);
  text = text.replace(/(?<![!\\])\[([^\][\n]+)\]\(([^()\s]+)\)/g, (match, label: string, url: string) =>
    /^https?:/.test(url) && unescapeAll(label) === unescapeAll(url) ? stash.put(url) : match);
  text = text.replace(LINK_TARGET, stash.put);
  text = text.replace(BARE_URL, stash.put);
  text = unwrapDiscussions(text);
  text = replaceTag(text, "s", "~~");
  text = replaceTag(text, "i", "*");
  text = replaceTag(text, "b", "**");
  text = text.replace(/<span color="yellow_bg">((?:(?!<\/?span)[^\n=])*)<\/span>/g, (match, inner: string) =>
    inner && inner === inner.trim() ? `==${inner}==` : match);
  text = relaxEscapes(text, options.table ?? false);
  return stash.restore(text);
}

/** Comment anchors are not note content; dropping them keeps a new comment from looking like an edit. */
export function unwrapDiscussions(text: string): string {
  return text
    .replace(/<span discussion-urls="[^"]*">((?:(?!<\/?span)[\s\S])*)<\/span>/g, "$1")
    .replace(/ discussion-urls="[^"]*"/g, "");
}

function replaceTag(text: string, tag: string, mark: string): string {
  const pattern = new RegExp(`<${tag}>((?:(?!</?${tag}>)[\\s\\S])*)</${tag}>`, "g");
  return text.replace(pattern, (match, inner: string) =>
    inner && inner === inner.trim() && !/<br\b|\n/.test(inner) ? `${mark}${inner}${mark}` : match);
}

/** Removes the escapes Notion adds where the bare character means the same thing in Obsidian. */
export function relaxEscapes(source: string, table: boolean): string {
  const stash = new Stash();
  let text = source.replace(/\\\\/g, stash.put);
  text = text.replace(/\\\[[^\][\n]*\\\]\(/g, stash.put);
  text = text.replace(/\\([[\]{}^>:])/g, "$1");
  if (!table) text = text.replace(/\\\|/g, "|");
  text = text.replace(/\\(<[^\s]?[^\n>]*)/g, (match, rest: string) => STARTS_KNOWN_TAG.test(rest) ? match : rest);
  text = text.replace(/(?<=[\p{L}\p{N}])((?:\\_)+)(?=[\p{L}\p{N}])/gu, (run) => run.replace(/\\/g, ""));
  text = text.replace(/(^|\s)\\([*_])(?=\s|$)/g, "$1$2");
  text = text.replace(/(?<!~)\\~(?!\\?~)/g, "~");
  if (/\\\$/.test(text)) {
    text = text.split("\n").map((line) => {
      const bare = line.replace(/\\\$/g, "$");
      return new RegExp(MATH_SPAN.source).test(bare) ? line : bare;
    }).join("\n");
  }
  return stash.restore(text);
}

/** A comparison form in which equivalent spellings on either side become identical. */
export function canonicalInline(source: string, table = false): string {
  const stash = new Stash();
  let text = source.replace(CODE_SPAN, stash.put).replace(MATH_SPAN, stash.put);
  text = text.replace(/(!?\[\[)([^\]\n]+)(\]\])/g, (_match, open: string, inner: string, close: string) =>
    stash.put(open + inner.replace(/\\\|/g, "|") + close));
  text = text.replace(/<(https?:\/\/[^\s>]+)>/g, "$1");
  text = text.replace(/(?<!!)\[([^\][\n]+)\]\(([^()\s]+)\)/g, (match, label: string, url: string) => label === url ? url : match);
  text = text.replace(LINK_TARGET, stash.put).replace(BARE_URL, stash.put);
  text = relaxEscapes(text, table);
  text = text.replace(/<br\s*\/?>/gi, "\n").replace(/\\\n/g, "\n");
  text = text.replace(/<(\/?)b>/g, "**").replace(/<(\/?)i>/g, "*").replace(/<(\/?)s>/g, "~~");
  text = text.replace(/__(?=\S)([^\n]*?\S)__(?![\p{L}\p{N}_])/gu, "**$1**");
  text = text.replace(/(?<![\p{L}\p{N}_\\])_(?=[^\s_])([^\n]*?[^\s\\])_(?![\p{L}\p{N}_])/gu, "*$1*");
  text = text.split("\n").map((line) => line.trim().replace(/[ \t]+/g, " ")).join("\n");
  return stash.restore(text);
}
