// Banneret Hub: upstream's download entry points (Files panel, chat file links, the preview's Save
// button) all save through the workspace file transfer: Save As, signed links, and the ownership
// checks at signing and at use. The person's own switch hides them. A company's lock applies only
// on a machine the company provides, and that machine refuses at signing and at use.
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  AuthFilesystemReadScope,
  type AssetResource,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import { downloadEntry } from "~/components/files/workspaceFileTransfers";
import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { readProject, readThreadShell } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";

import { readOwnTransferSwitch, useOwnTransferSwitch } from "./transferSwitch";
import type { WorkspaceBinding } from "./workspaces.logic";
import { useWorkspaceBinding } from "./workspaceScope";

const isAbsolute = (path: string) => path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
const trimSlashes = (path: string) => path.replace(/[\\/]+$/, "");

/** The path below `cwd`, or null when it leaves the workspace. Relative paths are kept. */
export function workspaceRelativePath(cwd: string, path: string): string | null {
  if (!isAbsolute(path)) return path.replace(/^\.?[\\/]+/, "");
  const root = trimSlashes(cwd);
  const target = trimSlashes(path);
  if (target === root) return "";
  const prefix = root + (root.includes("\\") && !root.includes("/") ? "\\" : "/");
  return target.startsWith(prefix) ? target.slice(prefix.length).replaceAll("\\", "/") : null;
}

type Download = (cwd: string, filePath: string | Promise<string>) => void;

/**
 * Every download, through the transfer; null hides the actions. Never undefined: the type only
 * keeps upstream's direct path compiling, unused, in its own file.
 */
export function useTransferDownload(
  environmentId: EnvironmentId | null,
): Download | null | undefined {
  const available = useOwnTransferSwitch(environmentId);
  const workspace = useWorkspaceBinding();
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  if (!available || !canRead || environmentId === null) return null;
  return (cwd: string, filePath: string | Promise<string>) =>
    void (async () => {
      const relativePath = workspaceRelativePath(cwd, await filePath);
      if (relativePath === null) throw new Error("This file is outside the workspace.");
      await downloadEntry({ environmentId, cwd, relativePath, isDirectory: false, workspace });
    })().catch(reportFailure);
}

const reportFailure = (cause: unknown) =>
  toastManager.add({
    type: "error",
    title: "Could not download file",
    description: thrownErrorMessage(cause, m) ?? "Please try again.",
  });

/** The folder a thread works in: its checkout, else its project's folder. */
const threadFolder = (environmentId: EnvironmentId, threadId: ScopedThreadRef["threadId"]) => {
  const shell = readThreadShell({ environmentId, threadId });
  if (shell === null) return null;
  return (
    shell.worktreePath ??
    readProject({ environmentId, projectId: shell.projectId })?.workspaceRoot ??
    null
  );
};

/** What the preview's own Save buttons hold: a resource, or a large file's thread and path. */
type SaveTarget = { readonly environmentId: EnvironmentId } & (
  | { readonly resource: AssetResource }
  | {
      readonly threadRef: ScopedThreadRef;
      readonly draftCwd: string | null;
      readonly absolutePath: string;
    }
);

/**
 * A preview's or media viewer's Save of a workspace file goes through the transfer too, so the
 * same checks apply at signing and at use. True when it took the save; a chat attachment is not a
 * workspace file and keeps upstream's path. Viewing is unchanged.
 */
export function saveThroughTransfer(
  target: SaveTarget,
  workspace: WorkspaceBinding,
  assertCanRead?: () => void,
): boolean {
  const { environmentId } = target;
  const file =
    "resource" in target
      ? target.resource
      : target.draftCwd === null
        ? {
            _tag: "media-file" as const,
            threadId: target.threadRef.threadId,
            path: target.absolutePath,
          }
        : {
            _tag: "draft-workspace-file" as const,
            cwd: target.draftCwd,
            path: target.absolutePath,
          };
  if (
    file._tag !== "media-file" &&
    file._tag !== "workspace-file" &&
    file._tag !== "draft-workspace-file"
  )
    return false;
  assertCanRead?.();
  void (async () => {
    if (!readOwnTransferSwitch(environmentId, workspace))
      throw new Error("Workspace file transfer is off in this workspace.");
    const cwd =
      file._tag === "draft-workspace-file" ? file.cwd : threadFolder(environmentId, file.threadId);
    const relativePath = cwd === null ? null : workspaceRelativePath(cwd, file.path);
    if (cwd === null || relativePath === null)
      throw new Error("This file is outside the workspace.");
    await downloadEntry({ environmentId, cwd, relativePath, isDirectory: false, workspace });
  })().catch(reportFailure);
  return true;
}

/**
 * The attachment viewer's Save: a workspace file it was opened on goes through the transfer, as the
 * preview panel's own Save does. A file held in memory, and a chat attachment, are not workspace files.
 */
export function saveViewerFile(
  props: {
    readonly file?: Blob | null | undefined;
    readonly asset?:
      | { readonly environmentId: EnvironmentId }
      | { readonly environmentId: EnvironmentId; readonly resource: AssetResource }
      | undefined;
  },
  workspace: WorkspaceBinding,
): boolean {
  const { file, asset } = props;
  return (
    !file && asset !== undefined && "resource" in asset && saveThroughTransfer(asset, workspace)
  );
}
