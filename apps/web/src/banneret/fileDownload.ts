// Banneret Hub: upstream's download entry points (Files panel, chat file links, the preview's Save
// button) all save through the workspace file transfer: Save As, signed links, and the ownership
// checks at signing and at use. The person's own switch hides them. A company's lock applies only
// on a machine the company provides, and that machine refuses at signing and at use.
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { AuthFilesystemReadScope, type EnvironmentId } from "@t3tools/contracts";

import { downloadEntry } from "~/components/files/workspaceFileTransfers";
import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { useEnvironmentScope } from "~/state/session";

import { useActiveWorkspaceId, useFeature } from "./featuresStore";
import { useWorkspaces } from "./workspacesStore";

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

/**
 * The person's own file transfer switch. A company workspace reads Personal's: the company's lock
 * applies only on a machine it provides, which refuses at signing and at use.
 */
export function useOwnTransferSwitch(environmentId: EnvironmentId | null) {
  const workspaceId = useActiveWorkspaceId();
  const company = useWorkspaces().some(
    (workspace) => workspace.id === workspaceId && workspace.kind === "enterprise",
  );
  return useFeature(environmentId, company ? null : workspaceId, "workspaceFileTransfer");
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
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  if (!available || !canRead || environmentId === null) return null;
  return (cwd: string, filePath: string | Promise<string>) =>
    void (async () => {
      const relativePath = workspaceRelativePath(cwd, await filePath);
      if (relativePath === null) throw new Error("This file is outside the workspace.");
      await downloadEntry({ environmentId, cwd, relativePath, isDirectory: false });
    })().catch((cause: unknown) =>
      toastManager.add({
        type: "error",
        title: "Could not download file",
        description: thrownErrorMessage(cause, m) ?? "Please try again.",
      }),
    );
}
