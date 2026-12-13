// oxlint-disable effecttsgo/node-builtin-import -- Policy fingerprints persist across server restarts.
import * as NodeCrypto from "node:crypto";
import { MAX_CHAT_SECRET_PATTERNS, type ChatSecretPattern } from "@t3tools/contracts";
import { RE2JS } from "re2js";
import patterns from "./patterns.json" with { type: "json" };

const MAX_MATCH_RANGES = 4096;

export function finishSecretScan<A>(scan: Generator<void, A>): A {
  for (;;) {
    const next = scan.next();
    if (next.done) return next.value;
  }
}

export function compileSecretPatterns(patterns: readonly ChatSecretPattern[]) {
  if (patterns.length > MAX_CHAT_SECRET_PATTERNS) throw new Error("Too many secret patterns.");
  const matchers = patterns.map(({ pattern, ignoreCase }) => {
    try {
      const matcher = RE2JS.compile(pattern, ignoreCase ? RE2JS.CASE_INSENSITIVE : 0);
      if (!matcher.matcher("").find()) return matcher;
    } catch {
      // The parser's error can include the expression.
    }
    throw new Error("Invalid secret pattern.");
  });

  function has(value: unknown): boolean {
    if (typeof value === "string")
      return value !== "" && matchers.some((pattern) => pattern.matcher(value).find());
    return value !== null && typeof value === "object" && Object.values(value).some(has);
  }

  function* hasTextSteps(value: string, shouldYield?: () => boolean) {
    for (const pattern of matchers) {
      if (shouldYield?.()) yield;
      if (value !== "" && pattern.matcher(value).find()) return true;
    }
    return false;
  }

  // Appends where `value` matches. False when it cannot be masked within the match budget.
  function* rangeSteps(
    value: string,
    ranges: Array<{ start: number; end: number }>,
    budget: { remaining: number },
    shouldYield?: () => boolean,
  ): Generator<void, boolean> {
    for (const pattern of matchers) {
      if (shouldYield?.()) yield;
      const match = pattern.matcher(value);
      while (match.find()) {
        const start = match.start();
        const end = match.end();
        if (start === end || budget.remaining === 0) return false;
        budget.remaining--;
        ranges.push({ start, end });
        if (shouldYield?.()) yield;
      }
    }
    return true;
  }

  function mask(value: string, ranges: Array<{ start: number; end: number }>) {
    ranges.sort((a, b) => a.start - b.start);
    let result = "";
    let cursor = 0;
    for (const { start, end } of ranges) {
      if (start >= cursor) result += value.slice(cursor, start) + "[redacted]";
      cursor = Math.max(cursor, end);
    }
    return result + value.slice(cursor);
  }

  function* redactAllSteps(
    values: readonly string[],
    shouldYield?: () => boolean,
  ): Generator<void, string[] | undefined> {
    const budget = { remaining: MAX_MATCH_RANGES };
    const redacted: string[] = [];
    for (const value of values) {
      const ranges: Array<{ start: number; end: number }> = [];
      if (!(yield* rangeSteps(value, ranges, budget, shouldYield))) return undefined;
      redacted.push(mask(value, ranges));
    }
    return redacted;
  }

  // Masks the characters whose JSON form matches, such as a pattern that reads the backslash of
  // an escaped newline as the start of a value.
  function redactEncoded(value: string): string | undefined {
    const encoded = JSON.stringify(value).slice(1, -1);
    const ranges: Array<{ start: number; end: number }> = [];
    if (!finishSecretScan(rangeSteps(encoded, ranges, { remaining: MAX_MATCH_RANGES })))
      return undefined;
    if (ranges.length === 0) return value;
    // For each encoded position, the span of `value` it came from.
    const source: Array<{ start: number; end: number }> = [];
    let offset = 0;
    for (const character of value) {
      const span = { start: offset, end: offset + character.length };
      for (let i = JSON.stringify(character).length - 2; i > 0; i--) source.push(span);
      offset = span.end;
    }
    return mask(
      value,
      ranges.map(({ start, end }) => ({
        start: source[start]!.start,
        end: source[end - 1]!.end,
      })),
    );
  }

  const version = NodeCrypto.createHash("sha256")
    .update(JSON.stringify(patterns.map(({ pattern, ignoreCase }) => [pattern, ignoreCase])))
    .digest("hex");
  return {
    version,
    has,
    hasTextSteps,
    redactAllSteps,
    redactAll: (values: readonly string[]) => finishSecretScan(redactAllSteps(values)),
    redactEncoded,
  };
}

export type SecretScanner = ReturnType<typeof compileSecretPatterns>;
export const builtInSecrets = compileSecretPatterns(patterns);
