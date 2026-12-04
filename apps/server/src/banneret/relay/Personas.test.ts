// @effect-diagnostics globalDate:off - the fake relay's duty clock is a plain number.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  PERSONA_ID,
  startPersonaCompany,
} from "../../../../../scripts/banneret/personas-browser.mjs";
import { heartbeatMillis, readPersonaCapability, refusal } from "./Personas.ts";

const model = { provider: "codex", id: "release-model" };
const note = { goal: "Ship the notes.", done: "Checked links.", next: "Confirm the date." };
const empty = { goal: "", done: "", next: "" };

/** A company on a clock the test moves, with a 60-second hold. */
const company = (options: { viewOnly?: boolean; empty?: boolean } = {}) => {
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
        const catalog = (yield* Effect.promise(() => ada.run({ kind: "catalog" }))) as {
          items: Array<{ id: string; ready: boolean; duty: { kind: string } }>;
        };
        expect(catalog.items.map(({ id, ready, duty }) => [id, ready, duty.kind])).toEqual([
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
          item: { duty: { kind: "you", holder: { login: "ada" }, stale: false }, note: empty, model },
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
        yield* Effect.promise(() =>
          ada.run({ kind: "note", personaId: release, note }),
        );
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
        expect(
          yield* Effect.promise(() => ada.run({ kind: "queue", personaId: release })),
        ).toEqual({ kind: "outdated" });
        expect(
          yield* Effect.promise(() => ada.run({ kind: "reload", personaId: release })),
        ).toMatchObject({ item: { duty: { kind: "you", stale: false } } });
        expect(
          yield* Effect.promise(() => ada.run({ kind: "queue", personaId: release })),
        ).toEqual({ kind: "queue", items: [] });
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
        expect(
          yield* Effect.promise(() => ada.run({ ...decide, decision: "accept" })),
        ).toEqual({ kind: "decided" });
        expect(
          yield* Effect.promise(() => kim.run({ ...decide, decision: "refuse" })),
        ).toEqual({ kind: "closed" });
        expect(yield* Effect.promise(() => kim.run({ kind: "approvals" }))).toEqual({
          kind: "approvals",
          items: [],
        });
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
