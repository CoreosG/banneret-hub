import { ChatHandles, type ChatAsk, type ChatAsks, type LenientPage } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { RelayCallError } from "../relay/RelayClient.ts";
import { readAsks } from "./lenient.ts";

export const readRecipeAsk = Effect.fn("RecipeRuns.readAsk")(function* (
  relay: RelayEnrolment,
  id: string,
  state?: "draft",
) {
  let cursor: string | null = null;
  do {
    const reply = yield* relay.signedChat(
      "GET",
      "asks?role=owner&limit=100" +
        (state ? "&state=" + state : "") +
        (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
    );
    const read: LenientPage<ChatAsks> = yield* readAsks(reply.body).pipe(
      Effect.mapError(() => askReadError),
    );
    const ask: ChatAsk | undefined = read.page.items.find((item) => item.id === id);
    if (ask) return ask;
    // A malformed list entry cannot prove that the ask closed.
    if (read.dropped.includes(id)) return yield* askReadError;
    cursor = read.page.nextCursor;
  } while (cursor);
  return undefined;
});

const decodeHandles = Schema.decodeUnknownEffect(ChatHandles);

/** A relay draft can only be recognized by its relay target on a machine that never ran the recipe. */
export const recipeDraftOnRelay = Effect.fn("RecipeRuns.draftOnRelay")(function* (
  relay: RelayEnrolment,
  id: string,
  action: "answer" | "askConfirm",
) {
  const ask = yield* readRecipeAsk(relay, id, "draft");
  if (ask?.state !== "draft") return false;
  // Draft results use confirmation, not the generic direct-answer action.
  if (action === "answer") return true;
  if (ask.to.kind === "person" || !ask.to.handle) return yield* askReadError;
  const handle = ask.to.handle;
  let cursor: string | null = null;
  do {
    const reply = yield* relay.signedChat(
      "GET",
      "handles?limit=100" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
    );
    const page: ChatHandles = yield* decodeHandles(reply.body).pipe(
      Effect.mapError(() => askReadError),
    );
    const target = page.items.find((item) => item.id === handle);
    if (target) return target.kind === "recipe" || target.provider === "recipe";
    cursor = page.nextCursor;
  } while (cursor);
  return yield* askReadError;
});

const askReadError = new RelayCallError({
  status: 0,
  code: "bad_response",
  message: "Could not read the recipe's ask.",
  retryable: true,
});

export const askUnavailable = new RelayCallError({
  status: 409,
  code: "ask_unavailable",
  message: "The original ask is unavailable.",
  retryable: false,
});
