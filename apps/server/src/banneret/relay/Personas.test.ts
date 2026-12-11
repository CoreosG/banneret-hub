// @effect-diagnostics globalDate:off - the fake relay's duty clock is a plain number.
import { describe, expect, it } from "@effect/vitest";
import type {
  PersonaHubAction,
  PersonaHubResult,
  PersonaHubSettingsChange,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import {
  PERSONA_ID,
  startPersonaCompany,
} from "../../../../../scripts/banneret/personas-browser.mjs";
import { PERSONA_TEMPLATES } from "../personas/templates.ts";
import {
  heartbeatMillis,
  makePersonaDesk,
  readPersonaCapability,
  refusal,
  runPersonaHeartbeats,
  type PersonaCallError,
  type PersonaRelay,
} from "./Personas.ts";
import type { SavedToolCalls } from "./PersonaToolCalls.ts";

const model = { provider: "codex", id: "release-model" };
const note = { goal: "Ship the notes.", done: "Checked links.", next: "Confirm the date." };
const empty = { goal: "", done: "", next: "" };

/** A company on a clock the test moves, with a 60-second hold. */
const company = (
  options: {
    viewOnly?: boolean;
    empty?: boolean;
    dutyLoop?: boolean;
    /** What ada's machine reports about its provider usage. */
    usage?: () => Effect.Effect<{ exhausted: boolean; usagePercent?: number }>;
    toolCalls?: PersonaRelay["toolCalls"];
    lateToolCalls?: boolean;
    network?: { down: boolean; losesReplies: boolean };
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

/** Where a desk saves unsent tool calls, and the names of the ones waiting. */
const toolCallStore = () => {
  let saved: SavedToolCalls | null = null;
  return {
    read: Effect.sync(() => saved),
    write: (calls: SavedToolCalls) => Effect.sync(() => void (saved = calls)),
    unsent: () => saved?.unsent.map(({ tool }) => tool) ?? [],
  };
};
/** The tool calls in the persona's audit log on the relay. */
const recordedTools = (manager: {
  readonly call: (method: string, path: string, body?: unknown) => Promise<unknown>;
}) =>
  Effect.promise(() => manager.call("POST", "personas/" + release, { op: "audit" })).pipe(
    Effect.map((reply) =>
      (reply as { items: Array<{ target?: { kind: string; name?: string } }> }).items.flatMap(
        ({ target }) => (target?.kind === "tool" ? [target.name] : []),
      ),
    ),
  );

describe("readPersonaCapability", () => {
  it("turns personas on only for version 1 with a positive whole timeout", () => {
    const me = { id: "p1", permissions: ["persona.assume", "persona.unknown", "chat.post"] };
    expect(readPersonaCapability({ personas: { version: 1, dutyTimeoutSeconds: 60 }, me })).toEqual(
      { feature: { dutyTimeoutSeconds: 60, permissions: ["assume"] }, meId: "p1" },
    );
    expect(
      readPersonaCapability({
        personas: { version: 1, dutyTimeoutSeconds: 60, lateToolCalls: true },
        me,
      }),
    ).toMatchObject({ lateToolCalls: true });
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
  it.live("admits a duty run on a shared machine only for the person on duty", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { people, approve } = yield* company();
        const { ada, kim } = people;
        const open = (who: typeof ada, operatorId: string) =>
          Effect.result(who.desk.seat.open("persona-chat-seat", release, model, operatorId));
        const refusedAs = (kind: string) => ({ _tag: "Failure", failure: { result: { kind } } });
        yield* Effect.promise(() => approve("Review release notes.", { dutyRunsOn: "shared" }));
        // Nobody holds the duty.
        expect(yield* open(ada, ada.me.id)).toMatchObject(refusedAs("notHolding"));
        yield* Effect.promise(() => ada.run({ kind: "assume", personaId: release, model }));
        // Kim is not ada, whatever the request says, and does not hold the duty.
        expect(yield* open(kim, ada.me.id)).toMatchObject(refusedAs("notHolding"));
        expect(yield* open(kim, kim.me.id)).toMatchObject(refusedAs("notHolding"));
        // A note of ada's that is not shared stays out of the run.
        yield* ada.desk.personal.propose("persona-chat-own", release, model, "My own note.");
        expect(yield* open(ada, ada.me.id)).toMatchObject({
          _tag: "Success",
          success: { bundle: { instructions: "Review release notes." }, notes: [] },
        });
        // A persona the company does not keep to shared machines is not run on one.
        yield* Effect.promise(() => approve("Review release notes and dates."));
        expect(yield* open(ada, ada.me.id)).toMatchObject(refusedAs("forbidden"));
      }),
    ),
  );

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

        expect(yield* ada.desk.personal.open(chat, release, model)).toMatchObject({
          personaName: "Release guide",
          bundle: { instructions: "Review release notes." },
        });
        const other = yield* Effect.flip(
          ada.desk.personal.open(chat, release, { ...model, id: "other" }),
        );
        expect(other).toMatchObject({ result: { kind: "modelNotAllowed" } });

        yield* ada.desk.personal.toolUsed(chat, "command_execution", "item-1");
        yield* ada.desk.sendToolCalls;
        expect(yield* recordedTools(kim)).toEqual(["command_execution"]);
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

  it.live("keeps a tool call until the relay has it, and has it recorded once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const network = { down: false, losesReplies: false };
        const store = toolCallStore();
        const { people } = yield* company({ network, toolCalls: store });
        const { ada, kim } = people;
        const chat = "persona-chat-1";
        yield* ada.desk.personal.open(chat, release, model);

        network.down = true;
        yield* ada.desk.personal.toolUsed(chat, "command_execution", "item-1");
        yield* ada.desk.sendToolCalls;
        expect(store.unsent()).toEqual(["command_execution"]);
        expect(yield* recordedTools(kim)).toEqual([]);

        // The relay records it, but its answer never arrives.
        network.down = false;
        network.losesReplies = true;
        yield* ada.desk.sendToolCalls;
        expect(store.unsent()).toEqual(["command_execution"]);

        network.losesReplies = false;
        const calledAt = (yield* store.read)?.unsent[0]?.calledAt;
        yield* ada.desk.sendToolCalls;
        expect(store.unsent()).toEqual([]);
        expect(yield* recordedTools(kim)).toEqual(["command_execution"]);
        // The relay keeps the time the call ran, not only the time it arrived.
        expect(
          yield* Effect.promise(() => kim.call("POST", "personas/" + release, { op: "audit" })),
        ).toMatchObject({
          items: expect.arrayContaining([expect.objectContaining({ calledAt })]),
        });
      }),
    ),
  );

  it.live("records after a restart what was not sent, and a call before the chat's next turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const network = { down: false, losesReplies: false };
        const store = toolCallStore();
        const { people } = yield* company({ network, toolCalls: store });
        const { ada, kim } = people;
        const chat = "persona-chat-1";
        yield* ada.desk.personal.open(chat, release, model);
        network.down = true;
        yield* ada.desk.personal.toolUsed(chat, "command_execution", "item-1");

        const restarted = ada.restart();
        yield* restarted.desk.personal.toolUsed(chat, "web_search", "item-2");
        network.down = false;
        yield* restarted.desk.sendToolCalls;
        expect(yield* recordedTools(kim)).toEqual(["command_execution", "web_search"]);
        expect(store.unsent()).toEqual([]);
      }),
    ),
  );

  it.live("records a late call of a duty that ended, and drops one the relay cannot take", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const network = { down: false, losesReplies: false };
        const store = toolCallStore();
        // First in line: a session the relay never started.
        const unknown = { sessionId: "ses_unknown", bundleHash: "0".repeat(64), model };
        yield* store.write({
          sessions: {},
          unsent: [
            {
              callId: "gone",
              calledAt: "2026-01-01T00:00:00.000Z",
              tool: "web_search",
              personaId: release,
              proof: unknown,
            },
          ],
        });
        const { people, clock, approve } = yield* company({ network, toolCalls: store });
        const { ada, kim } = people;
        const run = "persona-chat-duty";
        yield* Effect.promise(() => ada.run({ kind: "assume", personaId: release, model }));
        yield* ada.desk.duty.open(run, release, model, ada.desk.duty.held()[0]!.session);

        // The outage outlasts the hold, and a new version is approved meanwhile.
        network.down = true;
        yield* ada.desk.personal.toolUsed(run, "file_change", "item-1");
        clock.now += 120_000;
        yield* Effect.promise(() => approve("Review release notes and dates."));
        network.down = false;
        yield* ada.desk.sendToolCalls;
        expect(yield* recordedTools(kim)).toEqual(["file_change"]);
        expect(store.unsent()).toEqual([]);
      }),
    ),
  );

  it.live("sends an older relay no call id or time, and only while the session can act", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const network = { down: false, losesReplies: false };
        const store = toolCallStore();
        const { people, clock } = yield* company({
          network,
          toolCalls: store,
          lateToolCalls: false,
        });
        const { ada, kim } = people;
        const chat = "persona-chat-1";
        yield* ada.desk.personal.open(chat, release, model);
        network.down = true;
        yield* ada.desk.personal.toolUsed(chat, "command_execution", "item-1");
        yield* ada.desk.sendToolCalls;
        expect(store.unsent()).toEqual(["command_execution"]);
        // This relay refuses a request with a call id or time, so its recording shows neither went.
        network.down = false;
        yield* ada.desk.sendToolCalls;
        expect(yield* recordedTools(kim)).toEqual(["command_execution"]);

        // A duty that ended while its call waited: the relay takes it no more.
        const run = "persona-chat-duty";
        yield* Effect.promise(() => ada.run({ kind: "assume", personaId: release, model }));
        yield* ada.desk.duty.open(run, release, model, ada.desk.duty.held()[0]!.session);
        network.down = true;
        yield* ada.desk.personal.toolUsed(run, "file_change", "item-2");
        clock.now += 120_000;
        network.down = false;
        yield* ada.desk.sendToolCalls;
        expect(yield* recordedTools(kim)).toEqual(["command_execution"]);
        expect(store.unsent()).toEqual([]);
      }),
    ),
  );

  it.live("shares a note proposed from a personal chat only once a manager accepts it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { people } = yield* company();
        const { ada, kim, ria } = people;
        const waiting = Effect.promise(() => ada.run({ kind: "memoryProposals" }));
        const notes = (who: typeof ada, chat: string) =>
          Effect.map(who.desk.personal.open(chat, release, model), (context) => context.notes);
        const decide = (memoryId: string, decision: "accept" | "refuse") =>
          Effect.promise(() =>
            ada.run({ kind: "decideMemory", personaId: release, memoryId, decision }),
          );
        const propose = (text: string) =>
          kim.desk.personal.propose("persona-chat-kim", release, model, text);

        yield* propose("Check the changelog links.");
        yield* propose("I like short notes.");
        // Proposing shares nothing: another person's chat does not get either note.
        expect(yield* notes(ada, "persona-chat-ada")).toEqual([]);
        const proposed = yield* waiting;
        if (proposed.kind !== "memoryProposals") throw new Error(proposed.kind);
        expect(proposed.items).toMatchObject([
          {
            personaId: release,
            personaName: "Release guide",
            text: "Check the changelog links.",
            proposedBy: { login: "kim" },
          },
          { text: "I like short notes." },
        ]);
        // Someone who does not manage personas sees no notes, and no error.
        expect(yield* Effect.promise(() => ria.run({ kind: "memoryProposals" }))).toEqual({
          kind: "memoryProposals",
          items: [],
        });

        const [shared, kept] = proposed.items;
        yield* decide(shared!.id, "accept");
        yield* decide(kept!.id, "refuse");
        expect(yield* waiting).toEqual({ kind: "memoryProposals", items: [] });
        expect(yield* notes(ada, "persona-chat-ada")).toEqual([
          { text: "Check the changelog links.", shared: true },
        ]);
        // A note kept private stays in the chats of the person who proposed it.
        expect(yield* notes(kim, "persona-chat-kim")).toEqual([
          { text: "Check the changelog links.", shared: true },
          { text: "I like short notes.", shared: false },
        ]);
        expect(yield* decide(kept!.id, "accept")).toEqual({ kind: "closed" });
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

describe("persona settings", () => {
  const settingsOf = (result: PersonaHubResult) => {
    if (result.kind !== "settings") throw new Error(`Expected settings, got ${result.kind}.`);
    return result.settings;
  };

  it.effect("shows the version waiting for review and approves it", () =>
    Effect.gen(function* () {
      const { people } = yield* company();
      const { ada, kim } = people;
      yield* Effect.promise(() =>
        kim.call("POST", "personas/" + release, {
          op: "put_bundle",
          bundle: { instructions: "Check the dates too.", skills: [], tools: [], settings: {} },
        }),
      );
      const before = settingsOf(
        yield* Effect.promise(() => ada.run({ kind: "settings", personaId: release })),
      );
      expect(before).toMatchObject({
        name: "Release guide",
        approvedVersion: 1,
        pending: { version: 2 },
        bundle: { instructions: "Check the dates too." },
      });
      const after = settingsOf(
        yield* Effect.promise(() =>
          ada.run({
            kind: "approveBundle",
            personaId: release,
            bundleHash: before.pending!.bundleHash,
          }),
        ),
      );
      expect(after).toMatchObject({ approvedVersion: 2, pending: null });
      expect(after.activity[0]?.action).toBe("approve_bundle");
    }),
  );

  it.effect("saves one change without dropping the others, and refuses a bad entry", () =>
    Effect.gen(function* () {
      const { people } = yield* company();
      const save = (change: PersonaHubSettingsChange) =>
        Effect.promise(() => people.ada.run({ kind: "saveSettings", personaId: release, change }));
      const rule = { requestType: "release-review", role: "staff", handling: "judge" } as const;
      yield* save({ showUsage: true });
      yield* save({ rule: { ...rule, handling: "auto" } });
      yield* save({ rule });
      // The company lists one model, so there is no second tier to ask for.
      expect(yield* save({ minimumTier: 2 })).toEqual({ kind: "invalid" });
      yield* save({ minimumTier: 1 });
      const saved = settingsOf(yield* save({ repositories: ["github.com/example-org/docs"] }));
      expect(saved).toMatchObject({
        name: "Release guide",
        models: [model],
        minimumTier: 1,
        showUsage: true,
        bufferWhileHeld: false,
        rules: [rule],
        repositories: ["github.com/example-org/docs"],
      });
      // Removing a rule takes only the one for that request type and role.
      const other = { ...rule, role: "persona_operator" };
      yield* save({ rule: other });
      const { requestType, role } = rule;
      expect(settingsOf(yield* save({ removeRule: { requestType, role } })).rules).toEqual([other]);
      expect(settingsOf(yield* save({ minimumTier: null })).minimumTier).toBeNull();
      expect(yield* save({ repositories: ["not a repository"] })).toEqual({ kind: "invalid" });
    }),
  );

  it.effect("renames a persona and lists its models, never fewer than the minimum tier", () =>
    Effect.gen(function* () {
      const { people } = yield* company();
      const save = (change: PersonaHubSettingsChange) =>
        Effect.promise(() => people.ada.run({ kind: "saveSettings", personaId: release, change }));
      const second = { provider: "claudeAgent", id: "release-model-large" };
      const saved = settingsOf(
        yield* save({ name: "  Release lead ", models: [model, second], minimumTier: 2 }),
      );
      expect(saved).toMatchObject({
        name: "Release lead",
        models: [model, second],
        minimumTier: 2,
      });
      // Dropping a model would leave the tier pointing past the list: nothing is saved.
      expect(yield* save({ models: [model] })).toEqual({ kind: "invalid" });
      expect(settingsOf(yield* save({ showUsage: true })).models).toEqual([model, second]);
      expect(settingsOf(yield* save({ models: [model], minimumTier: null })).models).toEqual([
        model,
      ]);
    }),
  );

  it.effect("says whether this machine runs the duty loop", () =>
    Effect.gen(function* () {
      for (const dutyLoop of [false, true]) {
        const { people } = yield* company({ dutyLoop });
        const held = yield* Effect.promise(() => people.ada.run({ kind: "heldReports" }));
        expect(held).toMatchObject({ dutyLoop });
      }
    }),
  );

  it.effect("saves an edited bundle as a new version that waits for approval", () =>
    Effect.gen(function* () {
      const { people } = yield* company();
      const { ada, ria } = people;
      const read = Effect.map(
        Effect.promise(() => ada.run({ kind: "settings", personaId: release })),
        settingsOf,
      );
      const before = yield* read;
      const tools = [
        { name: "banneret_needs_you", repositoryAccess: false },
        { name: "release.merge", repositoryAccess: true, permission: "merge.approve" },
      ];
      const save = (
        instructions: string,
        baseHash: string,
        as = ada,
        settings = '{"maxReviewRounds":3}',
      ) =>
        Effect.promise(() =>
          as.run({
            kind: "saveBundle",
            personaId: release,
            baseHash,
            instructions,
            skills: [{ name: "Release notes", text: "Compare them with the tag." }],
            tools,
            settings,
          }),
        );
      const first = before.bundle!;
      expect(yield* save("Check the dates.", first.hash, ria)).toEqual({ kind: "forbidden" });

      const saved = settingsOf(yield* save("Check the dates.", first.hash));
      expect(saved).toMatchObject({
        approvedVersion: before.approvedVersion,
        pending: { version: 2 },
        bundle: {
          instructions: "Check the dates.",
          skills: [{ name: "Release notes" }],
          tools,
          settings: '{\n  "maxReviewRounds": 3\n}',
        },
      });
      // Settings that are not one JSON object store nothing.
      for (const settings of ["[3]", "rounds: 3"])
        expect(yield* save("Check the tags.", saved.bundle!.hash, ada, settings)).toEqual({
          kind: "invalid",
        });
      // An edit that started from the version before is not allowed to replace this one.
      expect(yield* save("Check the links.", first.hash)).toEqual({ kind: "changed" });
      expect((yield* read).bundle?.instructions).toBe("Check the dates.");
    }),
  );

  it.effect("restores an earlier version as a new one that waits for approval", () =>
    Effect.gen(function* () {
      const { people } = yield* company();
      const { ada, ria } = people;
      const run = (action: PersonaHubAction, as = ada) => Effect.promise(() => as.run(action));
      const read = Effect.map(run({ kind: "settings", personaId: release }), settingsOf);
      const first = (yield* read).bundle!;
      yield* run({
        kind: "saveBundle",
        personaId: release,
        baseHash: first.hash,
        instructions: "The second.",
        skills: [],
        tools: [],
        settings: "",
      });
      const restore = (bundleHash: string, as = ada) =>
        run({ kind: "restoreBundle", personaId: release, bundleHash }, as);
      expect(yield* restore(first.hash, ria)).toEqual({ kind: "forbidden" });

      const restored = settingsOf(yield* restore(first.hash));
      expect(restored).toMatchObject({
        approvedVersion: 1,
        pending: { version: 3 },
        bundle: { instructions: first.instructions, skills: first.skills, tools: first.tools },
        earlierVersions: [{ version: 2 }, { version: 1, bundleHash: first.hash }],
      });
      expect(restored.bundle!.settings).toContain('"restoredFromVersion": 1');
      // The newest version is not an earlier one.
      expect(yield* restore(restored.bundle!.hash)).toEqual({ kind: "invalid" });
      // The same version can be restored again, and still makes a new one.
      expect(settingsOf(yield* restore(first.hash)).pending).toMatchObject({ version: 4 });
    }),
  );

  it.effect("shows a manager what an earlier version holds", () =>
    Effect.gen(function* () {
      const { people } = yield* company();
      const { ada, ria } = people;
      const run = (action: PersonaHubAction, as = ada) => Effect.promise(() => as.run(action));
      const read = Effect.map(run({ kind: "settings", personaId: release }), settingsOf);
      const first = (yield* read).bundle!;
      const second = settingsOf(
        yield* run({
          kind: "saveBundle",
          personaId: release,
          baseHash: first.hash,
          instructions: "The second.",
          skills: [],
          tools: [],
          settings: "",
        }),
      ).bundle!;
      yield* run({ kind: "approveBundle", personaId: release, bundleHash: second.hash });
      const open: PersonaHubAction = {
        kind: "bundleVersion",
        personaId: release,
        bundleHash: first.hash,
      };
      expect(yield* run(open)).toEqual({ kind: "bundleVersion", bundle: first });
      // A replaced version is for managers only, and reading it changes nothing.
      expect(yield* run(open, ria)).toEqual({ kind: "forbidden" });
      expect(yield* read).toMatchObject({ approvedVersion: 2, pending: null, bundle: second });
    }),
  );

  it.effect("saves what the persona may delegate, replacing the whole list", () =>
    Effect.gen(function* () {
      const { people } = yield* company();
      const save = (change: PersonaHubSettingsChange) =>
        Effect.promise(() => people.ada.run({ kind: "saveSettings", personaId: release, change }));
      const delegations = [
        {
          permission: "merge.approve",
          conditions: [
            { kind: "checks_passed" as const },
            { kind: "requester_role" as const, role: "staff" },
          ],
        },
        { permission: "deploy.run", conditions: [] },
      ];
      expect(settingsOf(yield* save({ delegations })).delegations).toEqual(delegations);
      // Another setting leaves them as they are.
      expect(settingsOf(yield* save({ showUsage: true })).delegations).toEqual(delegations);
      expect(settingsOf(yield* save({ delegations: [] })).delegations).toEqual([]);
    }),
  );

  it.effect("says so when an edit puts an earlier version's content back", () =>
    Effect.gen(function* () {
      const { people } = yield* company();
      const save = (instructions: string, baseHash: string) =>
        Effect.promise(() =>
          people.ada.run({
            kind: "saveBundle",
            personaId: release,
            baseHash,
            instructions,
            skills: [],
            tools: [],
            settings: "",
          }),
        );
      const hash = settingsOf(
        yield* Effect.promise(() => people.ada.run({ kind: "settings", personaId: release })),
      ).bundle!.hash;
      const second = settingsOf(yield* save("The second.", hash)).bundle!.hash;
      const third = settingsOf(yield* save("The third.", second)).bundle!.hash;
      expect(yield* save("The second.", third)).toEqual({ kind: "duplicate" });
    }),
  );

  it.effect("shows the duty loop's settings only where the loop is on", () =>
    Effect.gen(function* () {
      const { people } = yield* company();
      const read = yield* Effect.promise(() =>
        people.ada.run({ kind: "settings", personaId: release }),
      );
      expect(settingsOf(read).bundle).not.toHaveProperty("duty");
    }),
  );

  it.effect("saves the duty loop's settings as a new version, also when going back", () =>
    Effect.gen(function* () {
      const { people } = yield* company({ dutyLoop: true });
      const { ada, ria } = people;
      const read = Effect.map(
        Effect.promise(() => ada.run({ kind: "settings", personaId: release })),
        settingsOf,
      );
      const before = yield* read;
      expect(before.bundle?.duty).toEqual({ watchMinutes: null, runsOn: "any" });
      const save = (
        baseHash: string,
        watchMinutes: number | null,
        runsOn: "any" | "shared" | "sandbox",
        as = ada,
      ) =>
        Effect.promise(() =>
          as.run({ kind: "saveDutySettings", personaId: release, baseHash, watchMinutes, runsOn }),
        );
      const first = before.bundle!.hash;
      expect(yield* save(first, 60, "shared", ria)).toEqual({ kind: "forbidden" });

      const on = settingsOf(yield* save(first, 60, "shared"));
      expect(on).toMatchObject({
        approvedVersion: before.approvedVersion,
        pending: { version: 2 },
        bundle: {
          instructions: before.bundle!.instructions,
          duty: { watchMinutes: 60, runsOn: "shared" },
        },
      });
      expect(yield* save(first, 30, "any")).toEqual({ kind: "changed" });
      // Saving what is already there adds nothing.
      expect(settingsOf(yield* save(on.bundle!.hash, 60, "shared")).pending?.version).toBe(2);

      // Off again has the first version's settings, and still becomes a version to approve.
      const off = settingsOf(yield* save(on.bundle!.hash, null, "any"));
      expect(off).toMatchObject({
        pending: { version: 3 },
        bundle: { duty: { watchMinutes: null, runsOn: "any" } },
      });
      expect(settingsOf(yield* save(off.bundle!.hash, 60, "shared"))).toMatchObject({
        pending: { version: 4 },
        bundle: { duty: { watchMinutes: 60, runsOn: "shared" } },
      });
    }),
  );

  it.effect("lets a manager share or keep private what the persona wants to remember", () =>
    Effect.gen(function* () {
      const { people } = yield* company();
      const { ada, kim } = people;
      const read = () =>
        Effect.map(
          Effect.promise(() => ada.run({ kind: "settings", personaId: release })),
          settingsOf,
        );
      const catalog = (yield* Effect.promise(() => kim.call("GET", "personas"))) as {
        items: ReadonlyArray<{ id: string; approvedHash: string }>;
      };
      const bundleHash = catalog.items.find(({ id }) => id === release)!.approvedHash;
      const command = (body: object) =>
        Effect.promise(() => kim.call("POST", "personas/" + release, body));
      const started = (yield* command({ op: "start", mode: "duty", bundleHash, model })) as {
        session: { sessionId: string };
      };
      const proof = { sessionId: started.session.sessionId, bundleHash, model };
      yield* command({ op: "assume", proof });
      yield* command({ op: "propose_memory", proof, text: "Check the changelog links." });
      const [proposal] = (yield* read()).proposals;
      expect(proposal).toMatchObject({
        text: "Check the changelog links.",
        proposedBy: { login: "kim" },
      });
      const decided = settingsOf(
        yield* Effect.promise(() =>
          ada.run({
            kind: "decideMemory",
            personaId: release,
            memoryId: proposal!.id,
            decision: "accept",
          }),
        ),
      );
      expect(decided.proposals).toEqual([]);
    }),
  );

  it.effect("adds every template as a persona that waits for approval", () =>
    Effect.gen(function* () {
      const { people } = yield* company();
      const created: string[] = [];
      for (const template of PERSONA_TEMPLATES) {
        const result = yield* people.ada.desk.create(template);
        if (result.kind !== "created") throw new Error(`${template.id}: ${result.kind}`);
        created.push(result.personaId);
      }
      // The ids already taken by the company's own personas are left alone.
      expect(created).toEqual([
        "release-guide-2",
        "code-reviewer",
        "knowledge-steward-2",
        "operations-reviewer",
        "dispatch-guide",
      ]);
      const settings = settingsOf(
        yield* Effect.promise(() =>
          people.ada.run({ kind: "settings", personaId: "code-reviewer" }),
        ),
      );
      expect(settings).toMatchObject({ approvedVersion: null, pending: { version: 1 } });
      expect(settings.bundle?.settings).toContain("maxReviewRounds");
    }),
  );

  it.effect("is refused without the manage permission", () =>
    Effect.gen(function* () {
      const { people } = yield* company();
      expect(
        yield* Effect.promise(() => people.ria.run({ kind: "settings", personaId: release })),
      ).toEqual({ kind: "forbidden" });
      expect(yield* people.ria.desk.create(PERSONA_TEMPLATES[0]!)).toEqual({ kind: "forbidden" });
      expect(
        yield* Effect.promise(() =>
          people.ria.run({
            kind: "saveSettings",
            personaId: release,
            change: { showUsage: true },
          }),
        ),
      ).toEqual({ kind: "forbidden" });
    }),
  );
});
