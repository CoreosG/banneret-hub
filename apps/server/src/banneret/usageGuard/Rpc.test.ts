import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { UsageGuard } from "./Guard.ts";
import { rpcHandlers, statusFor } from "./Service.ts";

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
  threadId: "thread",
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

const full = {
  accounts: [
    {
      accountKey: "claude:person-a",
      driver: "claude",
      label: "Claude · person-a",
      enabled: true,
      thresholds: { stop: 90 },
      readOnly: false,
      reading: { kind: "percent" as const, percent: 40, checkedAt: "2026-12-06T10:00:00.000Z" },
      workspaces: [
        {
          workspaceId: "company",
          name: "Company workspace",
          state: "warned" as const,
          effective: { stop: 90 },
          companySet: [],
        },
      ],
    },
  ],
  workspaces: [
    {
      workspaceId: "company",
      fallbacks: [],
      options: {
        runningChats: false,
        orchestrator: false,
        switchBack: false,
        withoutAsking: false,
      },
    },
  ],
  events: [
    {
      id: "e1",
      kind: "warn" as const,
      accountKey: "claude:person-a",
      percent: 80,
      workspaceIds: ["company"],
      at: "2026-12-06T10:00:00.000Z",
    },
  ],
  person: false,
};

it("sends a verified person the whole status, and anyone else readings with no workspace detail", () => {
  assert.deepStrictEqual(statusFor(full, true), { ...full, person: true });
  const other = statusFor(full, false);
  assert.strictEqual(other.person, false);
  assert.deepStrictEqual(other.workspaces, []);
  assert.deepStrictEqual(other.events, []);
  assert.deepStrictEqual(other.accounts[0]!.workspaces, []);
  assert.strictEqual(other.accounts[0]!.reading.kind, "percent");
  assert.deepStrictEqual(other.accounts[0]!.thresholds, { stop: 90 });
  assert.notInclude(JSON.stringify(other), "Company workspace");
});

it.effect("refreshes an open feed after a device is confirmed without a usage change", () =>
  Effect.gen(function* () {
    const verified = yield* Ref.make(false);
    const initial = yield* Deferred.make<void>();
    const handlers = rpcHandlers(Ref.get(verified));
    const seen = yield* handlers["server.banneretUsageGuardWatch"]().pipe(
      Stream.tap(() => Deferred.succeed(initial, undefined)),
      Stream.take(2),
      Stream.runCollect,
      Effect.provideService(UsageGuard, {
        ...guard,
        status: Effect.succeed(full),
        watch: Stream.concat(Stream.succeed(full), Stream.never),
      }),
      Effect.forkScoped,
    );
    yield* Deferred.await(initial);
    yield* TestClock.adjust("5 seconds");
    yield* Ref.set(verified, true);
    yield* TestClock.adjust("5 seconds");
    const statuses = yield* Fiber.join(seen);
    assert.deepStrictEqual(statuses, [statusFor(full, false), statusFor(full, true)]);
  }),
);
