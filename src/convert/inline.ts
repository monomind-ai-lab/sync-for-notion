// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Inline text conversion between Obsidian Markdown and Notion-flavored Markdown (v2).

import { TARGET, tidyStyles } from "./styles";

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
const LINK_TARGET = /(?<!\\)\]\((?:[^()\s\\]|\\.|\([^()\s]*\))*(?:\s+"[^"\n]*")?\)/g;
const BARE_URL = /https?:\/\/[^\s<>()[\]|]+/g;

/** Swaps protected text for private-use placeholders so later rules cannot touch it. */
class Stash {
  private static count = 0;
  private readonly id = Stash.count++;
  private readonly values: string[] = [];
  put = (value: string): string => `\uE000${this.id}:${this.values.push(value) - 1}\uE001`;
  /** Protects link targets in a way that keeps the link recognisable. */
  putTargets = (text: string): string => text.replace(LINK_TARGET, (target) => `]${TARGET}${this.put(target.slice(1))}`);
  valueOf = (token: string): string => this.restore(token);
  restore(text: string): string {
    // Rules can be nested, so another stash's placeholders are left for it to restore.
    const own = new RegExp(`\uE000${this.id}:(\\d+)\uE001`, "g");
    let result = text;
    while (result.search(own) >= 0) result = result.replace(own, (_match, index: string) => this.values[Number(index)]);
    return result;
  }
}

const RAISED: Record<string, string> = Object.fromEntries([..."0123456789+-=()abcdefghijklmnoprstuvwxyz"].map((char, index) => [char, [..."⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ"][index]]));
const LOWERED: Record<string, string> = Object.fromEntries([..."0123456789+-=()aehijklmnoprstuvx"].map((char, index) => [char, [..."₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ"][index]]));
const SAME_TAGS: Record<string, string> = { strong: "b", em: "i", del: "s", strike: "s", ins: "u" };
const COLORS = "gray|brown|orange|yellow|green|blue|purple|pink|red";

/** HTML that Obsidian renders but Notion would show as literal text. */
function simplifyHtml(source: string): string {
  if (!source.includes("<")) return source;
  const shift = (letters: Record<string, string>) => (_match: string, text: string): string =>
    [...text].every((char) => letters[char] || char === " ") ? [...text].map((char) => letters[char] ?? char).join("") : text;
  return source
    .replace(/(?<!\\)<(\/?)(strong|em|del|strike|ins)>/gi, (_match, slash: string, tag: string) => `<${slash}${SAME_TAGS[tag.toLowerCase()]}>`)
    .replace(/(?<!\\)<(kbd|samp|tt)>([^<`\n]+)<\/\1>/gi, "`$2`")
    .replace(/(?<!\\)<sup>([^<\n]*)<\/sup>/gi, shift(RAISED))
    .replace(/(?<!\\)<sub>([^<\n]*)<\/sub>/gi, shift(LOWERED))
    .replace(/(?<!\\)<mark\b[^>\n]*>([^<\n]*)<\/mark>/gi, '<span color="yellow_bg">$1</span>')
    .replace(new RegExp(`(?<!\\\\)<(font|span)\\s(?:style="\\s*color:\\s*|color=")(${COLORS});?\\s*">([^<\\n]*)</\\1>`, "gi"), '<span color="$2">$3</span>')
    .replace(/(?<!\\)<a\s[^>\n]*?href="(https?:[^"\s]+)"[^>\n]*>([^<\n]+)<\/a>/gi, "[$2]($1)")
    .replace(/(?<!\\)<\/?(?:div|center|font|small|big|abbr|cite)(?:\s[^>\n]*)?>/gi, "");
}

/** Double dollars inside a line are display math in Obsidian, but plain text in Notion. */
const inlineDisplayMath = (text: string): string => text.replace(/(?<![\\$])\$\$([^$\n]+?)\$\$(?!\$)/g, (_match, math: string) => `$${math.trim()}$`);

const escapeAll = (text: string): string => text.replace(/[\\`*_~$[\]<>{}|^]/g, "\\$&");
const unescapeAll = (text: string): string => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");

export function inlineToNotion(source: string, options: { table?: boolean } = {}): string {
  const stash = new Stash();
  let text = source.replace(/[\uE000-\uE004]/g, "");
  // Notion misreads a pipe inside backticks in a table and can swallow the blocks around it, so use its tag there.
  const keepCode = (match: string, _ticks: string, code: string): string => stash.put(options.table && code.includes("|")
    ? `<code>${escapeAll(code.replace(/\\\|/g, "|"))}</code>` : match);
  text = text.replace(CODE_SPAN, keepCode);
  text = inlineDisplayMath(simplifyHtml(text)).replace(CODE_SPAN, keepCode);
  text = text.replace(/(<date\b[^>\n]*?)\s*\/?>(?:[^<\n]*<\/date>)?/g, (_match, date: string) => stash.put(`${date} />`));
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
  return stash.restore(text).replaceAll(TARGET, "");
}

export function inlineToObsidian(source: string, options: { table?: boolean } = {}): string {
  const stash = new Stash();
  let text = source.replace(/[\uE000-\uE004]/g, "");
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
  text = text.replace(/<mention url="(https:[^"\s]+)"[^>\n]*?(?:\/>|>([^<\n]*)<\/mention>)/g, (_match, url: string, label?: string) =>
    `[${(label || "Notion page").replace(/[[\]]/g, "\\$&")}](${url})`);
  text = text.replace(/(<date start="([^"]*)"(?: end="([^"]*)")?[^>\n]*?)\s*\/>/g, (_match, date: string, start: string, end?: string) =>
    stash.put(`${date}>${start}${end ? ` to ${end}` : ""}</date>`));
  text = unwrapDiscussions(stash.putTargets(text));
  text = tidyStyles(text, stash.valueOf);
  text = text.replace(BARE_URL, stash.put);
  text = replaceTag(text, "s", "~~");
  text = replaceTag(text, "i", "*");
  text = replaceTag(text, "b", "**");
  text = text.replace(/<span color="yellow_bg">((?:(?!<\/?span)[^\n=])*)<\/span>/g, (match, inner: string) =>
    inner && inner === inner.trim() ? `==${inner}==` : match);
  text = relaxEscapes(text, options.table ?? false);
  return stash.restore(text).replaceAll(TARGET, "");
}

/** Comment anchors are not note content; dropping them keeps a new comment from looking like an edit. */
export function unwrapDiscussions(text: string): string {
  return text
    .replace(/<span discussion-urls="[^"]*">((?:(?!<\/?span)[\s\S])*)<\/span>/g, "$1")
    .replace(/ discussion-urls="[^"]*"/g, "");
}

const isWord = (char: string | undefined): boolean => char !== undefined && /[\p{L}\p{N}]/u.test(char);
const isEdge = (char: string | undefined): boolean => char !== undefined && !/[\p{L}\p{N}\s]/u.test(char);

function replaceTag(text: string, tag: string, mark: string): string {
  const pattern = new RegExp(`<${tag}>((?:(?!</?${tag}>)[\\s\\S])*)</${tag}>`, "g");
  return text.replace(pattern, (match: string, inner: string, at: number) => {
    if (!inner || inner !== inner.trim() || /<br\b|\n/.test(inner)) return match;
    // Markdown doesn't see a mark that sits between a letter and punctuation, so the tag stays there.
    if (isWord(text[at - 1]) && isEdge(inner[0])) return match;
    if (isWord(text[at + match.length]) && isEdge(inner[inner.length - 1])) return match;
    return `${mark}${inner}${mark}`;
  });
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
  let text = source.replace(CODE_SPAN, stash.put);
  text = inlineDisplayMath(simplifyHtml(text)).replace(CODE_SPAN, stash.put).replace(MATH_SPAN, stash.put);
  text = text.replace(/(<date\b[^>\n]*?)\s*\/?>(?:[^<\n]*<\/date>)?/g, (_match, date: string) => stash.put(`${date} />`));
  text = text.replace(/(!?\[\[)([^\]\n]+)(\]\])/g, (_match, open: string, inner: string, close: string) =>
    stash.put(open + inner.replace(/\\\|/g, "|") + close));
  text = text.replace(/<(https?:\/\/[^\s>]+)>/g, "$1");
  text = text.replace(/(?<!!)\[([^\][\n]+)\]\(([^()\s]+)\)/g, (match, label: string, url: string) => label === url ? url : match);
  text = stash.putTargets(text).replace(BARE_URL, stash.put);
  text = relaxEscapes(text, table);
  text = text.replace(/<br\s*\/?>/gi, "\n").replace(/\\\n/g, "\n");
  text = text.replace(/\\[*_~=]/g, stash.put);
  text = text.replace(/==(?=\S)([^=\n]*[^=\s])==/g, '<span color="yellow_bg">$1</span>');
  text = text.replace(/\*\*(?=\S)([^\n]*?\S)\*\*(?!\*)/g, "<b>$1</b>").replace(/(?<![\p{L}\p{N}_])__(?=\S)([^\n]*?\S)__(?![\p{L}\p{N}_])/gu, "<b>$1</b>");
  text = text.replace(/\*(?=[^\s*])([^*\n]*?[^\s*])\*/g, "<i>$1</i>").replace(/(?<![\p{L}\p{N}_])_(?=[^\s_])([^\n]*?[^\s])_(?![\p{L}\p{N}_])/gu, "<i>$1</i>");
  text = text.replace(/\*([^\s*])\*/g, "<i>$1</i>").replace(/~~(?=\S)([^\n]*?\S)~~/g, "<s>$1</s>");
  text = tidyStyles(unwrapDiscussions(text), stash.valueOf);
  text = text.split("\n").map((line) => line.trim().replace(/[ \t]+/g, " ")).join("\n");
  return stash.restore(text).replaceAll(TARGET, "");
}
