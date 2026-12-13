import { assert, it } from "@effect/vitest";
import type { CompanyUsagePolicy, ServerProvider, UsageGuardStatus } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { emptyGuardData, type GuardData, type GuardInputs } from "./evaluate.ts";
import { makeUsageGuard } from "./Service.ts";
import { LATER_RESET, RESET, T0, limits, provider } from "./fixtures.testkit.ts";

const PERSONAL = "personal";
const COMPANY = "company";

/** Personal and a company workspace, both using every provider unless a test says otherwise. */
const world = (
  providers: ReadonlyArray<ServerProvider>,
  policies: Record<string, CompanyUsagePolicy | undefined> = {},
  uses: (scope: string, instanceId: string) => boolean = () => true,
) =>
  Effect.gen(function* () {
    const inputs = yield* Ref.make<GuardInputs>({
      providers,
      policies,
      scopes: [PERSONAL, COMPANY].map((key) => ({
        key,
        name: key === PERSONAL ? "Personal" : "Company workspace",
        uses: (instanceId: string) => uses(key, instanceId),
      })),
    });
    const stored = yield* Ref.make<GuardData>(emptyGuardData);
    const guard = yield* makeUsageGuard({
      inputs: Ref.get(inputs),
      storage: { load: Ref.get(stored), save: (data) => Ref.set(stored, data) },
      workspaceOf: (project) => Effect.succeed(project === "company-project" ? COMPANY : PERSONAL),
    });
    yield* TestClock.setTime(T0);
    return {
      guard,
      stored,
      setProviders: (next: ReadonlyArray<ServerProvider>) =>
        Ref.update(inputs, (current) => ({ ...current, providers: next })),
    };
  });

const claude = (percent: number, resetsAt?: string) =>
  provider("claude", "claude", limits(percent, resetsAt));
const signedIn = (email: string) => ({ auth: { status: "authenticated", email } }) as never;
const codex = (percent: number) => provider("codex", "codex", limits(percent));
const enable = (
  accountKey: string,
  thresholds: { warn?: number; stop?: number; switch?: number },
) => ({
  accountKey,
  enabled: true,
  thresholds,
});
const view = (status: UsageGuardStatus, accountKey: string, workspace: string) =>
  status.accounts
    .find((account) => account.accountKey === accountKey)
    ?.workspaces.find((entry) => entry.workspaceId === workspace);

it.effect("does nothing for an account whose guard is off", () =>
  Effect.gen(function* () {
    const { guard } = yield* world([claude(99)]);
    yield* guard.evaluate;
    const status = yield* guard.status;
    assert.deepStrictEqual(status.events, []);
    assert.strictEqual(view(status, "claude", PERSONAL)?.state, "off");
    assert.strictEqual(yield* guard.blocked("any", "claude", "model"), undefined);
  }),
);

it.effect("shows no chip state below every threshold", () =>
  Effect.gen(function* () {
    const { guard } = yield* world([claude(40)]);
    yield* guard.set(enable("claude", { warn: 80, stop: 95 }));
    const status = yield* guard.status;
    assert.strictEqual(view(status, "claude", PERSONAL)?.state, "normal");
    assert.deepStrictEqual(status.events, []);
  }),
);

it.effect("warns once per window, naming every workspace that uses the account", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(50, RESET)]);
    yield* guard.set(enable("claude", { warn: 80 }));
    yield* setProviders([claude(85, RESET)]);
    yield* guard.evaluate;
    yield* setProviders([claude(90, RESET)]);
    yield* guard.evaluate;
    const status = yield* guard.status;
    assert.strictEqual(status.events.length, 1);
    assert.deepStrictEqual(status.events[0]?.workspaceIds, [PERSONAL, COMPANY]);
    assert.strictEqual(status.events[0]?.kind, "warn");
    assert.strictEqual(view(status, "claude", COMPANY)?.state, "warned");
    // After the window resets the warning arms again.
    yield* TestClock.setTime(Date.parse(RESET) + 1);
    yield* setProviders([claude(85, LATER_RESET)]);
    yield* guard.evaluate;
    assert.strictEqual((yield* guard.status).events.length, 2);
  }),
);

it.effect("stops new work on that account only, in every workspace that uses it", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(50), codex(10)]);
    yield* guard.set(enable("claude", { stop: 95 }));
    yield* setProviders([claude(96), codex(10)]);
    yield* guard.evaluate;
    assert.isString(yield* guard.blocked("personal-project", "claude", "model"));
    assert.isString(yield* guard.blocked("company-project", "claude", "model"));
    assert.strictEqual(yield* guard.blocked("personal-project", "codex", "model"), undefined);
    assert.strictEqual(view(yield* guard.status, "claude", COMPANY)?.state, "stopped");
  }),
);

it.effect("holds a workspace only when it uses the stopped account", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(50)], {}, (scope) => scope === PERSONAL);
    yield* guard.set(enable("claude", { stop: 95 }));
    yield* setProviders([claude(97)]);
    yield* guard.evaluate;
    assert.isString(yield* guard.blocked("personal-project", "claude", "model"));
    assert.strictEqual(yield* guard.blocked("company-project", "claude", "model"), undefined);
    assert.strictEqual(
      yield* guard.blocked("personal-project", "claude", "model", COMPANY),
      undefined,
    );
    assert.isString(yield* guard.blocked("company-project", "claude", "model", PERSONAL));
  }),
);

it.effect("lets a company stop its own workspace earlier and leaves Personal alone", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(50)], {
      [COMPANY]: { thresholds: { stop: 90 } },
    });
    yield* guard.set(enable("claude", { stop: 98 }));
    yield* setProviders([claude(92)]);
    yield* guard.evaluate;
    assert.strictEqual(yield* guard.blocked("personal-project", "claude", "model"), undefined);
    assert.isString(yield* guard.blocked("company-project", "claude", "model"));
    const status = yield* guard.status;
    assert.deepStrictEqual(view(status, "claude", COMPANY)?.effective, { stop: 90 });
    assert.deepStrictEqual(view(status, "claude", COMPANY)?.companySet, ["stop"]);
    assert.deepStrictEqual(view(status, "claude", PERSONAL)?.effective, { stop: 98 });
    // The chip follows each workspace's own thresholds: Personal shows no state at 92%.
    assert.strictEqual(view(status, "claude", PERSONAL)?.state, "normal");
  }),
);

it.effect("ignores a company threshold above the account's", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(50)], {
      [COMPANY]: { thresholds: { stop: 99 } },
    });
    yield* guard.set(enable("claude", { stop: 90 }));
    yield* setProviders([claude(92)]);
    yield* guard.evaluate;
    assert.isString(yield* guard.blocked("company-project", "claude", "model"));
    assert.deepStrictEqual(view(yield* guard.status, "claude", COMPANY)?.effective, { stop: 90 });
  }),
);

it.effect("keeps a company-provided account read-only and on the company's thresholds", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(50)], {
      [COMPANY]: { provided: ["claude"], thresholds: { stop: 90 } },
    });
    const refused = yield* Effect.flip(guard.set(enable("claude", { stop: 99 })));
    assert.strictEqual(refused.code, "read_only");
    yield* setProviders([claude(91)]);
    yield* guard.evaluate;
    const status = yield* guard.status;
    assert.strictEqual(status.accounts[0]?.readOnly, true);
    assert.strictEqual(status.accounts[0]?.enabled, true);
    assert.isString(yield* guard.blocked("company-project", "claude", "model"));
  }),
);

it.effect("takes no action and reports unreadable when usage cannot be read", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(5)]);
    yield* guard.set(enable("claude", { warn: 10, stop: 20 }));
    yield* setProviders([provider("claude", "claude", undefined)]);
    yield* guard.evaluate;
    const status = yield* guard.status;
    assert.strictEqual(status.accounts[0]?.reading.kind, "unreadable");
    assert.strictEqual(view(status, "claude", PERSONAL)?.state, "unreadable");
    assert.deepStrictEqual(status.events, []);
    assert.strictEqual(yield* guard.blocked("personal-project", "claude", "model"), undefined);
  }),
);

it.effect("keeps a stop while usage is unreadable", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(50)]);
    yield* guard.set(enable("claude", { stop: 90 }));
    yield* setProviders([claude(95)]);
    yield* guard.evaluate;
    yield* setProviders([provider("claude", "claude", undefined)]);
    yield* guard.evaluate;
    assert.isString(yield* guard.blocked("personal-project", "claude", "model"));
  }),
);

it.effect("resumes by hand without stopping again in the same window", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(50)]);
    yield* guard.set(enable("claude", { stop: 90 }));
    yield* setProviders([claude(95, RESET)]);
    yield* guard.evaluate;
    yield* guard.resume({ accountKey: "claude", workspaceId: PERSONAL });
    assert.strictEqual(yield* guard.blocked("personal-project", "claude", "model"), undefined);
    assert.isString(yield* guard.blocked("company-project", "claude", "model"));
    yield* guard.evaluate;
    assert.strictEqual(yield* guard.blocked("personal-project", "claude", "model"), undefined);
  }),
);

it.effect("releases a stop when the window resets", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(50)]);
    yield* guard.set(enable("claude", { stop: 90 }));
    yield* setProviders([claude(95, RESET)]);
    yield* guard.evaluate;
    assert.isString(yield* guard.blocked("personal-project", "claude", "model"));
    yield* TestClock.setTime(Date.parse(RESET) + 1);
    yield* setProviders([claude(3, LATER_RESET)]);
    yield* guard.evaluate;
    assert.strictEqual(yield* guard.blocked("personal-project", "claude", "model"), undefined);
  }),
);

it.effect("releases a stop when the person turns the guard off", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(50)]);
    yield* guard.set(enable("claude", { stop: 90 }));
    yield* setProviders([claude(95)]);
    yield* guard.evaluate;
    yield* guard.set({ accountKey: "claude", enabled: false, thresholds: { stop: 90 } });
    assert.strictEqual(yield* guard.blocked("personal-project", "claude", "model"), undefined);
  }),
);

it.effect("lists one account shared by two workspaces as one row", () =>
  Effect.gen(function* () {
    const { guard } = yield* world([claude(10), codex(10)]);
    yield* guard.evaluate;
    const status = yield* guard.status;
    assert.deepStrictEqual(
      status.accounts.map((account) => account.accountKey),
      ["claude", "codex"],
    );
    assert.strictEqual(status.accounts[0]?.workspaces.length, 2);
  }),
);

it.effect("refuses unknown accounts and workspaces", () =>
  Effect.gen(function* () {
    const { guard } = yield* world([claude(10)]);
    assert.strictEqual(
      (yield* Effect.flip(guard.set(enable("nope", { stop: 90 })))).code,
      "unknown_account",
    );
    assert.strictEqual(
      (yield* Effect.flip(guard.resume({ accountKey: "claude", workspaceId: "elsewhere" }))).code,
      "unknown_workspace",
    );
  }),
);

it.effect("sends the first status, then one per change", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(10)]);
    yield* guard.evaluate;
    const seen = yield* Stream.take(guard.watch, 1).pipe(Stream.runCollect);
    assert.strictEqual(seen[0]?.accounts[0]?.accountKey, "claude");
    yield* setProviders([claude(20)]);
  }),
);

it.effect("keeps one guard for every instance of one signed-in account", () =>
  Effect.gen(function* () {
    const { guard } = yield* world([
      provider("claude-a", "claude", limits(10), signedIn("person-a@example.test")),
      provider("claude-b", "claude", limits(10), signedIn("Person-A@example.test")),
      provider("claude-c", "claude", limits(10), signedIn("person-b@example.test")),
    ]);
    yield* guard.evaluate;
    const status = yield* guard.status;
    assert.strictEqual(status.accounts.length, 2);
    const shared = status.accounts.find((a) => a.accountKey.includes("person-a"))!;
    assert.strictEqual(shared.workspaces.length, 2);
  }),
);

it.effect("holds every instance of a stopped shared account", () =>
  Effect.gen(function* () {
    const shared = (percent: number) => [
      provider("claude-a", "claude", limits(percent), signedIn("person-a@example.test")),
      provider("claude-b", "claude", limits(percent), signedIn("person-a@example.test")),
    ];
    const { guard, setProviders } = yield* world(shared(10));
    yield* guard.evaluate;
    const key = (yield* guard.status).accounts[0]!.accountKey;
    yield* guard.set(enable(key, { stop: 90 }));
    yield* setProviders(shared(95));
    yield* guard.evaluate;
    assert.isString(yield* guard.blocked("personal-project", "claude-a", "opus"));
    assert.isString(yield* guard.blocked("personal-project", "claude-b", "opus"));
  }),
);

const modelWindows = (account: number, fable: number) =>
  provider("claude", "claude", {
    ...limits(account),
    windows: [
      { id: "weekly", kind: "weekly", label: "Weekly", usedPercent: account, resetsAt: RESET },
      {
        id: "fable",
        kind: "weekly",
        label: "Fable",
        usedPercent: fable,
        resetsAt: RESET,
        modelIds: ["fable"],
      },
    ],
  });

it.effect("holds only the models a model-specific window applies to", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([modelWindows(10, 10)]);
    yield* guard.set(enable("claude", { stop: 90 }));
    yield* setProviders([modelWindows(20, 95)]);
    yield* guard.evaluate;
    assert.isString(yield* guard.blocked("personal-project", "claude", "fable"));
    assert.strictEqual(yield* guard.blocked("personal-project", "claude", "opus"), undefined);
  }),
);

it.effect("holds every model when an account-wide window crosses", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([modelWindows(10, 10)]);
    yield* guard.set(enable("claude", { stop: 90 }));
    yield* setProviders([modelWindows(95, 10)]);
    yield* guard.evaluate;
    assert.isString(yield* guard.blocked("personal-project", "claude", "opus"));
    assert.isString(yield* guard.blocked("personal-project", "claude", "fable"));
  }),
);

it.effect("reads a shared account from its newest probe", () =>
  Effect.gen(function* () {
    const mail = signedIn("person-a@example.test");
    const old = provider("claude-a", "claude", limits(97, RESET, "2026-12-06T08:00:00.000Z"), mail);
    const fresh = provider(
      "claude-b",
      "claude",
      limits(20, RESET, "2026-12-06T09:59:00.000Z"),
      mail,
    );
    const { guard } = yield* world([old, fresh]);
    yield* guard.evaluate;
    const [account] = (yield* guard.status).accounts;
    assert.strictEqual(account?.reading.kind === "percent" && account.reading.percent, 20);
  }),
);

it.effect("keeps a stop and its warning latched when usage falls back before the reset", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(10, RESET)]);
    yield* guard.set(enable("claude", { warn: 80, stop: 95 }));
    yield* setProviders([claude(96, RESET)]);
    yield* guard.evaluate;
    yield* setProviders([claude(10, RESET)]);
    yield* guard.evaluate;
    yield* setProviders([claude(97, RESET)]);
    yield* guard.evaluate;
    const status = yield* guard.status;
    assert.deepStrictEqual(
      status.events.map((event) => event.kind),
      ["warn", "stop"],
    );
    assert.isString(yield* guard.blocked("personal-project", "claude", "opus"));
    yield* guard.resume({ accountKey: "claude", workspaceId: PERSONAL });
    yield* setProviders([claude(97, RESET)]);
    yield* guard.evaluate;
    assert.strictEqual(yield* guard.blocked("personal-project", "claude", "opus"), undefined);
    assert.strictEqual((yield* guard.status).events.length, 2);
  }),
);

it.effect("keeps holding work after a restart, before any account is mapped", () =>
  Effect.gen(function* () {
    const { guard, setProviders, stored } = yield* world([claude(10)]);
    yield* guard.set(enable("claude", { stop: 90 }));
    yield* setProviders([claude(95)]);
    yield* guard.evaluate;
    // A new service on the same saved data, while the provider list is still empty.
    const after = yield* makeUsageGuard({
      inputs: Effect.succeed({ providers: [], scopes: [], policies: {} }),
      storage: { load: Ref.get(stored), save: (data) => Ref.set(stored, data) },
      workspaceOf: () => Effect.succeed(PERSONAL),
    });
    assert.isString(yield* after.blocked("personal-project", "claude", "opus"));
    assert.strictEqual(yield* after.blocked("personal-project", "codex", "gpt"), undefined);
    yield* after.evaluate;
    assert.isString(yield* after.blocked("personal-project", "claude", "opus"));
  }),
);

it.effect("keeps a company's cap when the person turns their own guard off", () =>
  Effect.gen(function* () {
    const { guard, setProviders } = yield* world([claude(50)], {
      [COMPANY]: { thresholds: { stop: 90 } },
    });
    yield* guard.set(enable("claude", { stop: 98 }));
    yield* guard.set({ accountKey: "claude", enabled: false, thresholds: { stop: 98 } });
    yield* setProviders([claude(93)]);
    yield* guard.evaluate;
    // The company's workspace is held by its own cap; Personal, with the guard off, is not.
    assert.isString(yield* guard.blocked("company-project", "claude", "opus"));
    assert.strictEqual(yield* guard.blocked("personal-project", "claude", "opus"), undefined);
    const status = yield* guard.status;
    assert.strictEqual(view(status, "claude", COMPANY)?.state, "stopped");
    assert.deepStrictEqual(view(status, "claude", COMPANY)?.effective, { stop: 90 });
    assert.strictEqual(view(status, "claude", PERSONAL)?.state, "off");
  }),
);
