import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { redactLaneBriefFields, redactLaneBriefText } from "../chat/LaneText.ts";
import { builtInSecrets, finishSecretScan, type SecretScanner } from "./secretScan.ts";

type PolicyReader = () => SecretScanner | null | undefined;

export const REDACTED = "[redacted]";
export const REDACTED_JSON = JSON.stringify(REDACTED);

// Local records can contain data from several companies, including in the global provider log.
export class LocalSecretPolicy extends Context.Reference<{
  readonly register: (read: PolicyReader) => void;
  readonly scanners: () => readonly SecretScanner[] | undefined;
}>("banneret/LocalSecretPolicy", {
  defaultValue: () => ({ register: () => {}, scanners: () => [builtInSecrets] }),
}) {
  static readonly layer = Layer.sync(this, () => {
    const readers: PolicyReader[] = [];
    return {
      register: (read) => readers.push(read),
      scanners: () => {
        const scanners = new Set([builtInSecrets]);
        for (const read of readers) {
          const scanner = read();
          if (scanner === undefined) return undefined;
          if (scanner !== null) scanners.add(scanner);
        }
        return [...scanners];
      },
    };
  });
}

export function redactSecretFields(
  value: unknown,
  scanners: readonly SecretScanner[] | undefined,
): unknown {
  return finishSecretScan(redactSecretFieldsSteps(value, scanners));
}

// Keep untouched values (including schema values like DateTime) shared with the input.
function* redactSecretFieldsSteps(
  value: unknown,
  scanners: readonly SecretScanner[] | undefined,
  shouldYield?: () => boolean,
): Generator<void, unknown> {
  if (!scanners) return undefined;
  value = redactLaneBriefFields(value);
  for (const scanner of scanners) {
    const strings: string[] = [];
    const collect = (node: unknown) => {
      if (typeof node === "string") strings.push(node);
      else if (Array.isArray(node)) node.forEach(collect);
      else if (node !== null && typeof node === "object")
        for (const [key, nested] of Object.entries(node)) {
          strings.push(key);
          collect(nested);
        }
    };
    collect(value);
    const redacted = yield* scanner.redactAllSteps(strings, shouldYield);
    if (!redacted) return undefined;
    if (redacted.some((text, index) => text !== strings[index])) {
      let index = 0;
      const replace = (node: unknown): unknown => {
        if (typeof node === "string") return redacted[index++];
        if (Array.isArray(node)) {
          const values = node.map(replace);
          return values.some((value, index) => value !== node[index]) ? values : node;
        }
        if (node !== null && typeof node === "object") {
          let changed = false;
          const entries = Object.entries(node).map(([key, nested]) => {
            const safeKey = redacted[index++]!;
            const safeValue = replace(nested);
            changed ||= safeKey !== key || safeValue !== nested;
            return [safeKey, safeValue] as const;
          });
          return changed ? Object.fromEntries(entries) : node;
        }
        return node;
      };
      value = replace(value);
    }
  }
  return value;
}

export function redactSecretJson(
  json: string,
  scanners: readonly SecretScanner[] | undefined,
): string | undefined {
  return finishSecretScan(redactSecretJsonSteps(json, scanners));
}

// Also check the wire form for patterns spanning keys and values.
export function* redactSecretJsonSteps(
  json: string,
  scanners: readonly SecretScanner[] | undefined,
  shouldYield?: () => boolean,
): Generator<void, string | undefined> {
  if (!scanners) return undefined;
  const decoded: unknown = JSON.parse(json);
  const value = yield* redactSecretFieldsSteps(decoded, scanners, shouldYield);
  if (value === undefined) return undefined;
  const serialized = value === decoded ? json : JSON.stringify(value);
  for (const scanner of scanners) {
    if (yield* scanner.hasTextSteps(serialized, shouldYield)) return undefined;
  }
  return serialized;
}

export function redactSecretText(
  value: string,
  scanners: readonly SecretScanner[] | undefined,
): string | undefined {
  return finishSecretScan(redactSecretTextSteps(value, scanners));
}

export function* redactSecretTextSteps(
  value: string,
  scanners: readonly SecretScanner[] | undefined,
  shouldYield?: () => boolean,
): Generator<void, string | undefined> {
  if (!scanners) return undefined;
  let safe = redactLaneBriefText(value);
  for (const scanner of scanners) {
    const [next] = (yield* scanner.redactAllSteps([safe], shouldYield)) ?? [];
    if (next === undefined) return undefined;
    safe = next;
  }
  return safe;
}
