import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

import { Features } from "../Features.ts";
import { DirectoryProjects } from "./DirectoryProjects.ts";
import { requireUnlockedHistory } from "./mcpTextAccess.ts";

const rows = (...types: Parameters<typeof requireUnlockedHistory>[0][number]["item"]["type"][]) =>
  types.map((type) => ({ sourceThreadId: "thread", item: { type } }));

const read = (page: ReturnType<typeof rows>, hostUnlocked: boolean, folder?: string) =>
  requireUnlockedHistory(page, () => Effect.succeed(folder)).pipe(
    Effect.as("shown"),
    Effect.catch((error) => Effect.succeed(error.code)),
    Effect.provideService(Features, {
      ...Features.defaultValue(),
      hostAllows: () => Effect.succeed(hostUnlocked),
    }),
    Effect.provideService(DirectoryProjects, {
      owners: () => Effect.succeed({ ownersFor: () => new Set<never>(), roots: [] }),
    }),
  );

const companyMachine = Effect.acquireRelease(
  Effect.sync(() => vi.stubEnv("BANNERET_POOL_HOST_ID", "pool-host-1")),
  () => Effect.sync(() => vi.unstubAllEnvs()),
);

it.effect("refuses a whole page of history that holds file text while the company locks it", () =>
  Effect.gen(function* () {
    yield* companyMachine;
    for (const type of [
      "file_change",
      "command_execution",
      "file_search",
      "dynamic_tool",
    ] as const) {
      const page = rows("user_message", type, "assistant_message");
      assert.strictEqual(yield* read(page, false, "/work/project"), "company_locked", type);
      assert.strictEqual(yield* read(page, false), "company_locked", `${type} without a folder`);
      assert.strictEqual(yield* read(page, true, "/work/project"), "shown", type);
      assert.strictEqual(yield* read(page, true), "shown", `${type} without a folder`);
    }
  }).pipe(Effect.scoped),
);

it.effect("leaves what a person or an agent wrote readable", () =>
  Effect.gen(function* () {
    yield* companyMachine;
    const page = rows("user_message", "assistant_message", "proposed_plan", "error", "checkpoint");
    assert.strictEqual(yield* read(page, false, "/work/project"), "shown");
  }).pipe(Effect.scoped),
);

it.effect("changes nothing on a person's own machine", () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* read(rows("command_execution"), false), "shown");
  }),
);
