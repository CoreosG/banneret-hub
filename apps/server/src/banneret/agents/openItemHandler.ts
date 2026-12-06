import {
  OpenItemError,
  OrchestratorMcpFailure,
  type OpenItemEntryInput,
  type OpenItemKind,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { featureEnabled } from "../Features.ts";
import { makeOpenItems, type OpenItemHolder } from "../OpenItems.ts";
import { emptyDesignations, readDesignations } from "../OrchestratorState.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { assertOwnCaller, ownScope } from "./threadHandlers.ts";

const refuse = (code: OrchestratorMcpFailure["code"], message: string) =>
  new OrchestratorMcpFailure({ code, message });
const isOpenItemError = Schema.is(OpenItemError);
const hasPart = (entry: OpenItemEntryInput) =>
  Object.values(entry).some((part) => part !== undefined);

/**
 * Only the main or a project orchestrator of the thread's own workspace raises or reads items, and an item
 * belongs to that role: a thread that has moved or lost the role reads and changes nothing.
 */
export const openItemHandler = Effect.fn("BanneretAgents.openItemHandler")(function* (
  caller: ThreadId,
  input: OpenItemEntryInput & {
    readonly action: "create" | "update" | "list" | "get" | "close";
    readonly id?: string | undefined;
    readonly title?: string | undefined;
    readonly kind?: OpenItemKind | undefined;
    readonly project?: ProjectId | undefined;
    readonly show?: "open" | "closed" | "all" | undefined;
    readonly cursor?: string | undefined;
    readonly limit?: number | undefined;
  },
) {
  yield* assertOwnCaller(caller);
  const scope = yield* ownScope(caller);
  if (!scope) return yield* refuse("invalid_request", "This thread belongs to no workspace.");
  if (!(yield* featureEnabled("orchestrators", scope.relayOrigin)))
    return yield* refuse("feature_unavailable", "Orchestrators are off in this workspace.");
  const designations = (yield* readDesignations)[scope.key] ?? emptyDesignations;
  const owned = Object.entries(designations.projects)
    .filter(([, thread]) => thread === caller)
    .map(([project]) => project as ProjectId);
  const holder: OpenItemHolder = {
    workspace: scope.key,
    main: designations.main === caller,
    projects: owned,
  };
  if (!holder.main && owned.length === 0)
    return yield* refuse(
      "capability_denied",
      "Only the main orchestrator or a project orchestrator of this workspace can use open items.",
    );
  const items = yield* makeOpenItems;
  const { action, id, title, kind, project, show, cursor, limit, ...entry } = input;
  const missing = (what: string) => refuse("invalid_request", `${what} is required.`);
  return yield* Effect.gen(function* () {
    if (action === "list")
      return yield* items.list({ workspace: scope.key, holder, show, cursor, limit });
    if (action === "get" || action === "update" || action === "close") {
      if (id === undefined) return yield* missing("`id`");
      if (action === "get") return yield* items.get(id, holder);
      return action === "close"
        ? yield* items.withdraw(id, holder)
        : yield* items.update(id, holder, {
            title,
            kind,
            entry: hasPart(entry) ? entry : undefined,
          });
    }
    if (title === undefined) return yield* missing("`title`");
    if (kind === undefined) return yield* missing("`kind`");
    if (!holder.main && project !== undefined && !owned.includes(project))
      return yield* refuse(
        "capability_denied",
        "A project orchestrator reports on its own project.",
      );
    if (holder.main && project !== undefined) {
      const known = (yield* (yield* ProjectService).listShells()).find(
        (shell) => shell.id === project,
      );
      if (!known || !scope.contains(known))
        return yield* refuse("invalid_request", "That project is not in this workspace.");
    }
    return yield* items.create({
      holder,
      thread: caller,
      project: holder.main ? (project ?? null) : (project ?? owned[0]!),
      title,
      kind,
      entry,
    });
  }).pipe(
    Effect.mapError((error) =>
      isOpenItemError(error) ? refuse("invalid_request", error.message) : error,
    ),
  );
});
