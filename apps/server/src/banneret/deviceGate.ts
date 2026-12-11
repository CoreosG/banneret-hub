// Banneret Hub: while a company workspace asks for device confirmation, a device nobody has confirmed
// gets nothing that workspace owns (docs/hub/map/safety.md#safeguards). Every read path asks here.
import { AuthOrchestrationReadScope, EnvironmentAuthorizationError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { deviceConfirmationRefusal } from "./deviceConfirmationRefusal.ts";
import {
  anyWorkspacePolicy,
  resolveWorkspacePolicy,
  workspacePolicyChanges,
  type WorkspacePolicyTarget,
} from "./workspacePolicy.ts";

/**
 * Whether the caller of this request is a paired device or linked machine nobody has confirmed.
 * Only the transports set it, so agents and the server's own work are never held.
 */
export class UnconfirmedCaller extends Context.Reference<Effect.Effect<boolean>>(
  "banneret/UnconfirmedCaller",
  { defaultValue: () => Effect.succeed(false) },
) {}

/** True only while a company asks for confirmation and this caller lacks it. */
export const deviceGateClosed = Effect.gen(function* () {
  const unconfirmed = yield* UnconfirmedCaller;
  // The policy first: with no company asking, nothing about the caller is read.
  return (yield* anyWorkspacePolicy("deviceConfirmation")) && (yield* unconfirmed);
});

/** The one rule: whether `target` is company work this caller may not have. */
const asksForConfirmation = (target: WorkspacePolicyTarget) =>
  resolveWorkspacePolicy("deviceConfirmation", target);

export const withheldFromDevice = Effect.fnUntraced(function* (target: WorkspacePolicyTarget) {
  return (yield* deviceGateClosed) && (yield* asksForConfirmation(target));
});

/**
 * For a feed that was filtered: completes once the caller is confirmed, so it can ask for
 * everything again. Never completes for a feed that was not filtered.
 */
export const confirmationArrives = Effect.gen(function* () {
  if (!(yield* deviceGateClosed)) return yield* Effect.never;
  yield* deviceGateClosed.pipe(
    Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until: (closed) => !closed }),
  );
});

/**
 * When an open stream judges its caller again: safeguards changed, or a moment passed, since a
 * confirmation can be withdrawn at any time and from another process.
 */
export const deviceRechecks = Stream.merge(
  Stream.drop(workspacePolicyChanges, 1),
  Stream.drop(Stream.tick("2 seconds"), 1),
);

/**
 * Completes when what this caller may list changes: it is confirmed, it loses its confirmation, or
 * a role starts asking.
 */
export const deviceAccessChanges = Effect.gen(function* () {
  if (yield* deviceGateClosed) return yield* confirmationArrives;
  yield* deviceRechecks.pipe(
    Stream.mapEffect(() => deviceGateClosed),
    Stream.filter((closed) => closed),
    Stream.runHead,
  );
});

interface CachedRows {
  readonly afterSequence?: number;
  readonly httpSnapshotFallback?: true;
  readonly knownProjectIdentities?: string;
}

/**
 * A filtered caller gets the whole list again instead of the changes since its cache, which may
 * still hold rows it may no longer have.
 */
export const withoutCachedRows = <T extends CachedRows>(input: T) =>
  Effect.map(deviceGateClosed, (closed): T => {
    if (!closed) return input;
    const {
      afterSequence: _,
      httpSnapshotFallback: __,
      knownProjectIdentities: ___,
      ...rest
    } = input;
    return rest as T;
  });

/** The rows this caller may have; all of them unless the gate is closed. */
export const reachableByDevice = Effect.fnUntraced(function* <T>(
  rows: ReadonlyArray<T>,
  targetOf: (row: T) => WorkspacePolicyTarget,
) {
  if (!(yield* deviceGateClosed)) return rows;
  return yield* Effect.filter(
    rows,
    (row) => Effect.map(asksForConfirmation(targetOf(row)), (asks) => !asks),
    { concurrency: 8 },
  );
});

export const deviceRefusal = (machine: string) => {
  const { code, message } = deviceConfirmationRefusal(machine);
  return new EnvironmentAuthorizationError({
    code,
    message,
    requiredScope: AuthOrchestrationReadScope,
  });
};

/** A thread, project, workspace or folder that a call names. */
export type NamedPlace = WorkspacePolicyTarget & { readonly folder?: string };

const folderKeys = new Set(["cwd", "workspaceRoot", "worktreePath"]);

/** Everything a payload names, at any depth, so a batch or a nested command hides nothing. */
export function namedPlaces(input: unknown): ReadonlyArray<NamedPlace> {
  if (Array.isArray(input)) return input.flatMap(namedPlaces);
  if (typeof input !== "object" || input === null) return [];
  const entries = Object.entries(input);
  const found: NamedPlace[] = [];
  const threads: string[] = [];
  const projects: string[] = [];
  for (const [key, value] of entries) {
    const strings = (Array.isArray(value) ? value : [value]).filter(
      (item): item is string => typeof item === "string" && item !== "",
    );
    if (/^threadIds?$|ThreadIds?$/.test(key)) threads.push(...strings);
    else if (/^projectIds?$|ProjectIds?$/.test(key)) projects.push(...strings);
    else if (key === "workspaceId" || key === "workspace")
      found.push(...strings.map((workspaceId) => ({ workspaceId })));
    else if (key === "relayOrigin") found.push(...strings.map((relayOrigin) => ({ relayOrigin })));
    else if (folderKeys.has(key)) found.push(...strings.map((folder) => ({ folder })));
    if (typeof value === "object") found.push(...namedPlaces(value));
  }
  // A thread about to be created is placed by the project named beside it. Each project is judged
  // by itself too: beside a thread that exists it can mean another one, such as a project to read
  // files from, and the thread alone would then answer for both.
  const beside = projects[0] === undefined ? {} : { projectId: projects[0] };
  found.push(...threads.map((threadId) => ({ threadId, ...beside })));
  found.push(...projects.map((projectId) => ({ projectId })));
  return found;
}

export interface FolderOwner {
  readonly path: string;
  readonly target: WorkspacePolicyTarget;
}

const trimmed = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "");
const holds = (outer: string, inner: string) => inner === outer || inner.startsWith(`${outer}/`);

/**
 * Whether a folder may be read. It must lie in a known project or worktree, and nothing it lies in
 * or contains may be company work. A path that climbs is refused rather than resolved.
 */
export const folderWithheld = Effect.fnUntraced(function* (
  folder: string,
  owners: ReadonlyArray<FolderOwner>,
) {
  const wanted = trimmed(folder);
  if (wanted.split("/").includes("..")) return true;
  const inside = owners.filter((owner) => holds(trimmed(owner.path), wanted));
  if (inside.length === 0) return true;
  const around = owners.filter((owner) => holds(wanted, trimmed(owner.path)));
  return yield* Effect.map(
    Effect.findFirst([...inside, ...around], (owner) => asksForConfirmation(owner.target)),
    (found) => found._tag === "Some",
  );
});
