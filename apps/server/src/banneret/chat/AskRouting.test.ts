import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { askNaming, routeAsk, type AskNaming, type RouteFacts } from "./AskRouting.ts";

const none: AskNaming = { taskRef: undefined, pullRequests: [] };

const id = (name: string) => ThreadId.make(name);

/** `projects` maps a chat to its project's orchestrator. */
const facts = (input: {
  worked?: ReadonlyArray<string>;
  available?: ReadonlyArray<string>;
  projects?: Record<string, string>;
  main?: string;
}): RouteFacts => ({
  worked: () => Effect.succeed((input.worked ?? []).map(id)),
  available: (thread) => Effect.succeed((input.available ?? []).includes(thread)),
  projectOrchestrator: (thread) =>
    Effect.succeed(input.projects?.[thread] ? id(input.projects[thread]!) : undefined),
  main: Effect.succeed(input.main ? id(input.main) : undefined),
});

const route = (named: AskNaming, input: Parameters<typeof facts>[0]) =>
  routeAsk(named, facts(input));

describe("routing an ask that names a person", () => {
  it.effect("takes the chat that worked on the named work first", () =>
    Effect.gen(function* () {
      expect(
        yield* route(none, {
          worked: ["chat-a", "chat-b"],
          available: ["chat-a", "chat-b", "project-1", "main"],
          projects: { "chat-a": "project-1" },
          main: "main",
        }),
      ).toEqual({ thread: id("chat-a"), rule: "worked" });
    }),
  );

  it.effect("skips a chat that is gone, paused or unreachable, in the order the records give", () =>
    Effect.gen(function* () {
      expect(
        yield* route(none, {
          worked: ["chat-a", "chat-b"],
          available: ["chat-b", "main"],
          main: "main",
        }),
      ).toEqual({ thread: id("chat-b"), rule: "worked" });
    }),
  );

  it.effect("goes to the project's orchestrator when no worker is left", () =>
    Effect.gen(function* () {
      expect(
        yield* route(none, {
          worked: ["chat-a"],
          available: ["project-1", "main"],
          projects: { "chat-a": "project-1" },
          main: "main",
        }),
      ).toEqual({ thread: id("project-1"), rule: "project" });
    }),
  );

  it.effect(
    "goes to the main orchestrator when no project orchestrator is named or available",
    () =>
      Effect.gen(function* () {
        expect(
          yield* route(none, { worked: ["chat-a"], available: ["main"], main: "main" }),
        ).toEqual({ thread: id("main"), rule: "main" });
        expect(
          yield* route(none, {
            worked: ["chat-a"],
            available: ["main"],
            projects: { "chat-a": "project-1" },
            main: "main",
          }),
        ).toEqual({ thread: id("main"), rule: "main" });
      }),
  );

  it.effect("sends an ask that names no work to the main orchestrator", () =>
    Effect.gen(function* () {
      expect(yield* route(none, { available: ["main", "chat-a"], main: "main" })).toEqual({
        thread: id("main"),
        rule: "main",
      });
    }),
  );

  it.effect(
    "finds nothing when even the main orchestrator is unavailable, so the owner chooses",
    () =>
      Effect.gen(function* () {
        expect(yield* route(none, { available: [], main: "main" })).toBeUndefined();
        expect(yield* route(none, { available: ["main"] })).toBeUndefined();
      }),
  );

  it.effect("takes the same route every time", () =>
    Effect.gen(function* () {
      const input = {
        worked: ["chat-b", "chat-a"],
        available: ["chat-a", "chat-b", "main"],
        main: "main",
      };
      const first = yield* route(none, input);
      for (let i = 0; i < 5; i++) expect(yield* route(none, input)).toEqual(first);
    }),
  );
});

describe("what an ask names", () => {
  it("reads the task, the pull request and pull request links in the context as written", () => {
    expect(
      askNaming({
        taskRef: "t_1",
        pr: { tracker: "github", host: "github.com", repo: "org/app", number: 4, headSha: "a" },
        context:
          "See https://github.com/Org/App/pull/4 and https://gitlab.example.com/group/sub/app/-/merge_requests/9.",
      }),
    ).toEqual({
      taskRef: "t_1",
      pullRequests: [
        { host: "github.com", repo: "org/app", number: 4 },
        { host: "gitlab.example.com", repo: "group/sub/app", number: 9 },
      ],
    });
  });

  it("names nothing for a plain question", () => {
    expect(askNaming({ context: "Which file holds the retry code?" })).toEqual({
      taskRef: undefined,
      pullRequests: [],
    });
  });
});
