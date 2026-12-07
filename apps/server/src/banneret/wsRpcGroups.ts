import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { RpcGroup } from "effect/rpc";
import type * as Rpc from "effect/rpc/Rpc";

type BanneretRpc<R extends Rpc.Any> = Extract<
  R,
  { readonly _tag: `banneret${string}.${string}` | `memory.${string}` }
>;
type CoreRpc<R extends Rpc.Any> = Exclude<R, BanneretRpc<R>>;
type GroupServices<R extends Rpc.Any, All> = RpcGroup.HandlersServices<
  R,
  Pick<All, Extract<keyof All, R["_tag"]>>
>;

type Services<R extends Rpc.Any, All> =
  | GroupServices<CoreRpc<R>, All>
  | GroupServices<BanneretRpc<R>, All>;

/** Keep the remaining fork RPCs in their own inference group. */
export function partitionWsRpcHandlers<R extends Rpc.Any>(requests: readonly R[]) {
  const isBanneret = (rpc: R): rpc is BanneretRpc<R> =>
    /^(?:banneret[^.]*|memory)\./.test(rpc._tag);
  const isCore = (rpc: R): rpc is CoreRpc<R> => !isBanneret(rpc);
  const core = RpcGroup.make(...requests.filter(isCore));
  const banneret = RpcGroup.make(...requests.filter(isBanneret));

  return {
    toHandlers<All extends RpcGroup.HandlersFrom<R>>(handlers: All) {
      // Registration reads only the keys in each subgroup. Its service type uses
      // the original handler on each of those keys, without a broad handler constraint.
      const registration = Effect.gen(function* () {
        return Context.merge(
          yield* core.toHandlers(handlers as RpcGroup.HandlersFrom<CoreRpc<R>>),
          yield* banneret.toHandlers(handlers as RpcGroup.HandlersFrom<BanneretRpc<R>>),
        );
      });
      return Effect.contextWith((context: Context.Context<Services<R, All>>) =>
        Effect.provideContext(registration, Context.makeUnsafe<unknown>(context.mapUnsafe)),
      );
    },
  };
}
