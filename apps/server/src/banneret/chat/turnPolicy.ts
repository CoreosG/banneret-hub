import type { MessageId, RunId, ThreadId } from "@t3tools/contracts";
import type {
  ProviderAdapterV2RuntimePolicy,
  ProviderAdapterV2TurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { withPointerNote } from "../instructions/pointerNote.ts";
import { inlineIndexDrivers, promptReminders } from "../memory/promptHook.ts";
import { personaReminder } from "../personas/turnGate.ts";
import { makePromptDelivery, type PromptDelivery } from "./promptDelivery.ts";
import { answeringAsk } from "./AnswerTurn.ts";

/** A resumed turn already carries its reminders. */
const turnReminders = (turn: {
  readonly resume?: boolean;
  readonly run: { readonly threadId: ThreadId; readonly id: RunId };
  readonly message: { readonly messageId: MessageId };
}) =>
  turn.resume
    ? Effect.succeed([])
    : Effect.zipWith(
        promptReminders(turn.run.threadId, turn.run.id, turn.message.messageId),
        Effect.map(DateTime.now, (now) =>
          personaReminder(turn.run.threadId, DateTime.formatIso(now)),
        ),
        (reminders, persona) => [...persona, ...reminders],
      );

const needsInlineIndex = makePromptDelivery();

function withInlineMemoryIndex(
  delivery: PromptDelivery,
  turn: Pick<ProviderAdapterV2TurnInput, "providerThread" | "message">,
  context: NonNullable<ProviderAdapterV2TurnInput["appContext"]>,
) {
  const { providerThread, message } = turn;
  if (!inlineIndexDrivers.has(providerThread.driver) || message.text.trimStart().startsWith("/"))
    return message;
  const index = context.filter(
    ({ key }) =>
      key.startsWith("banneret_memory_index_") || key.startsWith("banneret_memory_chat_"),
  );
  const signature = index.length ? JSON.stringify(index.map(({ key, text }) => [key, text])) : null;
  if (!needsInlineIndex(delivery, providerThread, message, signature)) return message;
  return {
    ...message,
    text: `${message.text}\n\n<external_banneret_memory>\n${index.map(({ text }) => text).join("\n")}\n</external_banneret_memory>`,
  };
}

export const AnswerTurnScope = Context.Reference<boolean>("t3/banneret/AnswerTurnScope", {
  defaultValue: () => false,
});

export const withAnswerTurn = (answerTurn: boolean | undefined) =>
  Effect.provideService(AnswerTurnScope, answerTurn === true);

export function answerPolicy(message: string, policy: ProviderAdapterV2RuntimePolicy) {
  if (!answeringAsk(message)) return {};
  return {
    answerTurn: true,
    runtimePolicy: {
      ...policy,
      runtimeMode: "approval-required" as const,
      approvalPolicy: "untrusted",
      sandboxPolicy: { type: "readOnly" },
    },
  };
}

type AnswerGrant = {
  expires: number;
  allowed: Effect.Effect<boolean>;
  ownerMode: boolean;
};

// Only a trusted answer dispatch can register a grant, when the owner chose to let answers use the
// thread's own permissions. A retry in the same process rechecks that choice. After expiry,
// unenrolment or a restart the turn uses read-only supervision.
const grants = new Map<string, AnswerGrant>();
const grantKey = (thread: string, message: string) => JSON.stringify([thread, message]);

export const registerAnswerGrant = Effect.fn("Chat.registerAnswerGrant")(function* (
  thread: string,
  message: string,
  expiresAt: string,
  allowed: Effect.Effect<boolean>,
) {
  const now = yield* Clock.currentTimeMillis;
  for (const [id, grant] of grants) if (grant.expires <= now) grants.delete(id);
  const key = grantKey(thread, message);
  const expires = Date.parse(expiresAt);
  if (expires > now) grants.set(key, { expires, allowed, ownerMode: false });
  else grants.delete(key);
});

export const answerPolicyForTurn = Effect.fn("Chat.answerPolicyForTurn")(function* (
  thread: string,
  message: { messageId: string; createdBy: string; creationSource: string },
  policy: ProviderAdapterV2RuntimePolicy,
) {
  if (message.createdBy !== "agent" || message.creationSource !== "server")
    return answerPolicy(message.messageId, policy);
  const key = grantKey(thread, message.messageId);
  const grant = grants.get(key);
  if (grant) {
    grant.ownerMode = false;
    const valid = grant.expires > (yield* Clock.currentTimeMillis) && (yield* grant.allowed);
    if (valid && grant === grants.get(key) && grant.expires > (yield* Clock.currentTimeMillis)) {
      grant.ownerMode = true;
      return { answerTurn: false as const };
    }
  }
  return answerPolicy(message.messageId, policy);
});

export const usesOwnerAnswerPolicy = Effect.fn("Chat.usesOwnerAnswerPolicy")(function* (
  thread: string,
  message: string,
) {
  const grant = grants.get(grantKey(thread, message));
  return !!grant?.ownerMode && grant.expires > (yield* Clock.currentTimeMillis);
});

export const prepareTurn = Effect.fnUntraced(function* (
  input: Parameters<typeof turnReminders>[0] & { readonly providerSessionId: string } & Pick<
      ProviderAdapterV2TurnInput,
      "providerThread" | "message" | "runtimePolicy"
    >,
  appContext: NonNullable<ProviderAdapterV2TurnInput["appContext"]>[number][],
) {
  appContext.push(...(yield* turnReminders(input)));
  const delivery: PromptDelivery = { session: input.providerSessionId, onAccept: [] };
  const message = input.resume
    ? input.message
    : yield* withPointerNote(input, withInlineMemoryIndex(delivery, input, appContext), delivery);
  const policy = yield* answerPolicyForTurn(input.run.threadId, input.message, input.runtimePolicy);
  return {
    overrides: { ...policy, ...(message === input.message ? {} : { message }) },
    acceptContext: Effect.sync(() => {
      for (const accept of delivery.onAccept) accept();
    }),
  };
});
