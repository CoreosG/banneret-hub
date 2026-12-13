import { resolveWorkspacePolicy, toolAsksFirst, anyWorkspacePolicy } from "../workspacePolicy.ts";
import * as SqlClient from "effect/sql/SqlClient";
import {
  type EnvironmentId,
  BanneretThreadMoveError,
  OrchestratorDesignations,
  OrchestratorMcpFailure,
  PersonDeviceError,
  ThreadMovePlan,
  ThreadMoveResult,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import {
  DispatchModeLimit,
  type DispatchModeRefusal,
} from "../../orchestration-v2/DispatchModeLimit.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ServerConfig } from "../../config.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import * as Invocation from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { assertTargetWithinLimits, readCaller } from "../../mcp/threadAccess.ts";
import { PeerMcpClient } from "../../peer/PeerMcpClient.ts";
import { PeerLinks } from "../../peer/PeerLinks.ts";
import { linkedEnvironmentsOff } from "../../peer/PeerForwarding.ts";
import { activeRun } from "../chat/AnswerTurn.ts";
import { relayMessageId } from "../memory/agentAccess.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { maySignLinkedOrganization } from "./linkedOrganizationAuthority.ts";
import { threadWorkspace } from "../plugins/workspace.ts";
import { featureEnabled } from "../Features.ts";
import { PERSONAL_KEY } from "../OrchestratorScope.ts";
import {
  designationLock,
  readDesignations,
  saveProjectDesignationLocked,
} from "../OrchestratorState.ts";
import { joinedRelay, syncProjectDesignationQuietly } from "../OrchestratorRelay.ts";
import { readRelayDesignations, slotFor } from "../relay/Designations.ts";
import { freshRepositoryIdentity } from "../workspaceRepositoryIdentity.ts";
import { LinkedMoveWorkspace } from "../workspaceThreadMove.ts";
import { recordLinkedOrganization } from "./linkedOrganizationAudit.ts";
import { confirmedIncomingDevice } from "../personSession.ts";
import { linkedOrchestratorDevices } from "../peerLinkEnvironment.ts";
import { updatePersonDevices } from "../personDeviceStore.ts";
import * as ThreadMove from "../ThreadMove.ts";
import {
  consumeLinkedOrganization,
  LinkedOrganizationAttestation,
  signLinkedOrganization,
  verifyLinkedOrganization,
  type LinkedOrganization,
} from "../linkedOrchestratorProof.ts";
import {
  ApprovedLinkedMovePlan,
  linkedMoveRolesChanged,
  LinkedWriteApprovalGuard,
} from "../linkedRoleApproval.ts";
import { PeerToolSendGuard } from "../peerSenderIdentity.ts";
import { SensitiveCallApproval, sensitiveApprovalRequired } from "../sensitiveActions.ts";
import { currentWorkAuthority } from "../workAuthority.ts";
import { localMachineLabel, unconfirmedPeer } from "../deviceConfirmationRefusal.ts";
import { isForeignOrganizationTarget, someoneElses } from "./threadHandlers.ts";

const isOrganizationFailure = Schema.is(OrchestratorMcpFailure);
const isPersonDeviceError = Schema.is(PersonDeviceError);
const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });
/** The tool a linked organization change is listed as on a role's approval list. */
const listedAs = (action: string) =>
  action === "set" || action === "clear" ? "banneret_orchestrator" : "banneret_thread_move";
const onlyMain = refuse("Only your active main orchestrator can organize a linked environment.");
const relayDenied = refuse("This operation is unavailable in relay-started turns.");
const linkDenied = refuse("This operation needs an authenticated Full-access link.");
const targetDenied = refuse(
  "Choose a thread and project in your own workspace on the destination.",
);
const writeDenied = refuse("This operation requires write access on the destination.");
const mainDenied = refuse(
  "Choose a project. Only a person can change the destination's main orchestrator.",
);
const badProof = refuse("The linked organization request could not be verified.");
const replaceDenied = new OrchestratorMcpFailure({
  code: "invalid_request",
  message:
    "The project already has an orchestrator. Set replace to keep to leave that thread active.",
});
const failed = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message:
    "The destination could not finish the operation. Check the thread or project before retrying.",
});

const auditLabel = (label: string, fallback: string) =>
  label
    .replace(/[\p{C}\s]+/gu, " ")
    .trim()
    .slice(0, 120) || fallback;

export const linkedOrganizationToolName = "t3_linked_organization";
const moveSuccess = Schema.Union([ThreadMovePlan, ThreadMoveResult]);
const success = Schema.Union([moveSuccess, OrchestratorDesignations]);

const transportTool = Tool.make(linkedOrganizationToolName, {
  description: "Apply an authenticated organization request from a confirmed linked environment.",
  parameters: LinkedOrganizationAttestation,
  success,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [Invocation.McpInvocationContext, ThreadManagementService],
}).annotate(McpSchema.EnabledWhen, Invocation.linkedCallersOnly);
const TransportToolkit = Toolkit.make(transportTool);

const sourceAuthority = Effect.fn("BanneretLinkedOrganization.source")(function* ({
  caller,
  scope,
  threads,
  limits,
}: Effect.Success<ReturnType<typeof readCaller>>) {
  if (
    !caller?.activeRunId ||
    scope.thread?.subagent ||
    scope.client ||
    limits.interactionMode === "plan"
  )
    return yield* onlyMain;
  if (yield* someoneElses(caller.id).pipe(Effect.mapError(() => onlyMain))) return yield* onlyMain;
  const run = yield* activeRun(threads, caller.id).pipe(Effect.mapError(() => onlyMain));
  if (!run || run.id !== caller.activeRunId) return yield* onlyMain;
  if (relayMessageId(run.userMessageId)) return yield* relayDenied;
  const sql = yield* SqlClient.SqlClient;
  const personPolicy = yield* resolveWorkspacePolicy("deviceConfirmation", {
    environmentId: scope.environmentId,
    threadId: caller.id,
  });
  if (
    personPolicy &&
    !(yield* maySignLinkedOrganization(threads, caller.id, run.id).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(() => onlyMain),
    ))
  )
    return yield* onlyMain;
  const authority = currentWorkAuthority(caller.id, run.id).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(() => onlyMain),
  );
  const initial = personPolicy ? yield* authority : undefined;
  if (personPolicy && !initial?.personVerified) return yield* onlyMain;
  const requireApprovalAuthority = yield* LinkedWriteApprovalGuard;
  const designationContext = yield* Effect.context<Effect.Services<typeof readDesignations>>();
  const beforeWrite = Effect.fn("BanneretLinkedOrganization.recheck")(function* (
    workspaceId: string,
  ) {
    yield* requireApprovalAuthority;
    const designations = yield* readDesignations.pipe(Effect.mapError(() => onlyMain));
    if (designations[workspaceId]?.main !== caller.id) return yield* onlyMain;
    const shell = yield* threads.getThreadShell(caller.id).pipe(Effect.mapError(() => onlyMain));
    if (
      shell?.activeRunId !== run.id ||
      shell.projectId !== caller.projectId ||
      shell.archivedAt ||
      shell.deletedAt ||
      shell.handoff?.state === "departed"
    )
      return yield* onlyMain;
    if (initial) {
      const current = yield* authority;
      if (
        current?.revision !== initial.revision ||
        current.personVerified !== initial.personVerified
      )
        return yield* refuse("The main orchestrator's turn changed. Start the request again.");
    }
  }, Effect.provideContext(designationContext));
  const { owner, main } =
    (yield* threadWorkspace(
      caller.id,
      caller.projectId,
      scope.environmentId,
      freshRepositoryIdentity,
    ).pipe(Effect.mapError(() => onlyMain))) ?? {};
  if (
    !main ||
    caller.settledAt ||
    caller.settledOverride === "settled" ||
    caller.handoff?.state === "departed"
  )
    return yield* onlyMain;
  if (owner && (owner.kind !== "enterprise" || !owner.relay)) return yield* onlyMain;

  let company = null;
  if (owner?.relay) {
    const view = yield* (yield* BanneretEnrolment)
      .status(owner.relay.origin)
      .pipe(Effect.mapError(() => onlyMain));
    if (
      view.state !== "configured" ||
      view.workspaceId !== owner.id ||
      view.me?.admission !== "member"
    )
      return yield* onlyMain;
    company = { origin: owner.relay.origin, memberId: view.me.id };
  }
  if (
    (yield* threads.getThreadShell(caller.id).pipe(Effect.mapError(() => onlyMain)))
      ?.activeRunId !== run.id
  )
    return yield* onlyMain;
  return {
    caller,
    scope,
    limits: { ...limits, interactionMode: "default" as const },
    company,
    beforeWrite: beforeWrite(owner?.id ?? PERSONAL_KEY),
  };
});

const linkedOrganizationFrom = Effect.fn("BanneretLinkedOrganization.forward")(function* <
  S extends Schema.Decoder<unknown>,
>(environmentId: EnvironmentId, operation: LinkedOrganization, result: S) {
  const origin = yield* readCaller().pipe(Effect.mapError(() => onlyMain));
  const { scope, limits, proof, beforeWrite } = yield* designationLock.withPermits(1)(
    Effect.gen(function* () {
      const { caller, scope, limits, company, beforeWrite } = yield* sourceAuthority(origin);
      const approval = yield* SensitiveCallApproval;
      const personApproved =
        approval?.args.environmentId === environmentId &&
        approval.args.action === operation.action &&
        approval.args.threadId === operation.threadId &&
        approval.args.projectId === operation.projectId &&
        approval.name ===
          (operation.action === "set" || operation.action === "clear"
            ? "banneret_orchestrator"
            : "banneret_thread_move");
      if (
        operation.action !== "plan" &&
        !personApproved &&
        (yield* toolAsksFirst(
          { tool: listedAs(operation.action) },
          { environmentId: scope.environmentId, threadId: caller.id },
        ))
      )
        return yield* refuse(sensitiveApprovalRequired);
      const proof = yield* signLinkedOrganization(
        {
          from: scope.environmentId,
          to: environmentId,
          threadId: caller.id,
          title: Array.from(caller.title).slice(0, 120).join(""),
          operation,
          limits,
          company,
          ...(personApproved ? { personApproved: true as const } : {}),
        },
        beforeWrite,
      ).pipe(Effect.mapError((error) => (isOrganizationFailure(error) ? error : failed)));
      return { scope, limits, proof, beforeWrite };
    }),
  );
  const links = Option.getOrUndefined(yield* Effect.serviceOption(PeerLinks));
  const peer = Option.getOrUndefined(yield* Effect.serviceOption(PeerMcpClient));
  if (!links || !peer || scope.linkedEnvironments === false || links.disabled !== undefined)
    return yield* linkedEnvironmentsOff;
  return yield* peer
    .call({
      environmentId,
      tool: linkedOrganizationToolName,
      arguments: proof,
      limits,
      success: result,
    })
    .pipe(Effect.provideService(PeerToolSendGuard, beforeWrite));
});

const checkCompanyWrite = Effect.fn("BanneretLinkedOrganization.companyWrite")(function* (
  relayOrigin: string,
  workspaceId: string,
  company: { readonly origin: string; readonly memberId: string } | null,
) {
  const view = yield* (yield* BanneretEnrolment)
    .status(relayOrigin)
    .pipe(Effect.mapError(() => targetDenied));
  if (
    view.state !== "configured" ||
    view.workspaceId !== workspaceId ||
    view.me?.admission !== "member" ||
    view.featurePolicy?.linkedOrchestratorWrites?.enabled !== true ||
    (company && (company.origin !== relayOrigin || company.memberId !== view.me.id))
  )
    return yield* targetDenied;
});

const destinationAuthority = Effect.fn("BanneretLinkedOrganization.destination")(function* (
  proof: typeof LinkedOrganizationAttestation.Type,
) {
  const scope = yield* Invocation.McpInvocationContext;
  const client = scope.client;
  if (scope.thread || !client?.linked || scope.linkedEnvironments !== true)
    return yield* linkDenied;
  // The target thread is read from the signed request, which only a checked link can open.
  const confirmation = yield* anyWorkspacePolicy("deviceConfirmation");
  const unconfirmed = confirmation ? unconfirmedPeer(yield* localMachineLabel) : linkDenied;
  if (!confirmation && client.access !== "full-access") return yield* linkDenied;
  const checkLink = confirmation
    ? confirmedIncomingDevice(client.sessionId)
    : linkedOrchestratorDevices(client.sessionId).pipe(
        Effect.map((rows) => rows[0]),
        Effect.mapError(() => linkDenied),
      );
  const link = yield* checkLink;
  if (!link) return yield* unconfirmed;
  if (!link.publicKey || !link.environmentId)
    return yield* refuse(
      "Pair this link again to let its main orchestrator organize the destination.",
    );
  const config = yield* ServerConfig;
  // Confirmation and the local write are ordered by the same device-store lock.
  const whileConfirmed = Effect.fn("BanneretLinkedOrganization.checkPairing")(
    function* <A, E, R>(write: Effect.Effect<A, E, R>) {
      const checkWrite = Effect.gen(function* () {
        const current = yield* checkLink;
        if (
          !current ||
          current.publicKey !== link.publicKey ||
          current.environmentId !== link.environmentId
        )
          return yield* unconfirmed;
        return yield* write;
      });
      return yield* confirmation
        ? updatePersonDevices(() => Effect.map(checkWrite, (value) => ({ value })))
        : checkWrite;
    },
    Effect.provideService(ServerConfig, config),
    Effect.mapError((error) => (isPersonDeviceError(error) ? unconfirmed : error)),
  );
  const now = yield* Clock.currentTimeMillis;
  const claims = verifyLinkedOrganization(
    proof,
    link.publicKey,
    { from: link.environmentId, to: scope.environmentId },
    now,
  );
  if (!claims) return yield* badProof;
  if (!(yield* consumeLinkedOrganization(claims, now).pipe(Effect.mapError(() => failed))))
    return yield* badProof;
  if (
    client.access === "read-only" ||
    Invocation.clientModeCeiling(client).interactionMode === "plan"
  )
    return yield* writeDenied;

  const { operation } = claims;
  const target = yield* (yield* ThreadManagementService)
    .getThreadShell(operation.threadId)
    .pipe(Effect.mapError(() => targetDenied));
  if (
    !target ||
    target.deletedAt ||
    target.archivedAt ||
    (yield* isForeignOrganizationTarget(
      target.id,
      confirmation ? undefined : client.sessionId,
    ).pipe(Effect.mapError(() => targetDenied)))
  )
    return yield* targetDenied;
  const workspace = yield* threadWorkspace(
    target.id,
    target.projectId,
    scope.environmentId,
    freshRepositoryIdentity,
  ).pipe(Effect.mapError(() => targetDenied));
  if (!workspace) return yield* targetDenied;
  const owner = workspace.owner;
  const relayOrigin = owner?.relay?.origin;
  if (owner) {
    if (owner.kind !== "enterprise" || !relayOrigin) return yield* targetDenied;
    yield* checkCompanyWrite(relayOrigin, owner.id, claims.company);
  } else if (claims.company) {
    return yield* targetDenied;
  }

  if (operation.projectId !== null) {
    if (
      yield* (yield* ManagedProjectFolders)
        .isScratchProject(operation.projectId)
        .pipe(Effect.mapError(() => targetDenied))
    )
      return yield* targetDenied;
    const destination = yield* (yield* ProjectService)
      .getShell(operation.projectId)
      .pipe(Effect.mapError(() => targetDenied));
    if (Option.isNone(destination) || destination.value.legacyScratch) return yield* targetDenied;
    const projectWorkspace = yield* threadWorkspace(
      target.id,
      operation.projectId,
      scope.environmentId,
      freshRepositoryIdentity,
    ).pipe(Effect.mapError(() => targetDenied));
    if (!projectWorkspace || projectWorkspace.owner?.id !== owner?.id) return yield* targetDenied;
  }

  const limits = Invocation.clientModeCeiling({
    ...client,
    access: Invocation.clientModeCeiling(client).runtimeMode,
    narrowedTo: claims.limits,
  });
  yield* assertTargetWithinLimits(limits, target).pipe(Effect.mapError(() => writeDenied));
  return {
    claims,
    target,
    limits,
    device: link.label,
    whileConfirmed,
    workspaceId: owner?.id ?? PERSONAL_KEY,
    relayOrigin,
    projectKey: workspace.projectKey,
    environmentId: scope.environmentId,
  };
});

const applyLinkedOrganization = (proof: typeof LinkedOrganizationAttestation.Type) =>
  designationLock.withPermits(1)(
    Effect.gen(function* () {
      const {
        claims,
        target,
        limits,
        device,
        whileConfirmed,
        workspaceId,
        relayOrigin,
        projectKey,
        environmentId,
      } = yield* destinationAuthority(proof);
      const { operation } = claims;
      if (
        operation.action !== "plan" &&
        claims.personApproved !== true &&
        (yield* toolAsksFirst(
          { tool: listedAs(operation.action) },
          { environmentId, workspaceId, threadId: target.id },
        ))
      )
        return yield* refuse(sensitiveApprovalRequired);
      const attribution = `by ${auditLabel(claims.title, "Main orchestrator")} from ${auditLabel(device, "Linked device")}`;
      const audited = <A, E, R>(verb: string, write: Effect.Effect<A, E, R>) =>
        recordLinkedOrganization(
          {
            nonce: claims.nonce,
            action: operation.action,
            attribution: `${verb} ${attribution}`,
            sourceThread: claims.threadId,
            sourceEnvironment: claims.from,
            targetThread: target.id,
            projectId: operation.projectId,
          },
          write,
        ).pipe(
          Effect.mapError((error) =>
            isOrganizationFailure(error)
              ? error
              : error instanceof Error &&
                  (error.message === sensitiveApprovalRequired ||
                    error.message === linkedMoveRolesChanged ||
                    error.message === linkDenied.message)
                ? refuse(error.message)
                : failed,
          ),
          Effect.tap(() =>
            Effect.logInfo(`${verb} ${attribution}`, {
              event: "linked-orchestrator-organization",
              verb,
              sourceThread: claims.threadId,
              sourceEnvironment: claims.from,
              targetThread: target.id,
              project: operation.projectId,
            }),
          ),
        );
      if (operation.action === "set" || operation.action === "clear") {
        const { action, projectId, workspace, replace } = operation;
        if (
          (workspace !== undefined && workspace !== workspaceId) ||
          target.projectId !== projectId
        )
          return yield* targetDenied;
        if (!(yield* featureEnabled("orchestrators", relayOrigin))) return yield* targetDenied;
        if (
          action === "set" &&
          (target.settledAt ||
            target.settledOverride === "settled" ||
            target.handoff?.state === "departed")
        )
          return yield* targetDenied;
        const holder = (yield* readDesignations.pipe(Effect.mapError(() => failed)))[workspaceId]
          ?.projects[projectId];
        const projects = action === "set" ? { [projectId]: target.id } : {};
        if (
          (action === "clear" && holder !== target.id) ||
          (action === "set" && holder === target.id)
        )
          return { main: null, projects };
        if (action === "set" && holder && replace !== "keep") return yield* replaceDenied;
        const slot = projectKey ? slotFor({ projectKey }) : undefined;
        if (action === "set" && slot && relayOrigin && replace !== "keep") {
          const relay = yield* joinedRelay(relayOrigin).pipe(Effect.mapError(() => failed));
          const records = relay
            ? yield* readRelayDesignations(relay).pipe(Effect.mapError(() => failed))
            : null;
          if (
            records?.some(
              (record) => record.slot === slot && record.environmentId !== environmentId,
            )
          )
            return yield* replaceDenied;
        }
        const next = action === "set" ? target.id : null;
        yield* audited(
          action === "set" ? "designated" : "cleared",
          (relayOrigin
            ? checkCompanyWrite(relayOrigin, workspaceId, claims.company)
            : Effect.void
          ).pipe(
            Effect.andThen(
              whileConfirmed(saveProjectDesignationLocked(workspaceId, projectId, next)),
            ),
            Effect.andThen(
              relayOrigin && slot
                ? syncProjectDesignationQuietly(relayOrigin, slot, holder, next, replace).pipe(
                    Effect.flatMap((refusal) =>
                      refusal === undefined
                        ? Effect.void
                        : saveProjectDesignationLocked(workspaceId, projectId, holder ?? null).pipe(
                            Effect.andThen(Effect.fail(refuse(refusal))),
                          ),
                    ),
                  )
                : Effect.void,
            ),
          ),
        );
        return { main: null, projects };
      }
      const input = { threadId: target.id, projectId: operation.projectId };
      const moveWorkspace = {
        whileConfirmed: <A, E, R>(write: Effect.Effect<A, E, R>) =>
          whileConfirmed(write).pipe(
            Effect.mapError((error) =>
              isOrganizationFailure(error)
                ? new BanneretThreadMoveError({ message: error.message })
                : error,
            ),
          ),
        workspaceId,
        company: claims.company,
        ...(operation.action === "move" ? { rolePlan: operation.rolePlan } : {}),
      };
      if (operation.action === "plan") {
        return yield* ThreadMove.plan(input, undefined, undefined, undefined, true).pipe(
          Effect.provideService(LinkedMoveWorkspace, moveWorkspace),
          Effect.mapError(() => failed),
        );
      }
      const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
      return yield* audited(
        operation.action === "move" ? "moved" : "copied",
        (operation.action === "move"
          ? ThreadMove.moveLocked(input)
          : ThreadMove.copy(input, "agent")
        ).pipe(
          Effect.provideService(DispatchModeLimit, { ...limits, refused }),
          Effect.provideService(LinkedMoveWorkspace, moveWorkspace),
        ),
      );
    }),
  );

export const linkedOrganizationRegistration = {
  toolkit: TransportToolkit,
  layer: McpToolAccess.toLayer(
    TransportToolkit,
    Effect.gen(function* () {
      const services =
        yield* Effect.context<
          Exclude<
            Effect.Services<ReturnType<typeof applyLinkedOrganization>>,
            Invocation.McpInvocationContext
          >
        >();
      return {
        [linkedOrganizationToolName]: McpToolAccess.writes(
          (proof: typeof LinkedOrganizationAttestation.Type) =>
            applyLinkedOrganization(proof).pipe(Effect.provideContext(services)),
          { linkedCallers: "allowed" },
        ),
      };
    }),
  ),
};

export const linkedMoveRequest = Effect.fn("BanneretLinkedOrganization.moveRequest")(function* (
  environmentId: EnvironmentId,
  input: {
    readonly action: "plan" | "move" | "copy";
    readonly projectId: LinkedOrganization["projectId"];
    readonly threadId?: LinkedOrganization["threadId"] | undefined;
  },
) {
  const { action, threadId, projectId } = input;
  if (!threadId) return yield* targetDenied;
  if (action !== "move") {
    return yield* linkedOrganizationFrom(
      environmentId,
      { action, threadId, projectId },
      moveSuccess,
    );
  }
  let rolePlan = yield* ApprovedLinkedMovePlan;
  if (!rolePlan) {
    if (yield* toolAsksFirst({ tool: listedAs(action) }, { environmentId, threadId }))
      return yield* refuse(sensitiveApprovalRequired);
    const plan = yield* linkedOrganizationFrom(
      environmentId,
      { action: "plan", threadId, projectId },
      ThreadMovePlan,
    );
    if (plan.mode !== "move" || !plan.rolePlan)
      return yield* refuse(plan.reason ?? "The destination could not plan the move.");
    rolePlan = plan.rolePlan;
  }
  return yield* linkedOrganizationFrom(
    environmentId,
    { action, threadId, projectId, rolePlan },
    moveSuccess,
  );
});

export const linkedDesignationRequest = (
  environmentId: EnvironmentId,
  input: {
    readonly action: "get" | "set" | "clear" | "create";
    readonly threadId?: LinkedOrganization["threadId"] | undefined;
    readonly projectId?: NonNullable<LinkedOrganization["projectId"]> | undefined;
    readonly workspace?: string | undefined;
    readonly replace?: "keep" | undefined;
    readonly moveIn?: boolean | undefined;
  },
) => {
  const { action, threadId, projectId, workspace, replace, moveIn } = input;
  if ((action !== "set" && action !== "clear") || !projectId) return Effect.fail(mainDenied);
  if (!threadId || moveIn) return Effect.fail(targetDenied);
  return linkedOrganizationFrom(
    environmentId,
    {
      action,
      threadId,
      projectId,
      ...(workspace ? { workspace } : {}),
      ...(replace ? { replace } : {}),
    },
    OrchestratorDesignations,
  );
};
