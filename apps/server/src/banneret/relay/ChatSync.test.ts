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

it.effect("declines setDmSettings without sending a PUT on a legacy relay", () =>
  Effect.gen(function* () {
    const signedChat = vi.fn<RelayEnrolment["signedChat"]>(() =>
      Effect.die("unexpected relay call"),
    );
    expect(
      yield* channelAction(
        signedChat,
        {
          kind: "setDmSettings",
          settings: { agentWakeDefault: "owner" },
        },
        Effect.succeed(false),
      ),
    ).toMatchObject({ ok: false, code: "pause_unsupported" });
    expect(signedChat).not.toHaveBeenCalled();
  }),
);
