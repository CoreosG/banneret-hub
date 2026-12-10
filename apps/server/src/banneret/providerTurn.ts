import { resolveWorkspacePolicy } from "./workspacePolicy.ts";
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
import * as Deferred from "effect/Deferred";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { currentWorkAuthority, effectiveWorkAuthor, openWorkAuthority } from "./workAuthority.ts";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ServerConfig } from "../config.ts";
import { EnvironmentAuth, type AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import type { ProviderAuthService } from "../provider/ProviderAuthService.ts";
import { isVerifiedPersonSession } from "./personSession.ts";
import { sensitiveCardKey, raiseSensitiveCard } from "./sensitiveCards.ts";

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
        const gated = yield* resolveWorkspacePolicy("personAuthority", {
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

/** What may stop a turn before its provider starts: a sandbox's rule, or a persona's admission. */
export const guardTurnStart = <E>(
  run: Pick<OrchestrationV2Run, "id" | "threadId" | "modelSelection">,
  StartError: new (input: { readonly runId: RunId; readonly cause: string }) => E,
): Effect.Effect<void, E> =>
  guardSandboxTurnStart(run.id, StartError).pipe(
    Effect.andThen(personaTurnRefusal(run)),
    Effect.flatMap((cause) =>
      cause === null ? Effect.void : Effect.fail(new StartError({ runId: run.id, cause })),
    ),
  );

export const providerPromptAuthority = Effect.gen(function* () {
  const database = yield* Effect.serviceOption(SqlClient.SqlClient);
  const identity = yield* Effect.serviceOption(ServerEnvironmentIdentity);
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
    if (!(yield* resolveWorkspacePolicy("personAuthority", { threadId: run.threadId })))
      return true;
    if (instanceId === undefined) {
      return (
        (yield* effectiveWorkAuthor(run.threadId, run.id).pipe(
          Effect.provideService(SqlClient.SqlClient, database.value),
          Effect.orElseSucceed(() => "agent" as const),
        )) !== "agent"
      );
    }
    if (!message.text || Option.isNone(identity) || Option.isNone(registry)) return false;
    const instance = yield* registry.value.getInstance(instanceId);
    if (!instance?.auth?.isLogoutPrompt?.(message.text, false)) return false;
    const authority = currentWorkAuthority(run.threadId, run.id).pipe(
      Effect.provideService(SqlClient.SqlClient, database.value),
      Effect.orElseSucceed(() => undefined),
    );
    const opening = yield* authority;
    const answer = yield* Deferred.make<boolean>();
    const raised = yield* raiseSensitiveCard(yield* identity.value.getEnvironmentId, {
      key: sensitiveCardKey("provider.auth.logout", run.id, instanceId, opening?.revision ?? 0),
      threadId: run.threadId,
      name: "provider.auth.logout",
      surface: "ws",
      run: run.id,
      target: { instanceId, runId: run.id },
      approve: Effect.gen(function* () {
        const current = yield* authority;
        const latest = yield* registry.value.getInstance(instanceId);
        const exact = latest?.auth === instance.auth && current?.revision === opening?.revision;
        yield* Deferred.succeed(answer, exact);
        return exact;
      }),
      refuse: Deferred.succeed(answer, false).pipe(Effect.asVoid),
    });
    return raised
      ? yield* Deferred.await(answer).pipe(
          Effect.timeoutOrElse({
            duration: "60 seconds",
            orElse: () => Effect.succeed(false),
          }),
        )
      : false;
  });
});
