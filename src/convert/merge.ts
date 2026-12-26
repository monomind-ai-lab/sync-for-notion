// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Applies one side's edits to the other, touching only the blocks that differ.
import { defaultGap, keepLanguage, type Block, type ParsedBody } from "./blocks";
import type { BlockKind } from "./split";

export interface BlockDiff { onlyLeft: Block[]; onlyRight: Block[]; }

/** Pairs equal blocks in order (longest common subsequence). Returns right index for each left block, or -1. */
export function alignBlocks(left: Array<{ key: string }>, right: Array<{ key: string }>): number[] {
  const pairs = new Array<number>(left.length).fill(-1);
  let start = 0;
  while (start < left.length && start < right.length && left[start].key === right[start].key) { pairs[start] = start; start += 1; }
  let endLeft = left.length;
  let endRight = right.length;
  while (endLeft > start && endRight > start && left[endLeft - 1].key === right[endRight - 1].key) {
    endLeft -= 1; endRight -= 1;
    pairs[endLeft] = endRight;
  }
  const rows = endLeft - start;
  const columns = endRight - start;
  if (!rows || !columns) return pairs;
  // Two very large rewrites are treated as a full replacement rather than spending seconds comparing them.
  if (rows * columns > 16_000_000) return pairs;
  const stride = columns + 1;
  const table = new Uint32Array((rows + 1) * stride);
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) {
      table[i * stride + j] = left[start + i].key === right[start + j].key
        ? table[(i + 1) * stride + j + 1] + 1
        : Math.max(table[(i + 1) * stride + j], table[i * stride + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < rows && j < columns) {
    if (left[start + i].key === right[start + j].key) { pairs[start + i] = start + j; i += 1; j += 1; }
    else if (table[(i + 1) * stride + j] >= table[i * stride + j + 1]) i += 1;
    else j += 1;
  }
  return pairs;
}

export function diffBlocks(left: Block[], right: Block[]): BlockDiff {
  const pairs = alignBlocks(left, right);
  const matched = new Set(pairs);
  return { onlyLeft: left.filter((_block, index) => pairs[index] < 0), onlyRight: right.filter((_block, index) => !matched.has(index)) };
}

/** Leaves out what only one side can show: empty Notion paragraphs, and comments in a note. */
export const visibleBlocks = (body: ParsedBody): Block[] => body.blocks.filter((block) => block.kind !== "comment" && (block.converted !== "" || block.raw.trim() === ""));

/** The note after taking Notion's version. Lines that did not change keep their exact Obsidian formatting. */
export function mergeIntoNote(note: ParsedBody, notion: ParsedBody, imageText: (block: Block) => string): string {
  const remote = visibleBlocks(notion);
  const pairs = alignBlocks(remote, note.blocks);
  const spaces = note.blocks.map((block) => block.kind === "list" ? /^( +)/.exec(block.raw)?.[1].length ?? 0 : 0).filter((size) => size > 0);
  const indentUnit = spaces.length ? " ".repeat(Math.max(2, Math.min(...spaces))) : "\t";
  let output = "";
  let previousNote = -1;
  let previousKind: BlockKind | null = null;
  // Comments never reach Notion, so they are put back after whatever they followed.
  const comments = note.blocks.map((block, index) => ({ block, index })).filter(({ block }) => block.kind === "comment");
  const addComments = (before: number): void => {
    while (comments.length && comments[0].index < before) {
      const { block, index } = comments.shift()!;
      output += (index === previousNote + 1 ? block.gap : previousKind ? "\n\n" : "") + block.raw;
      previousNote = index;
      previousKind = block.kind;
    }
  };
  const nextKept = (index: number): number => pairs.slice(index).find((at) => at >= 0) ?? note.blocks.length;
  remote.forEach((block, index) => {
    const at = pairs[index];
    addComments(at >= 0 ? at : previousNote >= -1 && note.blocks[previousNote + 1]?.kind === "comment" ? Math.min(previousNote + 2, nextKept(index)) : 0);
    // A block edited in place sits between the same neighbours, so its spacing can stay as it was.
    const replaces = at < 0 && previousNote >= -1 && previousNote + 1 < note.blocks.length && note.blocks[previousNote + 1].kind === block.kind &&
      !pairs.includes(previousNote + 1) ? previousNote + 1 : -1;
    const source = at >= 0 ? at : replaces;
    const text = at >= 0 ? note.blocks[at].raw
      : replaces >= 0 && block.kind === "code" ? keepLanguage(note.blocks[replaces].raw, block.converted)
      : block.image ? imageText(block)
      : block.kind === "list" ? block.converted.replace(/^\t+/gm, (tabs) => indentUnit.repeat(tabs.length)) : block.converted;
    const gap = source >= 0 && source === previousNote + 1 ? note.blocks[source].gap : previousKind ? defaultGap(previousKind, block.kind) : note.blocks[0]?.gap ?? "";
    output += gap + text;
    previousNote = source >= 0 ? source : -2;
    previousKind = block.kind;
  });
  addComments(note.blocks.length);
  return output + (note.tail || "\n");
}

export interface TextEdit { oldText: string; newText: string; }

export interface NotionPlan {
  mode: "none" | "edit" | "replace";
  edits: TextEdit[];
  /** Full page text, used when targeted edits are not possible. */
  fullText: string;
  /** Notion images the note no longer contains. They are removed as blocks because their links cannot be matched as text. */
  removedImages: Block[];
}

export class NotionOnlyContentError extends Error {}

type Segment = { same: true; at: number } | { same: false; from: number; to: number; blocks: Block[] };

/** Plans the smallest set of text edits that turns the Notion page into the note. */
export function planNotionUpdate(notion: ParsedBody, note: ParsedBody, noteText: (block: Block) => string = (block) => block.converted): NotionPlan {
  note = { ...note, blocks: note.blocks.filter((block) => block.kind !== "comment") };
  const removedImages: Block[] = [];
  const everyPair = alignBlocks(notion.blocks, note.blocks);
  // List items that Notion holds in one block are kept together or replaced together.
  notion.blocks.forEach((block, start) => {
    if (block.group === undefined || notion.blocks[start - 1]?.group === block.group) return;
    let end = start;
    while (notion.blocks[end]?.group === block.group) end += 1;
    const whole = everyPair.slice(start, end).every((at, index) => at >= 0 && at === everyPair[start] + index);
    if (!whole) everyPair.fill(-1, start, end);
  });
  // Work on the page as it will look once removed images are gone.
  const remote: Block[] = [];
  const pairs: number[] = [];
  notion.blocks.forEach((block, index) => {
    if (everyPair[index] < 0 && block.image && block.fragile) { removedImages.push(block); return; }
    remote.push(remote.length && removedImages.length && notion.blocks[index - 1] !== remote[remote.length - 1] ? { ...block, gap: defaultGap(remote[remote.length - 1].kind, block.kind) } : block);
    pairs.push(everyPair[index]);
  });
  const isKept = (index: number): boolean => pairs[index] >= 0 || (remote[index].converted === "" && !remote[index].fragile);

  const segments: Segment[] = [];
  let next = 0;
  let from = 0;
  const change = (to: number, until: number): void => {
    if (to > from || until > next) segments.push({ same: false, from, to, blocks: note.blocks.slice(next, until) });
  };
  for (let index = 0; index < remote.length; index += 1) {
    if (!isKept(index)) continue;
    const at = pairs[index];
    if (at < 0) {
      // An empty Notion paragraph stays where it is.
      if (index > from) change(index, next);
      segments.push({ same: true, at: index });
      from = index + 1;
      continue;
    }
    change(index, at);
    segments.push({ same: true, at: index });
    from = index + 1;
    next = at + 1;
  }
  change(remote.length, note.blocks.length);

  const lost = segments.flatMap((segment) => segment.same ? [] : remote.slice(segment.from, segment.to)).find((block) => block.fragile);
  if (lost) {
    throw new NotionOnlyContentError(`This edit would change content that only Notion can hold (${lost.raw.split("\n")[0].replace(/https:\/\/\S+/g, "…").slice(0, 60)}). Edit that part in Notion instead.`);
  }

  const targetOf = (list: Segment[]): string => {
    let text = "";
    let previous: { kind: BlockKind; at: number } | null = null;
    for (const segment of list) {
      const parts = segment.same
        ? [{ kind: remote[segment.at].kind, text: remote[segment.at].raw, at: segment.at }]
        : segment.blocks.map((block) => ({ kind: block.kind, text: noteText(block), at: -1 }));
      for (const part of parts) {
        if (previous) text += part.at >= 0 && previous.at === part.at - 1 && previous.at >= 0 ? remote[part.at].gap : defaultGap(previous.kind, part.kind);
        text += part.text;
        previous = part;
      }
    }
    return text;
  };
  const sourceOf = (start: number, end: number): string => remote.slice(start, end).map((block, index) => (index ? block.gap : "") + block.raw).join("");
  const span = (segment: Segment): [number, number] => segment.same ? [segment.at, segment.at + 1] : [segment.from, segment.to];

  const fullText = targetOf(segments);
  if (segments.every((segment) => segment.same)) return { mode: "none", edits: [], fullText, removedImages };
  const hasFragile = remote.some((block) => block.fragile);
  const replaceAll = (): NotionPlan => {
    if (hasFragile) throw new NotionOnlyContentError("This page has files or Notion-only blocks, and the changes could not be placed around them safely. Nothing was sent.");
    return { mode: "replace", edits: [], fullText, removedImages };
  };

  const pageText = sourceOf(0, remote.length);
  if (!pageText.trim()) return replaceAll();
  const regions: Array<[number, number]> = [];
  for (let index = 0; index < segments.length; index += 1) {
    if (segments[index].same) continue;
    let start = index;
    let end = index + 1;
    for (;;) {
      const oldText = sourceOf(span(segments[start])[0], span(segments[end - 1])[1]);
      // Compare against the images still on the page too, since Notion searches the whole page.
      if (oldText.trim() && targetOf(segments.slice(start, end)).trim() && occurrences(pageText, oldText) === 1) break;
      const before = segments[start - 1];
      const after = segments[end];
      const usable = (segment: Segment | undefined): boolean => Boolean(segment) && !(segment!.same && remote[segment!.at].fragile);
      if (usable(before)) start -= 1;
      else if (usable(after)) end += 1;
      else return replaceAll();
    }
    const last = regions[regions.length - 1];
    if (last && start < last[1]) { last[0] = Math.min(last[0], start); last[1] = Math.max(last[1], end); }
    else regions.push([start, end]);
    index = Math.max(index, end - 1);
  }
  const edits = regions.map(([start, end]) => ({
    oldText: sourceOf(span(segments[start])[0], span(segments[end - 1])[1]),
    newText: targetOf(segments.slice(start, end))
  }));

  // Rehearse the edits exactly as Notion will run them, and fall back if any would miss.
  let rehearsal = pageText;
  for (const edit of edits) {
    if (occurrences(rehearsal, edit.oldText) !== 1) return replaceAll();
    const at = rehearsal.indexOf(edit.oldText);
    rehearsal = rehearsal.slice(0, at) + edit.newText + rehearsal.slice(at + edit.oldText.length);
  }
  if (rehearsal !== fullText || edits.length > 100) return replaceAll();
  return { mode: "edit", edits, fullText, removedImages };
}

function occurrences(text: string, part: string): number {
  let count = 0;
  for (let at = text.indexOf(part); at >= 0 && count < 2; at = text.indexOf(part, at + 1)) count += 1;
  return count;
}
