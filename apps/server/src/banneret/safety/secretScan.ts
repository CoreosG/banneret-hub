// @effect-diagnostics nodeBuiltinImport:off -- Policy fingerprints persist across server restarts.
import * as NodeCrypto from "node:crypto";
import { MAX_CHAT_SECRET_PATTERNS, type ChatSecretPattern } from "@t3tools/contracts";
import { RE2JS } from "re2js";
import patterns from "./patterns.json" with { type: "json" };

const MAX_MATCH_RANGES = 4096;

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

  function redactAll(values: readonly string[]): string[] | undefined {
    let remaining = MAX_MATCH_RANGES;
    const redacted: string[] = [];
    for (const value of values) {
      const ranges: Array<{ start: number; end: number }> = [];
      for (const pattern of matchers) {
        const match = pattern.matcher(value);
        while (match.find()) {
          const start = match.start();
          const end = match.end();
          if (start === end || remaining === 0) return undefined;
          remaining--;
          ranges.push({ start, end });
        }
      }
      ranges.sort((a, b) => a.start - b.start);
      let result = "";
      let cursor = 0;
      for (const { start, end } of ranges) {
        if (start >= cursor) result += value.slice(cursor, start) + "[redacted]";
        cursor = Math.max(cursor, end);
      }
      redacted.push(result + value.slice(cursor));
    }
    return redacted;
  }

  const version = NodeCrypto.createHash("sha256")
    .update(JSON.stringify(patterns.map(({ pattern, ignoreCase }) => [pattern, ignoreCase])))
    .digest("hex");
  return { version, has, redactAll };
}

export type SecretScanner = ReturnType<typeof compileSecretPatterns>;
export const builtInSecrets = compileSecretPatterns(patterns);
