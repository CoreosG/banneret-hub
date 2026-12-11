import { resolveWorkspacePolicy } from "./workspacePolicy.ts";
import { machinePolicyTurnRefusal } from "./machinePolicyGate.ts";
import { personaTurnRefusal } from "./personas/turnGate.ts";
import { guardSandboxTurnStart } from "./sandbox/control.ts";
import {
  ProviderSetupError,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type ProviderInstanceId,
  type RunId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { effectiveWorkAuthor, openWorkAuthority } from "./workAuthority.ts";

import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ServerConfig } from "../config.ts";
import { EnvironmentAuth, type AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import type { ProviderAuthService } from "../provider/ProviderAuthService.ts";
import { isVerifiedPersonSession } from "./personSession.ts";

type Auth = ProviderAuthService["Service"];

/** Settings confirmations apply only to a server-verified session. */
export const personProviderAuth = Effect.fn("Banneret.personProviderAuth")(function* (
  session: AuthenticatedSession,
  auth: Auth,
) {
  const identities = yield* EnvironmentAuth;
  const config = yield* ServerConfig;
  const person = isVerifiedPersonSession(session, identities).pipe(
    Effect.provideService(ServerConfig, config),
  );
  const protect =
    <I extends { readonly instanceId: ProviderInstanceId }, Args extends ReadonlyArray<unknown>, A>(
      change: (input: I, ...args: Args) => Effect.Effect<A, ProviderSetupError>,
    ) =>
    (input: I, ...args: Args) =>
      Effect.gen(function* () {
        const gated = yield* resolveWorkspacePolicy("deviceConfirmation", {
          sessionId: session.sessionId,
        });
        return !gated || (yield* person);
      }).pipe(
        Effect.flatMap((verified) =>
          verified
            ? change(input, ...args)
            : Effect.fail(
                new ProviderSetupError({
                  instanceId: input.instanceId,
                  operation: "logout",
                  detail: "A confirmed device must approve this credential change.",
                }),
              ),
        ),
      );
  return {
    ...auth,
    start: protect(auth.start),
    respond: protect(auth.respond),
    complete: protect(auth.complete),
    cancel: protect(auth.cancel),
    reconnectProfile: protect(auth.reconnectProfile),
    importProfile: protect(auth.importProfile),
    removeMethod: protect(auth.removeMethod),
    logout: protect(auth.logout),
  } satisfies Auth;
});

/**
 * What may stop a turn before its provider starts: a sandbox's rule, the company's machine policy,
 * or a persona's admission.
 */
export const guardTurnStart = <E>(
  run: Pick<OrchestrationV2Run, "id" | "threadId" | "modelSelection">,
  StartError: new (input: { readonly runId: RunId; readonly cause: string }) => E,
): Effect.Effect<void, E> =>
  guardSandboxTurnStart(run.id, StartError).pipe(
    Effect.andThen(machinePolicyTurnRefusal(run)),
    // The policy goes first, so a refused turn admits no persona.
    Effect.filterOrElse(
      (cause) => cause !== null,
      () => personaTurnRefusal(run),
    ),
    Effect.flatMap((cause) =>
      cause === null ? Effect.void : Effect.fail(new StartError({ runId: run.id, cause })),
    ),
  );

export const providerPromptAuthority = Effect.gen(function* () {
  const database = yield* Effect.serviceOption(SqlClient.SqlClient);
  const registry = yield* Effect.serviceOption(ProviderInstanceRegistry);
  if (Option.isSome(database)) {
    yield* openWorkAuthority().pipe(Effect.provideService(SqlClient.SqlClient, database.value));
  }
  return Effect.fn("Banneret.providerPromptAuthority")(function* (
    run: Pick<OrchestrationV2Run, "threadId" | "id">,
    message: Pick<
      OrchestrationV2ConversationMessage,
      "linkedSender" | "senderThreadId" | "personVerified" | "context"
    > &
      Partial<Pick<OrchestrationV2ConversationMessage, "text">>,
    instanceId?: ProviderInstanceId,
  ) {
    if (
      Option.isNone(database) ||
      message.linkedSender ||
      (message.senderThreadId !== undefined && message.personVerified !== true) ||
      message.context?.guest
    )
      return false;
    if (!(yield* resolveWorkspacePolicy("deviceConfirmation", { threadId: run.threadId })))
      return true;
    // Of the sign-in commands a prompt can carry, only a person's own logout runs.
    if (instanceId !== undefined) {
      if (!message.text || Option.isNone(registry)) return false;
      const instance = yield* registry.value.getInstance(instanceId);
      if (!instance?.auth?.isLogoutPrompt?.(message.text, false)) return false;
    }
    return (
      (yield* effectiveWorkAuthor(run.threadId, run.id).pipe(
        Effect.provideService(SqlClient.SqlClient, database.value),
        Effect.orElseSucceed(() => "agent" as const),
      )) !== "agent"
    );
  });
});
