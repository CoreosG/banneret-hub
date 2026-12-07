import type { OrchestrationV2ServerCommand } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { queuedEditAttribution, VerifiedInputAuthor } from "./messageProvenance.ts";
import { stampWorkAuthority } from "./workAuthority.ts";

export { VerifiedInputAuthor };
export { authorizeLocalCliDispatch } from "./localCliDispatch.ts";
export { reminderDelivery } from "./memory/promptHook.ts";

export function prepareEvent<Event extends object>(
  command: OrchestrationV2ServerCommand,
  event: Event,
): Effect.Effect<Event> {
  return stampWorkAuthority(command, event).pipe(
    Effect.flatMap((stamped) => prepareEventPayload(command, stamped)),
  );
}

function prepareEventPayload<Event extends object>(
  command: OrchestrationV2ServerCommand,
  event: Event,
): Effect.Effect<Event> {
  if (
    !("type" in event) ||
    !("payload" in event) ||
    typeof event.payload !== "object" ||
    event.payload === null
  )
    return Effect.succeed(event);
  const payload = event.payload;
  const apply = (changes: object): Event => ({ ...event, payload: { ...payload, ...changes } });
  if (command.type === "thread.project.adopt-folder" && event.type === "thread.metadata-updated") {
    return Effect.succeed(apply({ worktreePath: command.folder ?? null }));
  }
  const message = event.type === "message.updated" && "role" in payload && payload.role === "user";
  const item =
    event.type === "turn-item.updated" && "type" in payload && payload.type === "user_message";
  if (!message && !item) return Effect.succeed(event);
  if (command.type === "queued-run.edit")
    return Effect.map(queuedEditAttribution, ({ personVerified, ...source }) =>
      apply(message ? { ...source, personVerified } : source),
    );
  if (command.type === "runtime-request.respond") {
    return Effect.map(VerifiedInputAuthor, (createdBy) =>
      apply({ createdBy, ...(message && createdBy === "user" ? { personVerified: true } : {}) }),
    );
  }
  // Verification comes from server admission, never from a command or imported history.
  const input =
    command.type === "message.dispatch"
      ? command
      : command.type === "thread.create"
        ? command.initialMessage
        : undefined;
  if (
    !message ||
    !input ||
    !("id" in payload) ||
    payload.id !== input.messageId ||
    !("createdBy" in payload) ||
    payload.createdBy !== "user"
  )
    return Effect.succeed(event);
  return Effect.map(VerifiedInputAuthor, (actor) =>
    apply({ personVerified: actor === "user" ? true : undefined }),
  );
}
