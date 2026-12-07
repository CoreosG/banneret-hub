// Banneret Hub: a company's designations live on its relay (docs/banneret/relay-v1, "Orchestrator
// designations") so the person's other machines can see where the main orchestrator is. This machine's
// `orchestrators.json` stays what it acts on; this file keeps the two alike and never replaces a role
// unasked. A relay without the routes, or one that cannot be reached, changes nothing.
import {
  CommandId,
  isMovedThreadId,
  OrchestratorMcpFailure,
  type EnvironmentId,
  type OrchestrationProjectShell,
  type OrchestratorElsewhere,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { threadHasUnfinishedWork } from "../orchestration-v2/Orchestrator.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import {
  deleteRelayDesignation,
  isStale,
  putRelayDesignation,
  readMachineStates,
  readRelayDesignations,
  slotFor,
  type RelayDesignation,
} from "./relay/Designations.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import type { RelayCallError } from "./relay/RelayClient.ts";
import { projectKeyFromRemote } from "./relay/projectKey.ts";
import {
  designationLock,
  dropThreadRoles,
  emptyDesignations,
  readDesignations,
  saveDesignations,
} from "./OrchestratorState.ts";
import { loadScopes, type DesignationScope } from "./OrchestratorScope.ts";

/** The relay of a company this machine has joined, or nothing. */
export const joinedRelay = Effect.fn("BanneretOrchestratorRelay.joinedRelay")(function* (
  relayOrigin: string,
) {
  const enrolment = yield* BanneretEnrolment;
  if ((yield* enrolment.status(relayOrigin)).state !== "configured") return undefined;
  return yield* enrolment.relay(relayOrigin);
});

/** The slot for each project (by its repository) that has a project orchestrator here. */
const projectSlots = Effect.fn("BanneretOrchestratorRelay.projectSlots")(function* () {
  const slots = new Map<ProjectId, string>();
  for (const project of yield* (yield* ProjectService).listShells()) {
    const remote = project.repositoryIdentity?.locator.remoteUrl;
    const key = remote === undefined ? null : projectKeyFromRemote(remote);
    if (key !== null) slots.set(project.id, slotFor({ projectKey: key }));
  }
  return slots;
});

export const slotOfProject = Effect.fn("BanneretOrchestratorRelay.slotOfProject")(function* (
  projectId: ProjectId,
) {
  return (yield* projectSlots()).get(projectId);
});

/** The slot the person just changed here, and whether they chose to settle the thread it replaces. */
export interface ExplicitSlot {
  readonly slot: string;
  readonly settle: boolean;
}

/** Settles a thread another machine's person-chosen replacement took the role from. False: still working. */
const settleReplaced = Effect.fn("BanneretOrchestratorRelay.settleReplaced")(function* (
  threadId: ThreadId,
  revision: string,
) {
  const threads = yield* ThreadManagementService;
  const records = yield* threads.getThreadRecords(threadId, ["runs", "runtimeRequests"], {
    turnItemTypes: [],
  });
  if (threadHasUnfinishedWork(records)) return false;
  yield* threads.dispatch({
    type: "thread.settle",
    commandId: CommandId.make(`orchestrator-replaced:${revision}:${threadId}`),
    threadId,
  });
  return true;
});

const warn = (what: string) => (error: unknown) => Effect.logWarning(what, error);

/**
 * Keeps one company's local designations and relay record alike. The caller holds the designations lock.
 * `explicit`: the slot the person just changed here; a record naming another machine is replaced only there,
 * and `settle` tells that machine to settle the thread it replaces.
 */
const syncCompany = Effect.fn("BanneretOrchestratorRelay.syncCompany")(function* (
  scope: DesignationScope,
  explicit: ExplicitSlot | null,
) {
  if (scope.relayOrigin === undefined) return;
  const relay = yield* joinedRelay(scope.relayOrigin);
  if (relay === undefined) return;
  const records = yield* readRelayDesignations(relay);
  if (records === null) return;
  const here = yield* (yield* ServerEnvironment).getEnvironmentId;
  const local = (yield* readDesignations)[scope.key] ?? emptyDesignations;
  const bySlot = new Map(records.map((record) => [record.slot, record]));
  const slotsOfProjects = yield* projectSlots();

  const wanted = new Map<string, ThreadId>();
  if (local.main !== null) wanted.set("main", local.main);
  for (const [projectId, thread] of Object.entries(local.projects)) {
    const slot = slotsOfProjects.get(projectId as ProjectId);
    if (slot !== undefined) wanted.set(slot, thread);
  }

  let next = local;
  for (const [slot, thread] of wanted) {
    const record = bySlot.get(slot);
    if (record?.environmentId === here && record.threadId === thread) continue;
    const other = record !== undefined && record.environmentId !== here;
    const superseded =
      other && record.previous?.environmentId === here && record.previous.threadId === thread;
    if (superseded) {
      // The person chose Settle: end the thread first; one still working waits for the next look.
      const alsoMain =
        slot !== "main" &&
        Object.values(yield* readDesignations).some((roles) => roles.main === thread);
      if (record.previous?.settle === true && !alsoMain) {
        const settled = yield* settleReplaced(thread, record.revision).pipe(
          Effect.catch((cause) =>
            Effect.as(Effect.logWarning("Could not settle the replaced orchestrator", cause), true),
          ),
        );
        if (!settled) continue;
      }
      // Another machine took the role over, on the person's word: this thread stays an ordinary one.
      next =
        slot === "main"
          ? { ...next, main: null }
          : {
              ...next,
              projects: Object.fromEntries(
                Object.entries(next.projects).filter(
                  ([projectId]) => slotsOfProjects.get(projectId as ProjectId) !== slot,
                ),
              ),
            };
      continue;
    }
    if (other && explicit?.slot !== slot) continue;
    yield* putRelayDesignation(
      relay,
      slot,
      record?.revision ?? null,
      thread,
      other && explicit?.settle === true,
    ).pipe(
      Effect.catchIf(isStale, () =>
        Effect.logInfo("The relay's designation moved on; not replaced"),
      ),
    );
  }
  if (next !== local) yield* saveDesignations(scope.key, next);

  const heldHere = new Set([local.main, ...Object.values(local.projects)]);
  for (const record of records) {
    if (record.environmentId !== here || wanted.get(record.slot) === record.threadId) continue;
    const kept =
      record.slot === "main"
        ? local.main === record.threadId
        : heldHere.has(record.threadId as ThreadId);
    if (!kept)
      yield* deleteRelayDesignation(relay, record.slot, record.revision).pipe(
        Effect.catchIf(
          (error: RelayCallError) => isStale(error) || error.status === 404,
          () => Effect.void,
        ),
      );
  }
});

/** Best effort: a relay that cannot be reached leaves the machine's own designations as they are. */
export const syncCompanyQuietly = (scope: DesignationScope, explicit: ExplicitSlot | null) =>
  syncCompany(scope, explicit).pipe(
    Effect.catch(warn("Could not sync orchestrators with the relay")),
  );

/** Publish just the project slot a call authorized. The relay revision fences concurrent changes. */
export const syncProjectDesignationQuietly = Effect.fn("BanneretOrchestratorRelay.syncProject")(
  function* (
    relayOrigin: string,
    slot: string,
    previous: ThreadId | undefined,
    holder: ThreadId | null,
    replace?: "keep" | "settle",
  ) {
    const relay = yield* joinedRelay(relayOrigin);
    if (!relay) return;
    const records = yield* readRelayDesignations(relay);
    if (!records) return;
    const record = records.find((candidate) => candidate.slot === slot);
    const here = yield* (yield* ServerEnvironment).getEnvironmentId;
    if (holder === null) {
      if (record?.environmentId === here && record.threadId === previous)
        yield* deleteRelayDesignation(relay, slot, record.revision);
      return;
    }
    if (record?.environmentId === here && record.threadId === holder) return;
    if (record && record.environmentId !== here && !replace) return;
    yield* putRelayDesignation(
      relay,
      slot,
      record?.revision ?? null,
      holder,
      record !== undefined && record.environmentId !== here && replace === "settle",
    );
  },
  Effect.catch(warn("Could not sync project orchestrator with the relay")),
);

/** The person's roles that the company's relay names on their other machines. */
const rolesElsewhere = Effect.fn("BanneretOrchestratorRelay.rolesElsewhere")(function* (
  scope: DesignationScope,
) {
  if (scope.relayOrigin === undefined) return [];
  const relay = yield* joinedRelay(scope.relayOrigin);
  if (relay === undefined) return [];
  const records = yield* readRelayDesignations(relay);
  const here: EnvironmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const others = (records ?? []).filter((record) => record.environmentId !== here);
  if (others.length === 0) return [];
  const machines = yield* readMachineStates(relay);
  return others.flatMap((record): OrchestratorElsewhere[] => {
    const machine = machines.get(record.environmentId);
    if (machine === undefined) return [];
    return [
      {
        role: record.slot === "main" ? "main" : "project",
        slot: record.slot,
        environmentId: record.environmentId as EnvironmentId,
        threadId: record.threadId as ThreadId,
        machineId: record.machineId,
        machine: machine.label,
        online: machine.connected,
      },
    ];
  });
});

export const rolesElsewhereQuietly = (scope: DesignationScope) =>
  rolesElsewhere(scope).pipe(
    Effect.catch((error) =>
      Effect.as(Effect.logWarning("Could not read orchestrators from the relay", error), []),
    ),
  );

const deny = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

/** Whether a company is the one a thread lands in: its project, or the workspace its No project thread names. */
const inCompany = (
  scope: DesignationScope,
  project: Pick<OrchestrationProjectShell, "id" | "workspaceRoot" | "repositoryIdentity">,
  scratchWorkspace: string | null,
) => (scratchWorkspace === null ? scope.contains(project) : scope.key === scratchWorkspace);

/** A role the relay says the source thread holds, in the company the destination project belongs to. */
interface FollowedRole {
  readonly scope: DesignationScope;
  readonly record: RelayDesignation;
}

/**
 * The roles that follow a thread arriving in `project`: the records of that company's relay that name the
 * source thread. Refuses, before anything is created, a move the destination cannot keep: it has a main of
 * its own for that company, or the project is not the repository the role is for.
 */
export const rolesToFollow = Effect.fn("BanneretOrchestratorRelay.rolesToFollow")(function* (
  project: Pick<OrchestrationProjectShell, "id" | "workspaceRoot" | "repositoryIdentity">,
  source: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  scratchWorkspace: string | null,
) {
  const roles: FollowedRole[] = [];
  const all = yield* readDesignations;
  const slot = yield* slotOfProject(project.id);
  for (const scope of yield* loadScopes()) {
    if (scope.relayOrigin === undefined || !inCompany(scope, project, scratchWorkspace)) continue;
    const relay = yield* joinedRelay(scope.relayOrigin);
    if (relay === undefined) continue;
    const records = yield* readRelayDesignations(relay).pipe(
      Effect.mapError(() => deny(`Could not read ${scope.name}'s orchestrators.`)),
    );
    const local = all[scope.key] ?? emptyDesignations;
    for (const record of records ?? []) {
      if (record.environmentId !== source.environmentId || record.threadId !== source.threadId)
        continue;
      if (record.slot === "main" && local.main !== null && !isMovedThreadId(local.main))
        return yield* deny(
          `This machine already has a main orchestrator for ${scope.name}. Retire it first, or keep the thread where it is.`,
        );
      if (record.slot !== "main" && (scratchWorkspace !== null || record.slot !== slot))
        return yield* deny("This project is not the repository that orchestrator is for.");
      if (record.slot !== "main" && local.projects[project.id] !== undefined)
        return yield* deny("This project already has an orchestrator on this machine.");
      roles.push({ scope, record });
    }
  }
  return roles;
});

/**
 * The relay is written before this machine acts on a role, so a half-finished move never leaves two mains. A
 * record another machine changed meanwhile fails the move; a retry finds a record already naming the thread.
 */
export const followRoles = Effect.fn("BanneretOrchestratorRelay.followRoles")(function* (
  project: Pick<OrchestrationProjectShell, "id" | "workspaceRoot" | "repositoryIdentity">,
  roles: ReadonlyArray<FollowedRole>,
  arrived: { readonly threadId: ThreadId; readonly projectId: ProjectId },
  scratchWorkspace: string | null,
) {
  const here: EnvironmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  for (const scope of yield* loadScopes()) {
    if (scope.relayOrigin === undefined || !inCompany(scope, project, scratchWorkspace)) continue;
    const relay = yield* joinedRelay(scope.relayOrigin);
    if (relay === undefined) continue;
    const unmoved = () =>
      deny(
        `${scope.name}'s record of this orchestrator changed. The thread stays here, without the role.`,
      );
    for (const { record } of roles.filter((role) => role.scope.key === scope.key)) {
      yield* putRelayDesignation(relay, record.slot, record.revision, arrived.threadId).pipe(
        Effect.catch((error) =>
          isStale(error)
            ? Effect.void
            : Effect.fail(
                deny(`Could not reach ${scope.name} to move this orchestrator. Try again.`),
              ),
        ),
      );
    }
    const records = yield* readRelayDesignations(relay).pipe(
      Effect.mapError(() =>
        deny(`Could not confirm this orchestrator with ${scope.name}. Try again.`),
      ),
    );
    const mine = (records ?? []).filter(
      (record) => record.environmentId === here && record.threadId === arrived.threadId,
    );
    // Every role the source held is now the relay's word for this thread, or the move fails here.
    for (const { record } of roles.filter((role) => role.scope.key === scope.key))
      if (!mine.some((candidate) => candidate.slot === record.slot)) return yield* unmoved();
    if (mine.length === 0) continue;
    yield* designationLock.withPermits(1)(
      Effect.gen(function* () {
        const local = (yield* readDesignations)[scope.key] ?? emptyDesignations;
        let next = local;
        for (const record of mine)
          next =
            record.slot === "main"
              ? { ...next, main: arrived.threadId }
              : { ...next, projects: { ...next.projects, [arrived.projectId]: arrived.threadId } };
        yield* saveDesignations(scope.key, next);
      }),
    );
  }
});

/**
 * A thread that has moved away gives up its roles only once the relay names the thread it moved to as their
 * holder, so a role never vanishes between two machines. False: some role is not confirmed yet, and all stay.
 */
export const releaseDepartedRoles = Effect.fn("BanneretOrchestratorRelay.releaseDepartedRoles")(
  function* (
    threadId: ThreadId,
    destination: { readonly environmentId: string; readonly threadId: string },
  ) {
    const held = Object.entries(yield* readDesignations).filter(
      ([, state]) => state.main === threadId || Object.values(state.projects).includes(threadId),
    );
    if (held.length === 0) return true;
    const scopes = yield* loadScopes();
    const slotsOfProjects = yield* projectSlots();
    for (const [key, state] of held) {
      const scope = scopes.find((candidate) => candidate.key === key);
      const relay =
        scope?.relayOrigin === undefined ? undefined : yield* joinedRelay(scope.relayOrigin);
      if (relay === undefined) return false;
      const records = yield* readRelayDesignations(relay);
      const slots = [
        ...(state.main === threadId ? ["main"] : []),
        ...Object.entries(state.projects).flatMap(([projectId, id]) =>
          id === threadId && slotsOfProjects.has(projectId as ProjectId)
            ? [slotsOfProjects.get(projectId as ProjectId)!]
            : [],
        ),
      ];
      const named = (slot: string) =>
        records?.some(
          (record) =>
            record.slot === slot &&
            record.environmentId === destination.environmentId &&
            record.threadId === destination.threadId,
        ) === true;
      if (slots.length === 0 || !slots.every(named)) return false;
    }
    yield* designationLock.withPermits(1)(dropThreadRoles(threadId));
    return true;
  },
);
