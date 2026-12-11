// Banneret Hub: what the turn path and the agent tools ask about a persona chat. Every other thread
// returns at the id check, so a machine without personas behaves as before.
import { isPersonaChatThread, type ModelSelection, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

export interface PersonaTurn {
  readonly threadId: ThreadId;
  readonly modelSelection: ModelSelection;
}

/** What the relay last admitted for a chat. */
export interface AdmittedPersona {
  /** A run of the duty loop rather than a personal chat. */
  readonly duty?: boolean;
  readonly personaName: string;
  readonly bundleHash: string;
  /** The tool names the approved bundle lists. */
  readonly tools: ReadonlySet<string>;
}

type Gate = (
  turn: PersonaTurn,
) => Effect.Effect<{ readonly refusal: string } | { readonly admitted: AdmittedPersona }>;

let gate: Gate | undefined;
const admitted = new Map<string, AdmittedPersona>();

export const installPersonaTurnGate = (next: Gate) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      gate = next;
    }),
    () =>
      Effect.sync(() => {
        if (gate !== next) return;
        gate = undefined;
        admitted.clear();
      }),
  );

/** Null lets the turn start; a string says why not. A persona chat is refused until the relay admits it. */
export const personaTurnRefusal = (turn: PersonaTurn): Effect.Effect<string | null> => {
  if (!isPersonaChatThread(turn.threadId)) return Effect.succeed(null);
  if (!gate) return Effect.succeed("Persona chats are not available right now. Try again.");
  return Effect.map(gate(turn), (result) => {
    if ("refusal" in result) {
      admitted.delete(turn.threadId);
      return result.refusal;
    }
    admitted.set(turn.threadId, result.admitted);
    return null;
  });
};

/** A persona chat offers only the Banneret tools its approved bundle names. */
export const personaChatOffers = (threadId: string, tool: string) =>
  admitted.get(threadId)?.tools.has(tool) === true;

/** One line pointing the agent at its instructions, sent again when the approved version changes. */
export function personaReminder(threadId: string, updatedAt: string) {
  const persona = admitted.get(threadId);
  if (!persona) return [];
  const version = persona.bundleHash.slice(0, 12);
  return [
    {
      key: `banneret_persona_${version}`,
      text: `This chat is ${persona.duty ? "a duty run for" : "a personal session with"} the company persona "${persona.personaName}". Its approved instructions (version ${version}) are in AGENTS.md in your working folder. Read and follow them.`,
      updatedAt,
    },
  ];
}
