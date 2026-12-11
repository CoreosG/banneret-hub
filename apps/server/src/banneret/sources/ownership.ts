// Banneret Hub: a relay's last capability owners and the sources they name, saved so a start with the
// relay down keeps them. Only the relay feed writes. Thread sources read the file because the layer that
// issues a thread's MCP set sits below the feed, where the feed reference only answers "not joined".
import { ElsewhereOwners, type RelayCapability } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { relayHash } from "../relay/Enrolment.ts";
import { workspacesFilePath } from "../Workspaces.ts";
import { sourceUrlAllowed } from "./addresses.ts";
import { applyCredential, notifySignIns } from "./tokens.ts";
import { retryLockedRename } from "../retryLockedRename.ts";

const Capability = Schema.Literals([
  "tasks",
  "skills",
  "memory",
  "chat",
  "search",
  "health",
  "changes",
  "identity",
  "repoAccess",
]);
const isCapability = Schema.is(Capability);
const AuthKind = Schema.Literals(["none", "oauth", "bearer_per_person"]);
const isAuthKind = Schema.is(AuthKind);
const CheckState = Schema.Literals([
  "unchecked",
  "checking",
  "ok",
  "shape_missing",
  "degraded",
  "auth_failed",
  "reachable",
  "down",
]);
const isCheckState = Schema.is(CheckState);

/** The relay's last check of a source, as the person sees it. */
const SavedCheck = Schema.Struct({
  state: CheckState,
  checkedAt: Schema.optionalKey(Schema.String),
  /** For `shape_missing`: the capabilities whose required tools the source lacks. */
  incomplete: Schema.optionalKey(Schema.Array(Capability)),
});

/** A company source as the Hub keeps it. Nothing in it is secret. */
const SavedSource = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  url: Schema.String,
  /** The source's tool prefix, empty when it has none. */
  prefix: Schema.String,
  provides: Schema.Array(Capability),
  auth: AuthKind,
  /** Where a person gets a token, for `bearer_per_person`. */
  help: Schema.optionalKey(Schema.String),
  /** For `bearer_per_person`: the company relay issues the token (relayTokens in tokens.ts). */
  issuer: Schema.optionalKey(Schema.Literal("relay")),
  /** For `none`: the company's threads may not give their shell full access (shellReach.ts). */
  supervisedShell: Schema.optionalKey(Schema.Boolean),
  /** Absent when the relay sent a check this Hub cannot read. */
  check: Schema.optionalKey(SavedCheck),
});
export type SavedSource = typeof SavedSource.Type;

const SavedOwnership = Schema.Struct({
  /** The enrolment the owners were read for: relay origin and machine id. */
  key: Schema.String,
  owners: ElsewhereOwners,
  sources: Schema.Array(SavedSource),
});
export type SavedOwnership = typeof SavedOwnership.Type;

const SavedJson = Schema.fromJsonString(SavedOwnership);
const decodeSaved = Schema.decodeEffect(SavedJson);
const encodeSaved = Schema.encodeEffect(SavedJson);

/** A source that owns at least one capability here, with the capabilities it owns. */
export type CompanySource = SavedSource & {
  readonly owns: readonly [RelayCapability, ...RelayCapability[]];
};

export const companySources = (saved: SavedOwnership): ReadonlyArray<CompanySource> =>
  saved.sources.flatMap((source) => {
    const [first, ...rest] = source.provides.filter((capability) => {
      const owner = saved.owners[capability];
      return owner?.owner === "external" && owner.source === source.id;
    });
    return first ? [{ ...source, owns: [first, ...rest] as const }] : [];
  });

// No dots: Codex splits config override keys on them. `banneret*` and T3's own server names are reserved.
const SOURCE_ID = /^(?!banneret|t3-code(?:-direct)?$)[a-z0-9][a-z0-9_-]{0,47}$/;

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;

const oneLine = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

/** A check this Hub cannot read is left out rather than failing the source or the saved file. */
const savedCheck = (value: unknown): typeof SavedCheck.Type | undefined => {
  const check = record(value);
  if (!isCheckState(check?.state)) return undefined;
  const checkedAt = typeof check.checkedAt === "string" ? check.checkedAt : "";
  const shape = record(check.shape) ?? {};
  // An empty `required` list means nothing is missing.
  const incomplete = Object.keys(shape).filter((capability) => {
    const required = record(shape[capability])?.required;
    return isCapability(capability) && Array.isArray(required) && required.length > 0;
  }) as RelayCapability[];
  return {
    state: check.state,
    ...(checkedAt && !Number.isNaN(Date.parse(checkedAt)) ? { checkedAt } : {}),
    ...(check.state === "shape_missing" && incomplete.length ? { incomplete } : {}),
  };
};

const savedSource = (value: unknown): SavedSource | undefined => {
  const source = record(value);
  const auth = record(source?.auth)?.kind;
  const help = record(source?.auth)?.help;
  const { id, title, url, prefix } = source ?? {};
  const check = savedCheck(source?.check);
  if (typeof id !== "string" || !SOURCE_ID.test(id) || !isAuthKind(auth)) return undefined;
  if (typeof url !== "string" || url.length > 2048 || !sourceUrlAllowed(url)) return undefined;
  return {
    id,
    // Titles reach agent-facing messages, so they stay on one short line.
    title: oneLine(title, 80) || id,
    url,
    prefix: typeof prefix === "string" && /^[a-z0-9_]{0,31}_$/.test(prefix) ? prefix : "",
    provides: Array.isArray(source?.provides) ? source.provides.filter(isCapability) : [],
    auth,
    ...(auth === "bearer_per_person" && oneLine(help, 300) ? { help: oneLine(help, 300) } : {}),
    ...(auth === "bearer_per_person" && record(source?.auth)?.issuer === "relay"
      ? { issuer: "relay" as const }
      : {}),
    ...(auth === "none" && record(source?.auth)?.supervisedShell === true
      ? { supervisedShell: true }
      : {}),
    ...(check ? { check } : {}),
  };
};

/** The sources `owners` names, from a capabilities body. A source the Hub cannot use is left out. */
export function ownedSources(
  capabilities: unknown,
  owners: ElsewhereOwners,
): ReadonlyArray<SavedSource> {
  const named = new Set(
    Object.values(owners).flatMap((owner) => (owner.owner === "external" ? [owner.source] : [])),
  );
  const listed = record(capabilities)?.sources;
  const seen = new Set<string>();
  return (Array.isArray(listed) ? listed : []).flatMap((entry) => {
    const source = savedSource(entry);
    if (!source || !named.has(source.id) || seen.has(source.id)) return [];
    seen.add(source.id);
    return [source];
  });
}

const location = Effect.fn("BanneretOwnership.location")(function* (relayOrigin: string) {
  const path = yield* Path.Path;
  return path.join(
    path.dirname(yield* workspacesFilePath),
    "capability-owners",
    `${relayHash(relayOrigin)}.json`,
  );
});

/** The saved owners for a relay; null when there are none. Fails when the file cannot be read. */
export const loadSavedOwnership = Effect.fn("BanneretOwnership.load")(function* (
  relayOrigin: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* location(relayOrigin);
  if (!(yield* fs.exists(file))) return null;
  return yield* decodeSaved(yield* fs.readFileString(file));
});

/** The same, with a file that cannot be read logged and counted as none. */
export const readSavedOwnership = Effect.fn("BanneretOwnership.read")(
  loadSavedOwnership,
  Effect.catch((error) =>
    Effect.logWarning("Could not read the saved capability owners", error).pipe(Effect.as(null)),
  ),
);

/**
 * Signs the person out of every source the relay no longer names, or names at another address, so no
 * token stays behind that the person cannot see. Leaving the relay names none.
 */
const forgetSignIns = Effect.fn("BanneretOwnership.forget")(function* (
  relayOrigin: string,
  next: SavedOwnership | null,
) {
  const before = yield* readSavedOwnership(relayOrigin);
  for (const source of before?.sources ?? []) {
    if (source.auth === "none") continue;
    if (next?.sources.some((kept) => kept.id === source.id && kept.url === source.url)) continue;
    yield* applyCredential(relayOrigin, source.id, { type: "signed_out" });
  }
});

/** Replaces or removes a relay's saved owners. A failure is logged: the live owners still apply. */
export const writeSavedOwnership = Effect.fn("BanneretOwnership.write")(
  function* (relayOrigin: string, next: SavedOwnership | null) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = yield* location(relayOrigin);
    // First, so a stop in between leaves a sign-out and never a hidden token.
    yield* forgetSignIns(relayOrigin, next);
    if (next === null) yield* fs.remove(file, { force: true });
    else {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      const staging = `${file}.staging-${process.pid}`;
      yield* fs.writeFileString(staging, yield* encodeSaved(next));
      yield* retryLockedRename(fs.rename(staging, file));
    }
    notifySignIns();
  },
  Effect.catch((error) => Effect.logWarning("Could not save the capability owners", error)),
);
