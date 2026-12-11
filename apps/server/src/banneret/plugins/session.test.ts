// What a new agent session gets when the Hub cannot look up its thread's company servers or policy.
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { McpServer } from "effect/ai";

import { idleThreadProjection } from "../../mcp/McpToolAccess.testkit.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { personaPreapproved } from "../personas/toolAccess.ts";
import {
  breakFile,
  companyPolicy,
  environmentId,
  inThread,
  makeHub,
  shellOf,
} from "../sources/company.testkit.ts";
import { isUnchecked } from "../sources/ownCopies.ts";
import { put, workspacesFilePath } from "../Workspaces.ts";

const threadId = ThreadId.make("session-lookup");
const hub = makeHub(McpServer.McpServer)({ threadId, url: "https://mcp.fixture.test/mcp" });
const own = [
  ["mine", {}],
  ["t3-code", {}],
] as const;

/** Issues a session and checks it got a company's limits, with one line in the log. */
const expectFailedClosed = Effect.fn("Test.expectFailedClosed")(function* (
  issue: Effect.Success<typeof hub>["issue"],
) {
  const lines: string[] = [];
  const logger = Logger.make(({ message }) => void lines.push(JSON.stringify(message)));

  const plugins = (yield* issue.pipe(
    Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
  ))!;

  expect(plugins).toMatchObject({ companyOwned: true, companyWorkspace: true });
  expect(plugins.pluginOpenCode).toEqual({});
  expect(plugins.switchOffInOpenCode!(own, true)).toEqual(["mine"]);
  expect(plugins.switchOffInAntigravity!(own, own)).toEqual({
    servers: {},
    leaveOut: ["mine"],
    refuse: ["mine"],
  });
  expect(isUnchecked(threadId)).toBe(true);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("Could not look up a thread's company servers");
});

it.live.each(["workspaces", "company servers"] as const)(
  "fails closed and logs once when the Hub's %s file cannot be read",
  (file) =>
    inThread(
      threadId,
      Effect.gen(function* () {
        const { issue } = yield* hub;
        yield* breakFile(file);

        yield* expectFailedClosed(issue);
      }),
    ),
);

const unreadablePolicies = [
  { problem: "its feature policy cannot be parsed", state: { featurePolicy: null } },
  { problem: "its saved join cannot be read", state: { damagedJoin: true } },
];

it.live.each(unreadablePolicies)("fails closed and logs once when $problem", ({ state }) =>
  inThread(
    threadId,
    Effect.gen(function* () {
      const { issue } = yield* hub;
      yield* companyPolicy(state);

      yield* expectFailedClosed(issue);
    }),
  ),
);

it.live("keeps the person's servers when a readable policy turns plugins off", () =>
  inThread(
    threadId,
    Effect.gen(function* () {
      const { issue } = yield* hub;
      yield* companyPolicy({ featurePolicy: { plugins: { enabled: false } } });

      const plugins = (yield* issue)!;

      expect(plugins.companyOwned).toBe(true);
      expect(plugins.pluginOpenCode).toEqual({});
      expect(plugins.switchOffInOpenCode).toBeUndefined();
      expect(isUnchecked(threadId)).toBe(false);
    }),
  ),
);

it.live("lifts the limits at the next session once the policy can be read", () =>
  inThread(
    threadId,
    Effect.gen(function* () {
      const { issue } = yield* hub;
      yield* companyPolicy({ featurePolicy: null });
      yield* issue;
      yield* companyPolicy({});

      const plugins = (yield* issue)!;

      expect(isUnchecked(threadId)).toBe(false);
      expect(Object.keys(plugins.pluginOpenCode!)).toEqual(["co-fixture-gw"]);
    }),
  ),
);

it.live("lifts the limits at the next session once the lookup works again", () =>
  inThread(
    threadId,
    Effect.gen(function* () {
      const { issue, publish } = yield* hub;
      yield* breakFile("company servers");
      yield* issue;
      yield* publish(null);

      const plugins = (yield* issue)!;

      expect(isUnchecked(threadId)).toBe(false);
      expect(plugins.switchOffInOpenCode).toBeUndefined();
    }),
  ),
);

it.live.each([
  { problem: "only the orchestrator file is broken", damage: breakFile("orchestrators") },
  {
    problem: "a company's policy cannot be read",
    damage: companyPolicy({ featurePolicy: null, damagedJoin: true }),
  },
])("leaves a personal chat alone when $problem", ({ damage }) =>
  inThread(
    threadId,
    Effect.gen(function* () {
      const { issue } = yield* hub;
      yield* (yield* FileSystem.FileSystem).writeFileString(
        yield* workspacesFilePath,
        '{"workspaces":[]}',
      );
      yield* damage;

      const plugins = (yield* issue)!;

      expect(plugins).toMatchObject({ companyOwned: false, companyWorkspace: false });
      expect(plugins.switchOffInOpenCode).toBeUndefined();
      expect(plugins.switchOffInAntigravity).toBeUndefined();
      expect(isUnchecked(threadId)).toBe(false);
    }),
  ),
);

it.live("counts a thread two workspaces claim as company-owned", () =>
  inThread(
    threadId,
    Effect.gen(function* () {
      const { issue } = yield* hub;
      yield* put({
        workspaces: [
          {
            id: "solo-fixture",
            name: "Mine",
            kind: "solo",
            updatedAt: "2026-01-02T00:00:00Z",
            projectKeys: [`path:${environmentId}:/project`],
          },
        ],
      });

      const plugins = (yield* issue)!;

      expect(plugins).toMatchObject({ companyOwned: true, companyWorkspace: true });
      expect(isUnchecked(threadId)).toBe(false);
    }),
  ),
);

const persona = ThreadId.make("persona-chat-session");
const personaHub = makeHub(McpServer.McpServer)({
  threadId: persona,
  url: "https://mcp.fixture.test/mcp",
});

it.live("switches every server of the person's off for a persona thread", () =>
  inThread(
    persona,
    Effect.gen(function* () {
      const { issue } = yield* personaHub;

      const plugins = (yield* issue)!;

      expect(plugins).toMatchObject({ companyOwned: true, companyWorkspace: true });
      expect(plugins.pluginClaude).toEqual({});
      expect(plugins.switchOffInOpenCode!(own, true)).toEqual(["mine"]);
      expect(isUnchecked(persona)).toBe(true);
    }),
  ),
);

const child = ThreadId.make("thread:subagent:under-persona");
const childStore = Layer.mock(ProjectionStoreV2)({
  getThread: () =>
    Effect.sync(() => ({
      ...idleThreadProjection(shellOf(child)).thread,
      lineage: {
        parentThreadId: persona,
        relationshipToParent: "subagent" as const,
        rootThreadId: persona,
      },
    })),
});

it.live("holds a thread under a persona chat to its limits when it opens its own session", () =>
  inThread(
    child,
    Effect.gen(function* () {
      expect(personaPreapproved(child)).toBeUndefined();
      const { issue } = yield* makeHub(McpServer.McpServer)({
        threadId: child,
        url: "https://mcp.fixture.test/mcp",
      });

      const plugins = (yield* issue)!;

      expect(plugins).toMatchObject({ companyOwned: true, companyWorkspace: true });
      expect(plugins.pluginClaude).toEqual({});
      expect(isUnchecked(child)).toBe(true);
      expect(personaPreapproved(child)).toEqual([
        "mcp__t3-code__send_to_user",
        "mcp__t3-code__tool_search",
      ]);
    }).pipe(Effect.provide(childStore)),
  ),
);
