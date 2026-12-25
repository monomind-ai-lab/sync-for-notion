// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Compares two versions of a text line by line, and marks the words that differ inside changed lines.
import { alignBlocks } from "./merge";

export interface DiffPart { text: string; changed: boolean; }
export interface DiffLine {
  /** "gap" stands for unchanged lines that are left out. */
  kind: "same" | "added" | "removed" | "gap";
  parts: DiffPart[];
}

export interface TextDiff {
  lines: DiffLine[];
  added: number;
  removed: number;
  /** False when words were only added, even inside existing lines. */
  losesText: boolean;
}

const CONTEXT = 2;

export function diffText(before: string, after: string): TextDiff {
  const left = textLines(before);
  const right = textLines(after);
  const pairs = align(left, right);
  const all: DiffLine[] = [];
  let losesText = false;
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && pairs[i] === j) { all.push(plain("same", left[i])); i += 1; j += 1; continue; }
    const removed: string[] = [];
    while (i < left.length && pairs[i] < 0) { removed.push(left[i]); i += 1; }
    const until = i < left.length ? pairs[i] : right.length;
    const added = right.slice(j, until);
    j = until;
    const compared = removed.map((line, index) => index < added.length ? diffWords(line, added[index]) : null);
    removed.forEach((line, index) => {
      const words = compared[index];
      losesText ||= !words || words.before.some((part) => part.changed && part.text.trim() !== "");
      all.push(words?.alike ? { kind: "removed", parts: words.before } : plain("removed", line));
    });
    added.forEach((line, index) => {
      const words = compared[index];
      all.push(words?.alike ? { kind: "added", parts: words.after } : plain("added", line));
    });
  }
  return {
    lines: nearChanges(all),
    added: all.filter((line) => line.kind === "added").length,
    removed: all.filter((line) => line.kind === "removed").length,
    losesText
  };
}

/** Blank lines only space the text out, so they are not worth showing as changes. */
const textLines = (text: string): string[] => text.split(/\r?\n/).filter((line) => line.trim() !== "");

const plain = (kind: DiffLine["kind"], text: string): DiffLine => ({ kind, parts: [{ text, changed: false }] });

const align = (left: string[], right: string[]): number[] => alignBlocks(left.map((key) => ({ key })), right.map((key) => ({ key })));

function diffWords(before: string, after: string): { before: DiffPart[]; after: DiffPart[]; alike: boolean } {
  const split = (line: string): string[] => line.match(/[\p{L}\p{N}]+|\s+|[^\p{L}\p{N}\s]/gu) ?? [];
  const left = split(before);
  const right = split(after);
  const pairs = align(left, right);
  const matched = new Set(pairs);
  const kept = left.filter((word, index) => pairs[index] >= 0 && word.trim() !== "").join("").length;
  return {
    before: join(left, (index) => pairs[index] < 0),
    after: join(right, (index) => !matched.has(index)),
    // Marking words only helps when the lines are versions of each other.
    alike: kept * 3 >= Math.min(before.trim().length, after.trim().length)
  };
}

function join(words: string[], isChanged: (index: number) => boolean): DiffPart[] {
  const parts: DiffPart[] = [];
  words.forEach((text, index) => {
    const changed = isChanged(index);
    const last = parts[parts.length - 1];
    if (last?.changed === changed) last.text += text;
    else parts.push({ text, changed });
  });
  return parts;
}

function nearChanges(all: DiffLine[]): DiffLine[] {
  const near = all.map((_line, index) => all.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1).some((line) => line.kind !== "same"));
  const lines: DiffLine[] = [];
  all.forEach((line, index) => {
    if (near[index]) lines.push(line);
    else if (lines[lines.length - 1]?.kind !== "gap") lines.push({ kind: "gap", parts: [] });
  });
  return lines.some((line) => line.kind !== "gap") ? lines : [];
}
