import { RECIPE_ORIGINAL_ASK_FIELD } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { recipeOriginalAskHref } from "./chatLinks";

it("opens the original ask in its channel and thread using a validated message id", () => {
  const field = { label: RECIPE_ORIGINAL_ASK_FIELD, value: "ask-message" };
  const message = {
    author: {
      kind: "agent",
      id: "recipe",
      handle: "recipe",
      provider: "recipe",
      ownerLogin: "owner",
    },
    conversationId: "channel",
    threadRootId: "root",
    card: { title: "Recipe run", tone: "ok", fields: [field], links: [] },
  } as const;

  expect(recipeOriginalAskHref(message, field)).toBe(
    "/channels/channel?thread=root&message=ask-message",
  );
  expect(
    recipeOriginalAskHref(message, { ...field, value: "https://example.test" }),
  ).toBeUndefined();
  expect(
    recipeOriginalAskHref({ ...message, author: { ...message.author, provider: "codex" } }, field),
  ).toBeUndefined();
});
