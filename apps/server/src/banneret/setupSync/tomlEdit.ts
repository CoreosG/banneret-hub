// @effect-diagnostics nodeBuiltinImport:off -- Semantic equality checks the result of a source-preserving edit.
import * as NodeUtil from "node:util";
import { parse, stringify } from "smol-toml";
import { lineEnding, preserveTextEdges, stripBom } from "./textStyle.ts";

export const parseToml = (text: string) => parse(stripBom(text));

type Fields = Record<string, unknown>;

// Keep every unrelated byte. Verify the parsed result, since a line matching a table or key
// can also occur inside a multiline value.
export function editServerTable(
  original: string | null,
  name: string,
  previous: Fields | undefined,
  next: Fields | undefined,
  expected: Fields,
) {
  const text = stripBom(original ?? "");
  const eol = lineEnding(text);
  const table = stringify({ mcp_servers: { [name]: next ?? {} } });
  let result: string;
  if (previous === undefined && next) {
    result = text + (text && !text.endsWith("\n") ? eol : "") + table.replaceAll("\n", eol);
  } else {
    const lines = text.split(/(?<=\n)/);
    const quoted = JSON.stringify(name);
    const start = lines.findIndex((line) => {
      const match = /^\s*\[\s*mcp_servers\s*\.\s*(.*?)\s*\]\s*(?:#.*)?\s*$/.exec(line);
      return (
        match &&
        (match[1] === quoted ||
          match[1] === "'" + name + "'" ||
          (/^[\w-]+$/.test(name) && match[1] === name))
      );
    });
    if (start === -1) throw new Error("format");
    const end = lines.findIndex((line, index) => index > start && /^\s*\[/.test(line));
    const remaining = new Set(Object.keys(next ?? {}));
    const replacement = lines
      .slice(start, end === -1 ? lines.length : end)
      .flatMap((line, index) => {
        const comment = (suffix: string) =>
          suffix.trimStart().startsWith("#") ? [suffix.trimStart()] : [];
        if (index === 0) return next ? [line] : comment(line.slice(line.indexOf("]") + 1));
        const match = /^([ \t]*([\w-]+)[ \t]*=[ \t]*)(.*?)(\r?\n)?$/.exec(line);
        if (!match) return [line];
        const [, prefix, key, tail, ending = ""] = match;
        if (!Object.hasOwn(previous ?? {}, key!)) return [line];
        remaining.delete(key!);
        if (next && NodeUtil.isDeepStrictEqual(previous?.[key!], next[key!])) return [line];
        // Locate the end of the value by parsing the original prefix. This distinguishes a
        // comment delimiter from a hash inside a quoted string.
        const offsets = [...tail!.matchAll(/#/g)].map(({ index }) => index);
        const boundary = [...offsets, tail!.length].find((offset) => {
          try {
            return NodeUtil.isDeepStrictEqual(
              parse(prefix! + tail!.slice(0, offset))[key!],
              previous?.[key!],
            );
          } catch {
            return false;
          }
        });
        if (boundary === undefined) throw new Error("format");
        const suffix = tail!.slice(boundary) + ending;
        if (!next || !Object.hasOwn(next, key!)) return comment(suffix);
        const assignment = stringify({ [key!]: next[key!] }).trimEnd();
        const value = assignment.slice(assignment.indexOf("=") + 1).trimStart();
        const space = tail!.slice(0, boundary).match(/[ \t]*$/)?.[0] ?? "";
        return [prefix! + value + space + suffix];
      });
    const extra = stringify(Object.fromEntries([...remaining].map((key) => [key, next![key]])));
    if (extra) {
      if (!replacement.at(-1)?.endsWith("\n")) replacement.push(eol);
      replacement.push(extra.replaceAll("\n", eol));
    }
    result = [
      ...lines.slice(0, start),
      ...replacement,
      ...(end === -1 ? [] : lines.slice(end)),
    ].join("");
  }
  if (original !== null) result = preserveTextEdges(original, result);
  try {
    if (NodeUtil.isDeepStrictEqual(parseToml(result), parse(stringify(expected)))) return result;
  } catch {
    // Refuse edits to layouts the patcher cannot preserve.
  }
  throw new Error("format");
}
