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
