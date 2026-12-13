import type { SelfInvocation } from "@t3tools/shared/nodeRuntime";
import { darwinOperation } from "./darwinFiles.ts";
import { createDirectories, openDirectory, validate } from "./files.ts";
import { journalRecord, type JournalRequest } from "./journalRecords.ts";
import { writableOn } from "./model.ts";

// oxlint-disable effecttsgo/node-builtin-import -- Journal paths are fixed paths beneath server state.
import * as NodePath from "node:path";

export function setupJournal(
  folder: string,
  platform: NodeJS.Platform,
  invocation?: SelfInvocation,
) {
  let identity: { dev: bigint; ino: bigint } | undefined;

  function pin(directory: { dev: bigint; ino: bigint }) {
    if (identity && (directory.dev !== identity.dev || directory.ino !== identity.ino))
      throw new Error("changed");
    identity = directory;
  }

  async function operate(request: JournalRequest) {
    try {
      if (platform === "linux") {
        const { directory, anchored } = await openDirectory(folder, request.kind === "save");
        try {
          pin(await directory.stat({ bigint: true }));
          return await journalRecord(anchored, request);
        } finally {
          await directory.close();
        }
      }
      if (!writableOn(platform) || !invocation) {
        if (request.kind === "list" || request.kind === "read") return null;
        throw new Error("unguarded");
      }
      if (request.kind === "save") await createDirectories(folder, invocation);
      const directory = await validate(folder);
      if (!directory.isDirectory()) throw new Error("protected");
      pin(directory);
      return await darwinOperation(
        invocation,
        NodePath.join(folder, "record"),
        directory,
        undefined,
        undefined,
        request,
      );
    } catch (error) {
      if (!identity && (error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  return {
    async list() {
      const names = await operate({ kind: "list" });
      return Array.isArray(names) ? names : [];
    },
    async read(name: string): Promise<unknown> {
      const text = await operate({ kind: "read", name });
      return typeof text === "string" ? JSON.parse(text) : null;
    },
    async save(name: string, value: unknown) {
      await operate({ kind: "save", name, text: JSON.stringify(value) });
    },
    async remove(name: string) {
      await operate({ kind: "remove", name });
    },
  };
}
