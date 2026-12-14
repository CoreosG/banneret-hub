import type {
  TaskLeaseError,
  WorkspaceAccountInput,
  WorkspaceAccountView,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { Hold } from "./selection.ts";

export interface Request {
  readonly projectId?: string | null | undefined;
  readonly sourceThreadId?: ThreadId | undefined;
  readonly threadId?: ThreadId | undefined;
  readonly launchWorkspace?: string | null | undefined;
  readonly instanceId: string;
  readonly model?: string | undefined;
  readonly implicit?: boolean;
  readonly transferred?: boolean;
  readonly requiredWorkspace?: string | undefined;
  readonly previousId?: string | undefined;
  readonly remember?: boolean;
}
export type Result =
  | { readonly id: string; readonly workspace?: string }
  /** `workspace` is where this machine placed the held work, when it could tell. */
  | { readonly hold: Hold; readonly workspace?: string };
export type StopCheck = (
  project: string,
  instance: string,
  model: string,
  workspace: string,
) => Effect.Effect<string | undefined>;
interface Policy {
  readonly resolve: (input: Request) => Effect.Effect<Result>;
  readonly manage: (
    input: WorkspaceAccountInput,
  ) => Effect.Effect<WorkspaceAccountView, TaskLeaseError>;
  readonly forget: (origin: string) => Effect.Effect<void>;
  readonly eligible: (
    workspace: string | null,
    origin?: string,
  ) => Effect.Effect<string | undefined>;
  readonly observeStops: (check: StopCheck) => Effect.Effect<() => void>;
}

// Some isolated runtimes (import, dry-run and tests) have no provider catalog.
export const WorkspaceAccounts = Context.Reference<Policy | undefined>(
  "t3/banneret/WorkspaceAccounts",
  { defaultValue: () => undefined },
);
