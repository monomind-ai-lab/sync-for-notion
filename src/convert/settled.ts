// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Remembers which note blocks and Notion blocks stood for each other when both sides last matched.
// Notion can't hold everything a note can, so some blocks come back different although nobody edited them.
import { alignBlocks } from "./align";
import { joinConverted, type Block, type ParsedBody } from "./blocks";
import { visibleBlocks } from "./merge";

/** Short fingerprints of neighbouring blocks that differ in text but belong together. */
export interface SettledRun { note: string[]; notion: string[]; }

/** Lists the places where two synced sides differ, right after a sync. */
export function findSettled(note: ParsedBody, notion: ParsedBody): SettledRun[] {
  const [left, right] = [visibleBlocks(note), visibleBlocks(notion)];
  const pairs = alignBlocks(left, right);
  const runs: SettledRun[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && pairs[i] === j) { i += 1; j += 1; continue; }
    let [fromLeft, fromRight] = [i, j];
    while (i < left.length && pairs[i] < 0) i += 1;
    j = i < left.length ? pairs[i] : right.length;
    if (fromLeft === i || fromRight === j) {
      // Something exists on one side only, so it is remembered along with an equal neighbour.
      if (fromLeft > 0 && fromRight > 0) { fromLeft -= 1; fromRight -= 1; }
      else if (i < left.length && j < right.length) { i += 1; j += 1; }
      else continue;
    }
    const [notes, others] = [left.slice(fromLeft, i), right.slice(fromRight, j)];
    if (notes.length === others.length) notes.forEach((block, index) => { if (!block.image && !others[index].image) runs.push({ note: [mark(block)], notion: [mark(others[index])] }); });
    else if (![...notes, ...others].some((block) => block.image || block.group !== undefined)) runs.push({ note: notes.map(mark), notion: others.map(mark) });
  }
  return runs;
}

/** Treats blocks as equal where neither side was edited since they were remembered. */
export function applySettled(note: ParsedBody, notion: ParsedBody, runs: SettledRun[]): { note: ParsedBody; notion: ParsedBody } {
  for (const run of runs) {
    const here = findRun(note, run.note);
    const there = findRun(notion, run.notion);
    if (!here || !there) continue;
    const key = `settled:${run.note.join(".")}`;
    note = joinRun(note, here, key);
    notion = joinRun(notion, there, key);
  }
  return { note, notion };
}

function findRun(body: ParsedBody, marks: string[]): [number, number] | null {
  const shown = new Set(visibleBlocks(body));
  const places = body.blocks.flatMap((block, index) => shown.has(block) ? [index] : []);
  const at = places.findIndex((_place, start) => marks.every((wanted, index) => start + index < places.length && mark(body.blocks[places[start + index]]) === wanted));
  return at < 0 ? null : [places[at], places[at + marks.length - 1] + 1];
}

function joinRun(body: ParsedBody, [from, to]: [number, number], key: string): ParsedBody {
  const run = body.blocks.slice(from, to);
  const joined: Block = run.length === 1 ? { ...run[0], key } : {
    kind: run[0].kind, gap: run[0].gap, key, fragile: run.some((block) => block.fragile),
    raw: run.map((block, index) => (index ? block.gap : "") + block.raw).join(""),
    converted: joinConverted(run.filter((block) => block.converted).map((block) => ({ kind: block.kind, text: block.converted })))
  };
  return { ...body, blocks: [...body.blocks.slice(0, from), joined, ...body.blocks.slice(to)] };
}

const marks = new WeakMap<Block, string>();

/** A 53-bit hash (cyrb53), which is plenty to tell the blocks of one page apart. */
function mark(block: Block): string {
  const known = marks.get(block);
  if (known) return known;
  let [high, low] = [0xdeadbeef, 0x41c6ce57];
  for (let index = 0; index < block.key.length; index += 1) {
    const code = block.key.charCodeAt(index);
    high = Math.imul(high ^ code, 2654435761);
    low = Math.imul(low ^ code, 1597334677);
  }
  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
  const value = (4294967296 * (2097151 & low) + (high >>> 0)).toString(36);
  marks.set(block, value);
  return value;
}
