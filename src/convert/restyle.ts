// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Keeps the note's own way of writing when a block was edited in Notion. Only what the edit changed is taken over.
import { alignTexts, splitWords } from "./align";
import { keepCodeStyle, parseNote, type Block } from "./blocks";

/** Beyond these sizes the search would be noticeable, so the block is taken as Notion wrote it. */
const MAX_CHANGES = 300;
const MAX_TRIES = 1500;
const MAX_CHARACTERS_READ = 150_000;
const MAX_COMPARISONS = 40_000;
const PAIR_REACH = 6;

interface Change { note: string; notion: string; }

/** `text` with every spelling from the old block that can be put back without changing what the text means. */
export function keepStyle(old: Block | null, text: string): string {
  if (!old || !text) return text;
  if (old.kind === "code") text = keepCodeStyle(old.raw, text);
  if (old.kind === "table") text = keepRows(old, text);
  if (old.kind !== "list") return restyle(old.raw, text);
  const [before, after] = [outdent(old.raw), outdent(text)];
  const indent = depthOf(before.indent) === depthOf(after.indent) ? before.indent : after.indent;
  return restyle(before.text, after.text).split("\n").map((line) => line ? indent + line : line).join("\n");
}

/** Puts back whole rows first, since a long table has too many small differences to try one by one. */
function keepRows(old: Block, text: string): string {
  const [next] = parseNote(text).blocks;
  const [rows, lines] = [old.raw.split("\n"), text.split("\n")];
  const [before, after] = [old.key.split("\n"), next.key.split("\n")];
  if (next.kind !== "table" || rows.length !== before.length || lines.length !== after.length) return text;
  const kept = alignTexts(after, before);
  return lines.map((line, index) => kept[index] >= 0 ? rows[kept[index]] : line).join("\n");
}

function outdent(text: string): { indent: string; text: string } {
  const indent = /^[ \t]*/.exec(text)![0];
  return { indent, text: text.split("\n").map((line) => line.startsWith(indent) ? line.slice(indent.length) : line.trimStart()).join("\n") };
}

/** Rough on purpose: two spaces, four spaces and a tab are all one level in some notes. */
const depthOf = (indent: string): number => indent.includes("\t") ? indent.replace(/ /g, "").length : Math.ceil(indent.length / 4);

function restyle(note: string, notion: string): string {
  const meaning = (text: string): string => parseNote(text).blocks.map((block) => block.key).join("\u0002");
  const goal = meaning(notion);
  if (meaning(note) === goal) return note;
  const parts = changesBetween(note, notion);
  const open = parts.flatMap((part, index) => typeof part === "string" ? [] : [index]);
  if (open.length > MAX_CHANGES) return notion;
  const isPlain = !/[<`]|\[!/.test(note + notion);
  const canKeep = open.filter((index) => !isPlain || !changesWords(parts[index] as Change));
  const kept = new Set<number>();
  const write = (extra: number[]): string => parts.map((part, index) =>
    typeof part === "string" ? part : kept.has(index) || extra.includes(index) ? part.note : part.notion).join("");
  let tries = Math.min(MAX_TRIES, Math.ceil(MAX_CHARACTERS_READ / notion.length));
  const keep = (group: number[]): boolean => {
    if (tries <= 0) return false;
    tries -= 1;
    if (meaning(write(group)) !== goal) return false;
    for (const index of group) kept.add(index);
    return true;
  };
  const search = (group: number[]): void => {
    if (!group.length || keep(group) || group.length === 1) return;
    const middle = group.length >> 1;
    search(group.slice(0, middle));
    search(group.slice(middle));
  };
  search(canKeep);
  // Marks come in pairs, and changing only one of the two would change the meaning.
  const marks = canKeep.filter((index) => !kept.has(index) && !/[\p{L}\p{N}]/u.test((parts[index] as Change).note + (parts[index] as Change).notion));
  marks.forEach((index, at) => {
    for (const other of marks.slice(at + 1, at + 1 + PAIR_REACH)) {
      if (kept.has(index)) return;
      if (!kept.has(other)) keep([index, other]);
    }
  });
  return write([]);
}

/** Plain words that were added or replaced are what the edit was about, so there is no point in trying the old ones. */
const changesWords = ({ note, notion }: Change): boolean => /[\p{L}\p{N}]/u.test(notion) && note.toLowerCase() !== notion.toLowerCase();

/** Text both share, in turn with the places where they differ. */
function changesBetween(note: string, notion: string): Array<string | Change> {
  const [left, right] = [splitWords(note), splitWords(notion)];
  const pairs = alignTexts(left, right);
  const parts: Array<string | Change> = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && pairs[i] === j) { parts.push(left[i]); i += 1; j += 1; continue; }
    const from = i;
    while (i < left.length && pairs[i] < 0) i += 1;
    const until = i < left.length ? pairs[i] : right.length;
    parts.push(...splitMarks(left.slice(from, i), right.slice(j, until)));
    j = until;
  }
  return parts;
}

/** Tells marks at the edge of a change apart from the words next to them, so either can be kept alone. */
function splitMarks(note: string[], notion: string[]): Change[] {
  const isMark = (word: string | undefined): boolean => word !== undefined && !/[\p{L}\p{N}\s]/u.test(word);
  const edge = (words: string[]): number => { let size = 0; while (isMark(words[size])) size += 1; return size; };
  const cut = (words: string[]): [string[], string[], string[]] => {
    const start = edge(words);
    const end = Math.max(start, words.length - edge([...words].reverse()));
    return [words.slice(0, start), words.slice(start, end), words.slice(end)];
  };
  const [a, b] = [cut(note), cut(notion)];
  return a.map((words, index) => ({ note: words.join(""), notion: b[index].join("") })).filter((change) => change.note || change.notion);
}

/** For each Notion block without an equal in the note, the note block it is an edited version of, or -1. */
export function pairEdited(remote: Block[], note: Block[], pairs: number[]): number[] {
  const edited = new Array<number>(remote.length).fill(-1);
  let previous = -1;
  for (let start = 0; start < remote.length; start += 1) {
    if (pairs[start] >= 0) { previous = pairs[start]; continue; }
    let end = start;
    while (end < remote.length && pairs[end] < 0) end += 1;
    const until = end < remote.length ? pairs[end] : note.length;
    const free = Array.from({ length: until - previous - 1 }, (_value, index) => previous + 1 + index);
    let last = previous;
    if ((end - start) * free.length <= MAX_COMPARISONS) {
      const words = new Map(free.map((index) => [index, wordsOf(note[index].key)]));
      for (let index = start; index < end; index += 1) {
        const own = wordsOf(remote[index].key);
        const match = free.find((at) => at > last && note[at].kind === remote[index].kind && isSimilar(own, words.get(at)!));
        if (match !== undefined) { edited[index] = match; last = match; }
      }
    }
    // A block rewritten from scratch still takes the place of the one that was there.
    last = previous;
    for (let index = start; index < end; index += 1) {
      if (edited[index] < 0) {
        const next = edited.slice(index + 1, end).find((at) => at >= 0) ?? until;
        if (last + 1 < next && note[last + 1].kind === remote[index].kind) edited[index] = last + 1;
      }
      if (edited[index] >= 0) last = edited[index];
    }
    start = end - 1;
  }
  return edited;
}

const wordsOf = (key: string): Set<string> => new Set(key.slice(key.indexOf(":") + 1).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

function isSimilar(left: Set<string>, right: Set<string>): boolean {
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared > 0 && shared * 2 >= Math.max(left.size, right.size);
}
