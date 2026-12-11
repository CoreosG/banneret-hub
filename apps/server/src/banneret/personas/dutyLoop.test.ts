import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { PersonaHubAction } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import {
  PERSONA_ID,
  startPersonaCompany,
} from "../../../../../scripts/banneret/personas-browser.mjs";
import * as ServerConfig from "../../config.ts";
import { type DutyMachine, type DutyTask, dutyRunState, makeDutyLoop } from "./dutyLoop.ts";
import { dutyPlan, handOffNote } from "./handOff.ts";
import { savedDutyReports } from "./savedReports.ts";

const model = { provider: "codex", id: "release-model" };

const stateDir = ServerConfig.layerTest(process.cwd(), { prefix: "persona-reports-test-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

/** A saved report file, and a relay clock the test moves past the 60-second hold. */
const restartable = Effect.gen(function* () {
  const saved = yield* savedDutyReports("https://relay.test");
  const clock = { now: 1_800_000_000_000 };
  const options = { saved, dutyTimeoutSeconds: 60, clock: () => clock.now };
  return { saved, clock, options };
});

/** Agent runs the test ends by hand. */
const fakeRunner = () => {
  const tasks: DutyTask[] = [];
  const stopped: string[] = [];
  const results = new Map<string, ReturnType<typeof dutyRunState>>();
  /** Says where the newest run stands. */
  const look = (state: ReturnType<typeof dutyRunState>) =>
    void results.set(`run-${tasks.length}`, state);
  return {
    tasks,
    stopped,
    look,
    /** Ends the newest run, with its last message. */
    end: (reply?: string) => look({ ended: true, reply }),
    runner: {
      start: (task: DutyTask) => Effect.sync(() => `run-${tasks.push(task)}`),
      read: (runId: string) => Effect.sync(() => results.get(runId) ?? { ended: false }),
      stop: (runId: string) => Effect.sync(() => void stopped.push(runId)),
    },
  };
};

/** A company where ada holds the duty and ria's release reviews are the persona's to judge. */
const onDutyWith = Effect.fnUntraced(function* (
  options: Parameters<typeof startPersonaCompany>[0] = {},
  /** The approved bundle's settings, and where ada's machine is. */
  { settings, machine }: { settings?: Record<string, unknown>; machine?: DutyMachine } = {},
) {
  const company = yield* Effect.acquireRelease(
    Effect.promise(() => startPersonaCompany(options)),
    (started) => Effect.promise(() => started.close()),
  );
  const { ada } = company.people;
  if (settings) yield* Effect.promise(() => company.approve("Review release notes.", settings));
  yield* Effect.promise(() =>
    ada.run({
      kind: "saveSettings",
      personaId: PERSONA_ID,
      change: { rule: { requestType: "release-review", role: "staff", handling: "judge" } },
    }),
  );
  yield* Effect.promise(() => ada.run({ kind: "assume", personaId: PERSONA_ID, model }));
  const fake = fakeRunner();
  const loop = makeDutyLoop(ada.desk.duty, fake.runner, machine);
  const act = (action: PersonaHubAction) => Effect.promise(() => ada.run(action));
  const reports = act({ kind: "reports", personaId: PERSONA_ID });
  const held = act({ kind: "heldReports" });
  const release = act({
    kind: "release",
    personaId: PERSONA_ID,
    note: { goal: "", done: "", next: "" },
  });
  /** The two looks it takes the loop to count an end. */
  const settled = Effect.andThen(loop.tick, loop.tick);
  /** Takes one request through its judgement, leaving the run that does it going. */
  const accepted = Effect.gen(function* () {
    yield* Effect.promise(() => company.request("Check the release notes."));
    yield* loop.tick;
    fake.end('{"decision": "accept", "reason": "In scope."}');
    yield* settled;
    yield* loop.tick;
  });
  /** The note the next holder is handed, once kim takes the duty. */
  const handedOn = Effect.gen(function* () {
    const { kim } = company.people;
    yield* Effect.promise(() => kim.run({ kind: "assume", personaId: PERSONA_ID, model }));
    const result = yield* Effect.promise(() => kim.run({ kind: "catalog" }));
    return result.kind === "catalog"
      ? result.items.find(({ id }) => id === PERSONA_ID)?.note
      : undefined;
  });
  return { ...company, ...fake, loop, settled, act, reports, held, release, accepted, handedOn };
});
const onDuty = onDutyWith();

const nothing = { kind: "reports", items: [] };
const idle = { pendingRuntimeRequest: null, queuedTurn: false };
const turn = (id: string, ordinal: number, status = "completed") => ({ id, ordinal, status });
const said = (runId: string, text: string) => ({
  runId,
  role: "assistant",
  text,
  streaming: false,
});

describe("the duty loop", () => {
  it.effect("judges a waiting request, does it, and holds the report for the holder", () =>
    Effect.gen(function* () {
      const { loop, settled, tasks, end, request, reports, held, act } = yield* onDuty;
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
      yield* settled;
      yield* loop.tick;
      expect(tasks.map(({ phase }) => phase)).toEqual(["judge", "work"]);

      end("The notes match the release.");
      yield* loop.tick;
      // One look is not enough: the turn that continues the run may not have started yet.
      expect(yield* held).toMatchObject({ items: [] });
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
        requestId: tasks[1]!.request!.id,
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
      const { loop, settled, tasks, end, accepted, reports, held, act } = yield* onDuty;
      yield* accepted;
      end("The notes match the release.");
      yield* settled;
      expect(
        yield* act({
          kind: "discardReport",
          personaId: PERSONA_ID,
          requestId: tasks[1]!.request!.id,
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
      const { settled, end, accepted, reports, held, act } = yield* onDuty;
      expect(yield* act({ kind: "setAutoPost", personaId: PERSONA_ID, autoPost: true })).toEqual({
        kind: "decided",
      });
      yield* accepted;
      end("The notes match the release.");
      yield* settled;
      expect(yield* reports).toMatchObject({ items: [{ text: "The notes match the release." }] });
      expect(yield* held).toMatchObject({ items: [], autoPost: [PERSONA_ID] });
    }),
  );

  it.effect("stops the run when the duty is released, and sends nothing from it", () =>
    Effect.gen(function* () {
      const { loop, tasks, stopped, end, accepted, release, reports, held, people } = yield* onDuty;
      yield* accepted;
      const { session } = tasks[1]!;
      const request = tasks[1]!.request!;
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
      const { session } = tasks[1]!;
      const request = tasks[1]!.request!;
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
      const { settled, tasks, end, accepted, release, reports, held, act } = yield* onDuty;
      yield* accepted;
      end("The notes match the release.");
      yield* settled;
      yield* release;
      expect(yield* held).toMatchObject({ items: [] });
      expect(
        yield* act({ kind: "postReport", personaId: PERSONA_ID, requestId: tasks[1]!.request!.id }),
      ).toEqual({ kind: "notHolding" });
      expect(yield* reports).toEqual(nothing);
    }),
  );

  it.effect("leaves a request alone after a run that answered nothing", () =>
    Effect.gen(function* () {
      const { loop, settled, tasks, end, request } = yield* onDuty;
      yield* Effect.promise(() => request("Check the first note."));
      yield* loop.tick;
      end();
      yield* settled;
      yield* loop.tick;
      expect(tasks).toHaveLength(1);
      // The next request still gets its turn.
      yield* Effect.promise(() => request("Check the second note."));
      yield* loop.tick;
      expect(tasks.map(({ request }) => request!.text)).toEqual([
        "Check the first note.",
        "Check the second note.",
      ]);
    }),
  );

  it.effect("posts nothing while a turn that ended has work going", () =>
    Effect.gen(function* () {
      const { loop, look, accepted, act, reports, held } = yield* onDuty;
      yield* act({ kind: "setAutoPost", personaId: PERSONA_ID, autoPost: true });
      yield* accepted;
      const early = [said("asked", "I started a subagent and will report back.")];
      const waiting = { ...idle, pendingBackgroundTasks: [{ kind: "subagent" as const }] };
      look(dutyRunState(waiting, [turn("asked", 1)], early));
      yield* loop.tick;
      yield* loop.tick;
      yield* loop.tick;
      expect(yield* reports).toEqual(nothing);
      expect(yield* held).toMatchObject({ items: [] });

      // The subagent is done, and the turn it wakes starts between two looks.
      look(dutyRunState(idle, [turn("asked", 1)], early));
      yield* loop.tick;
      look(dutyRunState(idle, [turn("asked", 1), turn("woken", 2, "running")], early));
      yield* loop.tick;
      expect(yield* reports).toEqual(nothing);

      const answer = [...early, said("woken", "The notes match the release.")];
      look(dutyRunState(idle, [turn("asked", 1), turn("woken", 2)], answer));
      yield* loop.tick;
      yield* loop.tick;
      yield* loop.tick;
      expect(yield* reports).toMatchObject({
        items: [{ text: "The notes match the release." }],
      });
    }),
  );

  it("is over only when nothing is left to continue the run", () => {
    type Thread = Partial<Parameters<typeof dutyRunState>[0]>;
    const state = (thread: Thread) =>
      dutyRunState({ ...idle, ...thread }, [turn("asked", 1)], [said("asked", "Done.")]);
    const over = { ended: true, turn: "asked", reply: "Done." };
    expect(state({})).toEqual(over);
    const held: ReadonlyArray<Thread> = [
      { activityRunStatus: "running" },
      { pendingRuntimeRequest: {} },
      { queuedTurn: true },
      { pendingBackgroundTasks: [{ kind: "subagent" }] },
      { pendingBackgroundTasks: [{ kind: "background_task" }] },
      { pendingBackgroundTasks: [{ kind: "command", awaited: true }] },
    ];
    for (const going of held) expect(state(going)).toEqual({ ended: false });
    // A command it did not wait for, such as a server it started, does not hold the report.
    expect(state({ pendingBackgroundTasks: [{ kind: "command" }] })).toEqual(over);
  });

  it("reads the answer from the last message of the latest turn", () => {
    const messages = [
      said("asked", "I will report back."),
      said("woken", "Reading them."),
      said("woken", "They match."),
      { ...said("woken", "Check the release notes."), role: "user" },
    ];
    const woken = (status: string) =>
      dutyRunState(idle, [turn("woken", 2, status), turn("asked", 1)], messages);
    expect(woken("running")).toEqual({ ended: false });
    expect(woken("completed")).toEqual({ ended: true, turn: "woken", reply: "They match." });
    // A turn that failed or was stopped has no answer, whatever it had written.
    expect(woken("interrupted")).toEqual({ ended: true, turn: "woken" });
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

  it.effect("leaves work for the machines the persona names, and goes on judging", () =>
    Effect.gen(function* () {
      const { people, tasks, runner, end, request, approve, act } = yield* onDuty;
      const { ada, kim } = people;
      const { bundleHash } = (yield* Effect.promise(() =>
        kim.call("POST", "personas/" + PERSONA_ID, {
          op: "put_bundle",
          bundle: {
            instructions: "Review on the shared machine.",
            skills: [],
            tools: [],
            settings: { dutyWatchMinutes: 60 },
            dutyRunsOn: "shared",
          },
        }),
      )) as { bundleHash: string };
      yield* Effect.promise(() =>
        kim.call("POST", "personas/" + PERSONA_ID, { op: "approve_bundle", bundleHash }),
      );
      yield* act({ kind: "reload", personaId: PERSONA_ID });
      // Starts a run only once the relay admits it, as the Hub's threads do. Ada's laptop is no seat.
      const asked: string[] = [];
      const loop = makeDutyLoop(ada.desk.duty, {
        ...runner,
        start: (task: DutyTask) => {
          asked.push(task.phase);
          return ada.desk.duty
            .open(
              `persona-chat-${task.phase}-${task.request?.id}`,
              task.personaId,
              task.model,
              task.session,
              task.phase,
            )
            .pipe(Effect.andThen(runner.start(task)));
        },
      });
      const accept = Effect.gen(function* () {
        end('{"decision": "accept", "reason": "In scope."}');
        yield* Effect.andThen(loop.tick, loop.tick);
      });

      yield* Effect.promise(() => request("First."));
      yield* loop.tick;
      yield* accept;
      yield* loop.tick;
      expect(tasks.map(({ phase }) => phase)).toEqual(["judge"]);
      // The check that was due and the accepted request were both asked about, and refused.
      expect(asked).toEqual(["watch", "judge", "work"]);
      // The accepted request waits, and does not hold up the next one's judgement.
      yield* Effect.promise(() => request("Second."));
      yield* loop.tick;
      expect(tasks.map(({ phase, request }) => [phase, request?.text])).toEqual([
        ["judge", "First."],
        ["judge", "Second."],
      ]);
      yield* accept;

      // A version that names no machine lets the same loop do the work.
      yield* Effect.promise(() => approve("Review anywhere."));
      yield* act({ kind: "reload", personaId: PERSONA_ID });
      yield* loop.tick;
      expect(tasks.at(-1)).toMatchObject({ phase: "work", request: { text: "First." } });
    }),
  );

  it.effect("sends no phase to a relay that does not take one", () =>
    Effect.gen(function* () {
      // The fake relay refuses the field when it does not offer the rule.
      const { people } = yield* onDutyWith({ dutyRunsOn: false });
      const { session } = people.ada.desk.duty.held()[0]!;
      expect(
        yield* people.ada.desk.duty.open("persona-chat-run", PERSONA_ID, model, session, "work"),
      ).toMatchObject({ personaName: "Release guide" });
    }),
  );

  it.effect("keeps a held report through a restart, and posts it once", () =>
    Effect.gen(function* () {
      const { saved, clock, options } = yield* restartable;
      const company = yield* onDutyWith(options);
      yield* company.accepted;
      company.end("The notes match the release.");
      yield* company.settled;
      const requestId = company.tasks[1]!.request!.id;

      // The Hub restarts, and its duty lapses on the relay before the holder takes it again.
      const hub = company.people.ada.restart();
      clock.now += 61_000;
      const act = (action: PersonaHubAction) => Effect.promise(() => hub.run(action));
      const post = { kind: "postReport", personaId: PERSONA_ID, requestId } as const;
      expect(yield* act(post)).toEqual({ kind: "notHolding" });
      yield* act({ kind: "assume", personaId: PERSONA_ID, model });
      expect(yield* act({ kind: "heldReports" })).toMatchObject({
        items: [{ requestId, text: "The notes match the release." }],
        autoPost: [],
      });
      // The work is not done a second time.
      const fake = fakeRunner();
      yield* makeDutyLoop(hub.desk.duty, fake.runner).tick;
      expect(fake.tasks).toHaveLength(0);

      expect(yield* act(post)).toEqual({ kind: "decided" });
      expect(yield* act(post)).toEqual({ kind: "closed" });
      expect(yield* act({ kind: "reports", personaId: PERSONA_ID })).toMatchObject({
        items: [{ text: "The notes match the release." }],
      });
      expect(yield* saved.read(PERSONA_ID)).toMatchObject({ reports: { [requestId]: null } });

      // Releasing the duty takes what it held off the disk.
      yield* act({
        kind: "release",
        personaId: PERSONA_ID,
        note: { goal: "", done: "", next: "" },
      });
      expect(yield* saved.read(PERSONA_ID)).toBeNull();
    }).pipe(Effect.provide(stateDir)),
  );

  it.effect("does not post again when the answer to a post was lost", () =>
    Effect.gen(function* () {
      const { saved, clock, options } = yield* restartable;
      const { accepted, settled, end, tasks, act, reports, people } = yield* onDutyWith(options);
      yield* accepted;
      end("The notes match the release.");
      yield* settled;
      const requestId = tasks[1]!.request!.id;
      // The Hub posts, then restarts before it records the answer: its file still holds the report.
      const before = yield* saved.read(PERSONA_ID);
      yield* act({ kind: "postReport", personaId: PERSONA_ID, requestId });
      yield* saved.write(PERSONA_ID, before);
      const hub = people.ada.restart();
      clock.now += 61_000;
      yield* Effect.promise(() => hub.run({ kind: "assume", personaId: PERSONA_ID, model }));
      expect(
        yield* Effect.promise(() =>
          hub.run({ kind: "postReport", personaId: PERSONA_ID, requestId }),
        ),
      ).toEqual({ kind: "closed" });
      expect(yield* Effect.promise(() => hub.run({ kind: "heldReports" }))).toMatchObject({
        items: [],
      });
      expect(yield* reports).toMatchObject({ items: [{ text: "The notes match the release." }] });
    }).pipe(Effect.provide(stateDir)),
  );

  it.effect("hands over what happened to each request when the duty is released", () =>
    Effect.gen(function* () {
      const { accepted, settled, end, tasks, act, release, handedOn } = yield* onDuty;
      yield* accepted;
      end("Private finding: the notes leave out a change.");
      yield* settled;
      const requestId = tasks[1]!.request!.id;
      yield* act({ kind: "postReport", personaId: PERSONA_ID, requestId });
      yield* release;

      const note = yield* handedOn;
      expect(note).toEqual({
        goal: "",
        done: `- Reported: release-review from ria [${requestId}]`,
        next: "",
      });
    }),
  );

  it.effect("keeps the note current while it holds, so a lapsed duty still hands over", () =>
    Effect.gen(function* () {
      const clock = { now: 1_800_000_000_000 };
      const company = yield* onDutyWith({ dutyTimeoutSeconds: 60, clock: () => clock.now });
      yield* company.accepted;
      company.end("Private finding: the notes leave out a change.");
      yield* company.settled;
      yield* company.people.ada.desk.heartbeat;
      // The Hub is closed without a release.
      clock.now += 61_000;

      const note = yield* company.handedOn;
      expect(note?.next).toBe(
        `- Done, report not posted: release-review from ria [${company.tasks[1]!.request!.id}]`,
      );
      // Neither the request's words nor the run's leave with the note.
      expect(JSON.stringify(note)).not.toMatch(/release notes|Private finding/);
    }),
  );

  it.effect("hands over the note when the duty is let go for provider usage", () =>
    Effect.gen(function* () {
      const usage = { exhausted: false };
      const company = yield* onDutyWith({ usage: () => Effect.sync(() => ({ ...usage })) });
      yield* company.accepted;
      usage.exhausted = true;
      yield* company.people.ada.desk.heartbeat;

      expect((yield* company.handedOn)?.next).toContain("Being worked on: release-review from ria");
    }),
  );

  it.effect("leaves a note the holder wrote as they wrote it", () =>
    Effect.gen(function* () {
      const { accepted, people, act, handedOn } = yield* onDuty;
      yield* accepted;
      const note = { goal: "Ship on Friday.", done: "", next: "Ask about the changelog." };
      yield* act({ kind: "note", personaId: PERSONA_ID, note });
      yield* people.ada.desk.heartbeat;
      yield* act({ kind: "release", personaId: PERSONA_ID, note });

      expect(yield* handedOn).toEqual(note);
    }),
  );

  it.effect("checks on its schedule when the persona asks, and holds what it finds", () =>
    Effect.gen(function* () {
      const { loop, settled, tasks, end, held, act, reports } = yield* onDutyWith(
        {},
        { settings: { dutyWatchMinutes: 60 } },
      );
      yield* loop.tick;
      expect(tasks.map(({ phase }) => phase)).toEqual(["watch"]);
      expect(tasks[0]!.prompt).toContain("NOTHING TO REPORT");
      end("Nothing to report.");
      yield* settled;
      expect(yield* held).toMatchObject({ items: [] });
      // Not due again until an hour after it ended.
      yield* TestClock.adjust("59 minutes");
      yield* loop.tick;
      expect(tasks).toHaveLength(1);

      yield* TestClock.adjust("1 minute");
      yield* loop.tick;
      expect(tasks).toHaveLength(2);
      end("A release branch has no notes.");
      yield* settled;
      const found = yield* held;
      expect(found).toMatchObject({
        items: [
          {
            request: "Scheduled check",
            requester: { login: "ada" },
            text: "A release branch has no notes.",
            selfDirected: true,
          },
        ],
      });
      // No second check while the first finding waits for the holder.
      yield* TestClock.adjust("2 hours");
      yield* loop.tick;
      expect(tasks).toHaveLength(2);
      expect(yield* reports).toEqual(nothing);

      const requestId = found.kind === "heldReports" ? found.items[0]!.requestId : "";
      expect(yield* act({ kind: "postReport", personaId: PERSONA_ID, requestId })).toEqual({
        kind: "decided",
      });
      expect(yield* reports).toMatchObject({
        items: [{ text: "A release branch has no notes.", requester: { login: "ada" } }],
      });
      yield* loop.tick;
      expect(tasks).toHaveLength(3);
    }),
  );

  it.effect("does queued requests between its checks", () =>
    Effect.gen(function* () {
      const { loop, settled, tasks, end, request } = yield* onDutyWith(
        {},
        { settings: { dutyWatchMinutes: 15 } },
      );
      yield* loop.tick;
      yield* Effect.promise(() => request("Check the release notes."));
      end("NOTHING TO REPORT");
      yield* settled;
      yield* loop.tick;
      expect(tasks.map(({ phase }) => phase)).toEqual(["watch", "judge"]);
    }),
  );

  it.effect.each([
    { runsOn: "shared", refused: "own" },
    { runsOn: "sandbox", refused: "shared" },
  ] as const)("does the work only where the settings say: $runsOn", ({ runsOn, refused }) =>
    Effect.gen(function* () {
      const company = yield* onDutyWith(
        {},
        { settings: { dutyRunsOn: runsOn, dutyWatchMinutes: 60 }, machine: refused },
      );
      // It judges from anywhere, and neither checks nor works from here.
      yield* company.accepted;
      yield* company.loop.tick;
      expect(company.tasks.map(({ phase }) => phase)).toEqual(["judge"]);
      expect(company.people.ada.desk.duty.held()[0]!.note?.next).toContain(
        "Waiting for a holder on a machine the settings allow: release-review from ria",
      );

      const there = fakeRunner();
      const loop = makeDutyLoop(company.people.ada.desk.duty, there.runner, runsOn);
      yield* loop.tick;
      expect(there.tasks.map(({ phase }) => phase)).toEqual(["watch"]);
      there.end("NOTHING TO REPORT");
      yield* Effect.andThen(loop.tick, loop.tick);
      yield* loop.tick;
      expect(there.tasks.map(({ phase }) => phase)).toEqual(["watch", "work"]);
    }),
  );
});

describe("a persona's duty settings", () => {
  it("are off unless the bundle sets them", () => {
    expect(dutyPlan({ maxReviewRounds: 2 })).toEqual({});
    expect(dutyPlan({ dutyWatchMinutes: "60" })).toEqual({});
    expect(dutyPlan({ dutyWatchMinutes: 0 })).toEqual({});
  });

  it("keep the work from every machine when they name a place the Hub does not know", () => {
    expect(dutyPlan({ dutyRunsOn: "own" })).toEqual({ runsOn: "nowhere" });
  });

  it("never check more often than every 15 minutes", () => {
    expect(dutyPlan({ dutyWatchMinutes: 1 })).toEqual({ watchMinutes: 15 });
  });
});

describe("the hand-off note", () => {
  const entry = (status: "accepted" | "reported", subject: string) => ({ status, subject });

  it("replaces a request's earlier line, even one an earlier duty wrote", () => {
    const saved = { goal: "Ship.", done: "", next: "- Accepted, not done yet: a from ria [r1]" };
    expect(handOffNote(saved, new Map([["r1", entry("reported", "a from ria")]]))).toEqual({
      goal: "Ship.",
      done: "- Reported: a from ria [r1]",
      next: "",
    });
  });

  it("makes room by dropping its own oldest lines, never what a person wrote", () => {
    const entries = new Map(
      Array.from({ length: 100 }, (_, index) => [
        `r${index}`,
        entry("accepted", "release-review from ria"),
      ]),
    );
    const next = handOffNote(
      { goal: "", done: "", next: "Ask about the changelog." },
      entries,
    )!.next;
    expect(next.length).toBeLessThanOrEqual(4000);
    expect(next.startsWith("Ask about the changelog.\n")).toBe(true);
    expect(next).not.toContain("[r0]");
    expect(next).toContain("[r99]");
  });
});
