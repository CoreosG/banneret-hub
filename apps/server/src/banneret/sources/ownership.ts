// Banneret Hub: a relay's last capability owners and the sources they name, saved so a start with the
// relay down keeps them. Only the relay feed writes. Thread sources read the file because the layer that
// issues a thread's MCP set sits below the feed, where the feed reference only answers "not joined".
import * as DateTime from "effect/DateTime";
import {
  WorkspacePlugin,
  elsewhereOwners,
  workspacePluginError,
  ElsewhereOwners,
  type RelayCapability,
} from "@t3tools/contracts";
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
  /** Absent when the relay sent a check this Hub cannot read. */
  check: Schema.optionalKey(SavedCheck),
});
export type SavedSource = typeof SavedSource.Type;

const SavedOwnership = Schema.Struct({
  /** The enrolment the owners were read for: relay origin and machine id. */
  key: Schema.String,
  memberId: Schema.optionalKey(Schema.String),
  workspacePlugins: Schema.optionalKey(Schema.Array(WorkspacePlugin)),
  owners: ElsewhereOwners,
  sources: Schema.Array(SavedSource),
});
export type SavedOwnership = typeof SavedOwnership.Type & {
  readonly revisions?: ReadonlyMap<string, string>;
};

const SavedJson = Schema.fromJsonString(SavedOwnership);
const decodeSaved = Schema.decodeEffect(SavedJson);
const encodeSaved = Schema.encodeEffect(SavedJson);

export type CompanySource = SavedSource & {
  readonly owns: readonly RelayCapability[];
  readonly managed?: NonNullable<WorkspacePlugin["mcp"]>;
  readonly revision?: string;
};

export function pluginVersionProblem(mcp: NonNullable<WorkspacePlugin["mcp"]>, today: string) {
  if (mcp.versionStatus === "unsupported")
    return (
      "Unsupported contract. The relay accepts versions " +
      mcp.minVersion +
      " to " +
      mcp.maxVersion +
      "."
    );
  if (mcp.contractVersion !== 1) return "Unsupported contract. This Hub accepts version 1.";
  if (mcp.removalDate && today > mcp.removalDate)
    return "Contract retired after " + mcp.removalDate + ".";
  return undefined;
}

export const companySources = (saved: SavedOwnership): ReadonlyArray<CompanySource> =>
  saved.sources.flatMap((source): CompanySource[] => {
    const owns = source.provides.filter((capability) => {
      const owner = saved.owners[capability];
      return owner?.owner === "external" && owner.source === source.id;
    });
    const managed = saved.workspacePlugins?.find(
      (plugin) => plugin.mcp?.sourceId === source.id,
    )?.mcp;
    if (!managed) return owns.length ? [{ ...source, owns }] : [];
    const revision = saved.revisions?.get(source.id);
    if (!revision) return [];
    return [
      {
        ...source,
        owns: owns.filter((key) => !source.check?.incomplete?.includes(key)),
        managed,
        revision,
      },
    ];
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

/** Validate the entire member grant before changing any route. */
export function ownershipSnapshot(
  body: unknown,
  key: string,
  previous: SavedOwnership | null,
  member?: string,
) {
  const value = record(body);
  const owners = elsewhereOwners(body);
  const plugins = value?.workspacePlugins;
  const me = record(value?.me);
  const listed = value?.sources ?? [];
  if (plugins === undefined && !previous?.workspacePlugins?.length) {
    return (
      owners && {
        key,
        owners,
        sources: ownedSources(body, owners),
        ...(member && { memberId: member }),
      }
    );
  }
  const raw = record(value?.owners);
  if (
    !owners ||
    !raw ||
    !me ||
    typeof me.id !== "string" ||
    !me.id ||
    (member && me.id !== member) ||
    me.admission !== "member" ||
    !Array.isArray(listed) ||
    !Array.isArray(plugins ?? []) ||
    plugins === null ||
    Object.keys(raw).length !== Capability.literals.length
  )
    return undefined;
  const sources: SavedSource[] = [];
  for (const item of listed) {
    const source = savedSource(item);
    const row = record(item);
    const auth = record(row?.auth);
    if (
      !source ||
      !source.check ||
      !row ||
      !auth ||
      !Array.isArray(row.provides) ||
      source.provides.length !== row.provides.length ||
      new Set(source.provides).size !== source.provides.length ||
      (row.prefix !== undefined && source.prefix !== row.prefix) ||
      source.title !== row.title ||
      Object.keys(row).some(
        (field) => !["id", "title", "url", "auth", "prefix", "check", "provides"].includes(field),
      ) ||
      Object.keys(auth).some((field) => !["kind", "help", "issuer"].includes(field)) ||
      auth.issuer !== source.issuer ||
      auth.help !== source.help
    )
      return undefined;
    sources.push(source);
  }
  for (const capability of Capability.literals) {
    const entry = record(raw[capability]);
    if (!entry || !["banneret", "external", "off"].includes(String(entry.owner))) return undefined;
    if (
      entry.owner === "external" &&
      !sources.some((s) => s.id === entry.source && s.provides.includes(capability))
    )
      return undefined;
    if (
      capability === "tasks" &&
      entry.owner !== "off" &&
      entry.leases !== (entry.owner === "external" ? "provider" : "banneret")
    )
      return undefined;
  }
  if (workspacePluginError(plugins ?? [], sources, owners)) return undefined;
  const workspacePlugins = (plugins ?? []) as WorkspacePlugin[];
  const managed = new Set(workspacePlugins.flatMap((p) => (p.mcp ? [p.mcp.sourceId] : [])));
  if (
    previous?.workspacePlugins?.some(
      ({ mcp }) => mcp && !managed.has(mcp.sourceId) && sources.some((s) => s.id === mcp.sourceId),
    )
  )
    return undefined;
  return {
    key,
    owners,
    memberId: me.id,
    workspacePlugins,
    sources: sources.filter(
      (s) =>
        managed.has(s.id) ||
        Object.values(owners).some((o) => o.owner === "external" && o.source === s.id),
    ),
  };
}

// A saved snapshot preserves routing while offline. Only a fresh read in this process grants access.
const active = new Map<
  string,
  ReadonlyMap<string, { identity: string; revision: string }> | null
>();
let sequence = 0;
const identity = (saved: SavedOwnership, source: SavedSource, plugin: WorkspacePlugin) =>
  JSON.stringify([
    saved.key,
    saved.memberId,
    source.id,
    source.url,
    source.auth,
    source.issuer,
    source.prefix,
    source.provides,
    source.check?.incomplete,
    source.provides.map((key) => saved.owners[key]),
    plugin,
  ]);

const location = Effect.fn("BanneretOwnership.location")(function* (relayOrigin: string) {
  const path = yield* Path.Path;
  return path.join(
    path.dirname(yield* workspacesFilePath),
    "capability-owners",
    `${relayHash(relayOrigin)}.json`,
  );
});

export const suspendWorkspacePlugins = Effect.fn("BanneretOwnership.suspend")(function* (
  origin: string,
) {
  active.set(yield* location(origin), new Map());
  notifySignIns();
});

/** The saved owners for a relay; null when there are none. Fails when the file cannot be read. */
export const loadSavedOwnership = Effect.fn("BanneretOwnership.load")(function* (
  relayOrigin: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* location(relayOrigin);
  if (!(yield* fs.exists(file))) return null;
  const saved = yield* decodeSaved(yield* fs.readFileString(file));
  const current = active.get(file);
  if (current === null) return { ...saved, sources: [] };
  if (!saved.workspacePlugins) return saved;
  const today = DateTime.formatIsoDateUtc(yield* DateTime.now);
  const revisions = new Map<string, string>();
  for (const plugin of saved.workspacePlugins) {
    const mcp = plugin.mcp;
    if (!mcp || pluginVersionProblem(mcp, today)) continue;
    const grant = current?.get(mcp.sourceId);
    const source = saved.sources.find((s) => s.id === mcp.sourceId);
    if (grant && source && grant.identity === identity(saved, source, plugin))
      revisions.set(source.id, grant.revision);
  }
  return { ...saved, revisions };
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
  before: SavedOwnership | null,
) {
  for (const source of before?.sources ?? []) {
    if (source.auth === "none") continue;
    if (
      next?.key === before?.key &&
      next?.memberId === before?.memberId &&
      next?.sources.some(
        (kept) =>
          kept.id === source.id &&
          kept.url === source.url &&
          kept.auth === source.auth &&
          kept.issuer === source.issuer,
      )
    )
      continue;
    yield* applyCredential(relayOrigin, source.id, { type: "signed_out" });
  }
});

/** Replaces or removes a relay's saved owners. A failure is logged: the live owners still apply. */
export const writeSavedOwnership = Effect.fn("BanneretOwnership.write")(
  function* (relayOrigin: string, next: SavedOwnership | null) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = yield* location(relayOrigin);
    const prior = active.get(file);
    active.set(file, null);
    const before = (yield* fs.exists(file))
      ? yield* decodeSaved(yield* fs.readFileString(file)).pipe(Effect.orElseSucceed(() => null))
      : null;
    // First, so a stop in between leaves a sign-out and never a hidden token.
    yield* forgetSignIns(relayOrigin, next, before);
    if (next === null) yield* fs.remove(file, { force: true });
    else {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      const staging = `${file}.staging-${process.pid}`;
      const encoded = yield* encodeSaved(next);
      // Compare the same canonical representation after a restart or a reordered wire response.
      next = yield* decodeSaved(encoded);
      yield* fs.writeFileString(staging, encoded);
      yield* retryLockedRename(fs.rename(staging, file));
    }
    const issued = DateTime.formatIso(yield* DateTime.now);
    const grants = new Map<string, { identity: string; revision: string }>();
    for (const plugin of next?.workspacePlugins ?? []) {
      const source = next?.sources.find((s) => s.id === plugin.mcp?.sourceId);
      if (!source || !next) continue;
      const signature = identity(next, source, plugin);
      const last = prior?.get(source.id);
      grants.set(
        source.id,
        last?.identity === signature
          ? last
          : {
              identity: signature,
              revision: relayHash(signature + "#" + process.pid + "#" + issued + "#" + ++sequence),
            },
      );
    }
    if (grants.size) active.set(file, grants);
    else active.delete(file);
    notifySignIns();
  },
  Effect.catch((error) => Effect.logWarning("Could not save the capability owners", error)),
);
