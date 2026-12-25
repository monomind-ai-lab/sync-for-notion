// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Splits Markdown into blocks without losing a byte: every gap and block can be joined back exactly.
import { BLOCK_TAGS } from "./inline";

export type BlockKind = "heading" | "para" | "list" | "quote" | "code" | "math" | "table" | "rule" | "image" | "tag" | "comment";

export interface RawBlock {
  kind: BlockKind;
  /** Text between the previous block and this one. */
  gap: string;
  raw: string;
  /** Set for list items. */
  list?: ListInfo;
}

export interface ListInfo {
  depth: number;
  marker: string;
  /** Marker widths of the ancestors, used to indent for Notion. */
  parentWidths: number[];
  /** First line without indent and marker, then the remaining lines with the item indent removed. */
  text: string;
}

export interface SplitResult { blocks: RawBlock[]; tail: string; }

export const LIST_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*)|)$/;
const FENCE = /^([ \t]*)(`{3,}|~{3,})([^`]*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const RULE = /^ {0,3}(?:-[ \t]*){3,}$|^ {0,3}(?:\*[ \t]*){3,}$|^ {0,3}(?:_[ \t]*){3,}$/;
const HEADING = /^#{1,6}(?:\s|$)/;
const IMAGE = /^\s*(?:!\[\[[^\]\n]+\.(?:png|jpe?g|gif|webp|svg|bmp|avif|heic|tiff?)(?:[|#][^\]\n]*)?\]\]|!\[[^\]\n]*\]\((?:<[^>\n]+>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"\n]*")?\))\s*$/i;
/** Notes Obsidian hides: comments, and block ids on their own line. */
const COMMENT = /^(?:%%|<!--)/;
const BLOCK_TAG = new RegExp(`^<(${[...BLOCK_TAGS, "details", "iframe"].sort((a, b) => b.length - a.length).join("|")})(?=[\\s/>])`);

const width = (indent: string): number => [...indent].reduce((total, char) => char === "\t" ? total + 4 - (total % 4) : total + 1, 0);

function dedent(line: string, columns: number): string {
  let removed = 0;
  let index = 0;
  while (index < line.length && removed < columns && (line[index] === " " || line[index] === "\t")) {
    removed += line[index] === "\t" ? 4 - (removed % 4) : 1;
    index += 1;
  }
  return " ".repeat(Math.max(0, removed - columns)) + line.slice(index);
}

export function splitBlocks(text: string): SplitResult {
  const lines = text.split("\n");
  const blocks: RawBlock[] = [];
  let stack: Array<{ indent: number; width: number }> = [];
  let gap = "";
  let index = 0;

  const isTable = (at: number): boolean =>
    lines[at].includes("|") && at + 1 < lines.length && lines[at + 1].includes("-") && TABLE_RULE.test(lines[at + 1]) &&
    (lines[at + 1].includes("|") || /^\s*\|/.test(lines[at]));
  const startsBlock = (at: number): boolean => {
    const line = lines[at];
    return HEADING.test(line) || FENCE.test(line) || /^>/.test(line) || /^\s*\$\$/.test(line) || BLOCK_TAG.test(line) || IMAGE.test(line) || isTable(at) || COMMENT.test(line);
  };
  const fenceEnd = (at: number, line = lines[at]): number => {
    const mark = FENCE.exec(line)![2];
    const close = new RegExp(`^[ \\t]*\\${mark[0]}{${mark.length},}[ \\t]*$`);
    let end = at + 1;
    while (end < lines.length && !close.test(lines[end])) end += 1;
    return Math.min(end + 1, lines.length);
  };
  const take = (kind: BlockKind, end: number, list?: ListInfo): void => {
    // Trailing blank lines belong to the next gap.
    while (end > index + 1 && !lines[end - 1].trim()) end -= 1;
    blocks.push({ kind, gap, raw: lines.slice(index, end).join("\n"), ...(list ? { list } : {}) });
    index = end;
    gap = index < lines.length ? "\n" : "";
  };

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      gap += line + (index + 1 < lines.length ? "\n" : "");
      index += 1;
      continue;
    }

    const item = RULE.test(line) ? null : LIST_ITEM.exec(line);
    if (item && (stack.length > 0 || width(item[1]) < 4)) {
      const indent = width(item[1]);
      while (stack.length && indent <= stack[stack.length - 1].indent + 1) stack.pop();
      const content = indent + item[2].length + 1;
      // The item can start with a code block.
      let end = FENCE.test(item[3] ?? "") ? fenceEnd(index, item[3]) : index + 1;
      while (end < lines.length) {
        const next = lines[end];
        if (!next.trim()) {
          let after = end;
          while (after < lines.length && !lines[after].trim()) after += 1;
          if (after >= lines.length || LIST_ITEM.test(lines[after]) || width(/^[ \t]*/.exec(lines[after])![0]) < indent + 2) break;
          end = after;
          continue;
        }
        if (LIST_ITEM.test(next) || RULE.test(next)) break;
        const nextIndent = width(/^[ \t]*/.exec(next)![0]);
        if (nextIndent < indent + 2 && (startsBlock(end) || !lines[end - 1].trim())) break;
        end = FENCE.test(next) ? fenceEnd(end) : end + 1;
      }
      const rest = lines.slice(index + 1, end).map((value) => dedent(value, content));
      while (rest.length && !rest[rest.length - 1].trim()) rest.pop();
      const info: ListInfo = {
        depth: stack.length,
        marker: item[2],
        parentWidths: stack.map((parent) => parent.width),
        text: [item[3] ?? "", ...rest].join("\n")
      };
      stack.push({ indent, width: item[2].length + 1 });
      take("list", end, info);
      continue;
    }
    stack = [];

    if (FENCE.test(line)) { take("code", fenceEnd(index)); continue; }
    if (/^(?: {4}|\t)/.test(line) && (index === 0 || !lines[index - 1].trim())) {
      // Obsidian shows text indented this far as code.
      let end = index + 1;
      while (end < lines.length && (!lines[end].trim() || /^(?: {4}|\t)/.test(lines[end]))) end += 1;
      take("code", end);
      continue;
    }
    if (/^\s*\$\$/.test(line)) {
      let end = index + 1;
      if (!/\$\$.*\$\$\s*$/.test(line)) {
        while (end < lines.length && !lines[end].includes("$$")) end += 1;
        end = Math.min(end + 1, lines.length);
      }
      take("math", end);
      continue;
    }
    if (COMMENT.test(line)) {
      const close = line.startsWith("%%") ? "%%" : "-->";
      let end = index;
      let from = 2;
      while (end < lines.length && lines[end].indexOf(close, from) < 0) { end += 1; from = 0; }
      // Text after the comment on the same line makes it part of a paragraph. An open comment hides the rest of the note.
      if (end >= lines.length || lines[end].trimEnd().endsWith(close)) { take("comment", Math.min(end + 1, lines.length)); continue; }
    }
    if (/^\^[A-Za-z0-9-]+\s*$/.test(line)) { take("comment", index + 1); continue; }
    const tag = BLOCK_TAG.exec(line);
    if (tag) { take("tag", tagEnd(lines, index, tag[1])); continue; }
    if (HEADING.test(line)) { take("heading", index + 1); continue; }
    if (RULE.test(line)) { take("rule", index + 1); continue; }
    if (IMAGE.test(line)) { take("image", index + 1); continue; }
    if (/^>/.test(line)) {
      let end = index + 1;
      while (end < lines.length && /^>/.test(lines[end])) end += 1;
      take("quote", end);
      continue;
    }
    if (isTable(index)) {
      let end = index + 2;
      while (end < lines.length && lines[end].trim() && lines[end].includes("|")) end += 1;
      take("table", end);
      continue;
    }
    let end = index + 1;
    while (end < lines.length && lines[end].trim() && !startsBlock(end) && !(LIST_ITEM.test(lines[end]) && !RULE.test(lines[end]))) end += 1;
    take("para", end);
  }
  return { blocks, tail: gap };
}

function tagEnd(lines: string[], start: number, name: string): number {
  const pattern = new RegExp(`<${name}(?=[\\s/>])[^>]*?(/?)>|</${name}>`, "g");
  let depth = 0;
  let fence: RegExp | null = null;
  for (let index = start; index < lines.length; index += 1) {
    if (fence) { if (fence.test(lines[index])) fence = null; continue; }
    const opening = FENCE.exec(lines[index]);
    if (opening) { fence = new RegExp(`^[ \\t]*\\${opening[2][0]}{${opening[2].length},}[ \\t]*$`); continue; }
    for (const match of lines[index].matchAll(pattern)) {
      if (match[0].startsWith("</")) depth -= 1;
      else if (match[1] !== "/") depth += 1;
    }
    if (depth <= 0) return index + 1;
  }
  return lines.length;
}

export const joinBlocks = (result: SplitResult): string => result.blocks.map((block) => block.gap + block.raw).join("") + result.tail;
