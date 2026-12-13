// oxlint-disable effecttsgo/node-builtin-import -- recursive filesystem operations preserve entry and symlink boundaries.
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

/**
 * Whether files or code may leave this machine through the app: a download, a guest link, a thread
 * handoff. Only the lock of the company that provides the machine says no; a decision that cannot be
 * made is a no. A person's own machine always says yes.
 */
export const exportAllowed = Effect.suspend(() =>
  isCompanyMachine() ? hostAllowsTransfer : Effect.succeed(true),
);

/** What a refused export tells the person. Callers carry the `company_locked` code beside it. */
export const EXPORT_LOCKED_MESSAGE =
  "Your company has locked file transfer, so this cannot leave this machine.";

/** For errors with no code of their own: the message leads with it, as MCP refusals do. */
export const EXPORT_LOCKED_TEXT = `company_locked: ${EXPORT_LOCKED_MESSAGE}`;

// A company's lock is a no-export lock: on a machine the company provides it refuses what leaves
// the machine (downloads and other exports). Viewing files and moving, deleting or uploading them
// within the machine stay open, under the person's own switch.
const accessFor = (leavesHost: boolean) =>
  Effect.fn("WorkspaceFiles.transferAccess")(function* (...paths: ReadonlyArray<string>) {
    const ownersFor = yield* (yield* DirectoryProjects).owners(paths).pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- Keep the underlying failure out of the public error sent to the client.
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
      const companyMachine = isCompanyMachine();
      // The machine is the company's, so its lock covers every file leaving it, whichever project
      // holds it.
      const companyLock = companyMachine && leavesHost;
      if (companyLock && !(yield* hostAllowsTransfer))
        return yield* new WorkspaceFilesError({
          failure: "company_locked",
          message: "Your company has locked file transfer, so files cannot leave this machine.",
        });
      // Elsewhere a company project follows the person's own switch, as Personal and Solo do.
      const ownSwitch = owner?.kind === "enterprise" && !companyLock;
      // On a company machine a file no project owns has no workspace switch of its own.
      const unowned = matches.size === 0 && companyMachine;
      if (
        (workspaceId !== undefined && (owner?.id ?? null) !== workspaceId) ||
        !(
          unowned ||
          (yield* ownSwitch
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

    return { check, checkDescendants, ownersFor };
  });

/** Checks for files leaving the machine: downloads and other exports. */
export const transferAccess = accessFor(true);

/** Checks for file changes that stay on the machine: moves, deletes, new folders and uploads. */
export const localAccess = accessFor(false);

export const checkLocal = (absolutePath: string, workspaceId?: string | null) =>
  Effect.flatMap(localAccess(absolutePath), ({ check }) => check(absolutePath, workspaceId));
