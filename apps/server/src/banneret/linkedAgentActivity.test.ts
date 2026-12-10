import { expect, it } from "@effect/vitest";
import {
  activeAgentThread,
  BANNERET_RELAY_FEED_WS_METHODS,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { linkedAgentActivityPath } from "./httpDispatchCatalog.ts";
import { visibleLinkedAgentThread } from "./activeAgentThreads.ts";
import {
  LinkedAgentActivity,
  linkedAgentActivityHandlers,
  makeLinkedAgentActivity,
} from "./linkedAgentActivity.ts";
import * as Deferred from "effect/Deferred";

it("uses the active run even when the latest turn is queued, and stops when the run ends", () => {
  const shell = liveThreadShell(ThreadId.make("orchestrator"));
  const preparing = {
    ...shell,
    status: "queued" as const,
    activityRunStatus: "preparing" as const,
  };
  expect(activeAgentThread(preparing)?.state).toBe("working");
  expect(
    activeAgentThread({ ...shell, activeRunId: null, activityRunStatus: "waiting" })?.state,
  ).toBe("waiting");
  expect(activeAgentThread({ ...shell, activeRunId: null, status: "queued" })).toBeNull();
  expect(activeAgentThread({ ...shell, activeRunId: null, status: "completed" })).toBeNull();
});

it("keeps bearer-only activity scoped to the threads the link started", () => {
  const running = liveThreadShell(ThreadId.make("orchestrator"));
  const privateSetup = liveThreadShell(ThreadId.make("recipe-setup-private"));
  const sessionId = "link";
  const owned = { ...running, linkOrigin: { sessionId, label: "Linked host" } };
  const unassigned = new Set<string>();
  expect(visibleLinkedAgentThread(running, sessionId, true, unassigned)?.threadId).toBe(running.id);
  expect(visibleLinkedAgentThread(running, sessionId, false, unassigned)).toBeNull();
  expect(visibleLinkedAgentThread(owned, sessionId, false, unassigned)?.threadId).toBe(owned.id);
  expect(visibleLinkedAgentThread(privateSetup, sessionId, true, unassigned)).toBeNull();
});

it.effect("shares one sample across subscribers and retains an unreachable host without runs", () =>
  Effect.gen(function* () {
    const hosts = ["builder", "orchestrator", "unavailable"].map((id) => EnvironmentId.make(id));
    const seen: EnvironmentId[] = [];
    const peers = Layer.mock(PeerLinks)({
      enabled: Effect.succeed(true),
      names: Effect.succeed(
        hosts.map((environmentId) => ({ environmentId, label: environmentId })),
      ),
      resolve: (environmentId) => {
        const url = `https://${environmentId}.example.test`;
        return Effect.succeed({
          link: {
            environmentId,
            label: environmentId,
            urls: [url],
            access: "full-access",
            linkedAt: DateTime.makeUnsafe(0),
            expiresAt: DateTime.makeUnsafe(60_000),
            lastReachedAt: null,
            lastError: null,
          },
          url,
          token: "test-link-bearer",
          capabilities: { repositoryIdentity: false },
        });
      },
    });
    const http = HttpClient.make((request, url) => {
      const environmentId = EnvironmentId.make(url.hostname.split(".")[0]!);
      seen.push(environmentId);
      expect(url.pathname).toBe(linkedAgentActivityPath);
      expect(request.headers.authorization).toBe("Bearer test-link-bearer");
      const response =
        environmentId === "unavailable"
          ? new Response(null, { status: 403 })
          : Response.json({
              threads: [
                { threadId: environmentId, title: environmentId, issues: [], state: "working" },
              ],
            });
      return Effect.succeed(HttpClientResponse.fromWeb(request, response));
    });
    const read = (person: boolean) =>
      Effect.gen(function* () {
        const handlers = yield* linkedAgentActivityHandlers(Effect.succeed(person));
        return handlers[BANNERET_RELAY_FEED_WS_METHODS.linkedAgentActivity]();
      });
    const shared = yield* makeLinkedAgentActivity.pipe(
      Effect.provide(peers),
      Effect.provideService(HttpClient.HttpClient, http),
    );
    const subscribe = (person: boolean) =>
      read(person).pipe(Effect.provideService(LinkedAgentActivity, shared));
    expect((yield* Stream.runHead(yield* subscribe(false))).valueOrUndefined).toEqual([]);
    expect(seen).toEqual([]);
    const first = yield* Deferred.make<ReadonlyArray<string>>();
    yield* Stream.runForEach(yield* subscribe(true), (snapshot) =>
      Deferred.succeed(
        first,
        snapshot.map(({ environmentId }) => environmentId),
      ).pipe(Effect.andThen(Effect.never)),
    ).pipe(Effect.forkScoped);
    expect(yield* Deferred.await(first)).toEqual(hosts);
    const second = (yield* Stream.runHead(yield* subscribe(true))).valueOrUndefined;
    expect(second?.map(({ threads }) => threads.length)).toEqual([1, 1, 0]);
    expect(seen.toSorted()).toEqual(hosts.toSorted());
  }),
);
