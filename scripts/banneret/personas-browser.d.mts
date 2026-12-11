import type { Effect } from "effect/Effect";

import type { PersonaHubAction, PersonaHubResult } from "@t3tools/contracts";
import type { PersonaDesk, PersonaRelay } from "../../apps/server/src/banneret/relay/Personas.ts";

interface CompanyPerson {
  readonly login: string;
  readonly me: { readonly id: string; readonly login: string };
  readonly desk: Pick<
    PersonaDesk,
    "heartbeat" | "feature" | "personal" | "duty" | "create" | "sendToolCalls"
  >;
  /** A signed call to the relay, answering with the reply body. */
  readonly call: (method: string, path: string, body?: unknown) => Promise<unknown>;
  readonly run: (action: PersonaHubAction) => Promise<PersonaHubResult>;
  /** The same machine's Hub started again, with nothing in memory. */
  readonly restart: () => Pick<CompanyPerson, "desk" | "run">;
}

export declare const PERSONA_ID: string;
export declare function startPersonaCompany(options?: {
  readonly viewOnly?: boolean;
  readonly empty?: boolean;
  readonly dutyTimeoutSeconds?: number;
  /** False stands for a relay from before late tool calls. */
  readonly lateToolCalls?: boolean;
  /** False stands for a relay without the machine rule for duty work. */
  readonly dutyRunsOn?: boolean;
  readonly clock?: () => number;
  /** Whether ada's machine runs the duty loop. */
  readonly dutyLoop?: boolean;
  /** Where ada's machine saves held reports. */
  readonly saved?: PersonaRelay["saved"];
  /** Where ada's machine saves unsent tool calls. */
  readonly toolCalls?: PersonaRelay["toolCalls"];
  /** Cuts ada's desk off: `down` sends nothing, `losesReplies` sends and hears nothing back. */
  readonly network?: { down: boolean; losesReplies: boolean };
  /** What ada's machine reports about its provider usage. */
  readonly usage?: () => Effect<{ readonly exhausted: boolean; readonly usagePercent?: number }>;
}): Promise<{
  readonly people: {
    readonly ada: CompanyPerson;
    readonly kim: CompanyPerson;
    readonly ria: CompanyPerson;
  };
  readonly approve: (instructions: string, settings?: Record<string, unknown>) => Promise<void>;
  readonly request: (text: string) => Promise<{ readonly id: string; readonly createdAt: string }>;
  readonly close: () => Promise<void>;
}>;
export declare function command(operation: string, arg?: unknown): Promise<unknown>;
