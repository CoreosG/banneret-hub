import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { recipeDraftOnRelay } from "./RecipeAskDraft.ts";

it.effect("classifies an ask draft through relay data alone on a second machine", () =>
  Effect.gen(function* () {
    const owner = { id: "p1", login: "person-a" };
    const draft = {
      id: "ask1",
      kind: "question",
      state: "draft",
      mode: "draft",
      question: "Can this be exported?",
      to: { kind: "agent", handle: "recipe-on-another-machine", owner },
      from: { handle: "requester", owner },
      onBehalfOf: owner,
      receipts: [],
      choices: [],
      depth: 1,
      createdAt: "2026-12-06T12:00:00Z",
      expiresAt: "2026-12-06T14:00:00Z",
    };
    const called: string[] = [];
    const relay = (kind: "recipe" | "agent" | null) =>
      ({
        signedChat: (_method: string, path: string) =>
          Effect.sync(() => {
            called.push(path);
            if (path.startsWith("asks?")) {
              return { body: { items: [draft], nextCursor: null } };
            }
            return {
              body: {
                items:
                  kind === null
                    ? []
                    : [
                        {
                          kind,
                          id: draft.to.handle,
                          provider: kind,
                          owner,
                          claimName: "export-check",
                          machine: { id: "other-machine", label: "Other machine" },
                          reachable: true,
                          wake: "owner",
                          paused: false,
                        },
                      ],
                nextCursor: null,
              },
            };
          }),
      }) as unknown as RelayEnrolment;

    expect(yield* recipeDraftOnRelay(relay("recipe"), draft.id, "answer")).toBe(true);
    expect(called).toEqual(["asks?role=owner&limit=100&state=draft"]);
    expect(yield* recipeDraftOnRelay(relay("recipe"), draft.id, "askConfirm")).toBe(true);
    expect(called.at(-1)).toBe("handles?limit=100");
    expect(yield* recipeDraftOnRelay(relay("agent"), draft.id, "askConfirm")).toBe(false);
    expect(
      (yield* recipeDraftOnRelay(relay(null), draft.id, "askConfirm").pipe(Effect.flip)).code,
    ).toBe("bad_response");
  }),
);
