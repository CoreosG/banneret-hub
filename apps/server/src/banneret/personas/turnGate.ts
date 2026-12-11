// Banneret Hub: what the turn path and the agent tools ask about a persona chat. Every other thread
// returns at the id check, so a machine without personas behaves as before.
import { isPersonaChatThread, type ModelSelection, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { mcpRead } from "../dispatchCatalog.ts";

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

// Threads under a persona chat that opened an agent session of their own.
const under = new Set<string>();
export const markPersonaThread = (threadId: string) => void under.add(threadId);
/** A persona chat, or a thread under one: both get a persona's limits. */
export const isPersonaThread = (threadId: string) =>
  isPersonaChatThread(threadId) || under.has(threadId);

/** Takes back what the relay admitted, until it admits a turn of this chat again. */
export const revokePersona = (threadId: string) => void admitted.delete(threadId);

const READ_TOOLS: ReadonlySet<string> = new Set(mcpRead);
export const isReadTool = (tool: string) => READ_TOOLS.has(tool);

/**
 * A persona chat offers only the Banneret tools its approved bundle names. A duty run works
 * unattended on what someone else wrote, so of those it gets the ones that only read.
 */
export const personaChatOffers = (threadId: string, tool: string) => {
  const persona = admitted.get(threadId);
  return persona?.tools.has(tool) === true && (!persona.duty || isReadTool(tool));
};

/** The bundle's tools this thread is offered. */
export const personaOfferedTools = (threadId: string) =>
  [...(admitted.get(threadId)?.tools ?? [])].filter((tool) => personaChatOffers(threadId, tool));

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
