// What a new agent session gets when the Hub cannot look up its thread's company servers.
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Logger from "effect/Logger";
import { McpServer } from "effect/ai";

import { breakFile, environmentId, inThread, makeHub } from "../sources/company.testkit.ts";
import { isUnchecked } from "../sources/ownCopies.ts";
import { put, workspacesFilePath } from "../Workspaces.ts";

const threadId = ThreadId.make("session-lookup");
const hub = makeHub(McpServer.McpServer)({ threadId, url: "https://mcp.fixture.test/mcp" });
const own = [
  ["mine", {}],
  ["t3-code", {}],
] as const;

it.live.each(["workspaces", "company servers"] as const)(
  "fails closed and logs once when the Hub's %s file cannot be read",
  (file) =>
    inThread(
      threadId,
      Effect.gen(function* () {
        const { issue } = yield* hub;
        yield* breakFile(file);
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

it.live("leaves a personal chat alone when only the orchestrator file is broken", () =>
  inThread(
    threadId,
    Effect.gen(function* () {
      const { issue } = yield* hub;
      yield* (yield* FileSystem.FileSystem).writeFileString(
        yield* workspacesFilePath,
        '{"workspaces":[]}',
      );
      yield* breakFile("orchestrators");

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
