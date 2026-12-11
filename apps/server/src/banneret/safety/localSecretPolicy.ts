import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { redactLaneBriefFields, redactLaneBriefText } from "../chat/LaneText.ts";
import { builtInSecrets, finishSecretScan, type SecretScanner } from "./secretScan.ts";

type PolicyReader = () => SecretScanner | null | undefined;

export const REDACTED = "[redacted]";
export const REDACTED_JSON = JSON.stringify(REDACTED);
// None of these may match a pattern, such as the word "secret" followed by a colon.
export const MASKED_NOTE = "_Part of this message was masked because it looked like a secret._";
export const WITHHELD_NOTICE = "Withheld: looked like a secret.";
export const UNCHECKED_NOTICE = "Withheld: could not check for secrets.";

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

/** Masked text with the line that says so. Text that was nothing but a secret becomes the notice. */
export function noteMaskedText(masked: string): string {
  return masked === WITHHELD_NOTICE || masked.replaceAll(REDACTED, "").trim() === ""
    ? WITHHELD_NOTICE
    : `${masked}\n\n${MASKED_NOTE}`;
}

/** Masks a string so that neither it nor its JSON form matches. `undefined` when it cannot. */
export function maskSecretString(
  value: string,
  scanners: readonly SecretScanner[],
): string | undefined {
  let safe = value;
  for (const scanner of scanners) {
    const [raw] = scanner.redactAll([safe]) ?? [];
    const next = raw === undefined ? undefined : scanner.redactEncoded(raw);
    if (next === undefined) return undefined;
    safe = next;
  }
  return safe;
}

/**
 * Masks every match in a record's strings and keeps the rest. A string with too many matches to
 * mask is replaced whole. Untouched values stay shared with the input.
 */
export function maskSecretValues(value: unknown, scanners: readonly SecretScanner[]): unknown {
  if (typeof value === "string") return maskSecretString(value, scanners) ?? WITHHELD_NOTICE;
  if (Array.isArray(value)) {
    const values = value.map((item) => maskSecretValues(item, scanners));
    return values.some((item, index) => item !== value[index]) ? values : value;
  }
  if (value === null || typeof value !== "object") return value;
  let changed = false;
  const entries = Object.entries(value).map(([key, nested]) => {
    const safeKey = maskSecretString(key, scanners) ?? REDACTED;
    let safe = maskSecretValues(nested, scanners);
    // A pattern can span a name and its value, such as a password field.
    if (typeof safe === "string" || typeof safe === "number") {
      const pair = JSON.stringify({ [safeKey]: safe });
      if (scanners.some((scanner) => scanner.has(pair))) safe = REDACTED;
    }
    changed ||= safeKey !== key || safe !== nested;
    return [safeKey, safe] as const;
  });
  return changed ? Object.fromEntries(entries) : value;
}

/** What a sender is told when the thread's history will not show their message as written. */
export function sentMessageSecretNotice(
  text: string,
  scanners: readonly SecretScanner[] | undefined,
): string | undefined {
  if (!scanners)
    return "This message could not be checked for secrets, so the thread history withholds it.";
  const sent = redactLaneBriefText(text);
  const masked = maskSecretString(sent, scanners);
  if (masked === sent) return;
  return masked === undefined || noteMaskedText(masked) === WITHHELD_NOTICE
    ? `${WITHHELD_NOTICE} The thread history does not show this message.`
    : "Part of this message looked like a secret and is masked in the thread history.";
}
