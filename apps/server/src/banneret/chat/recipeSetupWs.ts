import {
  ORCHESTRATION_V2_WS_METHODS as methods,
  type EnvironmentAuthorizationError,
  type OrchestrationV2Command,
  type OrchestrationV2ShellStreamItem,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Rpc from "effect/rpc/Rpc";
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
  installThreadRpcPrivacy(handlers, yield* makeSetupOwnerCheck(...auth));
});
