// Banneret Hub: the person's side of open items. Only a person's session reads or answers them: a CLI-issued
// or MCP session, which an agent can hold, never does. Items are listed per workspace, so a company's items
// never show in Personal.
import {
  BANNERET_OPEN_ITEM_WS_METHODS,
  OpenItemError,
  type OpenItemActInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { featureEnabled } from "./Features.ts";
import { makeOpenItems } from "./OpenItems.ts";
import { loadScopes } from "./OrchestratorScope.ts";

export const openItemRpcHandlers = Effect.fn("BanneretOpenItems.rpcHandlers")(function* (
  personSession: Effect.Effect<boolean>,
) {
  const items = yield* makeOpenItems;
  const person = Effect.flatMap(personSession, (isPerson) =>
    isPerson
      ? Effect.void
      : Effect.fail(
          new OpenItemError({
            code: "not_person",
            message: "Only a person can read or answer open items, from the Hub.",
          }),
        ),
  );
  /** The workspace when this machine knows it and orchestrators are on there. */
  const workspace = (workspaceId: string) =>
    loadScopes().pipe(
      Effect.map((scopes) => scopes.find((scope) => scope.key === workspaceId)),
      Effect.flatMap((scope) =>
        scope === undefined
          ? Effect.succeed(false)
          : featureEnabled("orchestrators", scope.relayOrigin),
      ),
      Effect.mapError(
        () => new OpenItemError({ code: "not_found", message: "Could not read the workspaces." }),
      ),
    );
  return {
    [BANNERET_OPEN_ITEM_WS_METHODS.list]: ({ workspaceId }: { readonly workspaceId: string }) =>
      person.pipe(
        Effect.andThen(workspace(workspaceId)),
        Effect.flatMap((on) =>
          on
            ? Effect.map(items.list({ workspace: workspaceId, show: "all" }), (list) => ({
                items: list,
              }))
            : Effect.succeed({ items: [] }),
        ),
      ),
    [BANNERET_OPEN_ITEM_WS_METHODS.act]: (input: OpenItemActInput) =>
      person.pipe(
        Effect.andThen(workspace(input.workspaceId)),
        Effect.flatMap((on) =>
          on
            ? items.act(input)
            : Effect.fail(
                new OpenItemError({
                  code: "feature_unavailable",
                  message: "Orchestrators are off in this workspace.",
                }),
              ),
        ),
      ),
  };
});
