import * as Context from "effect/Context";
import type {
  ThreadId,
  RunId,
  MessageId,
  OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
type ContextNote = { key: string; text: string; updatedAt: string };
export const inlineIndexDrivers = new Set(["cursor", "opencode", "pi", "muse"]);
export type PromptHook = (
  thread: ThreadId,
  run: RunId,
  message: MessageId,
) => Effect.Effect<ContextNote[]>;
let promptHook: PromptHook | undefined;
let indexHook: PromptHook | undefined;
export const replayContextEntries = Effect.fn("BanneretMemory.replayContextEntries")(function* <T>(
  context: Record<string, T> | undefined,
  turn?: { threadId: ThreadId; runId: RunId; message: { messageId: MessageId } },
) {
  const fresh =
    turn && indexHook ? yield* indexHook(turn.threadId, turn.runId, turn.message.messageId) : [];
  return [
    // A provider handoff is a one-time notice. It can point to notes or a summary no longer supplied.
    ...Object.entries(context ?? {}).filter(
      ([key]) => !key.startsWith("banneret_memory_") && !/^banneret_switch_\d+$/.test(key),
    ),
    ...fresh.map(({ key, text }) => [key, { kind: "untrusted" as const, value: text }] as const),
  ];
});
export const promptReminders: PromptHook = (thread, run, message) =>
  promptHook?.(thread, run, message) ?? Effect.succeed([]);

/** There is one hook slot, so a second source of notes joins the first through this. */
export const bothHooks =
  (first: PromptHook, second: PromptHook): PromptHook =>
  (thread, run, message) =>
    Effect.zipWith(first(thread, run, message), second(thread, run, message), (a, b) => [
      ...a,
      ...b,
    ]);

export const installHook = (hook: PromptHook, index: PromptHook) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      promptHook = hook;
      indexHook = index;
    }),
    () =>
      Effect.sync(() => {
        if (promptHook === hook) {
          promptHook = undefined;
          indexHook = undefined;
        }
      }),
  );

export const reminderDelivery = Context.Reference<MessageId | null>("banneret/ReminderDelivery", {
  defaultValue: () => null,
});

const pendingSteers = new Map<
  MessageId,
  {
    resolve: Effect.Effect<string | null>;
    accept: Effect.Effect<void>;
  }
>();
type MemorySteerMessage = Pick<
  OrchestrationV2ConversationMessage,
  "id" | "createdBy" | "creationSource" | "notification"
>;
const isMemorySteer = (message: MemorySteerMessage) =>
  message.createdBy === "agent" &&
  message.creationSource === "server" &&
  message.notification?.source.kind === "system" &&
  /^memory(?:-path)?:/.test(message.id);

export const memorySteer = {
  register: (
    message: MessageId,
    resolve: Effect.Effect<string | null>,
    accept: Effect.Effect<void>,
  ) =>
    Effect.sync(() => {
      pendingSteers.set(message, { resolve, accept });
      if (pendingSteers.size > 512) pendingSteers.delete(pendingSteers.keys().next().value!);
    }),
  resolve: (message: MemorySteerMessage) =>
    Effect.suspend(() =>
      isMemorySteer(message)
        ? (pendingSteers.get(message.id)?.resolve ?? Effect.succeed(null))
        : Effect.undefined,
    ),
  accept: (message: MemorySteerMessage) =>
    Effect.suspend(() => {
      if (!isMemorySteer(message)) return Effect.void;
      const pending = pendingSteers.get(message.id);
      pendingSteers.delete(message.id);
      return pending?.accept ?? Effect.void;
    }),
};
