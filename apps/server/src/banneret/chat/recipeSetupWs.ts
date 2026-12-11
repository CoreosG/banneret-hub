import {
  policyTargetOf,
  resolveWorkspacePolicy,
  WorkspacePolicyContext,
} from "../workspacePolicy.ts";
import {
  ORCHESTRATION_V2_WS_METHODS as methods,
  WS_METHODS,
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  type OrchestrationV2Command,
  type OrchestrationV2ShellStreamItem,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Rpc from "effect/rpc/Rpc";
import { installPeerTranscriptViewer } from "../peerTranscriptViewer.ts";
import { guardOutsideDispatch } from "../sandbox/OutsideTurn.ts";
import {
  guardSetupRpc,
  isRecipeSetupThread,
  makePersonaDelegates,
  makeSetupOwnerCheck,
  onlySetupOwnerShell,
  onlySetupOwnerThread,
  RecipeSetupOwner,
  visibleSnapshot,
  withSetupOwner,
  type PersonaDelegates,
} from "./recipeSetupPrivacy.ts";
import { inputAuthor, VerifiedInputAuthor } from "../messageProvenance.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import {
  dispatchKind,
  knownDispatch,
  runtimeQuestionTarget,
  sensitiveAction,
} from "../sensitiveActions.ts";
import { deviceConfirmationRefusal, localMachineLabel } from "../deviceConfirmationRefusal.ts";
import { isUnconfirmedDevice } from "../personSession.ts";
import { installDeviceGate } from "../deviceGateWs.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";

// A handler's original RPC tag supplies its payload, error, and service types.
type HandlerValue =
  | Effect.Effect<unknown, EnvironmentAuthorizationError>
  | Stream.Stream<unknown, EnvironmentAuthorizationError>;
type Handler = (input: unknown, options: unknown) => Rpc.WrapperOr<HandlerValue>;

const isStream = (
  value: HandlerValue,
): value is Stream.Stream<unknown, EnvironmentAuthorizationError> => Stream.isStream(value);

/** Install once on the fresh WS handler record, before it is registered or split into groups. */
export function installRecipeRpcPrivacy(
  handlers: object,
  owner: Effect.Effect<boolean>,
  delegatesOf: PersonaDelegates,
) {
  // RpcGroup.of has already checked each tag's payload and result. The decorator
  // forwards both unchanged, except for filtering thread discovery and refusing access.
  const table = handlers as Record<string, Handler>;
  for (const [method, handle] of Object.entries(table)) {
    table[method] = (input, options) =>
      Rpc.wrapMap(handle(input, options), (response) => {
        if (isStream(response)) {
          const stream =
            method === methods.subscribeShell
              ? onlySetupOwnerShell(
                  response as Stream.Stream<
                    OrchestrationV2ShellStreamItem,
                    EnvironmentAuthorizationError
                  >,
                  owner,
                  delegatesOf,
                )
              : method === methods.subscribeThread &&
                  input &&
                  typeof input === "object" &&
                  "threadId" in input &&
                  typeof input.threadId === "string"
                ? onlySetupOwnerThread(input.threadId, owner, delegatesOf)(response)
                : response;
          return Stream.unwrap(
            guardSetupRpc(method, input, Effect.succeed(stream), delegatesOf).pipe(
              withSetupOwner(owner),
            ),
          ).pipe(Stream.provideService(RecipeSetupOwner, owner));
        }
        const effect =
          method === methods.getArchivedShellSnapshot
            ? Effect.flatMap(
                response as Effect.Effect<
                  { threads: ReadonlyArray<{ id: string }> },
                  EnvironmentAuthorizationError
                >,
                // The person finds their archived persona chats here; setup chats are never listed.
                (snapshot) => {
                  const threads = snapshot.threads.filter(
                    (thread) => !isRecipeSetupThread(thread.id),
                  );
                  return Effect.flatMap(owner, (verified) =>
                    visibleSnapshot({ ...snapshot, threads }, verified),
                  );
                },
              )
            : response;
        return guardSetupRpc(method, input, effect, delegatesOf).pipe(withSetupOwner(owner));
      });
  }
}
export function installThreadRpcPrivacy(
  handlers: object,
  person: Effect.Effect<boolean>,
  delegatesOf: PersonaDelegates,
) {
  installRecipeRpcPrivacy(handlers, person, delegatesOf);
  const table = handlers as Record<string, Handler>;
  const dispatch = table[methods.dispatchCommand];
  if (dispatch) {
    table[methods.dispatchCommand] = (input, options) =>
      Rpc.wrapMap(dispatch(input, options), (response) =>
        Effect.isEffect(response)
          ? guardOutsideDispatch(input as OrchestrationV2Command, person).pipe(
              Effect.andThen(response),
            )
          : response,
      );
  }
}

export const protectThreadRpc = Effect.fnUntraced(function* (
  handlers: object,
  ...auth: Parameters<typeof makeSetupOwnerCheck>
) {
  const person = yield* makeSetupOwnerCheck(...auth);
  const deviceContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof isUnconfirmedDevice>>>();
  yield* installPeerTranscriptViewer(handlers, person);
  installThreadRpcPrivacy(handlers, person, yield* makePersonaDelegates);
  const threads = yield* ThreadManagementService;
  // Cached for a moment: a filtered stream asks once per row.
  const unconfirmed = yield* Effect.cachedWithTTL(
    isUnconfirmedDevice(auth[0], auth[1]).pipe(Effect.provideContext(deviceContext)),
    "1 second",
  );
  installDeviceGate(handlers, unconfirmed, yield* folderOwners(threads), yield* localMachineLabel);
  installSensitiveWsDispatch(
    handlers,
    person,
    (threadId, requestId) =>
      threads.getThreadRecords(threadId, ["runtimeRequests"]).pipe(
        Effect.map(({ runtimeRequests }) =>
          runtimeRequests.some(
            (request) => request.id === requestId && request.kind === "user_input",
          ),
        ),
        Effect.orElseSucceed(() => false),
      ),
    yield* localMachineLabel,
    auth[0].sessionId,
  );
  const table = handlers as Record<string, Handler>;
  const author = person.pipe(Effect.map(inputAuthor));
  for (const method of [
    methods.dispatchCommand,
    WS_METHODS.scheduledTasksUpsert,
    WS_METHODS.scheduledTasksSetEnabled,
    WS_METHODS.scheduledTasksRunNow,
    WS_METHODS.threadsMoveWorkspace,
    WS_METHODS.projectsCreateFromThread,
    WS_METHODS.threadHandoffStart,
    WS_METHODS.threadHandoffCancel,
  ]) {
    const handle = table[method];
    if (!handle) continue;
    table[method] = (input, options) =>
      Rpc.wrapMap(handle(input, options), (response) =>
        isStream(response)
          ? response
          : Effect.flatMap(author, (who) =>
              response.pipe(Effect.provideService(VerifiedInputAuthor, who)),
            ),
      );
  }
});

/** Which thread or project each folder on this machine belongs to. Unreadable means none. */
const folderOwners = Effect.fnUntraced(function* (threads: ThreadManagementService["Service"]) {
  const projects = yield* Effect.serviceOption(ProjectStoreV2);
  if (Option.isNone(projects)) return Effect.succeed([]);
  return Effect.all([projects.value.listShells(), threads.getShellSnapshot()]).pipe(
    Effect.map(([roots, { threads: active, archivedThreads }]) => [
      ...roots.map((project) => ({
        path: project.workspaceRoot,
        target: { projectId: project.id },
      })),
      ...[...active, ...archivedThreads].flatMap((thread) =>
        thread.worktreePath
          ? [
              {
                path: thread.worktreePath,
                target: { threadId: thread.id, projectId: thread.projectId },
              },
            ]
          : [],
      ),
    ]),
    Effect.orElseSucceed(() => []),
  );
});

type RuntimeQuestion = NonNullable<ReturnType<typeof runtimeQuestionTarget>>;

/** Apply the registry to the complete handler table before the RPC transport registers it. */
export function installSensitiveWsDispatch(
  handlers: object,
  person: Effect.Effect<boolean>,
  isRuntimeQuestion: (
    threadId: RuntimeQuestion["threadId"],
    requestId: RuntimeQuestion["requestId"],
  ) => Effect.Effect<boolean> = () => Effect.succeed(false),
  machine = "this machine",
  sessionId?: string,
) {
  const table = handlers as Record<string, Handler>;
  for (const [name, handle] of Object.entries(table)) {
    table[name] = (input, options) => {
      if (!sensitiveAction({ surface: "ws", name, args: input })) return handle(input, options);
      const question =
        dispatchKind("ws", name, input) === "runtime-question"
          ? runtimeQuestionTarget(input)
          : undefined;
      const target = { ...policyTargetOf(input), ...(sessionId && { sessionId }) };
      const authorize = Effect.gen(function* () {
        if (
          knownDispatch("ws", name) &&
          (!(yield* resolveWorkspacePolicy("deviceConfirmation", target)) ||
            (yield* person.pipe(Effect.provideService(WorkspacePolicyContext, target))))
        )
          return;
        if (question && (yield* isRuntimeQuestion(question.threadId, question.requestId))) return;
        return yield* new EnvironmentAuthorizationError({
          ...deviceConfirmationRefusal(machine),
          requiredScope: AuthOrchestrationOperateScope,
        });
      });
      return Rpc.wrapMap(handle(input, options), (response) =>
        isStream(response)
          ? Stream.unwrap(Effect.as(authorize, response))
          : Effect.andThen(authorize, response),
      );
    };
  }
}
