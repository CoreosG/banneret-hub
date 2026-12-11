// Banneret Hub: splits a provider's personal instructions into what every agent should read, what is
// only for that provider, and what the shared file already says. Text in, text out; no disk.

/** One instruction: a line with its indented continuation, or a whole code block. */
export interface Unit {
  /** The headings it sits under, outermost first, as written. */
  readonly headings: ReadonlyArray<string>;
  readonly text: string;
}

const listItem = /^\s{0,3}(?:[-*+]|\d+[.)])\s+/;
const endsSentence = /[.!?:;)`*_]\s*$/;

export function units(markdown: string): Unit[] {
  const found: Array<{ headings: string[]; lines: string[] }> = [];
  const headings: Array<{ level: number; line: string }> = [];
  let open: { headings: string[]; lines: string[] } | undefined;
  let fence: string | undefined;
  const start = (line: string) => {
    open = { headings: headings.map((heading) => heading.line), lines: [line] };
    found.push(open);
  };
  for (const line of markdown.replace(/^﻿/, "").split(/\r?\n/)) {
    if (fence) {
      open!.lines.push(line);
      if (line.trim().startsWith(fence)) {
        fence = undefined;
        open = undefined;
      }
      continue;
    }
    const fenced = /^\s*(```|~~~)/.exec(line)?.[1];
    if (fenced) {
      start(line);
      fence = fenced;
      continue;
    }
    if (!line.trim()) {
      open = undefined;
      continue;
    }
    const heading = /^(#{1,6})\s/.exec(line)?.[1];
    if (heading) {
      while (headings.length && headings.at(-1)!.level >= heading.length) headings.pop();
      headings.push({ level: heading.length, line: line.trimEnd() });
      open = undefined;
      continue;
    }
    // A wrapped sentence, or an indented line under a list item, belongs to the line above.
    const previous = open?.lines.at(-1);
    const continues =
      previous !== undefined &&
      !listItem.test(line) &&
      !line.startsWith("@") &&
      !previous.startsWith("@") &&
      (/^\s/.test(line) || !endsSentence.test(previous));
    if (continues) open!.lines.push(line.trimEnd());
    else start(line.trimEnd());
  }
  return found.map((unit) => ({ headings: unit.headings, text: unit.lines.join("\n") }));
}

/** A unit as a person reads it in a list: no list marker, one line. */
export const plain = (unit: Unit) => unit.text.replace(listItem, "").replace(/\s+/g, " ").trim();

const same = (unit: Unit) =>
  plain(unit)
    .toLowerCase()
    .replace(/[.;]+$/, "");

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const mentions = (text: string, words: ReadonlyArray<string>) =>
  words.some((word) =>
    new RegExp(`(?:^|[^A-Za-z0-9])${escape(word)}(?:$|[^A-Za-z0-9])`, "i").test(text),
  );

export interface Sorted {
  readonly shared: Unit[];
  readonly only: Unit[];
  readonly twice: Unit[];
}

/**
 * `words` are what marks an instruction as the provider's own. `known` holds what the shared file
 * already says and is added to, so a second provider's copy of a line counts as said twice. An
 * `@` import stays with its provider, since the shared file is read by providers that cannot follow
 * one; an import of the shared file itself is dropped, because the pointer replaces it.
 */
export function sort(text: string, words: ReadonlyArray<string>, known: Set<string>): Sorted {
  const sorted: Sorted = { shared: [], only: [], twice: [] };
  for (const unit of units(text)) {
    const imported = /^@(\S+)\s*$/.exec(unit.text)?.[1];
    if (imported) {
      if (!/(?:^|\/)AGENTS\.md$/.test(imported)) sorted.only.push(unit);
    } else if (mentions([...unit.headings, unit.text].join("\n"), words)) sorted.only.push(unit);
    else if (known.has(same(unit))) sorted.twice.push(unit);
    else {
      known.add(same(unit));
      sorted.shared.push(unit);
    }
  }
  return sorted;
}

export const knownLines = (text: string) => new Set(units(text).map(same));

/** `before` with the units added at its end, each under its headings. */
export function append(before: string, added: ReadonlyArray<Unit>): string {
  if (added.length === 0) return before;
  const eol = before.includes("\r\n") ? "\r\n" : "\n";
  const lines: string[] = [];
  let above: ReadonlyArray<string> = [];
  for (const unit of added) {
    const fresh = unit.headings.filter((heading, index) => above[index] !== heading);
    const previous = lines.at(-1);
    if (previous !== undefined && (fresh.length || !listItem.test(unit.text))) lines.push("");
    for (const heading of fresh) lines.push(heading, "");
    lines.push(...unit.text.split("\n"));
    above = unit.headings;
  }
  const kept = before.trimEnd();
  const lastLine = kept.split(/\r?\n/).at(-1) ?? "";
  const gap = listItem.test(lastLine) && listItem.test(lines[0]!) ? eol : eol + eol;
  return (kept ? kept + gap : "") + lines.join(eol) + eol;
}
