import { describe, expect, it } from "@effect/vitest";
import type { PersonaHubAction } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import {
  PERSONA_ID,
  startPersonaCompany,
} from "../../../../../scripts/banneret/personas-browser.mjs";
import { type DutyTask, dutyRunState, makeDutyLoop } from "./dutyLoop.ts";

const model = { provider: "codex", id: "release-model" };

/** Agent runs the test ends by hand. */
const fakeRunner = () => {
  const tasks: DutyTask[] = [];
  const stopped: string[] = [];
  const results = new Map<string, { ended: boolean; reply?: string }>();
  return {
    tasks,
    stopped,
    /** Ends the newest run, with its last message. */
    end: (reply?: string) =>
      results.set(`run-${tasks.length}`, { ended: true, ...(reply !== undefined && { reply }) }),
    runner: {
      start: (task: DutyTask) => Effect.sync(() => `run-${tasks.push(task)}`),
      read: (runId: string) => Effect.sync(() => results.get(runId) ?? { ended: false }),
      stop: (runId: string) => Effect.sync(() => void stopped.push(runId)),
    },
  };
};

/** A company where ada holds the duty and ria's release reviews are the persona's to judge. */
const onDuty = Effect.gen(function* () {
  const company = yield* Effect.acquireRelease(
    Effect.promise(() => startPersonaCompany()),
    (started) => Effect.promise(() => started.close()),
  );
  const { ada } = company.people;
  yield* Effect.promise(() =>
    ada.run({
      kind: "saveSettings",
      personaId: PERSONA_ID,
      change: { rule: { requestType: "release-review", role: "staff", handling: "judge" } },
    }),
  );
  yield* Effect.promise(() => ada.run({ kind: "assume", personaId: PERSONA_ID, model }));
  const fake = fakeRunner();
  const loop = makeDutyLoop(ada.desk.duty, fake.runner);
  const act = (action: PersonaHubAction) => Effect.promise(() => ada.run(action));
  const reports = act({ kind: "reports", personaId: PERSONA_ID });
  const held = act({ kind: "heldReports" });
  const release = act({
    kind: "release",
    personaId: PERSONA_ID,
    note: { goal: "", done: "", next: "" },
  });
  /** Takes one request through its judgement, leaving the run that does it going. */
  const accepted = Effect.gen(function* () {
    yield* Effect.promise(() => company.request("Check the release notes."));
    yield* loop.tick;
    fake.end('{"decision": "accept", "reason": "In scope."}');
    yield* loop.tick;
    yield* loop.tick;
  });
  return { ...company, ...fake, loop, act, reports, held, release, accepted };
});

const nothing = { kind: "reports", items: [] };

describe("the duty loop", () => {
  it.effect("judges a waiting request, does it, and holds the report for the holder", () =>
    Effect.gen(function* () {
      const { loop, tasks, end, request, reports, held, act } = yield* onDuty;
      yield* loop.tick;
      expect(tasks).toHaveLength(0);

      yield* Effect.promise(() => request("Check the release notes."));
      yield* loop.tick;
      expect(tasks.map(({ phase }) => phase)).toEqual(["judge"]);
      expect(tasks[0]!.prompt).toContain('"text": "Check the release notes."');
      // One run at a time: a run still going is only read.
      yield* loop.tick;
      expect(tasks).toHaveLength(1);

      end('```json\n{"decision": "accept", "reason": "In scope."}\n```');
      yield* loop.tick;
      yield* loop.tick;
      expect(tasks.map(({ phase }) => phase)).toEqual(["judge", "work"]);

      end("The notes match the release.");
      yield* loop.tick;
      expect(yield* reports).toEqual(nothing);
      expect(yield* held).toMatchObject({
        kind: "heldReports",
        items: [
          {
            personaName: "Release guide",
            request: "Check the release notes.",
            requester: { login: "ria" },
            text: "The notes match the release.",
          },
        ],
        autoPost: [],
      });
      // A request whose report is waiting is not done again.
      yield* loop.tick;
      expect(tasks).toHaveLength(2);

      const post = {
        kind: "postReport",
        personaId: PERSONA_ID,
        requestId: tasks[1]!.request.id,
      } as const;
      expect(yield* act(post)).toEqual({ kind: "decided" });
      expect(yield* reports).toMatchObject({
        items: [{ text: "The notes match the release.", requester: { login: "ria" } }],
      });
      expect(yield* held).toMatchObject({ items: [] });
      expect(yield* act(post)).toEqual({ kind: "closed" });
    }),
  );

  it.effect("drops a report the holder discards, and does not do the request again", () =>
    Effect.gen(function* () {
      const { loop, tasks, end, accepted, reports, held, act } = yield* onDuty;
      yield* accepted;
      end("The notes match the release.");
      yield* loop.tick;
      expect(
        yield* act({
          kind: "discardReport",
          personaId: PERSONA_ID,
          requestId: tasks[1]!.request.id,
        }),
      ).toEqual({ kind: "decided" });
      yield* loop.tick;
      expect(tasks).toHaveLength(2);
      expect(yield* held).toMatchObject({ items: [] });
      expect(yield* reports).toEqual(nothing);
    }),
  );

  it.effect("posts a report at once only after the holder turns auto-post on", () =>
    Effect.gen(function* () {
      const { loop, end, accepted, reports, held, act } = yield* onDuty;
      expect(yield* act({ kind: "setAutoPost", personaId: PERSONA_ID, autoPost: true })).toEqual({
        kind: "decided",
      });
      yield* accepted;
      end("The notes match the release.");
      yield* loop.tick;
      expect(yield* reports).toMatchObject({ items: [{ text: "The notes match the release." }] });
      expect(yield* held).toMatchObject({ items: [], autoPost: [PERSONA_ID] });
    }),
  );

  it.effect("stops the run when the duty is released, and sends nothing from it", () =>
    Effect.gen(function* () {
      const { loop, tasks, stopped, end, accepted, release, reports, held, people } = yield* onDuty;
      yield* accepted;
      const { session, request } = tasks[1]!;
      yield* release;
      yield* people.ada.desk.duty.ended;
      yield* loop.reconcile;
      expect(stopped).toEqual(["run-2"]);
      end("Written after the release.");
      yield* loop.tick;
      expect(yield* held).toMatchObject({ items: [] });
      expect(yield* reports).toEqual(nothing);
      // The desk refuses it too, whoever asks.
      expect(
        yield* Effect.result(
          people.ada.desk.duty.report(PERSONA_ID, session, request, "Written after the release."),
        ),
      ).toMatchObject({ _tag: "Failure", failure: { result: { kind: "notHolding" } } });
    }),
  );

  it.effect("keeps an earlier duty's run out of the next one", () =>
    Effect.gen(function* () {
      const { loop, tasks, stopped, end, accepted, release, act, reports, held, people } =
        yield* onDuty;
      // Even with auto-post on, which the next duty does not inherit.
      yield* act({ kind: "setAutoPost", personaId: PERSONA_ID, autoPost: true });
      yield* accepted;
      const { session, request } = tasks[1]!;
      yield* release;
      yield* act({ kind: "assume", personaId: PERSONA_ID, model });
      end("Written for the earlier duty.");
      yield* loop.tick;
      expect(stopped).toEqual(["run-2"]);
      expect(yield* reports).toEqual(nothing);
      expect(yield* held).toMatchObject({ items: [], autoPost: [] });
      expect(
        yield* Effect.result(
          people.ada.desk.duty.report(
            PERSONA_ID,
            session,
            request,
            "Written for the earlier duty.",
          ),
        ),
      ).toMatchObject({ _tag: "Failure", failure: { result: { kind: "notHolding" } } });
    }),
  );

  it.effect("loses the reports still waiting when the duty is released", () =>
    Effect.gen(function* () {
      const { loop, tasks, end, accepted, release, reports, held, act } = yield* onDuty;
      yield* accepted;
      end("The notes match the release.");
      yield* loop.tick;
      yield* release;
      expect(yield* held).toMatchObject({ items: [] });
      expect(
        yield* act({ kind: "postReport", personaId: PERSONA_ID, requestId: tasks[1]!.request.id }),
      ).toEqual({ kind: "notHolding" });
      expect(yield* reports).toEqual(nothing);
    }),
  );

  it.effect("leaves a request alone after a run that answered nothing", () =>
    Effect.gen(function* () {
      const { loop, tasks, end, request } = yield* onDuty;
      yield* Effect.promise(() => request("Check the first note."));
      yield* loop.tick;
      end();
      yield* loop.tick;
      yield* loop.tick;
      expect(tasks).toHaveLength(1);
      // The next request still gets its turn.
      yield* Effect.promise(() => request("Check the second note."));
      yield* loop.tick;
      expect(tasks.map(({ request }) => request.text)).toEqual([
        "Check the first note.",
        "Check the second note.",
      ]);
    }),
  );

  it("reads the answer from the last message of the run it asked for", () => {
    const run = (status: string) => [
      { id: "later", ordinal: 2, status: "running" },
      { id: "asked", ordinal: 1, status },
    ];
    const message = (runId: string, role: string, text: string) => ({
      runId,
      role,
      text,
      streaming: false,
    });
    const messages = [
      message("asked", "user", "Check the release notes."),
      message("asked", "assistant", "Reading them."),
      message("asked", "assistant", "They match."),
      message("later", "assistant", "Something the holder asked afterwards."),
    ];
    expect(dutyRunState(run("running"), messages)).toEqual({ ended: false });
    expect(dutyRunState(run("completed"), messages)).toEqual({ ended: true, reply: "They match." });
    // A run that failed or was stopped has no answer, whatever it had written.
    expect(dutyRunState(run("interrupted"), messages)).toEqual({ ended: true });
  });

  it.effect("starts nothing once the duty is released", () =>
    Effect.gen(function* () {
      const { loop, tasks, request, people } = yield* onDuty;
      yield* Effect.promise(() => request("Check the release notes."));
      yield* Effect.promise(() =>
        people.ada.run({
          kind: "release",
          personaId: PERSONA_ID,
          note: { goal: "", done: "", next: "" },
        }),
      );
      yield* loop.tick;
      expect(tasks).toHaveLength(0);
    }),
  );

  it.effect("admits a run on the duty session only, on the duty's own model", () =>
    Effect.gen(function* () {
      const { people } = yield* onDuty;
      const { session } = people.ada.desk.duty.held()[0]!;
      const open = (chosen: typeof model, on = session) =>
        Effect.result(people.ada.desk.duty.open("persona-chat-run", PERSONA_ID, chosen, on));
      expect(yield* open(model, "an-earlier-session")).toMatchObject({
        _tag: "Failure",
        failure: { result: { kind: "notHolding" } },
      });
      expect(yield* open(model)).toMatchObject({
        _tag: "Success",
        success: { personaName: "Release guide" },
      });
      expect(yield* open({ ...model, id: "other-model" })).toMatchObject({
        _tag: "Failure",
        failure: { result: { kind: "modelNotAllowed" } },
      });
      expect(
        yield* Effect.result(
          people.kim.desk.duty.open("persona-chat-run", PERSONA_ID, model, session),
        ),
      ).toMatchObject({ _tag: "Failure", failure: { result: { kind: "notHolding" } } });
    }),
  );
});
