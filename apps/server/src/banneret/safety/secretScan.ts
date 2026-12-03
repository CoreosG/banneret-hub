import type { ChatSecretPattern } from "@t3tools/contracts";
import { RE2JS } from "re2js";
import patterns from "./patterns.json" with { type: "json" };

export function compileSecretPatterns(patterns: readonly ChatSecretPattern[]) {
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

  return {
    has,
    redact(value: string) {
      const ranges: Array<{ start: number; end: number }> = [];
      for (const pattern of matchers) {
        const match = pattern.matcher(value);
        while (match.find()) {
          if (match.start() < match.end()) ranges.push({ start: match.start(), end: match.end() });
        }
      }
      ranges.sort((a, b) => a.start - b.start);
      let result = "";
      let cursor = 0;
      for (const { start, end } of ranges) {
        if (start >= cursor) result += value.slice(cursor, start) + "[redacted]";
        cursor = Math.max(cursor, end);
      }
      return result + value.slice(cursor);
    },
  };
}

export type SecretScanner = ReturnType<typeof compileSecretPatterns>;
export const builtInSecrets = compileSecretPatterns(patterns);
