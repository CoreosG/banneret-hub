import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";
import { channelAction } from "./ChatSync.ts";
import type { RelayEnrolment } from "./Enrolment.ts";

it.effect("refuses a search over the relay's limit without sending it", () =>
  Effect.gen(function* () {
    const signedChat = vi.fn<RelayEnrolment["signedChat"]>(() =>
      Effect.succeed({ status: 200, etag: undefined, bytes: new Uint8Array(), body: {} }),
    );
    const search = (query: string) => channelAction(signedChat, { kind: "search", query });
    expect(yield* search(Array(17).fill("a").join(" "))).toMatchObject({
      ok: false,
      code: "search_query_too_long",
    });
    expect(signedChat).not.toHaveBeenCalled();
    expect(yield* search("release checks")).toMatchObject({ ok: true });
    expect(signedChat).toHaveBeenCalledOnce();
  }),
);

it.effect.each([
  { pause: false, policy: false },
  { pause: true, policy: false },
  { pause: false, policy: true },
  { pause: true, policy: true },
])("guards settings PATCH with pause=$pause and policy=$policy", ({ pause, policy }) =>
  Effect.gen(function* () {
    const current = {
      agentAsks: { default: "approve", auto: [], maxTokens: 200000, maxSeconds: 900 },
      agentWakeDefault: "everyone",
      agentsReadMyDms: false,
      agentsPaused: false,
    };
    const signedChat = vi.fn<RelayEnrolment["signedChat"]>(() =>
      Effect.succeed({ status: 200, etag: undefined, bytes: new Uint8Array(), body: current }),
    );
    const options = {
      chatFlags: policy ? ["agent_ask_policy_patch"] : ["agent_asks"],
      pauseSupport: Effect.succeed(pause),
    };
    expect(yield* channelAction(signedChat, { kind: "dmSettings" }, options)).toEqual({
      ok: true,
      value: { ...current, preferencesEditable: pause || policy },
    });
    const preferences = { agentWakeDefault: "owner", agentsReadMyDms: true } as const;
    const policyOnly = { agentAskPolicyEdit: { kind: "limits", maxTokens: 500 } } as const;
    for (const [settings, supported] of [
      [preferences, pause || policy],
      [policyOnly, policy],
      [{ ...preferences, ...policyOnly }, policy],
    ] as const) {
      signedChat.mockClear();
      const result = yield* channelAction(signedChat, { kind: "setDmSettings", settings }, options);
      expect(result.ok).toBe(supported);
      if (supported) {
        expect(signedChat).toHaveBeenCalledExactlyOnceWith("PATCH", "me/settings", settings);
      } else {
        expect(signedChat).not.toHaveBeenCalled();
      }
    }
  }),
);

it.effect("only returns owned picker handles and checks pause again before adding one", () =>
  Effect.gen(function* () {
    const handle = (id: string, owner: string) => ({
      id,
      owner: { id: owner, login: owner },
      machine: { id: "machine", label: "Test machine" },
      claimName: "agent",
      provider: "codex",
      paused: false,
      reachable: true,
      wake: "everyone",
      lanes: [{ conversationId: "channel", description: owner + " description" }],
    });
    let owned = handle("h_owned", "person-a");
    const other = handle("h_other", "person-b");
    const signedChat = vi.fn<RelayEnrolment["signedChat"]>((method, path) =>
      Effect.succeed({
        status: 200,
        etag: undefined,
        bytes: new Uint8Array(),
        body:
          method === "PUT"
            ? {}
            : path.includes("cursor=next")
              ? { items: [owned], nextCursor: null }
              : { items: [other], nextCursor: "next" },
      }),
    );
    const options = { ownerId: Effect.succeed("person-a") };
    const call = (action: Parameters<typeof channelAction>[1]) =>
      channelAction(signedChat, action, options);

    expect(yield* call({ kind: "ownHandles" })).toEqual({
      ok: true,
      value: { items: [], nextCursor: "next" },
    });
    expect(yield* call({ kind: "ownHandles", cursor: "next" })).toEqual({
      ok: true,
      value: { items: [owned], nextCursor: null },
    });
    expect(yield* call({ kind: "mentionHandles" })).toEqual({
      ok: true,
      value: { items: [{ id: other.id, login: "person-b/agent" }], nextCursor: "next" },
    });
    owned = { ...owned, paused: true };
    const add = (member: string) => call({ kind: "addMember", id: "channel", member });
    signedChat.mockClear();
    expect(yield* add(owned.id)).toMatchObject({ ok: false, code: "agent_paused" });
    expect(yield* add(other.id)).toMatchObject({ ok: false, code: "forbidden" });
    expect(signedChat.mock.calls.map(([method]) => method)).toEqual(["GET", "GET", "GET", "GET"]);

    owned = { ...owned, paused: false };
    expect(yield* add(owned.id)).toMatchObject({ ok: true });
    expect(signedChat).toHaveBeenLastCalledWith("PUT", "conversations/channel/members/h_owned");
  }),
);
