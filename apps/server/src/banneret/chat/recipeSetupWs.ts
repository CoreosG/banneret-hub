import {
  ORCHESTRATION_V2_WS_METHODS as methods,
  WS_METHODS,
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  type OrchestrationV2Command,
  type ServerSettingsPatch,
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
import { dispatchKind, runtimeQuestionTarget, sensitiveAction } from "../sensitiveActions.ts";
import { makeMcpOriginRecorder, mcpServerPatchKeys } from "../mcpServerOrigins.ts";
import { deviceConfirmationRefusal, localMachineLabel } from "../deviceConfirmationRefusal.ts";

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
  yield* installPeerTranscriptViewer(handlers, person);
  installThreadRpcPrivacy(handlers, person);
  const threads = yield* ThreadManagementService;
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
  );
  const table = handlers as Record<string, Handler>;
  const updateSettings = table[WS_METHODS.serverUpdateSettings];
  if (updateSettings) {
    const record = yield* makeMcpOriginRecorder;
    table[WS_METHODS.serverUpdateSettings] = (input, options) =>
      Rpc.wrapMap(updateSettings(input, options), (response) => {
        if (isStream(response)) return response;
        const keys = mcpServerPatchKeys((input as { readonly patch: ServerSettingsPatch }).patch);
        if (keys.length === 0) return response;
        return Effect.flatMap(person, (owner) =>
          record(keys, owner ? "owner" : "unverified-session", response),
        );
      });
  }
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

/** Apply the registry to the complete handler table before the RPC transport registers it. */
export function installSensitiveWsDispatch(
  handlers: object,
  person: Effect.Effect<boolean>,
  isRuntimeQuestion: (
    threadId: RuntimeQuestion["threadId"],
    requestId: RuntimeQuestion["requestId"],
  ) => Effect.Effect<boolean> = () => Effect.succeed(false),
  machine = "this machine",
) {
  const table = handlers as Record<string, Handler>;
  for (const [name, handle] of Object.entries(table)) {
    table[name] = (input, options) => {
      if (!sensitiveAction({ surface: "ws", name, args: input })) return handle(input, options);
      const question =
        dispatchKind("ws", name, input) === "runtime-question"
          ? runtimeQuestionTarget(input)
          : undefined;
      const authorize = Effect.gen(function* () {
        if (yield* person) return;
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
