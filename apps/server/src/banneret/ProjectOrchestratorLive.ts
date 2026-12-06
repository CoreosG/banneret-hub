// Banneret Hub: the project orchestrator offer wired to this machine's threads and designations
// (docs/hub/prd/PRD-ORCH-thread-header.md, R34 to R39).
import {
  BANNERET_PROJECT_ORCHESTRATOR_WS_METHODS,
  OrchestratorMcpFailure,
  ProjectOrchestratorError,
  type ProjectId,
  type ProjectOrchestratorActInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { CommandId } from "@t3tools/contracts";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { assertOwnCaller, ownScope } from "./agents/threadHandlers.ts";
import { featureEnabled } from "./Features.ts";
import { makeOpenItems } from "./OpenItems.ts";
import { discardThread, launchThread, selection } from "./Orchestrator.ts";
import { loadScopes, type DesignationScope } from "./OrchestratorScope.ts";
import {
  makeOffers,
  offerRpcErrors,
  type OfferDeps,
  type OfferScope,
  type ProjectFacts,
} from "./ProjectOrchestratorOffers.ts";

const CHAT_LIMIT = 50;
const SHELL_LIMIT = 100;
const ms = (time: DateTime.DateTime) => DateTime.toEpochMillis(time);
const isError = Schema.is(ProjectOrchestratorError);
const invalid = (message: string) => new ProjectOrchestratorError({ code: "invalid", message });
const base = (scope: OfferScope) =>
  scope.relayOrigin === undefined ? {} : { relayOrigin: scope.relayOrigin };

const makeLiveDeps = Effect.gen(function* () {
  const threads = yield* ThreadManagementService;
  const projects = yield* ProjectService;
  const folders = yield* ManagedProjectFolders;
  const items = yield* makeOpenItems;

  const scopeOf = (scope: OfferScope) =>
    loadScopes().pipe(Effect.map((all) => all.find((candidate) => candidate.key === scope.key)));

  const raw = {
    designations: (scope: OfferScope) =>
      selection({ ...base(scope), action: "get" }).pipe(
        Effect.map(({ main, projects: held }) => ({ main, projects: held })),
        Effect.orElseSucceed(() => ({ main: null, projects: {} })),
      ),
    project: Effect.fn("BanneretProjectOffers.project")(
      function* (scope: OfferScope, projectId: ProjectId) {
        const shell = (yield* projects.listShells()).find(
          (candidate) => candidate.id === projectId,
        );
        const owner = yield* scopeOf(scope);
        if (!shell || owner === undefined || !owner.contains(shell)) return undefined;
        if (yield* folders.isScratchProject(shell.id)) return undefined;
        return { name: shell.title };
      },
      Effect.orElseSucceed(() => undefined),
    ),
    facts: Effect.fn("BanneretProjectOffers.facts")(
      function* (projectId: ProjectId, orchestrators: ReadonlyArray<ThreadId>) {
        const listed = yield* threads.listProjectThreads({ projectId, includeSubagents: true });
        const shells = (yield* Effect.forEach(
          listed.filter((entry) => !orchestrators.includes(entry.id)).slice(0, SHELL_LIMIT),
          (entry) => threads.getThreadShell(entry.id),
        )).flatMap((shell) => (shell && shell.archivedAt === null ? [shell] : []));
        const agents = shells.filter(
          (shell) =>
            shell.createdBy === "agent" ||
            shell.creationSource === "mcp" ||
            shell.delegatedFrom !== undefined,
        );
        return {
          agents: agents.length,
          firstStartedAt:
            agents.length === 0 ? null : Math.min(...agents.map((s) => ms(s.createdAt))),
          lastActivityAt:
            agents.length === 0 ? null : Math.max(...agents.map((s) => ms(s.updatedAt))),
          watchedPullRequests: shells.filter((shell) =>
            (shell.pullRequests ?? []).some((pr) => pr.watch !== undefined),
          ).length,
          runningAgents: agents.filter((shell) => shell.activeRunId !== null).length,
        } satisfies ProjectFacts;
      },
      Effect.orElseSucceed(
        () =>
          ({
            agents: 0,
            firstStartedAt: null,
            lastActivityAt: null,
            watchedPullRequests: 0,
            runningAgents: 0,
          }) satisfies ProjectFacts,
      ),
    ),
    chats: (projectId: ProjectId, except: ReadonlyArray<ThreadId>) =>
      threads.listProjectThreads({ projectId, includeSubagents: false }).pipe(
        Effect.map((listed) =>
          listed
            .filter((entry) => !except.includes(entry.id))
            .slice(0, CHAT_LIMIT)
            .map((entry) => ({ id: entry.id, title: entry.title })),
        ),
        Effect.orElseSucceed(() => []),
      ),
    thread: (threadId: ThreadId) =>
      threads.getThreadShell(threadId).pipe(
        Effect.map((shell) =>
          shell
            ? {
                working: shell.activeRunId !== null,
                needsYou: shell.pendingRuntimeRequest !== null,
                updatedAt: ms(shell.updatedAt),
              }
            : undefined,
        ),
        Effect.orElseSucceed(() => undefined),
      ),
    designate: (scope: OfferScope, projectId: ProjectId, threadId: ThreadId | null) =>
      selection({ ...base(scope), action: "set", projectId, threadId }, "person").pipe(
        Effect.asVoid,
        Effect.mapError((error) => invalid(error.message)),
      ),
    create: Effect.fn("BanneretProjectOffers.create")(
      function* (projectId: ProjectId, title: string) {
        const commandId = CommandId.make(yield* (yield* SecureRandom.SecureRandom).uuidV4());
        return (yield* launchThread(projectId, title, commandId, undefined, "person")).threadId;
      },
      Effect.mapError((error) =>
        invalid(error instanceof Error ? error.message : "Could not start the chat."),
      ),
    ),
    discard: (threadId: ThreadId) => discardThread(threadId),
    // A report is an open item the project orchestrator raised, tagged with its project.
    lastReportAt: (workspace: string, project: ProjectId, thread: ThreadId) =>
      items.list({ workspace, show: "all", limit: 500 }).pipe(
        Effect.map((listed) => {
          const times = listed.items
            // Only what that project's orchestrator raised: another thread's item tagged with the project is no report.
            .filter((entry) => entry.project === project && entry.thread === thread)
            .map((entry) => DateTime.make(entry.updatedAt))
            .flatMap((time) => (Option.isSome(time) ? [ms(time.value)] : []));
          return times.length === 0 ? null : Math.max(...times);
        }),
        Effect.orElseSucceed(() => null),
      ),
  };
  // The services the designation and launch code reads, supplied once, so the offer rules ask for none.
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof selection>>
    | Effect.Services<ReturnType<typeof loadScopes>>
    | Effect.Services<ReturnType<typeof launchThread>>
    | Effect.Services<ReturnType<typeof discardThread>>
  >();
  const deps: OfferDeps = {
    ...raw,
    designations: (scope) => Effect.provideContext(raw.designations(scope), context),
    project: (scope, projectId) => Effect.provideContext(raw.project(scope, projectId), context),
    designate: (scope, projectId, threadId) =>
      Effect.provideContext(raw.designate(scope, projectId, threadId), context),
    create: (projectId, title) => Effect.provideContext(raw.create(projectId, title), context),
    discard: (threadId) => Effect.provideContext(raw.discard(threadId), context),
  };
  return deps;
});

const toScope = (scope: DesignationScope): OfferScope => ({
  key: scope.key,
  relayOrigin: scope.relayOrigin,
});

/** The main orchestrator's tool: raise an offer, or read the project orchestrators. */
export const projectOrchestratorHandler = Effect.fn("BanneretAgents.projectOrchestratorHandler")(
  function* (
    caller: ThreadId,
    input: { readonly action: "offer" | "list"; readonly projectId?: ProjectId | undefined },
  ) {
    yield* assertOwnCaller(caller);
    const found = yield* ownScope(caller);
    if (!found)
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "This thread belongs to no workspace.",
      });
    if (!(yield* featureEnabled("orchestrators", found.relayOrigin)))
      return yield* new OrchestratorMcpFailure({
        code: "feature_unavailable",
        message: "Orchestrators are off in this workspace.",
      });
    const scope = toScope(found);
    const offers = makeOffers(yield* makeLiveDeps);
    return yield* Effect.gen(function* () {
      if (input.action === "list") return yield* offers.listForMain(scope, caller);
      if (input.projectId === undefined) return yield* invalid("`projectId` is required to offer.");
      return yield* offers.raise(scope, caller, input.projectId);
    }).pipe(
      Effect.mapError((error) =>
        isError(error)
          ? new OrchestratorMcpFailure({
              code: "invalid_request",
              message: error.message,
            })
          : new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "The project orchestrators could not be read or saved.",
            }),
      ),
    );
  },
);

/** A person's session, judged from what the server set when it issued it, never from what a client says it is. */
export const requirePerson = (personSession: Effect.Effect<boolean>) =>
  Effect.flatMap(personSession, (isPerson) =>
    isPerson
      ? Effect.void
      : Effect.fail(
          new ProjectOrchestratorError({
            code: "not_person",
            message: "Only a person can read or answer project orchestrator offers, from the Hub.",
          }),
        ),
  );

/** The person's side: read the cards and the list, and answer. A CLI-issued or MCP session never does. */
export const projectOrchestratorRpcHandlers = Effect.fn("BanneretProjectOffers.rpcHandlers")(
  function* (personSession: Effect.Effect<boolean>) {
    const deps = yield* makeLiveDeps;
    const offers = makeOffers(deps);
    const person = requirePerson(personSession);
    const scopeFor = Effect.fn("BanneretProjectOffers.scopeFor")(function* (workspaceId: string) {
      const found = (yield* loadScopes()).find((candidate) => candidate.key === workspaceId);
      if (found === undefined)
        return yield* new ProjectOrchestratorError({
          code: "not_found",
          message: "That workspace is not on this machine.",
        });
      if (!(yield* featureEnabled("orchestrators", found.relayOrigin)))
        return yield* new ProjectOrchestratorError({
          code: "feature_unavailable",
          message: "Orchestrators are off in this workspace.",
        });
      return toScope(found);
    });
    return {
      [BANNERET_PROJECT_ORCHESTRATOR_WS_METHODS.list]: ({
        workspaceId,
      }: {
        readonly workspaceId: string;
      }) =>
        person.pipe(
          Effect.andThen(scopeFor(workspaceId)),
          Effect.flatMap((scope) => offers.list(scope)),
          Effect.mapError(offerRpcErrors),
        ),
      [BANNERET_PROJECT_ORCHESTRATOR_WS_METHODS.act]: (input: ProjectOrchestratorActInput) =>
        person.pipe(
          Effect.andThen(scopeFor(input.workspaceId)),
          Effect.flatMap((scope) => offers.act(scope, input)),
          Effect.mapError(offerRpcErrors),
        ),
    };
  },
);
