// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Notion splits styled text into many small pieces. This joins them into the fewest, properly nested styles.

/** Marks a stashed link target, so that it can't be confused with other protected text. */
export const TARGET = "\uE004";

const LINK = /(?<![!\\])\[((?:[^[\]\\\n]|\\.)*)\]\uE004(\uE000\d+:\d+\uE001)/g;
const TAG = /<(\/?)(b|i|s|u)>|<span color="([^"\n]*)">|(<\/span>)|\uE002(\d+)\uE003|(\uE002\/\uE003)/g;
const ORDER = ["b", "i", "s", "u", "c", "a"];
const EDGE = "(?:\\s|<br\\s*/?>)+";

interface Run { text: string; styles: string[]; }

/** `valueOf` gives the text behind a placeholder, so links to the same address can be joined. */
export function tidyStyles(source: string, valueOf: (token: string) => string): string {
  if (!/<(?:b|i|s|u|span)\b/.test(source) && !source.includes(TARGET)) return source;
  const targets: Array<{ token: string; value: string }> = [];
  const text = source.replace(LINK, (_match, label: string, token: string) => {
    const value = valueOf(token);
    let at = targets.findIndex((target) => target.value === value);
    if (at < 0) at = targets.push({ token, value }) - 1;
    return `\uE002${at}\uE003${label}\uE002/\uE003`;
  });
  const runs = readRuns(text);
  if (!runs) return source;
  return write(joinRuns(settleEdges(runs)), (at) => targets[at].token);
}

function readRuns(text: string): Run[] | null {
  const runs: Run[] = [];
  const open: string[] = [];
  let from = 0;
  const add = (until: number): void => { if (until > from) runs.push({ text: text.slice(from, until), styles: [...open] }); };
  for (const match of text.matchAll(TAG)) {
    add(match.index);
    from = match.index + match[0].length;
    const [, slash, tag, color, spanEnd, link, linkEnd] = match;
    if (tag && !slash) open.push(tag);
    else if (color !== undefined) open.push(`c${color}`);
    else if (link !== undefined) open.push(`a${link}`);
    else {
      const kind = spanEnd ? "c" : linkEnd ? "a" : tag;
      // Anything not neatly nested is left exactly as it came.
      if (open.pop()?.[0] !== kind) return null;
    }
  }
  add(text.length);
  return open.length || runs.some((run) => /<\/?span\b/.test(run.text)) ? null : runs;
}

/** Spaces at the edge of a style keep only the styles that continue across them. */
function settleEdges(runs: Run[]): Run[] {
  const parts: Array<Run & { space: boolean }> = [];
  for (const run of runs) {
    const [, before, middle, after] = new RegExp(`^(${EDGE})?([\\s\\S]*?)(${EDGE})?$`).exec(run.text)!;
    if (before) parts.push({ text: before, styles: run.styles, space: true });
    if (middle) parts.push({ text: middle, styles: run.styles, space: false });
    if (after) parts.push({ text: after, styles: run.styles, space: true });
  }
  return parts.map((part, index) => {
    if (!part.space) return part;
    const before = parts.slice(0, index).reverse().find((other) => !other.space);
    const after = parts.slice(index + 1).find((other) => !other.space);
    return { text: part.text, styles: before && after ? before.styles.filter((style) => after.styles.includes(style)) : [] };
  });
}

function joinRuns(runs: Run[]): Run[] {
  const joined: Run[] = [];
  for (const run of runs) {
    const styles = [...new Set(run.styles)].sort();
    const last = joined[joined.length - 1];
    if (last && last.styles.join() === styles.join()) last.text += run.text;
    else joined.push({ text: run.text, styles });
  }
  return joined;
}

function write(runs: Run[], tokenOf: (at: number) => string): string {
  const start = (style: string): string => style[0] === "a" ? "[" : style[0] === "c" ? `<span color="${style.slice(1)}">` : `<${style}>`;
  const end = (style: string): string => style[0] === "a" ? `]${TARGET}${tokenOf(Number(style.slice(1)))}` : style[0] === "c" ? "</span>" : `</${style}>`;
  const open: string[] = [];
  let text = "";
  runs.forEach((run, index) => {
    while (open.some((style) => !run.styles.includes(style))) text += end(open.pop()!);
    const reach = (style: string): number => {
      let until = index;
      while (until < runs.length && runs[until].styles.includes(style)) until += 1;
      return until;
    };
    // The style that lasts longest goes outside, so that shorter ones nest within it.
    const added = run.styles.filter((style) => !open.includes(style))
      .sort((a, b) => reach(b) - reach(a) || ORDER.indexOf(a[0]) - ORDER.indexOf(b[0]) || (a < b ? -1 : 1));
    for (const style of added) { open.push(style); text += start(style); }
    text += run.text;
  });
  while (open.length) text += end(open.pop()!);
  return text;
}
