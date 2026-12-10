// @effect-diagnostics globalDate:off - the fake relay's duty clock is a plain number.
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import {
  PERSONA_ID,
  startPersonaCompany,
} from "../../../../../scripts/banneret/personas-browser.mjs";
import {
  heartbeatMillis,
  makePersonaDesk,
  readPersonaCapability,
  refusal,
  runPersonaHeartbeats,
  type PersonaCallError,
} from "./Personas.ts";

const model = { provider: "codex", id: "release-model" };
const note = { goal: "Ship the notes.", done: "Checked links.", next: "Confirm the date." };
const empty = { goal: "", done: "", next: "" };

/** A company on a clock the test moves, with a 60-second hold. */
const company = (
  options: {
    viewOnly?: boolean;
    empty?: boolean;
    /** What ada's machine reports about its provider usage. */
    usage?: () => Effect.Effect<{ exhausted: boolean; usagePercent?: number }>;
  } = {},
) => {
  const clock = { now: 1_800_000_000_000 };
  return Effect.acquireRelease(
    Effect.promise(() =>
      startPersonaCompany({ ...options, dutyTimeoutSeconds: 60, clock: () => clock.now }),
    ),
    (started) => Effect.promise(() => started.close()),
  ).pipe(Effect.map((started) => ({ ...started, clock })));
};
const release = PERSONA_ID;

describe("readPersonaCapability", () => {
  it("turns personas on only for version 1 with a positive whole timeout", () => {
    const me = { id: "p1", permissions: ["persona.assume", "persona.unknown", "chat.post"] };
    expect(readPersonaCapability({ personas: { version: 1, dutyTimeoutSeconds: 60 }, me })).toEqual(
      { feature: { dutyTimeoutSeconds: 60, permissions: ["assume"] }, meId: "p1" },
    );
    for (const personas of [
      undefined,
      { version: 2, dutyTimeoutSeconds: 60 },
      { version: 1, dutyTimeoutSeconds: 0 },
      { version: 1, dutyTimeoutSeconds: 1.5 },
      { version: 1 },
    ])
      expect(readPersonaCapability({ personas, me })).toBeNull();
  });

  it("reads no permissions when the relay lists none", () => {
    expect(
      readPersonaCapability({ personas: { version: 1, dutyTimeoutSeconds: 60 } })?.feature
        .permissions,
    ).toEqual([]);
  });

  it("beats three times per hold, at most once a second", () => {
    expect(heartbeatMillis({ dutyTimeoutSeconds: 60, permissions: [] })).toBe(20_000);
    expect(heartbeatMillis({ dutyTimeoutSeconds: 1, permissions: [] })).toBe(1000);
  });

  it("explains known refusals and fails closed on the rest", () => {
    expect(refusal({ status: 409, code: "persona_duty_held" })).toEqual({ kind: "held" });
    expect(refusal({ status: 403, code: "forbidden" })).toEqual({ kind: "forbidden" });
    expect(refusal({ status: 409, code: "something_new" })).toEqual({ kind: "unavailable" });
    expect(refusal({ status: 0, code: "network" })).toEqual({ kind: "unavailable" });
  });
});

describe("persona desk against the fake relay", () => {
  it.live("holds duty through heartbeats, refuses a second holder and hands over the note", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { people, clock } = yield* company();
        const { ada, kim } = people;
        const catalog = yield* Effect.promise(() => ada.run({ kind: "catalog" }));
        const items = catalog.kind === "catalog" ? catalog.items : [];
        expect(items.map(({ id, ready, duty }) => [id, ready, duty.kind])).toEqual([
          [release, true, "unheld"],
          ["knowledge-steward", false, "unheld"],
        ]);
        expect(
          yield* Effect.promise(() =>
            ada.run({ kind: "assume", personaId: release, model: { ...model, id: "other" } }),
          ),
        ).toEqual({ kind: "modelNotAllowed" });
        const held = yield* Effect.promise(() =>
          ada.run({ kind: "assume", personaId: release, model }),
        );
        expect(held).toMatchObject({
          kind: "persona",
          item: {
            duty: { kind: "you", holder: { login: "ada" }, stale: false },
            note: empty,
            model,
          },
        });
        expect(
          yield* Effect.promise(() => kim.run({ kind: "assume", personaId: release, model })),
        ).toEqual({ kind: "held" });
        expect(yield* Effect.promise(() => kim.run({ kind: "catalog" }))).toMatchObject({
          items: [{ duty: { kind: "other", holder: { login: "ada" } } }, {}],
        });

        // Heartbeats keep the hold past the timeout.
        for (let beat = 0; beat < 4; beat++) {
          clock.now += 40_000;
          yield* ada.desk.heartbeat;
        }
        yield* Effect.promise(() => ada.run({ kind: "note", personaId: release, note }));
        expect(yield* Effect.promise(() => ada.run({ kind: "catalog" }))).toMatchObject({
          items: [{ duty: { kind: "you" }, note }, {}],
        });

        const released = yield* Effect.promise(() =>
          ada.run({
            kind: "release",
            personaId: release,
            note: { ...note, done: "Checked links and dates." },
          }),
        );
        expect(released).toMatchObject({ kind: "persona", item: { duty: { kind: "unheld" } } });
        expect(released).not.toHaveProperty("item.note");
        expect(
          yield* Effect.promise(() => ada.run({ kind: "note", personaId: release, note })),
        ).toEqual({ kind: "notHolding" });
        // The next holder starts from the note written at release.
        expect(
          yield* Effect.promise(() => kim.run({ kind: "assume", personaId: release, model })),
        ).toMatchObject({
          item: { duty: { kind: "you" }, note: { ...note, done: "Checked links and dates." } },
        });
      }),
    ),
  );

  it.live("lets an unbeaten hold time out and forgets the session", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { people, clock } = yield* company();
        yield* Effect.promise(() => people.ada.run({ kind: "assume", personaId: release, model }));
        clock.now += 61_000;
        expect(yield* Effect.promise(() => people.ada.run({ kind: "catalog" }))).toMatchObject({
          items: [{ duty: { kind: "unheld" } }, {}],
        });
        expect(
          yield* Effect.promise(() => people.ada.run({ kind: "queue", personaId: release })),
        ).toEqual({ kind: "notHolding" });
      }),
    ),
  );

  it.live("keeps a stale hold until the holder loads the approved bundle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { people, approve } = yield* company();
        const { ada } = people;
        yield* Effect.promise(() => ada.run({ kind: "assume", personaId: release, model }));
        yield* Effect.promise(() => approve("Review release notes and dates."));
        yield* ada.desk.heartbeat;
        expect(yield* Effect.promise(() => ada.run({ kind: "catalog" }))).toMatchObject({
          items: [{ duty: { kind: "you", stale: true } }, {}],
        });
        expect(yield* Effect.promise(() => ada.run({ kind: "queue", personaId: release }))).toEqual(
          { kind: "outdated" },
        );
        expect(
          yield* Effect.promise(() => ada.run({ kind: "reload", personaId: release })),
        ).toMatchObject({ item: { duty: { kind: "you", stale: false } } });
        expect(yield* Effect.promise(() => ada.run({ kind: "queue", personaId: release }))).toEqual(
          { kind: "queue", items: [] },
        );
      }),
    ),
  );

  it.live("lists approvals with the requester and closes a request at the first decision", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { people, request } = yield* company();
        const { ada, kim } = people;
        const asked = yield* Effect.promise(() => request("Check the release screenshots."));
        const approvals = yield* Effect.promise(() => ada.run({ kind: "approvals" }));
        expect(approvals).toMatchObject({
          kind: "approvals",
          items: [
            {
              personaId: release,
              personaName: "Release guide",
              requests: [
                {
                  id: asked.id,
                  text: "Check the release screenshots.",
                  requester: { login: "ria" },
                  state: "awaiting_approval",
                },
              ],
              grants: [],
            },
          ],
        });
        const decide = {
          kind: "decideRequest",
          personaId: release,
          requestId: asked.id,
          reason: "Approved in the Hub.",
        } as const;
        expect(yield* Effect.promise(() => ada.run({ ...decide, decision: "accept" }))).toEqual({
          kind: "decided",
        });
        expect(yield* Effect.promise(() => kim.run({ ...decide, decision: "refuse" }))).toEqual({
          kind: "closed",
        });
        expect(yield* Effect.promise(() => kim.run({ kind: "approvals" }))).toEqual({
          kind: "approvals",
          items: [],
        });
      }),
    ),
  );

  it.live("admits a personal chat on the approved bundle and posts only what is shared", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { people, approve } = yield* company();
        const { ada, kim } = people;
        const chat = "persona-chat-1";
        const reports = () =>
          Effect.promise(() => kim.run({ kind: "reports", personaId: release }));
        const audit = () =>
          Effect.promise(() => kim.call("POST", "personas/" + release, { op: "audit" }));

        expect(yield* ada.desk.personal.open(chat, release, model)).toMatchObject({
          personaName: "Release guide",
          bundle: { instructions: "Review release notes." },
        });
        const other = yield* Effect.flip(
          ada.desk.personal.open(chat, release, { ...model, id: "other" }),
        );
        expect(other).toMatchObject({ result: { kind: "modelNotAllowed" } });

        yield* ada.desk.personal.toolUsed(chat, "command_execution");
        expect(JSON.stringify(yield* audit())).toContain("command_execution");
        // Nothing of the chat is in the reports until the person shares it.
        expect(yield* reports()).toMatchObject({ kind: "reports", items: [] });
        yield* ada.desk.personal.report(chat, release, model, "The notes are ready.");
        expect(yield* reports()).toMatchObject({
          items: [{ text: "The notes are ready.", operator: { login: "ada" } }],
        });

        // A newly approved version is what the next turn gets.
        yield* Effect.promise(() => approve("Review release notes and dates."));
        expect(yield* ada.desk.personal.open(chat, release, model)).toMatchObject({
          bundle: { instructions: "Review release notes and dates." },
        });
      }),
    ),
  );

  it.live("refuses a personal chat without the use permission", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { people } = yield* company({ viewOnly: true });
        expect(
          yield* Effect.flip(people.ada.desk.personal.open("persona-chat-1", release, model)),
        ).toMatchObject({ result: { kind: "forbidden" } });
      }),
    ),
  );

  it.live("lets the duty go at the next heartbeat once the holder's usage runs out", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let usage = { exhausted: false, usagePercent: 40 };
        const { people } = yield* company({ usage: () => Effect.succeed(usage) });
        const { ada, kim } = people;
        yield* Effect.promise(() => ada.run({ kind: "assume", personaId: release, model }));
        yield* ada.desk.heartbeat;
        expect(yield* Effect.promise(() => ada.run({ kind: "catalog" }))).toMatchObject({
          items: [{ duty: { kind: "you" } }, {}],
        });
        usage = { exhausted: true, usagePercent: 100 };
        yield* ada.desk.heartbeat;
        expect(yield* Effect.promise(() => ada.run({ kind: "catalog" }))).toMatchObject({
          items: [{ duty: { kind: "unheld" }, releasedForUsage: true }, {}],
        });
        // The next holder takes it, and the reason is gone.
        yield* Effect.promise(() => kim.run({ kind: "assume", personaId: release, model }));
        const after = yield* Effect.promise(() => ada.run({ kind: "catalog" }));
        expect(after).toMatchObject({ items: [{ duty: { kind: "other" } }, {}] });
        expect(after).not.toHaveProperty("items.0.releasedForUsage");
      }),
    ),
  );

  it.live("asks nothing of the relay for approvals or duty without the permissions", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { people } = yield* company({ viewOnly: true });
        const { ada } = people;
        expect(ada.desk.feature()).toEqual({ dutyTimeoutSeconds: 60, permissions: [] });
        expect(yield* Effect.promise(() => ada.run({ kind: "approvals" }))).toEqual({
          kind: "approvals",
          items: [],
        });
        expect(
          yield* Effect.promise(() => ada.run({ kind: "assume", personaId: release, model })),
        ).toEqual({ kind: "forbidden" });
        expect(
          yield* Effect.promise(() => ada.run({ kind: "models", personaId: release })),
        ).toEqual({ kind: "models", models: null });
      }),
    ),
  );
});

/**
 * A relay that only counts time: duty is held until `expires`, and a heartbeat after that is a lapse.
 * `slowStart` makes one persona's session start take that many seconds, as a slow relay would.
 */
const timedRelay = (
  timeoutSeconds: number,
  slowStart: Record<string, number> = {},
  releaseError?: PersonaCallError,
) => {
  const hash = "a".repeat(64);
  const operator = { id: "p1", login: "ada" };
  const expires = new Map<string, number>();
  const lapses: string[] = [];
  const beats: string[] = [];
  const holder = (id: string) => ({
    operator,
    expiresAt: new Date(expires.get(id) ?? 0).toISOString(),
    stale: false,
  });
  const session = (id: string) => ({
    op: "session",
    session: { sessionId: "s-" + id, bundleHash: hash, model, mode: "duty", operator },
    bundle: { instructions: "Review.", skills: [], tools: [], settings: {} },
    memory: [],
  });
  const fail = (status: number, code: string): PersonaCallError => ({ status, code });
  const relay = {
    get: () =>
      Effect.sync(() => ({
        body: {
          items: ["alpha", "beta"].map((id) => ({
            id,
            name: id,
            approvedHash: hash,
            identity: { provider: "codex", id: "release-model" },
            duty: expires.has(id) ? holder(id) : null,
          })),
        },
      })),
    post: (id: string, command: { op: string }) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        switch (command.op) {
          case "start":
            if (slowStart[id]) yield* Effect.sleep(`${slowStart[id]} seconds`);
            return { body: session(id) };
          case "session_state":
            return { body: session(id) };
          case "assume":
            expires.set(id, (yield* Clock.currentTimeMillis) + timeoutSeconds * 1000);
            return { body: { op: "duty", duty: holder(id) } };
          case "heartbeat": {
            beats.push(`${id}@${Math.round(now / 1000)}`);
            if ((expires.get(id) ?? 0) < now) {
              lapses.push(id);
              expires.delete(id);
              return yield* Effect.fail(fail(409, "persona_duty_held"));
            }
            expires.set(id, now + timeoutSeconds * 1000);
            return { body: { op: "duty", duty: holder(id) } };
          }
          case "release":
            if (releaseError) return yield* Effect.fail(releaseError);
            expires.delete(id);
            return { body: { op: "duty", duty: null } };
          default:
            return yield* Effect.fail(fail(500, "unexpected_" + command.op));
        }
      }),
  };
  return { relay, lapses, beats, held: (id: string) => expires.has(id) };
};
const advertise = (timeoutSeconds: number) => ({
  personas: { version: 1, dutyTimeoutSeconds: timeoutSeconds },
  me: { id: "p1", permissions: ["persona.assume", "persona.use"] },
});

describe("the real heartbeat loop", () => {
  it.effect(
    "renews a new hold in time although personas were off and the timer slept a minute",
    () =>
      Effect.gen(function* () {
        const fake = timedRelay(30);
        const desk = makePersonaDesk(fake.relay);
        yield* Effect.forkScoped(runPersonaHeartbeats(desk));
        // Personas off: the loop is asleep on its one-minute wait.
        yield* TestClock.adjust("5 seconds");
        desk.capabilities(advertise(30));
        expect(yield* desk.run({ kind: "assume", personaId: "alpha", model })).toMatchObject({
          kind: "persona",
          item: { duty: { kind: "you" } },
        });
        for (let second = 0; second < 150; second++) yield* TestClock.adjust("1 second");
        expect(fake.lapses).toEqual([]);
        expect(fake.held("alpha")).toBe(true);
        // About three beats per timeout: one right after the assume, then every ten seconds.
        const times = fake.beats.map((beat) => Number(beat.split("@")[1]));
        expect(times[0]).toBe(5);
        expect(Math.max(...times.slice(1).map((time, i) => time - times[i]!))).toBeLessThanOrEqual(
          10,
        );
      }),
  );

  it.effect("keeps renewing one persona while another persona's assume is slow", () =>
    Effect.gen(function* () {
      const fake = timedRelay(30, { beta: 45 });
      const desk = makePersonaDesk(fake.relay);
      desk.capabilities(advertise(30));
      yield* Effect.forkScoped(runPersonaHeartbeats(desk));
      yield* desk.run({ kind: "assume", personaId: "alpha", model });
      yield* Effect.forkScoped(desk.run({ kind: "assume", personaId: "beta", model }));
      for (let second = 0; second < 80; second++) yield* TestClock.adjust("1 second");
      expect(fake.lapses).toEqual([]);
      expect(fake.held("alpha")).toBe(true);
      expect(fake.held("beta")).toBe(true);
    }),
  );

  it.effect("stops renewing once a refused release says the duty is not held, not before", () =>
    Effect.gen(function* () {
      const gone = timedRelay(30, {}, { status: 403, code: "forbidden" });
      const desk = makePersonaDesk(gone.relay);
      desk.capabilities(advertise(30));
      yield* Effect.forkScoped(runPersonaHeartbeats(desk));
      yield* desk.run({ kind: "assume", personaId: "alpha", model });
      const done = { goal: "", done: "", next: "" };
      expect(yield* desk.run({ kind: "release", personaId: "alpha", note: done })).toEqual({
        kind: "forbidden",
      });
      const before = gone.beats.length;
      for (let second = 0; second < 60; second++) yield* TestClock.adjust("1 second");
      expect(gone.beats.length).toBe(before);

      // A relay that cannot be reached keeps the duty so the release can be tried again.
      const down = timedRelay(30, {}, { status: 0, code: "network" });
      const other = makePersonaDesk(down.relay);
      other.capabilities(advertise(30));
      yield* Effect.forkScoped(runPersonaHeartbeats(other));
      yield* other.run({ kind: "assume", personaId: "alpha", model });
      expect(yield* other.run({ kind: "release", personaId: "alpha", note: done })).toEqual({
        kind: "unavailable",
      });
      const kept = down.beats.length;
      for (let second = 0; second < 30; second++) yield* TestClock.adjust("1 second");
      expect(down.beats.length).toBeGreaterThan(kept);
    }),
  );
});
