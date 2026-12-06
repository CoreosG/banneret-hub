// Banneret Hub: what the rest of the server sees of the usage guard. The reference defaults to an
// inert guard, so a server without it holds nothing.
import type {
  CompanyUsagePolicy,
  UsageGuardError,
  UsageGuardResumeInput,
  UsageGuardSetInput,
  UsageGuardStatus,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

export interface UsageGuardService {
  readonly status: Effect.Effect<UsageGuardStatus>;
  readonly watch: Stream.Stream<UsageGuardStatus>;
  readonly set: (input: UsageGuardSetInput) => Effect.Effect<void, UsageGuardError>;
  readonly resume: (input: UsageGuardResumeInput) => Effect.Effect<void, UsageGuardError>;
  readonly evaluate: Effect.Effect<void>;
  /**
   * Why a new turn for this project on this provider instance and model is held, or undefined.
   * Held only when the guard stopped a window that applies to the model, in the project's own
   * workspace. Other accounts and other models are not held.
   */
  readonly blocked: (
    project: string,
    instanceId: string,
    model: string,
  ) => Effect.Effect<string | undefined>;
  /** `blocked` for a model selection. */
  readonly holds: (
    project: string,
    selection: { readonly instanceId: string; readonly model: string },
  ) => Effect.Effect<string | undefined>;
}

const inert: UsageGuardService = {
  status: Effect.succeed({ accounts: [], events: [] }),
  watch: Stream.empty,
  set: () => Effect.void,
  resume: () => Effect.void,
  evaluate: Effect.void,
  blocked: () => Effect.undefined,
  holds: () => Effect.undefined,
};
export class UsageGuard extends Context.Reference<UsageGuardService>("t3/banneret/UsageGuard", {
  defaultValue: () => inert,
}) {}

/** A company's say about its own workspace. No relay sends one yet, so it resolves to none. */
export class CompanyUsagePolicyOf extends Context.Reference<
  (scope: {
    readonly key: string;
    readonly relayOrigin: string | undefined;
  }) => Effect.Effect<CompanyUsagePolicy | undefined>
>("t3/banneret/CompanyUsagePolicyOf", { defaultValue: () => () => Effect.undefined }) {}
