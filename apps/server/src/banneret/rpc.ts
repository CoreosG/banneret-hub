export { protectThreadRpc } from "./chat/recipeSetupWs.ts";
export { partitionWsRpcHandlers } from "./wsRpcGroups.ts";
export { makeScratchLaunch } from "./scratchCreation.ts";
import { OwnerGossip } from "./ownerDecisionGossip.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as SqlClient from "effect/sql/SqlClient";
export { wsIntake } from "./webSocketThreadIntake.ts";
import {
  BANNERET_RELAY_FEED_WS_METHODS,
  PERSON_DEVICE_WS_METHOD,
  FIRST_DEVICE_CHANGES_WS_METHOD,
  PersonDeviceError,
  setupSyncMethod,
  type PersonDeviceRequest,
  type SetupSyncInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { SessionStore } from "../auth/SessionStore.ts";
import { pairingLifecycleOf } from "./pairingActivity.ts";
import * as WorkspaceFiles from "../workspace/WorkspaceFiles.ts";
import * as ListeningPorts from "../preview/ListeningPorts.ts";
import { PauseThreadRelay, pauseRpcHandlers } from "./Pause.ts";
import * as BanneretFeatures from "./Features.ts";
import { UsageGuard } from "./usageGuard/Guard.ts";
import * as UsageGuardService from "./usageGuard/Service.ts";
import * as ThreadSettings from "./plugins/threadSettings.ts";
import { scratchOwnershipRpcHandlers } from "./ScratchOwnership.ts";
import { orchestratorSetupRpcHandlers } from "./OrchestratorSetupTab.ts";
import { scratchContinueRpcHandlers } from "./ScratchContinue.ts";
import { remedies } from "./accounts/selection.ts";
import { WorkspaceAccounts } from "./accounts/Gate.ts";
import {
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  TaskLeaseError,
  type WorkspaceAccountInput,
  type WorkspaceClaudePreview,
} from "@t3tools/contracts";
import { personGatedHandlers } from "./personGates.ts";
import { guardLaneChat, laneBriefRpcHandlers, makeLaneAccess } from "./chat/LaneBriefs.ts";
import {
  firstDeviceChanges,
  isVerifiedPersonSession,
  personDevicesHandler,
} from "./personSession.ts";
import { autoBudgetRpcHandlers } from "./chat/AutoBudgets.ts";
import { makeRecipeAccess, recipeRpcHandlers } from "./chat/RecipeRpc.ts";
import { recipeSetupRpcHandlers } from "./chat/RecipeSetup.ts";
import { openItemRpcHandlers } from "./OpenItemsRpc.ts";
import { needsResolveRpcHandlers } from "./NeedsLocators.ts";
import { crossWorkspaceRpcHandlers } from "./crossWorkspacePeers.ts";
import {
  LinkedAgentActivity,
  linkedAgentActivityHandlers,
  makeLinkedAgentActivity,
} from "./linkedAgentActivity.ts";
import { restartImpactHandlers } from "./linkedRestartImpact.ts";
import { makeRestartImpact, RestartImpact } from "./restartImpact.ts";
import * as BanneretWorkspaces from "./Workspaces.ts";
import * as BanneretEnrolment from "./relay/Enrolment.ts";
import * as BanneretRelayFeed from "./relay/RelayFeed.ts";
import { WorkflowDocuments } from "./relay/WorkflowDocument.ts";
import * as LeaseService from "./lease/LeaseService.ts";
import { Trackers } from "./trackers.ts";
import * as ThreadMove from "./ThreadMove.ts";
import { DirectoryProjects } from "./files/DirectoryProjects.ts";
import * as WorktreeJanitor from "./worktrees/Janitor.ts";

import * as OrchestratorWatch from "./OrchestratorWatch.ts";
import { projectOrchestratorRpcHandlers } from "./ProjectOrchestratorLive.ts";
import { machineWakeRpcHandlers } from "./MachineWake.ts";
import { personalNotesHandler } from "./memory/personalNotes.ts";
import { memoryChipRpcHandlers } from "./memory/memoryChip.ts";
import { SetupSync } from "./setupSync/Service.ts";
import * as ServedSkills from "./skills/ServedSkills.ts";
import * as Instructions from "./instructions/Instructions.ts";
import { personaRpcHandlers } from "./personas/PersonaChats.ts";

const isPersonDeviceError = Schema.is(PersonDeviceError);

export const handlers = Effect.fnUntraced(function* (
  session: EnvironmentAuth.AuthenticatedSession,
  serverAuth: EnvironmentAuth.EnvironmentAuth["Service"],
) {
  // Every person-only action asks the server-verified check, so an agent that paired itself cannot answer.
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const environment = yield* Effect.serviceOption(ServerEnvironmentIdentity);
  const personContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof isVerifiedPersonSession>>>();
  const person = isVerifiedPersonSession(session, serverAuth).pipe(
    Effect.provideContext(personContext),
  );
  const accounts = yield* WorkspaceAccounts;
  const sessions = Option.getOrUndefined(yield* Effect.serviceOption(SessionStore));
  const laneAccess = yield* makeLaneAccess;
  const recipeAccess = yield* makeRecipeAccess;
  return {
    ...WorkspaceFiles.rpcHandlers,
    "banneretPorts.list": ({ workspaceId }: { readonly workspaceId?: string | null }) =>
      Effect.flatMap(BanneretFeatures.machineFeatureEnabled("portsPanel", workspaceId), (on) =>
        on
          ? ListeningPorts.rpcHandlers["banneretPorts.list"]()
          : Effect.succeed({ ports: [], serverPort: null, code: "feature_unavailable" as const }),
      ),
    ...(yield* pauseRpcHandlers),
    ...BanneretWorkspaces.rpcHandlers,
    "banneretWorkspaces.claudePreview": Effect.fn("WorkspaceAccount.preview")(function* (
      input: WorkspaceClaudePreview,
    ) {
      // No binding material, catalog or account details cross the read-only API.
      if (!accounts || !(yield* person)) return {};
      const result = yield* accounts.resolve({
        projectId: input.projectId,
        threadId: input.threadId,
        launchWorkspace: input.threadId ? undefined : input.launchWorkspace,
        instanceId: input.instanceId,
        model: input.model,
        implicit: input.implicit,
      });
      return "hold" in result ? { hold: remedies[result.hold] } : { instanceId: result.id };
    }),
    "banneretWorkspaces.claudeAccount": Effect.fn("WorkspaceAccount.person")(function* (
      input: WorkspaceAccountInput,
    ) {
      if (
        !accounts ||
        !session.scopes.includes(AuthProvidersManageScope) ||
        !session.scopes.includes(AuthSettingsWriteScope) ||
        !(yield* isVerifiedPersonSession(session, serverAuth, AuthProvidersManageScope).pipe(
          Effect.provideContext(personContext),
        ))
      ) {
        return yield* new TaskLeaseError({
          reason: "unavailable",
          detail: "Manage Claude accounts from a verified personal device.",
        });
      }
      return yield* accounts.manage(input);
    }),
    ...scratchOwnershipRpcHandlers(person),
    ...scratchContinueRpcHandlers(person),
    ...BanneretFeatures.rpcHandlers,
    ...UsageGuardService.rpcHandlers(person),
    ...ThreadSettings.rpcHandlers(person),
    ...BanneretEnrolment.rpcHandlers,
    ...personGatedHandlers(
      person,
      isVerifiedPersonSession(session, serverAuth, AuthSettingsWriteScope).pipe(
        Effect.provideContext(personContext),
      ),
    ),
    ...BanneretRelayFeed.rpcHandlers,
    ...personaRpcHandlers(person),
    [BANNERET_RELAY_FEED_WS_METHODS.chat]: guardLaneChat(
      person,
      laneAccess,
      BanneretRelayFeed.sessionRpcHandlers(person)[BANNERET_RELAY_FEED_WS_METHODS.chat],
    ),
    ...(yield* laneBriefRpcHandlers(person, laneAccess)),
    ...(yield* recipeRpcHandlers(person, recipeAccess)),
    ...(yield* recipeSetupRpcHandlers(person, recipeAccess)),
    ...(yield* autoBudgetRpcHandlers(person)),
    ...WorktreeJanitor.rpcHandlers,
    ...ThreadMove.rpcHandlers({ ...session, verifiedPerson: person }),
    ...(yield* openItemRpcHandlers(person)),
    ...(yield* projectOrchestratorRpcHandlers(person)),
    ...(yield* machineWakeRpcHandlers(person)),
    ...(yield* needsResolveRpcHandlers(person)),
    ...memoryChipRpcHandlers(person),
    "memory.personalNotes": personalNotesHandler(person),
    ...(yield* orchestratorSetupRpcHandlers(person)),
    [setupSyncMethod]: (input: SetupSyncInput) =>
      Effect.flatMap(SetupSync, (service) => service.run(input)),
    ...ServedSkills.rpcHandlers(person),
    ...Instructions.rpcHandlers(person),
    ...LeaseService.sessionHandlers(session, serverAuth, person),
    ...(yield* crossWorkspaceRpcHandlers(person)),
    ...(yield* linkedAgentActivityHandlers(person)),
    ...(yield* restartImpactHandlers(person)),
    ...OrchestratorWatch.rpcHandlers(person),
    [FIRST_DEVICE_CHANGES_WS_METHOD]: () =>
      firstDeviceChanges(session, serverAuth).pipe(
        Stream.provideContext(personContext),
        Stream.mapError(
          () =>
            new PersonDeviceError({
              code: "unavailable",
              message: "Could not read paired devices.",
            }),
        ),
      ),
    [PERSON_DEVICE_WS_METHOD]: (input: PersonDeviceRequest) =>
      personDevicesHandler(
        session,
        serverAuth,
        pairingLifecycleOf(sessions),
      )(input).pipe(
        sql._tag === "Some"
          ? Effect.provideService(SqlClient.SqlClient, sql.value)
          : (effect) => effect,
        environment._tag === "Some"
          ? Effect.provideService(ServerEnvironmentIdentity, environment.value)
          : (effect) => effect,
        Effect.provideContext(personContext),
        Effect.mapError((cause) =>
          isPersonDeviceError(cause)
            ? cause
            : new PersonDeviceError({
                code: "unavailable",
                message: "Could not read paired devices.",
              }),
        ),
      ),
  };
});

// Capture the host services before building each authenticated session's RPC layer.
export const sessionServices = Effect.gen(function* () {
  const banneretEnrolment = yield* BanneretEnrolment.BanneretEnrolment;
  const banneretRelayFeed = yield* BanneretRelayFeed.BanneretRelayFeed;
  const leaseService = yield* LeaseService.LeaseService;
  const trackers = yield* Trackers;
  const workflowDocuments = yield* WorkflowDocuments;
  const worktreeJanitor = yield* WorktreeJanitor.WorktreeJanitor;
  const features = yield* BanneretFeatures.Features;
  const usageGuard = yield* UsageGuard;
  const setupSync = yield* SetupSync;
  const servedSkills = yield* ServedSkills.ServedSkills;
  const instructions = yield* Instructions.Instructions;
  const pauseThreadRelay = yield* PauseThreadRelay;
  const directoryProjects = yield* DirectoryProjects;
  const linkedAgentActivity = yield* makeLinkedAgentActivity;
  const restartImpact = yield* makeRestartImpact;
  // Without it the Banneret menu lists every write tool, not the ones the thread's agent is offered.
  const offeredBuiltins = yield* ThreadSettings.OfferedBuiltins;
  const gossip = yield* Effect.serviceOption(OwnerGossip);
  return Layer.mergeAll(
    Layer.succeed(BanneretEnrolment.BanneretEnrolment, banneretEnrolment),
    Layer.succeed(BanneretRelayFeed.BanneretRelayFeed, banneretRelayFeed),
    Layer.succeed(LeaseService.LeaseService, leaseService),
    Layer.succeed(Trackers, trackers),
    Layer.succeed(WorkflowDocuments, workflowDocuments),
    Layer.succeed(WorktreeJanitor.WorktreeJanitor, worktreeJanitor),
    Layer.succeed(BanneretFeatures.Features, features),
    Layer.succeed(UsageGuard, usageGuard),
    Layer.succeed(PauseThreadRelay, pauseThreadRelay),
    Layer.succeed(DirectoryProjects, directoryProjects),
    Layer.succeed(LinkedAgentActivity, linkedAgentActivity),
    Layer.succeed(RestartImpact, restartImpact),
    Layer.succeed(SetupSync, setupSync),
    Layer.succeed(ServedSkills.ServedSkills, servedSkills),
    Layer.succeed(Instructions.Instructions, instructions),
    Layer.succeed(ThreadSettings.OfferedBuiltins, offeredBuiltins),
    Option.isSome(gossip) ? Layer.succeed(OwnerGossip, gossip.value) : Layer.empty,
  );
});
