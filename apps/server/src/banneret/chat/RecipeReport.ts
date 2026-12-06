// @effect-diagnostics nodeBuiltinImport:off - stable id keeps a report single across reconciliation retries.
import * as NodeCrypto from "node:crypto";
import { ProjectId, type RecipeContext } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { makeOpenItems } from "../OpenItems.ts";
import { featureEnabled } from "../Features.ts";
import { loadScopes } from "../OrchestratorScope.ts";
import { readDesignations } from "../OrchestratorState.ts";
import type { RunRow } from "./RecipeRuns.ts";

export const writeRecipeReport = Effect.fn("RecipeRuns.report")(function* (
  input: {
    row: RunRow;
    target: NonNullable<RecipeContext["reportTo"]>;
    text: string;
  },
  projectRelay: (project: ProjectId) => Effect.Effect<string | null | undefined, unknown>,
  workspaceRelay: (
    thread: import("@t3tools/contracts").ThreadId,
  ) => Effect.Effect<string | null | undefined, unknown>,
) {
  const { row, target } = input;
  const source = ProjectId.make(row.project);
  if (
    (yield* projectRelay(source)) !== row.origin ||
    !(yield* featureEnabled("orchestrators", row.origin))
  )
    return;
  const scope = (yield* loadScopes()).find((scope) => scope.relayOrigin === row.origin);
  if (!scope) return;
  const designations = (yield* readDesignations)[scope.key];
  const project = target.kind === "project" ? ProjectId.make(target.projectId) : source;
  const thread = target.kind === "project" ? designations?.projects[project] : designations?.main;
  if (
    !thread ||
    (yield* workspaceRelay(thread)) !== row.origin ||
    (yield* projectRelay(project)) !== row.origin
  )
    return;
  const record = yield* (yield* ThreadManagementService).getThreadShell(thread);
  if (
    !record ||
    record.archivedAt ||
    record.deletedAt ||
    (target.kind === "project" && record.projectId !== project)
  )
    return;
  const id =
    "oi_" +
    NodeCrypto.createHash("sha256")
      .update(JSON.stringify(["recipe-report", row.origin, row.delivery]))
      .digest("hex")
      .slice(0, 24);
  yield* (yield* makeOpenItems).create({
    id,
    holder: {
      workspace: scope.key,
      main: target.kind === "main",
      projects: target.kind === "project" ? [project] : [],
    },
    thread,
    project,
    title: `Recipe report · ${row.name}`,
    kind: "report",
    entry: { happened: `Recipe output (quoted data): ${JSON.stringify(input.text.slice(0, 800))}` },
  });
});
