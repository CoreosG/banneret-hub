import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export const VerifiedInputAuthor = Context.Reference<"user" | "agent">(
  "banneret/VerifiedInputAuthor",
  { defaultValue: () => "agent" },
);

export const inputAuthor = (person: boolean) => (person ? ("user" as const) : ("agent" as const));

export const queuedEditAttribution = Effect.map(VerifiedInputAuthor, (author) =>
  // A non-person edit is no longer attributable to the original author or sender's turn.
  author === "user" ? {} : { createdBy: "agent" as const, senderThreadId: undefined },
);
