import type { Effect } from "effect/Effect";

import type { PersonaFeature, PersonaHubAction, PersonaHubResult } from "@t3tools/contracts";

interface CompanyPerson {
  readonly login: string;
  readonly me: { readonly id: string; readonly login: string };
  readonly desk: {
    readonly heartbeat: Effect<void>;
    readonly feature: () => PersonaFeature | null;
  };
  readonly run: (action: PersonaHubAction) => Promise<PersonaHubResult>;
}

export declare const PERSONA_ID: string;
export declare function startPersonaCompany(options?: {
  readonly viewOnly?: boolean;
  readonly empty?: boolean;
  readonly dutyTimeoutSeconds?: number;
  readonly clock?: () => number;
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
