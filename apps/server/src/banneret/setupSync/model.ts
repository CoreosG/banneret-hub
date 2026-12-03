import type { FileStamp } from "./adapters.ts";
import { comparableText } from "./textStyle.ts";
// @effect-diagnostics nodeBuiltinImport:off -- Stable synchronous fingerprints let the comparison remain pure.
import * as NodeCrypto from "node:crypto";

export const DEFAULT_BATCH_MS = 5 * 60_000;
export const PREVIEW_MS = 30_000;
export const RETENTION_MS = 30 * 24 * 60 * 60_000;

export type Provider = "claudeCode" | "codex";
export type Portable =
  | { kind: "skill"; files: Record<string, string> }
  | { kind: "prompt"; text: string }
  | { kind: "server"; endpoint: string }
  | { kind: "server"; command: string; args: readonly string[] }
  | { kind: "permission"; server: string; tool: string }
  | { kind: "hook"; event: "SessionStart"; command: string };

export const providers: readonly [Provider, Provider] = ["claudeCode", "codex"];

export function fingerprint(value: string | Uint8Array) {
  return NodeCrypto.createHash("sha256").update(value).digest("hex");
}

export function version(item: Portable | undefined) {
  if (!item) return null;
  if (item.kind === "prompt") return fingerprint(comparableText(item.text));
  if (item.kind === "skill") {
    return fingerprint(
      JSON.stringify(
        Object.entries(item.files).map(([path, text]) => [path, comparableText(text)]),
      ),
    );
  }
  return fingerprint(JSON.stringify(item));
}

type Pair<T> = Readonly<Record<Provider, T>>;

export type ItemComparison =
  | { kind: "unchanged" }
  | { kind: "conflict" }
  | { kind: "copy"; from: Provider; to: Provider };

export function compare(
  current: Pair<string | null>,
  previous: Pair<string | null> | undefined,
): ItemComparison {
  const [claude, codex] = providers;
  if (current[claude] === current[codex]) return { kind: "unchanged" };
  const changed = providers.filter((provider) =>
    previous ? current[provider] !== previous[provider] : current[provider] !== null,
  );
  if (changed.length === 0) return { kind: "unchanged" };
  if (changed.length === 2) return { kind: "conflict" };
  const from = changed[0]!;
  return { kind: "copy", from, to: from === claude ? codex : claude };
}

export function sameStamp(actual: FileStamp | null, expected: FileStamp | null) {
  return (
    actual?.hash === expected?.hash &&
    actual?.mtime === expected?.mtime &&
    actual?.mode === expected?.mode &&
    actual?.uid === expected?.uid &&
    actual?.gid === expected?.gid
  );
}
