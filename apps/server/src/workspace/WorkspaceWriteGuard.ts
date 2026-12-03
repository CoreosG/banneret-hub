import type { ProjectWriteFileInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { KnownWorkspaces, UnknownWorkspaceError } from "./KnownWorkspaces.ts";
import type { WorkspaceFileSystemError } from "./WorkspaceFileSystem.ts";
import type { WorkspacePathOutsideRootError } from "./WorkspacePaths.ts";

export interface WorkspaceWriteGuard {
  /** Banneret Hub: the write guard alone, for file-explorer operations. */
  readonly resolveWritablePath: (input: {
    readonly cwd: string;
    readonly relativePath: string;
  }) => Effect.Effect<
    { readonly relativePath: string; readonly realTargetPath: string },
    WorkspaceFileSystemError | WorkspacePathOutsideRootError | UnknownWorkspaceError
  >;
}

export const makeWriteGuard =
  (
    assertContains: KnownWorkspaces["Service"]["assertContains"],
    resolveWriteTarget: (
      input: ProjectWriteFileInput,
    ) => Effect.Effect<
      { readonly relativePath: string; readonly realTargetPath: string },
      WorkspaceFileSystemError | WorkspacePathOutsideRootError
    >,
  ): WorkspaceWriteGuard["resolveWritablePath"] =>
  (input) =>
    assertContains(input.cwd).pipe(Effect.andThen(resolveWriteTarget({ ...input, contents: "" })));
