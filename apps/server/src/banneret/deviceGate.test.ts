import { it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId, WsRpcGroup } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpServerResponse } from "effect/http";
import * as RpcSchema from "effect/rpc/RpcSchema";
import { describe, expect } from "vite-plus/test";

import {
  onlySetupOwnerShell,
  onlySetupOwnerSnapshot,
  visibleProjects,
  withSetupOwner,
} from "./chat/recipeSetupPrivacy.ts";
import { folderWithheld, namedPlaces, UnconfirmedCaller, withoutCachedRows } from "./deviceGate.ts";
import { deviceFilteredRoutes, withDeviceHttpGate } from "./deviceGateHttp.ts";
import {
  deviceAlwaysOpen,
  deviceFilteredLists,
  deviceOpenUnnamed,
  installDeviceGate,
} from "./deviceGateWs.ts";
import { anyPlaceAsks } from "./plugins/approvals.ts";
import {
  notifyWorkspacePolicyChanged,
  WorkspacePolicySource,
  type WorkspacePolicyTarget,
} from "./workspacePolicy.ts";

/** One company workspace that asks for device confirmation; everything else is the person's own. */
const company = (target: WorkspacePolicyTarget) =>
  target.anyWorkspace ||
  target.threadId === "company-thread" ||
  target.projectId === "company-project" ||
  target.workspaceId === "company" ||
  target.relayOrigin === "https://company.example"
    ? { deviceConfirmation: true }
    : undefined;
const withCompany = Effect.provideService(WorkspacePolicySource, company);
const noCompany = Effect.provideService(WorkspacePolicySource, () => undefined);
const asUnconfirmed = Effect.provideService(UnconfirmedCaller, Effect.succeed(true));
const asConfirmed = Effect.provideService(UnconfirmedCaller, Effect.succeed(false));

const folders = [
  { path: "/work/company", target: { projectId: "company-project" } },
  { path: "/home/me/notes", target: { projectId: "personal-project" } },
];

const methods = [...WsRpcGroup.requests.entries()].map(([method, rpc]) => ({
  method,
  streams: RpcSchema.isStreamSchema(rpc.successSchema),
}));

type Result = "data" | "refused" | "silent";

/** Calls one handler of a table that would answer anything, through the gate. */
const call = (method: string, input: unknown, unconfirmed = true) => {
  const { streams } = methods.find((entry) => entry.method === method)!;
  const handlers: Record<string, (input: unknown) => unknown> = {
    [method]: () => (streams ? Stream.make("data") : Effect.succeed("data")),
  };
  installDeviceGate(handlers, Effect.succeed(unconfirmed), Effect.succeed(folders), "studio");
  const response = handlers[method]!(input) as
    | Effect.Effect<string, { readonly code?: string }>
    | Stream.Stream<string, { readonly code?: string }>;
  const answered = Stream.isStream(response)
    ? Stream.runHead(response).pipe(Effect.map(Option.getOrElse(() => "silent")))
    : response;
  return answered.pipe(
    // Only a feed the gate silenced never answers.
    Effect.timeoutOption("20 millis"),
    Effect.map(Option.getOrElse(() => "silent")),
    Effect.catch((error) => Effect.succeed(error.code === "device_unconfirmed" ? "refused" : "?")),
    Effect.map((result) => result as Result),
  );
};

describe("every WebSocket handler, for a device nobody has confirmed", () => {
  const names = [
    { threadId: "company-thread" },
    { projectId: "company-project" },
    { threadIds: ["personal-thread", "company-thread"] },
    { command: { type: "message.dispatch", threadId: "company-thread" } },
    { cwd: "/work/company/src" },
  ];

  it.live.each(methods)("$method gives nothing company-owned", ({ method, streams }) =>
    Effect.gen(function* () {
      const open = deviceAlwaysOpen.has(method);
      for (const input of names)
        expect([input, yield* call(method, input)]).toEqual([input, open ? "data" : "refused"]);
      // Naming nothing could mean everything, so only a listed handler answers.
      const listed = open || deviceOpenUnnamed.has(method) || deviceFilteredLists.has(method);
      expect(yield* call(method, {})).toBe(listed ? "data" : streams ? "silent" : "refused");
    }).pipe(withCompany),
  );

  it.live.each(methods)("$method serves the person's own thread", ({ method }) =>
    Effect.gen(function* () {
      expect(yield* call(method, { threadId: "personal-thread" })).toBe("data");
      expect(yield* call(method, { cwd: "/home/me/notes" })).toBe("data");
    }).pipe(withCompany),
  );

  it.live.each(methods)("$method is untouched for a confirmed device", ({ method }) =>
    Effect.gen(function* () {
      expect(yield* call(method, { threadId: "company-thread" }, false)).toBe("data");
      expect(yield* call(method, {}, false)).toBe("data");
    }).pipe(withCompany),
  );

  it.live.each(methods)("$method is untouched when no company asks", ({ method }) =>
    Effect.gen(function* () {
      expect(yield* call(method, { threadId: "company-thread" })).toBe("data");
      expect(yield* call(method, {})).toBe("data");
    }).pipe(noCompany),
  );

  it("lists only handlers that exist, each once", () => {
    const listed = [...deviceAlwaysOpen, ...deviceFilteredLists, ...deviceOpenUnnamed];
    expect(listed.filter((method) => !WsRpcGroup.requests.has(method as never))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it.live("opens no asset or folder that could be company work", () =>
    Effect.gen(function* () {
      const asset = (resource: object) => call("assets.createUrl", { resource });
      expect(yield* asset({ _tag: "attachment", attachmentId: "a" })).toBe("data");
      expect(yield* asset({ _tag: "workspace-file", threadId: "company-thread" })).toBe("refused");
      for (const cwd of ["/work", "/etc", "/home/me/notes/../../../work/company"])
        expect([cwd, yield* call("projects.readFile", { cwd })]).toEqual([cwd, "refused"]);
    }).pipe(withCompany),
  );
});

it.effect("a folder holding company work is withheld with it", () =>
  Effect.gen(function* () {
    const nested = [...folders, { path: "/home/me", target: { projectId: "personal-project" } }];
    const inside = { path: "/home/me/job", target: { projectId: "company-project" } };
    expect(yield* folderWithheld("/home/me/notes", folders)).toBe(false);
    expect(yield* folderWithheld("/home/me", [...nested, inside])).toBe(true);
  }).pipe(withCompany),
);

it.effect("a linked machine's batch hides no company thread", () =>
  Effect.gen(function* () {
    const asks = (args: unknown) => anyPlaceAsks(args, EnvironmentId.make("box"));
    expect(yield* asks({ threadIds: ["personal-thread", "company-thread"] })).toBe(true);
    expect(yield* asks({ items: [{ threadId: "company-thread" }] })).toBe(true);
    expect(yield* asks({ threadId: "personal-thread" })).toBe(false);
  }).pipe(withCompany),
);

it.effect("reading another project's files needs that project, not only the asking thread", () =>
  Effect.gen(function* () {
    const read = (projectId: string) =>
      call("memory.providerFiles", { kind: "read", threadId: "personal-thread", projectId });
    expect(yield* read("company-project")).toBe("refused");
    expect(yield* read("personal-project")).toBe("data");
  }).pipe(
    // As the real resolver does, a thread that exists answers for itself, whatever sits beside it.
    Effect.provideService(WorkspacePolicySource, (target) =>
      company(target.threadId === "personal-thread" ? { threadId: target.threadId } : target),
    ),
  ),
);

it("finds what a call names at any depth", () => {
  expect(namedPlaces({ threadId: "new", projectId: "p" })).toEqual([
    { threadId: "new", projectId: "p" },
    { projectId: "p" },
  ]);
  expect(
    namedPlaces({ scope: { sourceThreadId: "a" }, targets: [{ projectId: "b" }], cwd: "/c" }),
  ).toEqual([{ threadId: "a" }, { projectId: "b" }, { folder: "/c" }]);
});

const thread = (id: string, projectId: string) => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make(projectId),
});
const own = thread("personal-thread", "personal-project");
const work = thread("company-thread", "company-project");
const projects = [{ id: own.projectId }, { id: work.projectId }];
const snapshot = { projects, threads: [own, work], archivedThreads: [work, own] };
const stranger = withSetupOwner(Effect.succeed(false));

describe("every thread list, for a device nobody has confirmed", () => {
  const items = [
    { kind: "snapshot", snapshot },
    { kind: "thread.updated", sequence: 1, thread: work },
    { kind: "thread.patched", sequence: 2, threadId: work.id, patch: {} },
    { kind: "project.updated", sequence: 3, project: projects[1] },
    { kind: "thread.updated", sequence: 4, thread: own },
  ] as never[];
  const shell = onlySetupOwnerShell(Stream.fromIterable(items), Effect.succeed(false)).pipe(
    Stream.runCollect,
  );

  it.effect("the live thread list carries only the person's own work", () =>
    Effect.gen(function* () {
      expect(yield* shell).toEqual([
        {
          kind: "snapshot",
          snapshot: { projects: [projects[0]], threads: [own], archivedThreads: [own] },
        },
        items[4],
      ]);
    }).pipe(asUnconfirmed, withCompany),
  );

  it.effect("the snapshot behind the HTTP, archived, older and worktree lists does too", () =>
    Effect.gen(function* () {
      expect(yield* onlySetupOwnerSnapshot(snapshot as never)).toEqual({
        projects: [projects[0]],
        threads: [own],
        archivedThreads: [own],
      });
    }).pipe(stranger, asUnconfirmed, withCompany),
  );

  it.effect("project lists do too", () =>
    Effect.gen(function* () {
      expect(yield* visibleProjects(projects)).toEqual([projects[0]]);
    }).pipe(asUnconfirmed, withCompany),
  );

  it.effect("a filtered device asks for the whole list, not the changes since its cache", () =>
    Effect.gen(function* () {
      const resume = {
        afterSequence: 5,
        httpSnapshotFallback: true as const,
        knownProjectIdentities: "digest",
        compactIds: true,
      };
      expect(yield* withoutCachedRows(resume).pipe(asUnconfirmed, withCompany)).toEqual({
        compactIds: true,
      });
      expect(yield* withoutCachedRows(resume).pipe(asConfirmed, withCompany)).toBe(resume);
      expect(yield* withoutCachedRows(resume).pipe(asUnconfirmed, noCompany)).toBe(resume);
    }),
  );

  it.effect("an open list reloads when a role starts asking", () =>
    Effect.gen(function* () {
      let asking = false;
      const reloaded = yield* onlySetupOwnerShell(Stream.never, Effect.succeed(false)).pipe(
        Stream.runHead,
        asUnconfirmed,
        Effect.provideService(WorkspacePolicySource, (target) =>
          asking ? company(target) : undefined,
        ),
        Effect.forkChild,
      );
      yield* TestClock.adjust("1 millis");
      asking = true;
      notifyWorkspacePolicyChanged();
      expect(yield* Fiber.join(reloaded)).toEqual(Option.some({ kind: "snapshot-required" }));
    }),
  );

  it.effect("an open list reloads when the device's confirmation is withdrawn", () =>
    Effect.gen(function* () {
      let withdrawn = false;
      const reloaded = yield* onlySetupOwnerShell(Stream.never, Effect.succeed(false)).pipe(
        Stream.runHead,
        Effect.provideService(
          UnconfirmedCaller,
          Effect.sync(() => withdrawn),
        ),
        withCompany,
        Effect.forkChild,
      );
      yield* TestClock.adjust("4 seconds");
      expect(reloaded.pollUnsafe()).toBeUndefined();
      withdrawn = true;
      yield* TestClock.adjust("2 seconds");
      expect(yield* Fiber.join(reloaded)).toEqual(Option.some({ kind: "snapshot-required" }));
    }),
  );

  it.effect("an open thread stream ends when the device's confirmation is withdrawn", () =>
    Effect.gen(function* () {
      let withdrawn = false;
      const method = "orchestration.subscribeThread";
      const handlers: Record<string, (input: unknown, options: unknown) => unknown> = {
        [method]: () => Stream.never,
      };
      installDeviceGate(
        handlers,
        Effect.sync(() => withdrawn),
        Effect.succeed(folders),
      );
      const open = handlers[method]!({ threadId: work.id }, {}) as Stream.Stream<
        never,
        { readonly code?: string }
      >;
      const ended = yield* Stream.runDrain(open).pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("4 seconds");
      expect(ended.pollUnsafe()).toBeUndefined();
      withdrawn = true;
      yield* TestClock.adjust("2 seconds");
      expect((yield* Fiber.join(ended)).code).toBe("device_unconfirmed");
    }).pipe(withCompany),
  );

  it.live("terminal and preview feeds keep only the person's own threads", () =>
    Effect.gen(function* () {
      const feed = (method: string, items: ReadonlyArray<object>) => {
        const handlers: Record<string, (input: unknown, options: unknown) => unknown> = {
          [method]: () => Stream.fromIterable(items),
        };
        installDeviceGate(handlers, Effect.succeed(true), Effect.succeed(folders));
        return Stream.runCollect(handlers[method]!({}, {}) as Stream.Stream<unknown>);
      };
      const mine = { threadId: own.id };
      const theirs = { threadId: work.id };
      expect(
        yield* feed("subscribeTerminalMetadata", [
          { type: "snapshot", terminals: [mine, theirs] },
          { type: "upsert", terminal: theirs },
          { type: "upsert", terminal: mine },
        ]),
      ).toEqual([
        { type: "snapshot", terminals: [mine] },
        { type: "upsert", terminal: mine },
      ]);
      expect(yield* feed("subscribePreviewEvents", [theirs, mine])).toEqual([mine]);
    }).pipe(withCompany),
  );

  it.effect("a confirmed device, or no company asking, gets every row", () =>
    Effect.gen(function* () {
      expect(yield* shell.pipe(asConfirmed, withCompany)).toEqual(items);
      expect(yield* shell.pipe(asUnconfirmed, noCompany)).toEqual(items);
    }),
  );
});

describe("the signed-in HTTP API, for a device nobody has confirmed", () => {
  const get = (url: string, unconfirmed = true) =>
    withDeviceHttpGate(
      { url },
      Effect.succeed(unconfirmed),
      Effect.succeed(HttpServerResponse.text("data")),
    ).pipe(Effect.map((response) => response.status));
  const threadReads = ["", "/bounded", "/history", "/transcript"].map(
    (tail) => `/api/orchestration/threads/company-thread${tail}`,
  );

  it.effect.each([
    ...threadReads,
    "//api/orchestration/threads/company%2Dthread",
    "/api/pull-requests/diff",
    "/api/something-new",
  ])("%s is refused", (url) =>
    Effect.gen(function* () {
      expect(yield* get(url)).toBe(403);
      expect(yield* get(url, false)).toBe(200);
      expect(yield* get(url).pipe(noCompany)).toBe(200);
    }).pipe(withCompany),
  );

  it.effect.each([
    "/api/orchestration/threads/personal-thread/history",
    ...deviceFilteredRoutes,
    "/api/auth/websocket-ticket",
    "/api/projects/mutate",
  ])("%s is served", (url) =>
    Effect.gen(function* () {
      expect(yield* get(url)).toBe(200);
    }).pipe(withCompany),
  );
});
