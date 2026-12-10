import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";

import { installWorkspacePolicy, type WorkspacePolicy } from "./workspacePolicy.ts";

type Approvals = NonNullable<WorkspacePolicy["approvals"]>;

/** A role whose list makes every tool ask first, for the approval mechanism's own tests. */
export const everyToolAsks: Approvals = { expiryMinutes: 10, asksFirst: () => true };

/** A role whose list holds just these tools, whichever server offers them. */
export const listAsks = (...tools: ReadonlyArray<string>): Approvals => ({
  expiryMinutes: 10,
  asksFirst: ({ tool }) => tools.includes(tool),
});

/** Installs one policy for a whole test file, as the safeguards provider does for a server. */
export const installTestPolicy = (policy: WorkspacePolicy) =>
  Effect.runSync(
    Effect.provideService(
      installWorkspacePolicy(() => policy),
      Scope.Scope,
      Scope.makeUnsafe(),
    ),
  );
