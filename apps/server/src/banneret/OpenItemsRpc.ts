// Banneret Hub: the person's side of open items. Only a person reads or answers them, judged from what the
// server set when it issued the session (personSession.ts): an agent that holds a CLI or MCP session, or one
// that says it is a desktop, never does. A choice goes to the thread that holds the item's role now.
import {
  BANNERET_OPEN_ITEM_WS_METHODS,
  OpenItemError,
  type OpenItemActInput,
  type OpenItemListInput,
  type OpenItemSummary,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { featureEnabled } from "./Features.ts";
import { makeOpenItems } from "./OpenItems.ts";
import { emptyDesignations, readDesignations } from "./OrchestratorState.ts";
import { loadScopes } from "./OrchestratorScope.ts";

/** The thread that holds the role an item was raised for, now; none when no thread holds it. */
const roleHolder = (item: OpenItemSummary) =>
  readDesignations.pipe(
    Effect.map((all): ThreadId | undefined => {
      const designations = all[item.workspace] ?? emptyDesignations;
      return item.role === "main"
        ? (designations.main ?? undefined)
        : item.project === null
          ? undefined
          : designations.projects[item.project];
    }),
    Effect.orElseSucceed(() => undefined),
  );

export const openItemRpcHandlers = Effect.fn("BanneretOpenItems.rpcHandlers")(function* (
  personSession: Effect.Effect<boolean>,
) {
  const items = yield* makeOpenItems;
  const designations = yield* Effect.context<Effect.Services<typeof readDesignations>>();
  const holderOf = (item: OpenItemSummary) =>
    roleHolder(item).pipe(Effect.provideContext(designations));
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
        // oxlint-disable-next-line t3code/require-error-cause -- Keep the underlying failure out of the public error sent to the client.
        () => new OpenItemError({ code: "not_found", message: "Could not read the workspaces." }),
      ),
    );
  return {
    [BANNERET_OPEN_ITEM_WS_METHODS.list]: ({ workspaceId, ...page }: OpenItemListInput) =>
      person.pipe(
        Effect.andThen(workspace(workspaceId)),
        Effect.flatMap((on) =>
          on
            ? items.list({ workspace: workspaceId, ...page })
            : Effect.succeed({ items: [], nextCursor: null }),
        ),
      ),
    [BANNERET_OPEN_ITEM_WS_METHODS.act]: (input: OpenItemActInput) =>
      person.pipe(
        Effect.andThen(workspace(input.workspaceId)),
        Effect.flatMap((on) =>
          on
            ? items.act(input, holderOf)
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
