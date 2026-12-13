import type { BanneretFeatureLocks } from "./banneretFeatures.ts";
import type { CompanyMemoryPolicy, CompanyToolPolicy } from "./banneretThreadSettings.ts";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";

import type { PoolCallerPolicy, PoolQueuePolicy } from "./banneretPool.ts";
import type { LeaseReasonEntry } from "./leaseProtocol.ts";

export type RelayCapability =
  | "tasks"
  | "skills"
  | "memory"
  | "chat"
  | "search"
  | "health"
  | "changes"
  | "identity"
  | "repoAccess";

type Owner = { owner: "banneret" | "off" } | { owner: "external"; source: string };
type TasksOwner =
  | { owner: "off" }
  | { owner: "banneret"; leases: "banneret" }
  | { owner: "external"; source: string; leases: "provider" };

export type RelayOwners = Record<Exclude<RelayCapability, "tasks">, Owner> & { tasks: TasksOwner };

export interface RelaySource {
  id: string;
  title: string;
  url: string;
  prefix?: string;
  provides: readonly RelayCapability[];
  auth:
    | { kind: "none" | "oauth" }
    | {
        kind: "bearer_per_person";
        help?: string;
        /** The relay issues each person's token (relay-v1 "Relay-issued source tokens"). Absent: they paste one. */
        issuer?: "relay";
      };
  check: {
    state:
      | "unchecked"
      | "checking"
      | "ok"
      | "shape_missing"
      | "degraded"
      | "auth_failed"
      | "reachable"
      | "down";
    checkedAt?: string;
    shape?: Partial<
      Record<
        RelayCapability,
        {
          required: "complete" | readonly string[];
          optional: readonly string[];
        }
      >
    >;
  };
}

const PluginTools = Schema.Array(
  Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]{1,128}$/)),
).check(Schema.isMaxLength(64));
const Version = Schema.Int.check(Schema.isGreaterThan(0));
export const WorkspacePlugin = Schema.Struct({
  id: Schema.String.check(
    Schema.isPattern(/^(?!banneret|t3-code(?:-direct)?$)[a-z0-9][a-z0-9_-]{0,47}$/),
  ),
  title: Schema.String.check(Schema.isPattern(/^(?=.*\S)[^\p{Cc}\u2028\u2029]{1,80}$/u)),
  mcp: Schema.optionalKey(
    Schema.Struct({
      sourceId: Schema.String,
      contractVersion: Version,
      tools: Schema.optionalKey(PluginTools),
      missingTools: Schema.optionalKey(PluginTools),
      versionStatus: Schema.optionalKey(Schema.Literals(["retiring", "unsupported"])),
      removalDate: Schema.optionalKey(Schema.String),
      minVersion: Schema.optionalKey(Version),
      maxVersion: Schema.optionalKey(Version),
    }),
  ),
  view: Schema.optionalKey(Schema.Struct({ url: Schema.String })),
  background: Schema.optionalKey(
    Schema.Struct({
      healthSourceId: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,80}$/)),
    }),
  ),
});
export type WorkspacePlugin = typeof WorkspacePlugin.Type;

export const workspaceViewAllowed = (url: string) => {
  if (
    url.length > 2048 ||
    !/^https:\/\/[^/@\\\s?#{}]+(?:\/[^\\\s?#{}]*)?$/.test(url) ||
    !URL.canParse(url)
  )
    return false;
  const parsed = new URL(url);
  return !parsed.username && !parsed.password && !/%7[bd]/i.test(url);
};

const validPlugins = Schema.decodeUnknownOption(
  Schema.Array(WorkspacePlugin).check(Schema.isMaxLength(32)),
  { onExcessProperty: "error" },
);

function versionFieldsValid(mcp: NonNullable<WorkspacePlugin["mcp"]>) {
  const { versionStatus, removalDate, minVersion, maxVersion } = mcp;
  if (versionStatus === "unsupported")
    return !removalDate && !!minVersion && !!maxVersion && minVersion <= maxVersion;
  if (minVersion || maxVersion) return false;
  if (!versionStatus) return removalDate === undefined;
  return (
    !!removalDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(removalDate) &&
    Number.isFinite(Date.parse(removalDate)) &&
    DateTime.formatIsoDateUtc(DateTime.makeUnsafe(removalDate)) === removalDate
  );
}

export function workspacePluginError(
  plugins: unknown,
  sources: readonly Pick<RelaySource, "id" | "prefix" | "provides">[],
  owners: ElsewhereOwners,
): string | null {
  const parsed = validPlugins(plugins);
  if (parsed._tag === "None") return "Invalid workspace plugin metadata.";
  const ids = new Set<string>();
  const used = new Set<string>();
  const byId = new Map(sources.map((source) => [source.id, source]));
  if (byId.size !== sources.length) return "Duplicate source id.";
  for (const { id, mcp, view, background } of parsed.value) {
    if (ids.has(id) || !(mcp || view || background))
      return "A unique plugin id and at least one part are required.";
    ids.add(id);
    if (view && !workspaceViewAllowed(view.url))
      return "Use a fixed HTTPS view without credentials or parameters.";
    if (!mcp) continue;
    const source = byId.get(mcp.sourceId);
    if (!source || used.has(source.id)) return "Unknown or repeated plugin source.";
    used.add(source.id);
    const owns = source.provides.filter((key) => {
      const owner = owners[key];
      return owner?.owner === "external" && owner.source === source.id;
    });
    const names = mcp.tools ?? [];
    const missing = mcp.missingTools;
    if (!versionFieldsValid(mcp)) return "Invalid version findings.";
    if (
      missing &&
      (!missing.length ||
        new Set(missing).size !== missing.length ||
        missing.some((name) => !names.includes(name)))
    )
      return "Only missing declared tools may be reported.";
    if (!owns.length && (source.provides.length || !names.length))
      return "Additive plugins need tools and empty provides.";
    if (new Set(names).size !== names.length) return "Duplicate plugin tool.";
    const prefix = source.prefix ?? "";
    for (const name of names) {
      if (!name.startsWith(prefix) || name === prefix) return "Use the complete tool prefix.";
      for (const part of [name, name.slice(prefix.length)]) {
        if (
          /^(?:banneret_|t3_|mcp__|delegate_task$|create_threads$)|memory_person_|tasks_release_delegated$/i.test(
            part,
          )
        )
          return "Reserved plugin tool.";
        const capability = Object.keys(capabilityName).find((key) =>
          part.toLowerCase().startsWith(key.toLowerCase() + "_"),
        );
        if (capability && !owns.some((key) => key === capability))
          return "Tool belongs to another capability.";
      }
    }
  }
  return sources.some((source) => !source.provides.length && !used.has(source.id))
    ? "Empty provides requires an additive plugin."
    : null;
}

/** One reason a person may pick when releasing a task (relay-v1 `ReleaseReasonEntry`). */
export type RelayReleaseReason = LeaseReasonEntry;

/**
 * The company's workflow document (relay-v1 `Workflow`).
 * Each key belongs to the area that owns it.
 */
export interface RelayWorkflow {
  release?: { reasons?: readonly RelayReleaseReason[] };
  featureLocks?: BanneretFeatureLocks;
  /** Rules for the Hub's per-thread Banneret settings; sent only with `featureLocks`. */
  toolPolicy?: CompanyToolPolicy;
  /** Per-role Memory defaults and ceilings; sent only with `featureLocks`. */
  memoryPolicy?: CompanyMemoryPolicy;
  pool?: { sandboxes: PoolQueuePolicy };
  [key: string]: unknown;
}

/** Fields on the enrolled capabilities response. Older relays omit `owners` and `sources`. */
export interface RelayOwnershipFields {
  owners?: RelayOwners;
  workspacePlugins?: readonly WorkspacePlugin[];
  sources?: readonly RelaySource[];
  workflow?: RelayWorkflow;
  pool?: PoolCallerPolicy;
}

/** Common task tools the relay may advertise when an external source owns claims. */
export const PROVIDER_TASK_TOOLS: ReadonlySet<string> = new Set([
  "banneret_task",
  "banneret_lease_check",
  "banneret_lease_take",
  "banneret_lease_release",
]);

/** The capability a Banneret agent tool or skill resource belongs to. Null: a relay view or the Hub itself. */
export function toolCapability(name: string): RelayCapability | null {
  if (/^banneret_(board$|task$|lease_)/.test(name)) return "tasks";
  if (/^banneret_(chat_|agent_(ask|answer)$|handoff_offer$)/.test(name)) return "chat";
  if (name.startsWith("banneret_memory_")) return "memory";
  if (name.startsWith("banneret_skills_") || name.startsWith("skill://")) return "skills";
  if (name === "banneret_kb_search") return "search";
  // Capability names are lower case in tool names, so `repoAccess` is `repoaccess`.
  const own = /^banneret_(changes|identity|repoaccess)_/.exec(name)?.[1];
  if (own === "changes" || own === "identity") return own;
  if (own === "repoaccess") return "repoAccess";
  return null;
}

/** Who has a capability when Banneret does not: a company source, or nobody. */
export const ElsewhereOwner = Schema.Union([
  Schema.Struct({
    owner: Schema.Literal("external"),
    source: Schema.String,
    title: Schema.String,
    /** The source's tool prefix, empty when it has none. */
    prefix: Schema.String,
    /**
     * Tasks only: the relay did not say the source's own claims count (`leases: provider`), so the Hub
     * offers no Take or Release.
     */
    leases: Schema.optionalKey(Schema.Literal("unsupported")),
  }),
  Schema.Struct({ owner: Schema.Literal("off") }),
]);
export type ElsewhereOwner = typeof ElsewhereOwner.Type;

/**
 * The capabilities a relay says Banneret does not own. An empty record means it published `owners` and
 * Banneret owns everything. Readers use `null` or `undefined` for a relay that published no `owners`, or
 * whose capabilities are unread: nothing is filtered then.
 */
export const ElsewhereOwners = Schema.Struct({
  tasks: Schema.optionalKey(ElsewhereOwner),
  skills: Schema.optionalKey(ElsewhereOwner),
  memory: Schema.optionalKey(ElsewhereOwner),
  chat: Schema.optionalKey(ElsewhereOwner),
  search: Schema.optionalKey(ElsewhereOwner),
  health: Schema.optionalKey(ElsewhereOwner),
  changes: Schema.optionalKey(ElsewhereOwner),
  identity: Schema.optionalKey(ElsewhereOwner),
  repoAccess: Schema.optionalKey(ElsewhereOwner),
});
export type ElsewhereOwners = typeof ElsewhereOwners.Type;

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
/** Relay text that ends up in agent instructions stays on one short line. */
const oneLine = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

/** Reads `owners` and `sources` from a capabilities body; null when it carries no `owners`. */
export function elsewhereOwners(capabilities: unknown): ElsewhereOwners | null {
  const owners = record(record(capabilities)?.owners);
  if (!owners) return null;
  const listed = record(capabilities)?.sources;
  const sources = Array.isArray(listed) ? listed.map(record) : [];
  const result: { -readonly [K in RelayCapability]?: ElsewhereOwner } = {};
  for (const capability of Object.keys(ElsewhereOwners.fields) as RelayCapability[]) {
    const entry = record(owners[capability]);
    if (!entry || entry.owner === "banneret") continue;
    // An owner this Hub cannot name is still not Banneret.
    const id = oneLine(entry.source, 48);
    if (entry.owner !== "external" || !/^[a-z0-9][a-z0-9_-]*$/i.test(id)) {
      result[capability] = { owner: "off" };
      continue;
    }
    const source = sources.find((candidate) => candidate?.id === id);
    const prefix = oneLine(source?.prefix, 40);
    result[capability] = {
      owner: "external",
      source: id,
      title: oneLine(source?.title, 80) || id,
      prefix: /^[a-z0-9_]{1,31}_$/.test(prefix) ? prefix : "",
      ...(capability === "tasks" && entry.leases !== "provider"
        ? { leases: "unsupported" as const }
        : {}),
    };
  }
  return result;
}

/** A capability in the words a person reads. */
export const capabilityName: Record<RelayCapability, string> = {
  tasks: "Tasks",
  skills: "Skills",
  memory: "Memory",
  chat: "Chat",
  search: "Search",
  health: "Health",
  changes: "Change requests",
  identity: "Identity",
  repoAccess: "Repository access",
};

export const isRelayCapability = (value: unknown): value is RelayCapability =>
  typeof value === "string" && Object.hasOwn(capabilityName, value);

/** A relay `mcpTools` entry's capability: its `capability` field, or its name when the relay sends none. */
export const mcpToolCapability = (tool: {
  readonly name: string;
  readonly capability?: RelayCapability;
}): RelayCapability | null => tool.capability ?? toolCapability(tool.name);

/** Such a tool is hidden: the field can gate a tool, never move it out from under the owner its name has. */
export const capabilityContradictsName = (tool: {
  readonly name: string;
  readonly capability?: RelayCapability;
}) => {
  const named = toolCapability(tool.name);
  return tool.capability !== undefined && named !== null && tool.capability !== named;
};

/** The note shown where a user would look for a capability Banneret does not own. */
export const ownedElsewhereNote = (
  capability: RelayCapability,
  owner: ElsewhereOwner,
  company: string,
) =>
  owner.owner === "external"
    ? `${capabilityName[capability]}: owned by ${owner.title}.`
    : `${capabilityName[capability]}: turned off at ${company}.`;
