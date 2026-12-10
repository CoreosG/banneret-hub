import {
  policyTargetOf,
  resolveWorkspacePolicy,
  WorkspacePolicyContext,
  anyWorkspacePolicy,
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
import * as Stream from "effect/Stream";
import * as Rpc from "effect/rpc/Rpc";
import { installPeerTranscriptViewer } from "../peerTranscriptViewer.ts";
import { guardOutsideDispatch } from "../sandbox/OutsideTurn.ts";
import {
  guardSetupRpc,
  makeSetupOwnerCheck,
  onlySetupOwnerShell,
  onlySetupOwnerThread,
  publicThread,
  RecipeSetupOwner,
  withSetupOwner,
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

// A handler's original RPC tag supplies its payload, error, and service types.
type HandlerValue =
  | Effect.Effect<unknown, EnvironmentAuthorizationError>
  | Stream.Stream<unknown, EnvironmentAuthorizationError>;
type Handler = (input: unknown, options: unknown) => Rpc.WrapperOr<HandlerValue>;

const isStream = (
  value: HandlerValue,
): value is Stream.Stream<unknown, EnvironmentAuthorizationError> => Stream.isStream(value);

/** Install once on the fresh WS handler record, before it is registered or split into groups. */
export function installRecipeRpcPrivacy(handlers: object, owner: Effect.Effect<boolean>) {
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
                )
              : method === methods.subscribeThread &&
                  input &&
                  typeof input === "object" &&
                  "threadId" in input &&
                  typeof input.threadId === "string"
                ? onlySetupOwnerThread(input.threadId, owner)(response)
                : response;
          return Stream.unwrap(
            guardSetupRpc(method, input, Effect.succeed(stream)).pipe(withSetupOwner(owner)),
          ).pipe(Stream.provideService(RecipeSetupOwner, owner));
        }
        const effect =
          method === methods.getArchivedShellSnapshot
            ? Effect.map(
                response as Effect.Effect<
                  { threads: ReadonlyArray<{ id: string }> },
                  EnvironmentAuthorizationError
                >,
                (snapshot) => ({ ...snapshot, threads: snapshot.threads.filter(publicThread) }),
              )
            : response;
        return guardSetupRpc(method, input, effect).pipe(withSetupOwner(owner));
      });
  }
}
export function installThreadRpcPrivacy(handlers: object, person: Effect.Effect<boolean>) {
  installRecipeRpcPrivacy(handlers, person);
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
  installThreadRpcPrivacy(handlers, person);
  const threads = yield* ThreadManagementService;
  installCompanyDeviceGate(
    handlers,
    isUnconfirmedDevice(auth[0], auth[1]).pipe(Effect.provideContext(deviceContext)),
    yield* localMachineLabel,
  );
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

type RuntimeQuestion = NonNullable<ReturnType<typeof runtimeQuestionTarget>>;

/**
 * A company workspace that asks for device confirmation is closed to a device nobody has confirmed:
 * any call naming its thread, project or relay is refused. Everything else stays open.
 */
function installCompanyDeviceGate(
  handlers: object,
  unconfirmed: Effect.Effect<boolean>,
  machine = "this machine",
) {
  const table = handlers as Record<string, Handler>;
  for (const [name, handle] of Object.entries(table)) {
    table[name] = (input, options) => {
      const target = policyTargetOf(input);
      if (Object.keys(target).length === 0) return handle(input, options);
      const authorize = Effect.gen(function* () {
        if (
          (yield* anyWorkspacePolicy("deviceConfirmation")) &&
          (yield* resolveWorkspacePolicy("deviceConfirmation", target)) &&
          (yield* unconfirmed)
        )
          return yield* new EnvironmentAuthorizationError({
            message: deviceConfirmationRefusal(machine).message,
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
          message: deviceConfirmationRefusal(machine).message,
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
