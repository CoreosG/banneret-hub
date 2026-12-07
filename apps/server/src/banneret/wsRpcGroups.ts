import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { RpcGroup } from "effect/rpc";
import type * as Rpc from "effect/rpc/Rpc";

type BanneretRpc<R extends Rpc.Any> = Extract<R, { readonly _tag: `banneret${string}.${string}` }>;
type CoreRpc<R extends Rpc.Any> = Exclude<R, BanneretRpc<R>>;
type GroupHandlers<R extends Rpc.Any, All> = Pick<All, Extract<keyof All, R["_tag"]>> &
  RpcGroup.HandlersFrom<R>;

/** Keep the remaining fork RPCs in their own inference group. */
export function partitionWsRpcHandlers<R extends Rpc.Any>(requests: readonly R[]) {
  const isBanneret = (rpc: R): rpc is BanneretRpc<R> => /^banneret[^.]*\./.test(rpc._tag);
  const isCore = (rpc: R): rpc is CoreRpc<R> => !isBanneret(rpc);
  const core = RpcGroup.make(...requests.filter(isCore));
  const banneret = RpcGroup.make(...requests.filter(isBanneret));

  return {
    toHandlers<
      All extends RpcGroup.HandlersFrom<CoreRpc<R>> & RpcGroup.HandlersFrom<BanneretRpc<R>>,
    >(handlers: All) {
      const coreHandlers: GroupHandlers<CoreRpc<R>, All> = handlers;
      const banneretHandlers: GroupHandlers<BanneretRpc<R>, All> = handlers;
      return Effect.gen(function* () {
        return Context.merge(
          yield* core.toHandlers(coreHandlers),
          yield* banneret.toHandlers(banneretHandlers),
        );
      });
    },
  };
}
