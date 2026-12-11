// Banneret Hub: workspaces, named scopes over the projects a person already has. Each environment
// keeps its own copy in a JSON file; clients merge the copies by workspace id (newest wins).
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";
import { EnvironmentAuthorizationError } from "./auth.ts";

export {
  PauseError,
  type CompanyPauseInput,
  type PauseStatus,
  type PauseAction,
} from "./banneretPause.ts";

/** Display name of the implicit workspace. It has no workspace record. */
export const DEFAULT_WORKSPACE_LABEL = "Default";

export const BANNERET_WORKSPACES_WS_METHODS = {
  list: "banneretWorkspaces.list",
  put: "banneretWorkspaces.put",
  scratchOwners: "banneretWorkspaces.scratchOwners",
  scratchOwnersRepair: "server.banneretScratchOwnersRepair",
  scratchOwnersContinue: "server.banneretScratchOwnersContinue",
  scratchOwnersHeld: "server.banneretScratchOwnersHeld",
} as const;

/** "enterprise" workspaces are made by the server when this environment joins a relay. */
export const BanneretWorkspaceKind = Schema.Literals(["solo", "enterprise"]);
export type BanneretWorkspaceKind = typeof BanneretWorkspaceKind.Type;

export const BanneretWorkspace = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: BanneretWorkspaceKind,
  /** Stable project identities: `repo:<repository key>` or `path:<environment>:<folder>`. */
  projectKeys: Schema.Array(Schema.String),
  projectClaims: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        updatedAt: Schema.String,
        removed: Schema.Boolean,
      }),
    ),
  ),
  /** ISO time of the last change; the newest copy of a workspace wins. */
  updatedAt: Schema.String,
  /** The relay an Enterprise workspace belongs to; its id is derived from `origin`. */
  relay: Schema.optional(Schema.Struct({ origin: Schema.String, displayName: Schema.String })),
  /** A tombstone, kept so a merge with an older copy does not bring the workspace back. */
  deleted: Schema.optional(Schema.Boolean),
});
export type BanneretWorkspace = typeof BanneretWorkspace.Type;

export const BanneretWorkspaceList = Schema.Struct({
  workspaces: Schema.Array(BanneretWorkspace),
});
export type BanneretWorkspaceList = typeof BanneretWorkspaceList.Type;

export const WsBanneretWorkspacesListRpc = Rpc.make(BANNERET_WORKSPACES_WS_METHODS.list, {
  payload: Schema.Struct({}),
  success: BanneretWorkspaceList,
  error: EnvironmentAuthorizationError,
});

/** Stores each workspace unless the environment already holds a newer copy of it. */
export const WsBanneretWorkspacesPutRpc = Rpc.make(BANNERET_WORKSPACES_WS_METHODS.put, {
  payload: BanneretWorkspaceList,
  success: BanneretWorkspaceList,
  error: EnvironmentAuthorizationError,
});

const metadataOrder = (workspace: BanneretWorkspace) =>
  JSON.stringify([
    workspace.deleted === true ? 1 : 0,
    workspace.name,
    workspace.kind,
    workspace.relay?.origin,
    workspace.relay?.displayName,
  ]);

const newer = (candidate: BanneretWorkspace, current: BanneretWorkspace) =>
  candidate.updatedAt > current.updatedAt ||
  (candidate.updatedAt === current.updatedAt && metadataOrder(candidate) > metadataOrder(current));

const claimsOf = (workspace: BanneretWorkspace) =>
  workspace.projectClaims ??
  Object.fromEntries(
    workspace.projectKeys.map((key) => [key, { updatedAt: workspace.updatedAt, removed: false }]),
  );

export function withWorkspaceClaims(
  workspace: BanneretWorkspace,
  changes: ReadonlyMap<string, boolean>,
  updatedAt: string,
): BanneretWorkspace {
  const projectClaims = { ...claimsOf(workspace) };
  for (const [key, removed] of changes) projectClaims[key] = { updatedAt, removed };
  return {
    ...workspace,
    projectClaims,
    projectKeys: Object.keys(projectClaims)
      .filter((key) => !projectClaims[key]!.removed)
      .sort(),
    updatedAt,
  };
}

/** A client's resolved list drops deleted workspaces but keeps the folders they claimed. */
type ClaimSource = BanneretWorkspace & { readonly releasedFolderKeys?: ReadonlyArray<string> };

/** The newest live claimant of each key, with what that alone does not tell. */
export function workspaceOwnersByKey(workspaces: ReadonlyArray<ClaimSource>) {
  const owners = new Map<string, BanneretWorkspace>();
  const timestamps = new Map<string, string>();
  /** Folder keys any workspace ever claimed, removed and deleted claims included. */
  const claimedFolders = new Set<string>();
  /** Keys more than one workspace claims now. */
  const contested = new Set<string>();
  for (const workspace of workspaces) {
    for (const key of workspace.releasedFolderKeys ?? []) claimedFolders.add(key);
    for (const [key, claim] of Object.entries(claimsOf(workspace))) {
      if (key.startsWith("path:")) claimedFolders.add(key);
      if (workspace.deleted || claim.removed) continue;
      const previous = owners.get(key);
      const time = timestamps.get(key);
      if (previous && previous.id !== workspace.id) contested.add(key);
      if (
        !previous ||
        !time ||
        claim.updatedAt > time ||
        (claim.updatedAt === time && workspace.id.localeCompare(previous.id) < 0)
      ) {
        owners.set(key, workspace);
        timestamps.set(key, claim.updatedAt);
      }
    }
  }
  return Object.assign(owners, { claimedFolders, contested });
}

type WorkspaceOwners = ReturnType<typeof workspaceOwnersByKey>;

/**
 * The workspace a project shows in, from its folder key and repository key. The folder's claim wins.
 * A repository claim applies only to a folder nobody ever claimed, so a folder that was given up goes
 * to Default, never to the repository's claimant. No claim times are compared.
 */
export function workspaceOwnerOfKeys(
  owners: WorkspaceOwners,
  keys: ReadonlyArray<string>,
): BanneretWorkspace | undefined {
  const folder = keys.find((key) => key.startsWith("path:"));
  const byFolder = folder === undefined ? undefined : owners.get(folder);
  if (byFolder || (folder !== undefined && owners.claimedFolders.has(folder))) return byFolder;
  return keys.flatMap((key) => owners.get(key) ?? [])[0];
}

/**
 * {@link workspaceOwnerOfKeys} for anything that acts for or reports to a company: null when two
 * workspaces claim the project, or when a company claims its repository but not this folder.
 */
export function uncontestedWorkspaceOwnerOfKeys(
  owners: WorkspaceOwners,
  keys: ReadonlyArray<string>,
): BanneretWorkspace | null | undefined {
  const claimants = new Set(keys.flatMap((key) => owners.get(key)?.id ?? []));
  if (claimants.size > 1 || keys.some((key) => owners.contested.has(key))) return null;
  const owner = workspaceOwnerOfKeys(owners, keys);
  if (owner?.kind !== "enterprise") return owner;
  return keys.some((key) => key.startsWith("path:") && owners.has(key)) ? owner : null;
}

export type ProjectFolderMove =
  /** The records to save; empty when the project is already there. */
  | { readonly changes: ReadonlyArray<BanneretWorkspace> }
  /** Workspaces whose repository claim keeps the folder from belonging to the target alone. */
  | { readonly blockedBy: ReadonlyArray<BanneretWorkspace> };

/**
 * Moves one project to a workspace (`targetId` null is Default) by writing claims on its folder key
 * only, so no other project changes workspace and nothing else starts being shared with a company.
 * A repository claim held elsewhere is left alone, and blocks the move.
 */
export function moveProjectFolderClaim(input: {
  readonly workspaces: ReadonlyArray<BanneretWorkspace>;
  readonly folder: string;
  readonly repo?: string | undefined;
  readonly targetId: string | null;
  readonly now: string;
}): ProjectFolderMove {
  const keys = input.repo === undefined ? [input.folder] : [input.folder, input.repo];
  const isThere = (workspaces: ReadonlyArray<ClaimSource>) => {
    const owner = uncontestedWorkspaceOwnerOfKeys(workspaceOwnersByKey(workspaces), keys);
    return owner !== null && (owner?.id ?? null) === input.targetId;
  };
  if (isThere(input.workspaces)) return { changes: [] };
  const live = input.workspaces.filter((workspace) => !workspace.deleted);
  const claims = (workspace: BanneretWorkspace, key: string) =>
    claimsOf(workspace)[key]?.removed === false;
  // Default has no record: the folder's release is kept on whoever claims the repository.
  const holdsFolder = live.some((workspace) => claims(workspace, input.folder));
  const changes = live.flatMap((workspace) => {
    const target = workspace.id === input.targetId;
    const releases =
      !target &&
      (claims(workspace, input.folder) ||
        (input.targetId === null &&
          !holdsFolder &&
          input.repo !== undefined &&
          claims(workspace, input.repo)));
    return target || releases
      ? [withWorkspaceClaims(workspace, new Map([[input.folder, !target]]), input.now)]
      : [];
  });
  const next = mergeBanneretWorkspaces(input.workspaces, changes);
  if (isThere(next)) return { changes };
  return {
    blockedBy: live.filter(
      (workspace) =>
        workspace.id !== input.targetId &&
        input.repo !== undefined &&
        claims(workspace, input.repo),
    ),
  };
}

/**
 * Merges copies of workspaces by id: the newest `updatedAt` wins, ties broken deterministically so
 * every client converges. Tombstones are kept.
 */
export function mergeBanneretWorkspaces(
  ...lists: ReadonlyArray<ReadonlyArray<BanneretWorkspace>>
): BanneretWorkspace[] {
  const byId = new Map<string, BanneretWorkspace>();
  for (const list of lists) {
    for (const workspace of list) {
      const current = byId.get(workspace.id);
      if (!current) {
        byId.set(workspace.id, workspace);
        continue;
      }
      const latest = newer(workspace, current) ? workspace : current;
      if (!current.projectClaims && !workspace.projectClaims) {
        byId.set(workspace.id, latest);
        continue;
      }
      const claims = { ...claimsOf(current) };
      for (const [key, claim] of Object.entries(claimsOf(workspace))) {
        const previous = claims[key];
        if (
          !previous ||
          claim.updatedAt > previous.updatedAt ||
          (claim.updatedAt === previous.updatedAt && claim.removed)
        )
          claims[key] = claim;
      }
      const projectClaims = Object.fromEntries(
        Object.entries(claims).sort(([a], [b]) => a.localeCompare(b)),
      );
      byId.set(workspace.id, {
        ...latest,
        projectClaims,
        projectKeys: latest.deleted
          ? []
          : Object.keys(projectClaims).filter((key) => !projectClaims[key]!.removed),
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export const ScratchOwners = Schema.Record(ThreadId, Schema.String);
export type ScratchOwners = typeof ScratchOwners.Type;

/** The machine's ownership store cannot be read: its No project threads show in Personal. */
export const ScratchOwnersUnreadable = Schema.Struct({ unreadable: Schema.Literal(true) });
export const WsScratchOwnersRpc = Rpc.make(BANNERET_WORKSPACES_WS_METHODS.scratchOwners, {
  payload: Schema.Struct({}),
  success: Schema.Union([ScratchOwnersUnreadable, ScratchOwners]),
  error: EnvironmentAuthorizationError,
  stream: true,
});

/**
 * The owner entry of a No project thread whose owner was lost. Agents, peers and Personal never see
 * it; only the person's own devices list it until the person assigns it. Workspace ids are UUIDs or
 * derived hashes, so none equals it.
 */
export const UNASSIGNED_SCRATCH_OWNER = "unassigned";
/** What `scratchThreadWorkspaceId` answers for an unassigned thread: not a string, so no caller can read it as Personal. */
const SCRATCH_UNASSIGNED = Object.freeze({ unassigned: true } as const);
export type ScratchUnassigned = typeof SCRATCH_UNASSIGNED;

/**
 * Repairs an unreadable ownership store, or assigns the threads it lost an owner for, only on a
 * person's request. Without `confirm` it previews; `confirm` is the previewed `fingerprint`, so only
 * the file the person saw is replaced. `assign` names each chosen thread's owner ("personal" or a
 * listed target); a thread without a choice stays unassigned and hidden.
 */
export const ScratchOwnersRepairThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
});
/** A hand-off's held message, shown quoted in full: it is another machine's text, not the person's. */
export const ScratchOwnersHeld = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  prompt: Schema.String,
});
export const ScratchOwnersRepairTarget = Schema.Struct({ id: Schema.String, name: Schema.String });
export const ScratchOwnersRepairResult = Schema.Struct({
  state: Schema.Literals(["readable", "preview", "repaired"]),
  /** Entries recovered from the file that name Personal or a workspace this machine knows. */
  kept: Schema.Number,
  /** Entries in the file that cannot be used; null when the file is not a JSON object. */
  dropped: Schema.NullOr(Schema.Number),
  /** Owners recovered from main orchestrator designations, for threads the file does not name. */
  seeded: Schema.Number,
  fingerprint: Schema.String,
  /** The No project threads with no known owner, which stay hidden until assigned. */
  unassigned: Schema.Array(ScratchOwnersRepairThread),
  /** Where a thread may go: Personal, and the workspaces this person may move threads into. */
  targets: Schema.Array(ScratchOwnersRepairTarget),
  /** Where the unreadable file was copied before the repair replaced it. */
  backup: Schema.optional(Schema.String),
  /**
   * Threads this repair assigned whose hand-off held back its continuation prompt: Continue sends it.
   * The prompt is shown to the person first; it came from another machine.
   */
  continuable: Schema.Array(ScratchOwnersHeld),
});
export type ScratchOwnersRepairResult = typeof ScratchOwnersRepairResult.Type;
export const ScratchOwnersRepairInput = Schema.Struct({
  confirm: Schema.optional(Schema.String),
  assign: Schema.optional(Schema.Record(ThreadId, Schema.String)),
});
export type ScratchOwnersRepairInput = typeof ScratchOwnersRepairInput.Type;
/** The one line a person confirms before a repair, and the one that reports it. */
export function describeScratchOwnersRepair(result: ScratchOwnersRepairResult): string {
  if (result.state === "readable")
    return "No project ownership is readable and every thread has an owner; nothing to repair.";
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const found = [
    `${count(result.kept, "owner", "owners")} recovered from the file`,
    ...(result.seeded > 0 ? [`${result.seeded} from orchestrator designations`] : []),
  ].join(", ");
  const lost =
    result.dropped === null
      ? " (it is not valid JSON, so nothing was read from it)"
      : result.dropped > 0
        ? `; ${count(result.dropped, "unreadable entry", "unreadable entries")} dropped`
        : "";
  const open =
    result.unassigned.length === 0
      ? ""
      : ` ${count(result.unassigned.length, "No project thread has", "No project threads have")} no known owner and stays hidden from agents until it is assigned.`;
  return result.state === "repaired"
    ? `Repaired: ${found}${lost}.${open}${result.backup === undefined ? "" : ` The old file is at ${result.backup}.`}`
    : `${found}${lost}. The file is backed up next to itself first.${open}`;
}
export class ScratchOwnersRepairError extends Schema.TaggedError<ScratchOwnersRepairError>()(
  "ScratchOwnersRepairError",
  { message: Schema.String },
) {}
export const WsScratchOwnersRepairRpc = Rpc.make(
  BANNERET_WORKSPACES_WS_METHODS.scratchOwnersRepair,
  {
    payload: ScratchOwnersRepairInput,
    success: ScratchOwnersRepairResult,
    error: Schema.Union([ScratchOwnersRepairError, EnvironmentAuthorizationError]),
  },
);

/**
 * Each machine supplies its own owners. Personal is implicit, including for a deleted workspace. A
 * thread whose owner was lost answers `SCRATCH_UNASSIGNED`, never null, so it cannot read as Personal.
 */
export function scratchThreadWorkspaceId(
  owners: ScratchOwners,
  threadId: string,
  workspaces: ReadonlyArray<BanneretWorkspace>,
): string | null | ScratchUnassigned {
  const owner = Object.hasOwn(owners, threadId) ? owners[threadId as ThreadId] : undefined;
  if (owner === UNASSIGNED_SCRATCH_OWNER) return SCRATCH_UNASSIGNED;
  return workspaces.some((workspace) => workspace.id === owner && !workspace.deleted)
    ? (owner ?? null)
    : null;
}

/**
 * Sends the continuation prompt a hand-off held back, once, after the person assigned the thread and read
 * it. `digest` is the SHA-256 (hex, of the text's UTF-8) of the message the person was shown; the Hub
 * refuses when the held message is no longer that one. The message is sent as the sending machine's own
 * text, never as the person's.
 */
export const ScratchOwnersContinueInput = Schema.Struct({
  threadId: ThreadId,
  digest: Schema.String,
});
export const WsScratchOwnersContinueRpc = Rpc.make(
  BANNERET_WORKSPACES_WS_METHODS.scratchOwnersContinue,
  {
    payload: ScratchOwnersContinueInput,
    success: Schema.Struct({ sent: Schema.Boolean }),
    error: Schema.Union([ScratchOwnersRepairError, EnvironmentAuthorizationError]),
  },
);

/** The message a hand-off held back for an assigned thread, or null: what the thread's Continue card shows. */
export const ScratchOwnersHeldInput = Schema.Struct({ threadId: ThreadId });
export const WsScratchOwnersHeldRpc = Rpc.make(BANNERET_WORKSPACES_WS_METHODS.scratchOwnersHeld, {
  payload: ScratchOwnersHeldInput,
  success: Schema.Struct({ held: Schema.NullOr(ScratchOwnersHeld) }),
  error: Schema.Union([ScratchOwnersRepairError, EnvironmentAuthorizationError]),
});
