import {
  OrchestratorMcpThreadListResult,
  type OrchestratorMcpThreadListItem,
} from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type { ChildProcessSpawner } from "effect/process";
import type { resolveProject, ThreadTools, withThreadTools } from "../cli/thread.ts";

type ListError = Effect.Error<ReturnType<typeof resolveProject> | ReturnType<ThreadTools["call"]>>;
type ListServices = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner;
type ListSession = typeof withThreadTools<void, ListError, ListServices>;
type ListEffect = ReturnType<ListSession>;

export type ThreadListFlags = Parameters<ListSession>[0] & {
  readonly project: string;
};

const ThreadListWithWorkspaces = Schema.Struct({
  ...OrchestratorMcpThreadListResult.fields,
  workspaceNames: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export function formatThreadListRow(
  thread: Pick<OrchestratorMcpThreadListItem, "threadId" | "status" | "title" | "waitingForInput">,
  workspace: string | undefined,
) {
  const status = thread.waitingForInput === true ? "needs input" : thread.status;
  const name = workspace?.replace(/[\r\n]/g, " ") || "Unknown";
  return `${thread.threadId}  ${status.padEnd(11)}  ${name}  ${thread.title}`;
}

export const threadListWithWorkspace =
  (
    runSession: ListSession,
    projectFor: typeof resolveProject,
    reportErrors: (effect: ListEffect) => ListEffect,
  ): ((flags: ThreadListFlags) => ListEffect) =>
  (flags) =>
    reportErrors(
      runSession(
        flags,
        Effect.fn("Banneret.cli.thread.list")(function* (
          tools: ThreadTools,
        ): Effect.fn.Return<void, ListError, ListServices> {
          const project = yield* projectFor(tools, flags.project);
          const threads: OrchestratorMcpThreadListItem[] = [];
          const rows: string[] = [];
          let cursor: number | null = 0;
          while (cursor !== null) {
            const page: typeof ThreadListWithWorkspaces.Type = yield* tools.call(
              "t3_thread_list",
              { projectId: project.id, includeSubagents: true, limit: 100, cursor },
              ThreadListWithWorkspaces,
            );
            for (const thread of page.threads) {
              if (thread.relationshipToParent === "subagent") continue;
              if (flags.json) threads.push(thread);
              else rows.push(formatThreadListRow(thread, page.workspaceNames?.[thread.threadId]));
            }
            cursor = page.nextCursor;
          }
          if (flags.json) return yield* Console.log(encodeJson(threads));
          for (const row of rows) yield* Console.log(row);
        }),
      ),
    );
