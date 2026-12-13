import type { FileStamp } from "./adapters.ts";
import { comparableText } from "./textStyle.ts";
// oxlint-disable effecttsgo/node-builtin-import -- Stable synchronous fingerprints let the comparison remain pure.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { setupSyncProviders, type SetupSyncProvider } from "@t3tools/contracts";

export const DEFAULT_BATCH_MS = 5 * 60_000;
export const PREVIEW_MS = 30_000;
export const RETENTION_MS = 30 * 24 * 60 * 60_000;

/** Present means this machine is reference only: the Hub writes no provider file on it. */
export const referenceMarkerPath = (stateDir: string) =>
  NodePath.join(stateDir, "banneret", "reference-only");

/** Platforms with a guarded write path. Linux writes in process, macOS and Windows in a worker. */
export const writableOn = (platform: NodeJS.Platform) =>
  platform === "linux" || platform === "darwin" || platform === "win32";

export type Provider = SetupSyncProvider;
export type Portable =
  | { kind: "skill"; files: Record<string, string> }
  | { kind: "prompt"; text: string }
  | { kind: "server"; endpoint: string }
  | { kind: "server"; command: string; args: readonly string[] }
  | { kind: "permission"; server: string; tool: string }
  | { kind: "hook"; event: "SessionStart"; command: string };

export const providers = setupSyncProviders;
/** False for a provider only a local setup adapter knows. */
export const isSynced = (provider: string): provider is Provider =>
  providers.some((each) => each === provider);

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

export type ProviderVersions = Readonly<
  Record<"claudeCode" | "codex", string | null> & Partial<Record<"cursor", string | null>>
>;

export type ItemComparison =
  | { kind: "unchanged" }
  | { kind: "conflict" }
  | { kind: "copy"; from: Provider; to: readonly Provider[] };

export function compare(
  current: ProviderVersions,
  previous: ProviderVersions | undefined,
  eligible: readonly Provider[],
): ItemComparison {
  if (
    previous &&
    previous.cursor === undefined &&
    eligible.includes("cursor") &&
    current.cursor != null &&
    eligible.some(
      (provider) =>
        provider !== "cursor" && current[provider] !== null && current[provider] !== current.cursor,
    )
  )
    return { kind: "conflict" };
  const changed = eligible.filter(
    (provider) => current[provider] !== (previous?.[provider] ?? null),
  );
  if (new Set(changed.map((provider) => current[provider])).size > 1) return { kind: "conflict" };
  const from = changed[0];
  if (from)
    return {
      kind: "copy",
      from,
      to: eligible.filter((provider) => current[provider] !== current[from]),
    };

  // An agreed setup from an earlier release has no Cursor baseline yet.
  const existing = eligible.filter((provider) => previous?.[provider] != null);
  const agreed = existing[0];
  return agreed && existing.every((provider) => current[provider] === current[agreed])
    ? {
        kind: "copy",
        from: agreed,
        to: eligible.filter((provider) => previous?.[provider] === undefined),
      }
    : { kind: "unchanged" };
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
