import { toolAsksFirst } from "./workspacePolicy.ts";
// Banneret Hub: a company's designations live on its relay (docs/banneret/relay-v1, "Orchestrator
// designations") so the person's other machines can see where the main orchestrator is. This machine's
// `orchestrators.json` stays what it acts on; this file keeps the two alike and never replaces a role
// unasked. A relay without the routes, or one that cannot be reached, changes nothing.
import {
  OrchestratorMcpFailure,
  type EnvironmentId,
  type OrchestrationProjectShell,
  type OrchestratorElsewhere,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ProjectService } from "../project/ProjectService.ts";
import {
  deleteRelayDesignation,
  isRefusal,
  isStale,
  putRelayDesignation,
  readMachineStates,
  readRelayDesignations,
  refusalNotice,
  slotFor,
  type RelayDesignation,
} from "./relay/Designations.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import { ownerOf, ownersByKey } from "./relay/Facts.ts";
import type { RelayCallError } from "./relay/RelayClient.ts";
import { projectKeyFromRemote } from "./relay/projectKey.ts";
import {
  designationLock,
  emptyDesignations,
  forgetRefusal,
  readDesignations,
  rememberRefusal,
  saveDesignations,
  saveProjectDesignationLocked,
  wasRefused,
} from "./OrchestratorState.ts";
import { loadScopes, PERSONAL_KEY, type DesignationScope } from "./OrchestratorScope.ts";
import * as Workspaces from "./Workspaces.ts";

import { sensitiveCardKey, raiseSensitiveCard } from "./sensitiveCards.ts";
import { payloadHash } from "./sensitiveActions.ts";

/** The relay of a company this machine has joined, or nothing. */
/** A role change from a relay follows the list entry of the tool that makes one. */
const roleTool = { tool: "banneret_orchestrator" };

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

const warn = (what: string) => (error: unknown) =>
  Effect.as(Effect.logWarning(what, error), undefined);

/** Logs a refusal and gives the notice for the person who set the role. */
const refused = (slot: string, error: RelayCallError) =>
  Effect.as(
    Effect.logWarning("The relay refused an orchestrator role", { slot, code: error.code }),
    refusalNotice(error),
  );

/**
 * Keeps one company's local designations and relay record alike. The caller holds the designations lock.
 * `explicit`: the slot the person just changed here; a record naming another machine is replaced only there,
 * and `settle` tells that machine to settle the thread it replaces. Answers with a notice when the relay
 * refused that slot for good.
 */
const syncCompany = Effect.fn("BanneretOrchestratorRelay.syncCompany")(function* (
  scope: DesignationScope,
  explicit: ExplicitSlot | null,
) {
  const origin = scope.relayOrigin;
  if (origin === undefined) return;
  if (explicit) yield* forgetRefusal(origin, explicit.slot);
  const relay = yield* joinedRelay(origin);
  if (relay === undefined) return;
  const records = yield* readRelayDesignations(relay);
  if (records === null) return;
  const here = yield* (yield* ServerEnvironment).getEnvironmentId;
  const local = (yield* readDesignations)[scope.key] ?? emptyDesignations;
  const bySlot = new Map(records.map((record) => [record.slot, record]));
  const slotsOfProjects = yield* projectSlots();

  const owners = ownersByKey((yield* Workspaces.list()).workspaces);
  const shells = yield* (yield* ProjectService).listShells();

  const wanted = new Map<string, ThreadId>();
  if (local.main !== null) wanted.set("main", local.main);
  for (const [projectId, thread] of Object.entries(local.projects)) {
    const slot = slotsOfProjects.get(projectId as ProjectId);
    const project = shells.find((candidate) => candidate.id === projectId);
    // A project with no owner is not published. What the relay already holds for it stays.
    if (slot !== undefined && project && ownerOf(owners, project, here) !== null)
      wanted.set(slot, thread);
  }

  for (const [slot, thread] of wanted) {
    const record = bySlot.get(slot);
    if (record?.environmentId === here && record.threadId === thread) continue;
    const other = record !== undefined && record.environmentId !== here;
    const superseded =
      other && record.previous?.environmentId === here && record.previous.threadId === thread;
    if (superseded && explicit?.slot !== slot) {
      const projectId = [...slotsOfProjects].find(([, candidate]) => candidate === slot)?.[0];
      const approvalContext = yield* Effect.context<Effect.Services<typeof readDesignations>>();
      const apply = Effect.gen(function* () {
        const live = (yield* readRelayDesignations(relay))?.find(
          (candidate) => candidate.slot === slot,
        );
        const roles = (yield* readDesignations)[scope.key];
        if (
          !roles ||
          live?.revision !== record.revision ||
          live.environmentId !== record.environmentId ||
          live.previous?.environmentId !== here ||
          live.previous.threadId !== thread
        )
          return false;
        if (slot === "main") {
          if (roles.main !== thread) return false;
          yield* saveDesignations(scope.key, { ...roles, main: null });
        } else {
          if (!projectId || roles.projects[projectId] !== thread) return false;
          yield* saveProjectDesignationLocked(scope.key, projectId, null);
        }
        // Settling is distinct from approving this exact role removal.
        return true;
      }).pipe(
        Effect.provideContext(approvalContext),
        Effect.orElseSucceed(() => false),
      );
      if (
        !(yield* toolAsksFirst(roleTool, {
          environmentId: here,
          workspaceId: scope.key,
          threadId: thread,
        }))
      ) {
        yield* apply;
        continue;
      }
      yield* raiseSensitiveCard(here, {
        key: sensitiveCardKey("reconcile", scope.key, slot, thread, record.revision),
        name: "orchestrator.reconcile",
        tool: roleTool,
        threadId: thread,
        target: {
          workspace: scope.key,
          slot,
          threadId: thread,
          environmentId: record.environmentId,
          revision: record.revision,
        },
        approve: designationLock.withPermits(1)(apply),
      });
      continue;
    }
    if (other && explicit?.slot !== slot) continue;
    if (explicit?.slot !== slot) {
      const publishing = { threadId: thread, revision: record?.revision ?? null };
      if (yield* wasRefused(origin, slot, publishing)) continue;
      const projectId = [...slotsOfProjects].find(([, candidate]) => candidate === slot)?.[0];
      const target = {
        workspace: scope.key,
        slot,
        projectId,
        threadId: thread,
        revision: record?.revision ?? null,
      };
      const approvalContext =
        yield* Effect.context<
          Effect.Services<typeof readDesignations | ReturnType<typeof projectSlots>>
        >();
      const apply = Effect.gen(function* () {
        const roles = (yield* readDesignations)[scope.key];
        const currentSlots = yield* projectSlots();
        const live = (yield* readRelayDesignations(relay))?.find(
          (candidate) => candidate.slot === slot,
        );
        if (
          !roles ||
          (live?.revision ?? null) !== target.revision ||
          (slot === "main"
            ? roles.main !== thread
            : projectId === undefined ||
              currentSlots.get(projectId) !== slot ||
              roles.projects[projectId] !== thread)
        )
          return false;
        yield* putRelayDesignation(relay, slot, target.revision, thread, false).pipe(
          Effect.tapError((error) =>
            isRefusal(error)
              ? rememberRefusal(origin, slot, publishing).pipe(Effect.andThen(refused(slot, error)))
              : Effect.void,
          ),
        );
        return true;
      }).pipe(
        Effect.provideContext(approvalContext),
        Effect.orElseSucceed(() => false),
      );
      if (
        yield* toolAsksFirst(roleTool, {
          environmentId: here,
          workspaceId: scope.key,
          threadId: thread,
        })
      ) {
        yield* raiseSensitiveCard(here, {
          key: sensitiveCardKey("publish-role", payloadHash(target)),
          name: "orchestrator.reconcile",
          tool: roleTool,
          threadId: thread,
          target: { ...target, payloadHash: payloadHash(target) },
          approve: designationLock.withPermits(1)(apply),
        });
      } else {
        yield* apply;
      }
      continue;
    }
    const notice = yield* putRelayDesignation(
      relay,
      slot,
      record?.revision ?? null,
      thread,
      other && explicit?.settle === true,
    ).pipe(
      Effect.as(undefined),
      Effect.catchIf(isStale, () =>
        Effect.as(Effect.logInfo("The relay's designation moved on; not replaced"), undefined),
      ),
      Effect.catchIf(isRefusal, (error) => refused(slot, error)),
    );
    // The caller puts the local role back, so nothing here may act on it.
    if (notice !== undefined) return notice;
  }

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

/**
 * Publish just the project slot a call authorized. The relay revision fences concurrent changes. Answers
 * with a notice when the relay refused the role for good.
 */
export const syncProjectDesignationQuietly = Effect.fn("BanneretOrchestratorRelay.syncProject")(
  function* (
    relayOrigin: string,
    slot: string,
    previous: ThreadId | undefined,
    holder: ThreadId | null,
    replace?: "keep" | "settle",
  ) {
    yield* forgetRefusal(relayOrigin, slot);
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
    return yield* putRelayDesignation(
      relay,
      slot,
      record?.revision ?? null,
      holder,
      record !== undefined && record.environmentId !== here && replace === "settle",
    ).pipe(
      Effect.as(undefined),
      Effect.catchIf(isRefusal, (error) => refused(slot, error)),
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
export const inCompany = (
  scope: DesignationScope,
  project: Pick<OrchestrationProjectShell, "id" | "workspaceRoot" | "repositoryIdentity">,
  scratchWorkspace: string | null,
) => (scratchWorkspace === null ? scope.contains(project) : scope.key === scratchWorkspace);

/**
 * A project role that may follow a handoff: one the relay says the source thread holds in a company, or
 * one the sending Hub stated for Default, which has no relay and so no revision.
 */
interface FollowedRole {
  readonly scope: DesignationScope;
  readonly record: Pick<RelayDesignation, "slot" | "environmentId" | "threadId" | "revision">;
}

/**
 * The Default project role the sending Hub stated (`defaultRoles.ts`), under the rules a company's
 * follows: the same repository, and a slot this machine has free.
 */
export const statedRoleToFollow = Effect.fn("BanneretOrchestratorRelay.statedRoleToFollow")(
  function* (
    project: Pick<OrchestrationProjectShell, "id" | "workspaceRoot" | "repositoryIdentity">,
    stated: {
      readonly slot: string;
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    },
    scratchWorkspace: string | null,
    arrivedThreadId: ThreadId,
  ) {
    const scope = (yield* loadScopes()).find((candidate) => candidate.key === PERSONAL_KEY);
    if (!scope || !inCompany(scope, project, scratchWorkspace)) return [];
    if (scratchWorkspace !== null || stated.slot !== (yield* slotOfProject(project.id)))
      return yield* deny("This project is not the repository that orchestrator is for.");
    const holder = (yield* readDesignations)[scope.key]?.projects[project.id];
    // A retry of an import that already took the role.
    if (holder === arrivedThreadId) return [];
    if (holder !== undefined)
      return yield* deny("This project already has an orchestrator on this machine.");
    return [{ scope, record: { ...stated, revision: "" } }] satisfies FollowedRole[];
  },
);

/** Only a project role can follow a handoff. A person designates the main on arrival. */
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
      if (
        record.slot === "main" ||
        record.environmentId !== source.environmentId ||
        record.threadId !== source.threadId
      )
        continue;
      if (scratchWorkspace !== null || record.slot !== slot)
        return yield* deny("This project is not the repository that orchestrator is for.");
      if (local.projects[project.id] !== undefined)
        return yield* deny("This project already has an orchestrator on this machine.");
      roles.push({ scope, record });
    }
  }
  return roles;
});

/**
 * A project slot may follow an imported thread after someone confirms the exact move here.
 * The relay revision fences the change before this machine adopts the slot.
 */
export const followRoles = Effect.fn("BanneretOrchestratorRelay.followRoles")(function* (
  project: Pick<OrchestrationProjectShell, "id">,
  roles: ReadonlyArray<FollowedRole>,
  arrived: { readonly threadId: ThreadId; readonly projectId: ProjectId },
  scratchWorkspace: string | null,
) {
  const slot = scratchWorkspace === null ? yield* slotOfProject(project.id) : undefined;
  if (!slot) return;
  const here = yield* (yield* ServerEnvironment).getEnvironmentId;
  const context =
    yield* Effect.context<Effect.Services<typeof readDesignations | typeof joinedRelay>>();
  for (const { scope, record } of roles) {
    if (record.slot !== slot) continue;
    const origin = scope.relayOrigin;
    const approve = designationLock
      .withPermits(1)(
        Effect.gen(function* () {
          const local = (yield* readDesignations)[scope.key];
          if (local?.projects[arrived.projectId] !== undefined) return false;
          // A company's relay moves the record first; Default has only this machine's own.
          if (origin !== undefined) {
            const relay = yield* joinedRelay(origin);
            if (!relay) return false;
            const current = (yield* readRelayDesignations(relay))?.find(
              (candidate) => candidate.slot === slot,
            );
            if (
              current?.revision !== record.revision ||
              current.environmentId !== record.environmentId ||
              current.threadId !== record.threadId
            )
              return false;
            yield* putRelayDesignation(relay, slot, record.revision, arrived.threadId);
          }
          yield* saveProjectDesignationLocked(scope.key, arrived.projectId, arrived.threadId);
          return true;
        }),
      )
      .pipe(
        Effect.provideContext(context),
        Effect.orElseSucceed(() => false),
      );
    yield* raiseSensitiveCard(here, {
      key: sensitiveCardKey("follow", scope.key, slot, arrived.threadId, record.revision),
      name: "orchestrator.handoff",
      tool: { tool: "banneret_thread_move" },
      threadId: arrived.threadId,
      target: {
        workspace: scope.key,
        projectId: arrived.projectId,
        threadId: arrived.threadId,
        source: record.environmentId,
        revision: record.revision,
      },
      approve,
    });
  }
});

/** A departed holder remains assigned until its person resolves the relay conflict. */
export const releaseDepartedRoles = Effect.fn("BanneretOrchestratorRelay.releaseDepartedRoles")(
  function* (threadId: ThreadId) {
    return !Object.values(yield* readDesignations).some(
      (state) => state.main === threadId || Object.values(state.projects).includes(threadId),
    );
  },
);
