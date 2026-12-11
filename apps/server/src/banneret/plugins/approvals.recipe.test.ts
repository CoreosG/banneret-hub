import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { McpInvocationContext, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { holdWrite } from "./approvals.ts";

import { WorkspacePolicySource } from "../workspacePolicy.ts";
import { everyToolAsks } from "../safeguards.testkit.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  approvals: everyToolAsks,
  deviceConfirmation: true,
}));

const environmentId = EnvironmentId.make("recipe-approvals");
const scope = (thread: string) =>
  ({
    environmentId,
    capabilities: new Set(),
    issuedAt: 0,
    requestNamespace: "test",
    thread: { threadId: ThreadId.make(thread) },
    client: undefined,
  }) as unknown as McpInvocationScope;

const registration = (name: string, calls: string[]) =>
  ({
    tool: { name, annotations: {} },
    handle: () => Effect.sync(() => (calls.push(name), { content: [] })),
  }) as unknown as Parameters<typeof holdWrite>[0];

const call = (name: string, thread: string, calls: string[]) =>
  holdWrite(registration(name, calls))({} as never).pipe(
    Effect.provideService(McpInvocationContext, scope(thread)),
    Effect.result,
  ) as unknown as Effect.Effect<{ _tag: "Success" | "Failure"; failure?: { message?: string } }>;

// No approval service is running in this test, so a call that is routed to the approval queue fails with
// its own "unavailable" error and never reaches the tool; a call that runs freely reaches the tool.
it.effect("agent answers and asks need approval in recipe runs and ordinary threads", () =>
  Effect.gen(function* () {
    for (const name of ["banneret_agent_answer", "banneret_agent_ask"]) {
      for (const thread of ["recipe-run-0123456789abcdef", "thread-agent"]) {
        const calls: string[] = [];
        const held = yield* call(name, thread, calls);
        expect(held._tag).toBe("Failure");
        expect(held.failure?.message).toContain("approval service is unavailable");
        expect(calls).toEqual([]);
      }
    }
  }).pipe(withCompanyPolicy),
);

it.effect("a recipe run's other write tools wait too, whatever the first message's id said", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const held = yield* call("banneret_chat_post", "recipe-run-0123456789abcdef", calls);
    expect(held._tag).toBe("Failure");
    expect(calls).toEqual([]);
  }).pipe(withCompanyPolicy),
);

// A permission mode covers the agent's own prompts, not the tools a company role lists.
it.effect("a listed tool still asks a caller in Full access", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const held = yield* holdWrite(registration("banneret_chat_post", calls))({} as never).pipe(
      Effect.provideService(McpInvocationContext, {
        ...scope("thread-agent"),
        runtimeModeCeiling: "full-access",
      }),
      Effect.result,
    );
    expect(held._tag).toBe("Failure");
    expect(calls).toEqual([]);
  }).pipe(withCompanyPolicy),
);
