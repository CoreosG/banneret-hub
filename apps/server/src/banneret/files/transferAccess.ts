// @effect-diagnostics nodeBuiltinImport:off -- recursive filesystem operations preserve entry and symlink boundaries.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { WorkspaceFilesError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { featureEnabled, Features } from "../Features.ts";
import { isCompanyMachine } from "../relay/Enrolment.ts";
import { DirectoryProjects } from "./DirectoryProjects.ts";

/** Whether the company that provides this machine leaves file transfer unlocked. */
// Reads `Features` when run: this module and Features.ts can import each other through the file
// readers, and an eager read can then see it undefined.
export const hostAllowsTransfer = Effect.suspend(() =>
  Effect.flatMap(Features, (service) => service.hostAllows("workspaceFileTransfer")),
);

export const transferAccess = Effect.fn("WorkspaceFiles.transferAccess")(function* (
  ...paths: ReadonlyArray<string>
) {
  const { ownersFor, roots } = yield* (yield* DirectoryProjects).owners(paths).pipe(
    Effect.mapError(
      () =>
        new WorkspaceFilesError({
          failure: "outside_workspace",
          message: "Cannot resolve the workspace for this path.",
        }),
    ),
  );
  const check = Effect.fn("WorkspaceFiles.checkTransfer")(function* (
    absolutePath: string,
    workspaceId?: string | null,
  ) {
    const matches = ownersFor(absolutePath);
    const [owner] = matches;
    if (matches.size > 1 || owner === null)
      return yield* new WorkspaceFilesError({
        failure: "feature_unavailable",
        message: "Cannot resolve a single workspace for this path.",
      });
    // A company's lock covers only machines it provides (pool hosts). On the person's own machine a
    // company project follows the person's own switch, as Personal and Solo do.
    const companyMachine = isCompanyMachine();
    const ownMachine = owner?.kind === "enterprise" && !companyMachine;
    // On a company machine a file no project owns has no workspace switch of its own.
    const unowned = matches.size === 0 && companyMachine;
    if (
      (workspaceId !== undefined && (owner?.id ?? null) !== workspaceId) ||
      !(
        unowned ||
        (yield* ownMachine
          ? featureEnabled("workspaceFileTransfer")
          : featureEnabled("workspaceFileTransfer", owner?.relay?.origin, owner?.id))
      )
    )
      return yield* new WorkspaceFilesError({
        failure: "feature_unavailable",
        message: owner
          ? `Workspace file transfer is off or unavailable in '${owner.name}'.`
          : "Workspace file transfer is off or unavailable in the Default workspace.",
      });
    // The machine is the company's, so its lock covers every file on it, whichever project holds it.
    if (companyMachine && !(yield* hostAllowsTransfer))
      return yield* new WorkspaceFilesError({
        failure: "feature_unavailable",
        message: "Workspace file transfer is off or unavailable on this company machine.",
      });
    return owner?.id ?? null;
  });

  const checkDescendants = Effect.fnUntraced(function* (
    source: string,
    destination?: string,
  ): Effect.fn.Return<void, WorkspaceFilesError> {
    const entries = yield* Effect.tryPromise({
      try: () => NodeFSP.readdir(source, { withFileTypes: true }),
      catch: () =>
        new WorkspaceFilesError({
          failure: "failed",
          message: "Cannot check workspace file transfer for the contents of this folder.",
        }),
    });
    for (const entry of entries) {
      const from = NodePath.join(source, entry.name);
      const to = destination === undefined ? undefined : NodePath.join(destination, entry.name);
      yield* check(from);
      if (to !== undefined) yield* check(to);
      if (entry.isDirectory()) yield* checkDescendants(from, to);
    }
  });

  return { check, checkDescendants, ownersFor, roots };
});

export const checkTransfer = (absolutePath: string, workspaceId?: string | null) =>
  Effect.flatMap(transferAccess(absolutePath), ({ check }) => check(absolutePath, workspaceId));
