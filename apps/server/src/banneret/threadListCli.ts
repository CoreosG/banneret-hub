import {
  OrchestratorMcpThreadListResult,
  type OrchestratorMcpThreadListItem,
} from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

type ThreadCli = typeof import("../cli/thread.ts");

export type ThreadListFlags = Parameters<ThreadCli["withThreadTools"]>[0] & {
  readonly project: string;
};

const ThreadListWithWorkspaces = Schema.Struct({
  ...OrchestratorMcpThreadListResult.fields,
  workspaceNames: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export function formatThreadListRow(
  thread: Pick<OrchestratorMcpThreadListItem, "threadId" | "status" | "title">,
  workspace: string | undefined,
) {
  const name = workspace?.replace(/[\r\n]/g, " ") || "Unknown";
  return `${thread.threadId}  ${thread.status.padEnd(11)}  ${name}  ${thread.title}`;
}

export const threadListWithWorkspace =
  (
    withThreadTools: ThreadCli["withThreadTools"],
    resolveProject: ThreadCli["resolveProject"],
    reportThreadErrors: ThreadCli["reportThreadErrors"],
  ) =>
  (flags: ThreadListFlags) =>
    withThreadTools(
      flags,
      Effect.fn("Banneret.cli.thread.list")(function* (tools) {
        const project = yield* resolveProject(tools, flags.project);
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
    ).pipe(reportThreadErrors);
