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
   * Why new work for this project on this provider instance is held, or undefined. Held only when
   * the guard stopped that account in the project's own workspace. Other accounts are not held.
   */
  readonly blocked: (project: string, instanceId: string) => Effect.Effect<string | undefined>;
}

const inert: UsageGuardService = {
  status: Effect.succeed({ accounts: [], events: [] }),
  watch: Stream.empty,
  set: () => Effect.void,
  resume: () => Effect.void,
  evaluate: Effect.void,
  blocked: () => Effect.undefined,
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
