import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  PERSONA_ID,
  startPersonaCompany,
} from "../../../../../scripts/banneret/personas-browser.mjs";
import { type DutyTask, makeDutyLoop } from "./dutyLoop.ts";

const model = { provider: "codex", id: "release-model" };

/** Agent runs the test ends by hand. */
const fakeRunner = () => {
  const tasks: DutyTask[] = [];
  const results = new Map<string, { ended: boolean; output?: unknown }>();
  return {
    tasks,
    /** Ends the newest run, with what it submitted. */
    end: (output?: unknown) =>
      results.set(`run-${tasks.length}`, { ended: true, ...(output !== undefined && { output }) }),
    runner: {
      start: (task: DutyTask) => Effect.sync(() => `run-${tasks.push(task)}`),
      read: (runId: string) => Effect.sync(() => results.get(runId) ?? { ended: false }),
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
  const reports = Effect.promise(() => ada.run({ kind: "reports", personaId: PERSONA_ID }));
  return { ...company, ...fake, loop, reports };
});

describe("the duty loop", () => {
  it.effect("judges a waiting request, does it, and posts the report", () =>
    Effect.gen(function* () {
      const { loop, tasks, end, request, reports } = yield* onDuty;
      yield* loop.tick;
      expect(tasks).toHaveLength(0);

      yield* Effect.promise(() => request("Check the release notes."));
      yield* loop.tick;
      expect(tasks.map(({ phase }) => phase)).toEqual(["judge"]);
      expect(tasks[0]!.prompt).toContain('"text": "Check the release notes."');
      // One run at a time: a run still going is only read.
      yield* loop.tick;
      expect(tasks).toHaveLength(1);

      end({ decision: "accept", reason: "In scope." });
      yield* loop.tick;
      yield* loop.tick;
      expect(tasks.map(({ phase }) => phase)).toEqual(["judge", "work"]);

      end({ report: "The notes match the release." });
      yield* loop.tick;
      expect(yield* reports).toMatchObject({
        kind: "reports",
        items: [{ text: "The notes match the release.", requester: { login: "ria" } }],
      });
      yield* loop.tick;
      expect(tasks).toHaveLength(2);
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
      const open = (chosen: typeof model) =>
        Effect.result(people.ada.desk.duty.open("persona-chat-run", PERSONA_ID, chosen));
      expect(yield* open(model)).toMatchObject({
        _tag: "Success",
        success: { personaName: "Release guide" },
      });
      expect(yield* open({ ...model, id: "other-model" })).toMatchObject({
        _tag: "Failure",
        failure: { result: { kind: "modelNotAllowed" } },
      });
      expect(
        yield* Effect.result(people.kim.desk.duty.open("persona-chat-run", PERSONA_ID, model)),
      ).toMatchObject({ _tag: "Failure", failure: { result: { kind: "notHolding" } } });
    }),
  );
});
