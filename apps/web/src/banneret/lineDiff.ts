// Banneret Hub: the changed lines of two texts, in the shape the DiffLines piece draws.
import { structuredPatch } from "diff";

/** Each line starts with "+ ", "- " or two spaces. Equal texts give no lines. */
export function lineDiff(before: string, after: string): ReadonlyArray<string> {
  // A missing final newline is not a change worth showing.
  const lines = (text: string) => (text === "" || text.endsWith("\n") ? text : `${text}\n`);
  return structuredPatch("", "", lines(before), lines(after), "", "", {
    context: 2,
  }).hunks.flatMap((hunk) => hunk.lines.map((line) => `${line[0]} ${line.slice(1)}`));
}
