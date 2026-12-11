import type { Effect } from "effect/Effect";

import type { PersonaHubAction, PersonaHubResult } from "@t3tools/contracts";
import type { PersonaDesk } from "../../apps/server/src/banneret/relay/Personas.ts";

interface CompanyPerson {
  readonly login: string;
  readonly me: { readonly id: string; readonly login: string };
  readonly desk: Pick<PersonaDesk, "heartbeat" | "feature" | "personal" | "duty" | "create">;
  /** A signed call to the relay, answering with the reply body. */
  readonly call: (method: string, path: string, body?: unknown) => Promise<unknown>;
  readonly run: (action: PersonaHubAction) => Promise<PersonaHubResult>;
}

export declare const PERSONA_ID: string;
export declare function startPersonaCompany(options?: {
  readonly viewOnly?: boolean;
  readonly empty?: boolean;
  readonly dutyTimeoutSeconds?: number;
  readonly clock?: () => number;
  /** What ada's machine reports about its provider usage. */
  readonly usage?: () => Effect<{ readonly exhausted: boolean; readonly usagePercent?: number }>;
}): Promise<{
  readonly people: {
    readonly ada: CompanyPerson;
    readonly kim: CompanyPerson;
    readonly ria: CompanyPerson;
  };
  readonly approve: (instructions: string) => Promise<void>;
  readonly request: (text: string) => Promise<{ readonly id: string; readonly createdAt: string }>;
  readonly close: () => Promise<void>;
}>;
export declare function command(operation: string, arg?: unknown): Promise<unknown>;
