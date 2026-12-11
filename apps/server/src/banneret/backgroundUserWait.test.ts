// A background wait only the person can end (upstream's `needsUserAction`) has no request card. The
// fork's readers of the open request must see it too, or they disagree with the sidebar.
import { activeAgentThread, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { pendingNeedsRequest } from "./NeedsWorkspace.ts";
import { buildActivity } from "./relay/Facts.ts";

const MARKED_AT = "2026-12-10T09:00:00.000Z";
const signIn = {
  kind: "command" as const,
  taskId: "sign-in",
  awaited: true as const,
  needsUserAction: true as const,
  needsUserActionAt: MARKED_AT,
};
// The run has ended: only the marked task says the thread still waits.
const finished = {
  ...liveThreadShell(ThreadId.make("signing-in"), { activeRunId: null }),
  status: "completed" as const,
  latestRunId: RunId.make("run:done"),
};
const waiting = { ...finished, pendingBackgroundTasks: [signIn] };
const plain = {
  ...finished,
  pendingBackgroundTasks: [{ kind: "command" as const, taskId: "build", awaited: true as const }],
};
const approval = {
  id: "request:1" as never,
  kind: "command" as never,
  createdAt: DateTime.makeUnsafe("2026-12-10T08:00:00.000Z"),
};

const facts = (thread: typeof waiting | typeof plain) =>
  buildActivity({
    threads: [thread],
    projects: new Map([[thread.projectId, "project-key"]]),
    providers: [
      {
        instanceId: ProviderInstanceId.make("codex"),
        driver: "codex" as never,
        version: null,
        auth: { status: "authenticated" },
      },
    ],
    sessions: new Map(),
  }).map(({ state, waiting, processRunning }) => ({ state, waiting, processRunning }));

it("shows the wait in Working now as waiting since it was marked", () => {
  expect(activeAgentThread(waiting)).toMatchObject({ state: "waiting", since: MARKED_AT });
  expect(activeAgentThread(plain)).toBeNull();
});

it("counts the wait as a question for Needs you, behind any open request", () => {
  // `backgroundWait` keeps it from being shown as a question with a card to answer.
  expect(pendingNeedsRequest(waiting)).toMatchObject({
    id: `background:sign-in@${MARKED_AT}`,
    kind: "user_input",
    backgroundWait: true,
  });
  expect(pendingNeedsRequest(plain)).toBeNull();
  expect(pendingNeedsRequest({ ...waiting, pendingRuntimeRequest: approval })).toBe(approval);
});

it("reports the wait to the relay as a question, even on a settled thread", () => {
  const asked = { state: "waiting", waiting: "question", processRunning: true };
  expect(facts(waiting)).toEqual([asked]);
  expect(facts({ ...waiting, settledAt: DateTime.makeUnsafe(MARKED_AT) })).toEqual([asked]);
  expect(facts(plain)).toEqual([{ state: "waiting", waiting: "input", processRunning: false }]);
});
