import { ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { formatThreadListRow } from "./threadListCli.ts";

it.each([
  ["Personal", "Personal"],
  ["Company workspace", "Company workspace"],
  [undefined, "Unknown"],
])("prints workspace %s between the status and the title", (name, expected) => {
  const thread = {
    threadId: ThreadId.make("thread-1"),
    status: "running",
    title: "Work item",
  } as const;

  expect(formatThreadListRow(thread, name)).toBe(`thread-1  running      ${expected}  Work item`);
});
