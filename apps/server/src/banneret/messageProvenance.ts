import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export { authorizeLocalCliDispatch } from "./localCliDispatch.ts";
export { reminderDelivery } from "./memory/promptHook.ts";

export const VerifiedInputAuthor = Context.Reference<"user" | "agent">(
  "banneret/VerifiedInputAuthor",
  { defaultValue: () => "agent" },
);

export const inputAuthor = (person: boolean) => (person ? ("user" as const) : ("agent" as const));

export const queuedEditAttribution = Effect.map(VerifiedInputAuthor, (author) =>
  // A non-person edit is no longer attributable to the original author or sender's turn.
  author === "user" ? {} : { createdBy: "agent" as const, senderThreadId: undefined },
);

// Older schedule rows labeled "user" were not verified. Only the server writes this marker.
const verifiedScheduleAuthor = "verified-user";
export const storeScheduleAuthor = (author: "user" | "agent" | "system") =>
  author === "user" ? verifiedScheduleAuthor : author;
export const readScheduleAuthor = (stored: string) =>
  stored === verifiedScheduleAuthor ? "user" : stored === "system" ? "system" : "agent";
