// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Finds what two versions have in common.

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

/** Words, single punctuation marks and runs of spaces. */
export const splitWords = (text: string): string[] => text.match(/[\p{L}\p{N}]+|\s+|[^\p{L}\p{N}\s]/gu) ?? [];

export const alignTexts = (left: string[], right: string[]): number[] => alignBlocks(left.map((key) => ({ key })), right.map((key) => ({ key })));
