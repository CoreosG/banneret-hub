import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { UsageGuard } from "./Guard.ts";
import { rpcHandlers } from "./Service.ts";

const calls: string[] = [];
const guard = {
  ...UsageGuard.defaultValue(),
  set: () => Effect.sync(() => void calls.push("set")),
  setWorkspace: () => Effect.sync(() => void calls.push("workspace")),
  act: (input: { readonly action: string }) => Effect.sync(() => void calls.push(input.action)),
  resume: () => Effect.sync(() => void calls.push("resume")),
};
const switchInput = (action: "approve" | "decline" | "undo") => ({
  accountKey: "claude",
  workspaceId: "personal",
  action,
});

it.effect("lets only a verified person change the guard, approve, decline or undo", () =>
  Effect.gen(function* () {
    const agent = rpcHandlers(Effect.succeed(false));
    for (const attempt of [
      agent["server.banneretUsageGuardSet"]({
        accountKey: "claude",
        enabled: true,
        thresholds: {},
      }),
      agent["server.banneretUsageGuardWorkspaceSet"]({
        workspaceId: "personal",
        fallbacks: [],
        options: { runningChats: true, orchestrator: true, switchBack: true, withoutAsking: true },
      }),
      agent["server.banneretUsageGuardSwitch"](switchInput("approve")),
      agent["server.banneretUsageGuardSwitch"](switchInput("decline")),
      agent["server.banneretUsageGuardSwitch"](switchInput("undo")),
      agent["server.banneretUsageGuardResume"]({ accountKey: "claude", workspaceId: "personal" }),
    ]) {
      const refused = yield* Effect.flip(attempt);
      assert.strictEqual(refused.code, "not_person");
    }
    assert.deepStrictEqual(calls, []);
    const person = rpcHandlers(Effect.succeed(true));
    yield* person["server.banneretUsageGuardSwitch"](switchInput("approve"));
    yield* person["server.banneretUsageGuardSwitch"](switchInput("decline"));
    yield* person["server.banneretUsageGuardSwitch"](switchInput("undo"));
    assert.deepStrictEqual(calls, ["approve", "decline", "undo"]);
  }).pipe(Effect.provideService(UsageGuard, guard)),
);
