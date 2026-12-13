import { useOwnTransferSwitch } from "../../banneret/transferSwitch";
// Banneret Hub: VS Code-style file operations for the workspace file tree. Drop files from the OS
// onto a folder to upload, drag rows to move, rename inline, delete, new folder, download.
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { AuthFilesystemReadScope, AuthFilesystemWriteScope } from "@t3tools/contracts";
import type { ContextMenuItem, EnvironmentId } from "@t3tools/contracts";
import type { FileTree, FileTreeDropResult, FileTreeRenameEvent } from "@pierre/trees";
import { type DragEvent, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useWorkspaceBinding } from "~/banneret/workspaceScope";
import { m } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { useEnvironmentScope } from "~/state/session";

import {
  type ConflictChoice,
  type DroppedFile,
  downloadEntry,
  joinWorkspacePath,
  runWorkspaceFilesCommand,
  takeDroppedEntries,
  uploadFiles,
} from "./workspaceFileTransfers";

export type WorkspaceFileMenuAction =
  | "banneret:new-folder"
  | "banneret:upload"
  | "banneret:rename"
  | "banneret:download"
  | "banneret:delete";

type TreeHandle = Pick<FileTree, "getItem" | "startRenaming">;

const stripSlash = (path: string) => path.replace(/\/+$/, "");
const parentOf = (path: string) => {
  const slash = stripSlash(path).lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
};
const baseName = (path: string) => stripSlash(path).split("/").at(-1) ?? path;
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function itemPathFromEvent(event: DragEvent<HTMLElement>): string | null {
  for (const node of event.nativeEvent.composedPath()) {
    const element = node as { getAttribute?: (name: string) => string | null };
    const path = element.getAttribute?.("data-item-path");
    if (path) return path;
  }
  return null;
}

/** The folder a drop lands in: the hovered folder, a hovered file's folder, or the root. */
const dropDirectoryOf = (itemPath: string | null) =>
  itemPath === null ? "" : itemPath.endsWith("/") ? stripSlash(itemPath) : parentOf(itemPath);

export function useFileOps({
  environmentId,
  cwd,
  hostFolder,
  entryKinds,
  load,
  tree,
}: {
  environmentId: EnvironmentId;
  cwd: string;
  hostFolder: boolean;
  entryKinds: { has(path: string): boolean };
  load: (directory: string, refresh: boolean) => Promise<void>;
  tree: () => TreeHandle;
}) {
  const workspace = useWorkspaceBinding();
  const reload = async (directories: readonly string[]) => {
    await Promise.all([...new Set(directories)].map((directory) => load(directory, true)));
  };
  const available = useOwnTransferSwitch(environmentId);
  const canWrite =
    useEnvironmentScope(environmentId, AuthFilesystemWriteScope) && !hostFolder && available;
  const canRead =
    useEnvironmentScope(environmentId, AuthFilesystemReadScope) && !hostFolder && available;
  const [dropDirectory, setDropDirectory] = useState<string | null>(null);
  // Where the conflict menu opens: the drop point, or the cursor (undefined) for menu uploads.
  const dropPointRef = useRef<{ x: number; y: number } | undefined>(undefined);
  // Pierre renames and moves rows itself; the next path sync must rebuild, not diff stale paths.
  const treeResetRef = useRef(false);
  const pendingRenameRef = useRef<string | null>(null);

  const reportError = (title: string, error: unknown) =>
    toastManager.add({
      type: "error",
      title,
      description: thrownErrorMessage(error, m) ?? "An error occurred.",
    });

  const chooseConflict = async (): Promise<ConflictChoice | null> => {
    const api = readLocalApi();
    if (!api) return "skip";
    const items: ContextMenuItem<ConflictChoice | "title">[] = [
      { id: "title", label: "Some items already exist here", header: true },
      { id: "replace", label: "Replace existing files" },
      { id: "keep-both", label: "Keep both (rename the new files)" },
      { id: "skip", label: "Skip existing files" },
    ];
    const clicked = await api.contextMenu.show(items, dropPointRef.current);
    return clicked === "title" ? null : clicked;
  };

  const runUpload = async (
    targetDirectory: string,
    collect: () => Promise<{ files: DroppedFile[]; directories: string[] }>,
  ) => {
    let entries: Awaited<ReturnType<typeof collect>>;
    try {
      entries = await collect();
    } catch (error) {
      reportError("Could not read the dropped items", error);
      return;
    }
    const { files, directories } = entries;
    if (files.length === 0 && directories.length === 0) return;
    const where = targetDirectory || "the workspace root";
    const toastId = toastManager.add({
      type: "loading",
      title: `Uploading ${files.length ? plural(files.length, "file") : plural(directories.length, "folder")} to ${where}`,
      timeout: 0,
    });
    try {
      const result = await uploadFiles({
        workspace,
        environmentId,
        cwd,
        targetDirectory,
        files,
        directories,
        chooseConflict,
        onProgress: (loaded, total) =>
          toastManager.update(toastId, {
            description: `${Math.round((100 * loaded) / Math.max(total, 1))}%`,
          }),
      });
      toastManager.close(toastId);
      const { uploaded, skipped, failed, createdFolders, existingFolders } = result;
      const done = [
        uploaded && `Uploaded ${plural(uploaded, "file")}`,
        createdFolders && `Created ${plural(createdFolders, "folder")}`,
      ]
        .filter(Boolean)
        .join(" · ");
      const skippedFiles = skipped ? `Skipped ${plural(skipped, "existing file")}` : "";
      if (failed.length) {
        toastManager.add({
          type: "error",
          title: `${plural(failed.length, "upload")} failed`,
          description: [
            done,
            skippedFiles,
            ...failed.slice(0, 3).map((item) => `${item.relativePath}: ${item.message}`),
          ]
            .filter(Boolean)
            .join(" · "),
        });
      } else if (done) {
        toastManager.add({
          type: "success",
          title: done,
          ...(skippedFiles ? { description: skippedFiles } : {}),
        });
      } else {
        toastManager.add({
          type: "info",
          title: skippedFiles || `${plural(existingFolders, "folder")} already existed`,
        });
      }
    } catch (error) {
      toastManager.close(toastId);
      reportError("Upload failed", error);
    }
    // The catch above swallows every error, so this runs after success and failure alike.
    await reload([targetDirectory]);
  };

  const pickAndUpload = (targetDirectory: string) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.addEventListener("change", () => {
      dropPointRef.current = undefined;
      const files = Array.from(input.files ?? []).map((file) => ({
        relativePath: file.name,
        file,
      }));
      void runUpload(targetDirectory, async () => ({ files, directories: [] }));
    });
    input.click();
  };

  const move = async (fromPath: string, toPath: string) => {
    if (fromPath === toPath) return;
    try {
      await runWorkspaceFilesCommand("move", environmentId, { cwd, fromPath, toPath }, workspace);
    } catch (error) {
      reportError(`Could not move ${baseName(fromPath)}`, error);
    }
  };

  const newFolder = async (parent: string) => {
    let name = "New folder";
    for (let index = 2; entryKinds.has(joinWorkspacePath(parent, name)); index++) {
      name = `$New folder ${index}`;
    }
    const relativePath = joinWorkspacePath(parent, name);
    try {
      await runWorkspaceFilesCommand(
        "makeDirectory",
        environmentId,
        { cwd, relativePath },
        workspace,
      );
      const parentItem = parent ? tree().getItem(`${parent}/`) : null;
      if (parentItem && "expand" in parentItem) parentItem.expand();
      pendingRenameRef.current = `${relativePath}/`;
      await reload([parent]);
    } catch (error) {
      reportError("Could not create the folder", error);
    }
  };

  const remove = async (relativePath: string, isDirectory: boolean) => {
    const api = readLocalApi();
    const confirmed = await api?.dialogs.confirm(
      isDirectory
        ? `Delete the folder “${baseName(relativePath)}” and everything in it? This cannot be undone.`
        : `Delete “${baseName(relativePath)}”? This cannot be undone.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    try {
      await runWorkspaceFilesCommand("delete", environmentId, { cwd, relativePath }, workspace);
    } catch (error) {
      reportError(`Could not delete ${baseName(relativePath)}`, error);
    }
    await reload([parentOf(relativePath)]);
  };

  return {
    canWrite,
    dropIndicator:
      dropDirectory === null ? null : (
        <div
          role="status"
          className="shrink-0 border-t border-primary/40 bg-primary/10 px-3 py-1.5 text-xs text-foreground"
        >
          Drop to upload into {dropDirectory || "the workspace root"}
        </div>
      ),

    /** True once after the tree moved or renamed rows on its own. */
    consumeTreeReset: useStableCallback(() => {
      const reset = treeResetRef.current;
      treeResetRef.current = false;
      return reset;
    }),

    /** Starts the inline rename a new folder asked for, once its row exists. */
    flushPendingRename: useStableCallback(() => {
      const path = pendingRenameRef.current;
      if (path === null || !tree().getItem(path)) return;
      pendingRenameRef.current = null;
      requestAnimationFrame(() => tree().startRenaming(path));
    }),

    treeOptions: {
      dragAndDrop: hostFolder
        ? { canDrop: () => false }
        : {
            canDrag: () => canWrite,
            canDrop: () => canWrite,
            onDropComplete: (event: FileTreeDropResult) => {
              treeResetRef.current = true;
              const target = event.target.directoryPath
                ? stripSlash(event.target.directoryPath)
                : "";
              const sources = event.draggedPaths.map(stripSlash);
              void (async () => {
                for (const source of sources) {
                  if (parentOf(source) === target) continue;
                  await move(source, joinWorkspacePath(target, baseName(source)));
                }
                await reload([target, ...sources.map(parentOf)]);
              })();
            },
            onDropError: (message: string) =>
              toastManager.add({ type: "error", title: "Could not move", description: message }),
          },

      renaming: hostFolder
        ? (false as const)
        : {
            canRename: () => canWrite,
            onRename: (event: FileTreeRenameEvent) => {
              treeResetRef.current = true;
              const from = stripSlash(event.sourcePath);
              const to = stripSlash(event.destinationPath);
              void move(from, to).then(() => reload([parentOf(from), parentOf(to)]));
            },
            onError: (message: string) =>
              toastManager.add({ type: "error", title: "Could not rename", description: message }),
          },
    },

    menuItems: (isDirectory: boolean): ContextMenuItem<WorkspaceFileMenuAction>[] => [
      ...(canWrite
        ? [
            {
              id: "banneret:new-folder" as const,
              label: "New folder…",
              separatorBefore: true,
            },
            { id: "banneret:upload" as const, label: "Upload files here…" },
            { id: "banneret:rename" as const, label: "Rename…" },
          ]
        : []),
      // Files use upstream's Download item; a folder downloads as a .zip.
      ...(canRead && isDirectory
        ? [
            {
              id: "banneret:download" as const,
              label: "Download as .zip",
              separatorBefore: !canWrite,
            },
          ]
        : []),
      ...(canWrite
        ? [{ id: "banneret:delete" as const, label: "Delete…", destructive: true }]
        : []),
    ],

    runMenuAction: (action: string, treePath: string, isDirectory: boolean): boolean => {
      const relativePath = stripSlash(treePath);
      const folder = isDirectory ? relativePath : parentOf(relativePath);
      switch (action) {
        case "banneret:new-folder":
          void newFolder(folder);
          return true;
        case "banneret:upload":
          pickAndUpload(folder);
          return true;
        case "banneret:rename":
          tree().startRenaming(treePath);
          return true;
        case "banneret:download":
          void downloadEntry({ environmentId, cwd, relativePath, isDirectory, workspace }).catch(
            (error) => reportError("Download failed", error),
          );
          return true;
        case "banneret:delete":
          void remove(relativePath, isDirectory);
          return true;
        default:
          return false;
      }
    },

    /** Handlers for the panel element: OS files dropped on a row upload into that folder. */
    dropProps: {
      "data-banneret-drop-target": dropDirectory === null ? undefined : "true",
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!canWrite || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        const directory = dropDirectoryOf(itemPathFromEvent(event));
        if (directory !== dropDirectory) setDropDirectory(directory);
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        setDropDirectory(null);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        if (!canWrite || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        setDropDirectory(null);
        dropPointRef.current = { x: event.clientX, y: event.clientY };
        const target = dropDirectoryOf(itemPathFromEvent(event));
        void runUpload(target, () => takeDroppedEntries(event.dataTransfer)());
      },
    },
  };
}
