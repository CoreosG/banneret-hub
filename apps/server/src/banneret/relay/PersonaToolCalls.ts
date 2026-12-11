// Banneret Hub: a persona's tool calls on their way to the relay's audit log. Each is saved before it
// is sent and kept until the relay records or refuses it. A relay that takes late calls also takes
// them after their session ended. States: docs/hub/map/orchestrators.md, "Personal persona
// sessions". Imports nothing server-only.
import type { PersonaCommand } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";

import type { PersonaCallError, PersonaRelay } from "./Personas.ts";

/** The relay session a chat acts under. */
export interface ChatSession {
  readonly personaId: string;
  readonly proof: Extract<PersonaCommand, { op: "tool_used"; proof: unknown }>["proof"];
}
/** A tool call the relay has not recorded yet, with the session it was made under. */
export interface UnsentToolCall extends ChatSession {
  /** The same on every send, so a relay that takes late calls records the call once. */
  readonly callId: string;
  readonly calledAt: string;
  readonly tool: string;
}
export interface SavedToolCalls {
  /** By chat: a call made after a restart is sent under the session the chat last had. */
  readonly sessions: Readonly<Record<string, ChatSession>>;
  readonly unsent: ReadonlyArray<UnsentToolCall>;
}

/** The oldest go first. */
const KEPT_CALLS = 1000;
const KEPT_SESSIONS = 500;
/** The relay will never take such a call, so it is dropped instead of being sent for ever. */
const REFUSED: ReadonlySet<string> = new Set([
  "forbidden",
  "malformed",
  "not_found",
  "persona_bundle_outdated",
  "persona_model_not_allowed",
  "secret_detected",
]);
/** Nothing else will get through either, so the rest wait for the next try. */
const unreachable = ({ status }: PersonaCallError) =>
  status === 0 || status === 401 || status === 429 || status >= 500;

export function makeToolCallQueue(relay: Pick<PersonaRelay, "post" | "toolCalls">) {
  const lock = Semaphore.makeUnsafe(1);
  // One sender at a time, so no call is on its way twice at once.
  const sending = Semaphore.makeUnsafe(1);
  const waiting = Effect.runSync(Queue.sliding<void>(1));
  const wake = () => void Queue.offerUnsafe(waiting, undefined);
  let held: SavedToolCalls | undefined;
  const change = (next: (calls: SavedToolCalls) => SavedToolCalls) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        held ??= (relay.toolCalls ? yield* relay.toolCalls.read : null) ?? {
          sessions: {},
          unsent: [],
        };
        const changed = next(held);
        if (changed !== held) {
          held = changed;
          if (relay.toolCalls) yield* relay.toolCalls.write(changed);
        }
        return changed;
      }),
    );

  /** `late` is whether the relay takes late calls: only then does it know the id and the time. */
  const send = (late: boolean) =>
    sending.withPermits(1)(
      Effect.gen(function* () {
        const { unsent } = yield* change((calls) => calls);
        for (const { callId, calledAt, personaId, proof, tool } of unsent) {
          const error = yield* relay
            .post(personaId, { op: "tool_used", proof, tool, ...(late && { callId, calledAt }) })
            .pipe(Effect.as(null), Effect.catch(Effect.succeed));
          if (error) {
            if (unreachable(error)) return;
            // Anything not known to be final is kept, without holding up the calls behind it.
            if (!REFUSED.has(error.code)) continue;
            yield* Effect.logWarning("The relay refused to record a persona tool call", {
              tool,
              code: error.code,
            });
          }
          yield* change((calls) => ({
            ...calls,
            unsent: calls.unsent.filter((call) => call.callId !== callId),
          }));
        }
      }),
    );

  return {
    /** Remembers the session a chat was just admitted on. */
    admitted: (chatId: string, session: ChatSession) =>
      change((calls) => {
        const known = calls.sessions[chatId]?.proof;
        if (
          known?.sessionId === session.proof.sessionId &&
          known.bundleHash === session.proof.bundleHash
        )
          return calls;
        const others = Object.entries(calls.sessions).filter(([id]) => id !== chatId);
        return {
          ...calls,
          sessions: Object.fromEntries([...others, [chatId, session]].slice(-KEPT_SESSIONS)),
        };
      }).pipe(Effect.asVoid),
    /** Saves one call, under the chat's live session or the one it had before a restart. */
    add: Effect.fn("BanneretPersonas.saveToolCall")(function* (
      chatId: string,
      call: Pick<UnsentToolCall, "callId" | "calledAt" | "tool">,
      live: ChatSession | undefined,
    ) {
      let dropped: string | undefined;
      yield* change((calls) => {
        const session = live ?? calls.sessions[chatId];
        if (!session) {
          dropped = "its chat has no relay session";
          return calls;
        }
        if (calls.unsent.some(({ callId }) => callId === call.callId)) return calls;
        const { personaId, proof } = session;
        const unsent = [...calls.unsent, { ...call, personaId, proof }];
        if (unsent.length > KEPT_CALLS) dropped = "too many are waiting";
        return { ...calls, unsent: unsent.slice(-KEPT_CALLS) };
      });
      if (dropped) yield* Effect.logWarning(`A persona tool call will not be recorded: ${dropped}`);
      wake();
    }),
    send,
    wake,
    /** Resolves when something asks for a send now. */
    woken: Queue.take(waiting),
  };
}
