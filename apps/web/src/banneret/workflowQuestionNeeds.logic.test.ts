import { EnvironmentId, type WorkflowRunsSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { workflowQuestionRows } from "./orchestratorSurface/needsYou";
import { workflowQuestionNeeds, workflowRowSearch } from "./workflowQuestionNeeds.logic";

const desk = EnvironmentId.make("desk");
const question = (runId: string, thread: string | null, askedAt = "2026-12-10T09:00:00.000Z") => ({
  runId,
  name: "ship",
  request: { title: `Ship ${runId}?`, choices: ["yes", "no"] },
  askedAt,
  thread: thread === null ? null : { threadId: thread, environmentId: null },
});
const run = (runId: string, subjectThread?: string) => ({
  runId,
  title: `Run ${runId}`,
  workflow: "release",
  ...(subjectThread === undefined
    ? {}
    : { subject: { kind: "thread", key: subjectThread, address: {}, title: "", url: null } }),
});
const snapshot = (
  questions: ReadonlyArray<ReturnType<typeof question>>,
  runs: ReadonlyArray<ReturnType<typeof run>>,
) => ({ workflows: [], runs, questions }) as unknown as WorkflowRunsSnapshot;
const placeOf = ({ threadId }: { readonly threadId: string }) =>
  threadId.startsWith("ours") ? ("here" as const) : ("other" as const);

describe("workflowQuestionNeeds", () => {
  it("lists a question whose thread is this workspace's, oldest first, linking to its row", () => {
    const rows = workflowQuestionNeeds(
      [
        {
          environmentId: desk,
          snapshot: snapshot(
            [
              question("b", "ours-b", "2026-12-10T10:00:00.000Z"),
              question("a", "ours-a", "2026-12-10T08:00:00.000Z"),
            ],
            [run("a"), run("b")],
          ),
        },
      ],
      placeOf,
    );
    expect(rows.map((row) => [row.title, row.runTitle])).toEqual([
      ["Ship a?", "Run a"],
      ["Ship b?", "Run b"],
    ]);
    expect(workflowRowSearch(rows[0]!)).toEqual({ env: "desk", run: "a", view: "queue" });
    expect(workflowQuestionRows(rows)[0]?.source).toEqual({
      kind: "workflow",
      environmentId: "desk",
      runId: "a",
    });
  });

  it("leaves out another workspace's question, one of a run about its thread, and one with none", () => {
    const rows = workflowQuestionNeeds(
      [
        {
          environmentId: desk,
          snapshot: snapshot(
            [question("a", "theirs"), question("b", "ours"), question("c", null)],
            [run("a"), run("b", "theirs"), run("c")],
          ),
        },
        { environmentId: EnvironmentId.make("loading"), snapshot: undefined },
      ],
      placeOf,
    );
    expect(rows).toEqual([]);
  });
});
