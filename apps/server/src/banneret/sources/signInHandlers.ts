import { Features, featureEnabled } from "../Features.ts";
// Banneret Hub: what Settings and a thread show about this machine's sign-ins to company sources, and
// the person's actions on them. No token is ever sent back.
import {
  type SignInAction,
  type SourceSignIn,
  TaskLeaseError,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { pluginsForThread } from "../plugins/session.ts";
import { readForMemory } from "../Workspaces.ts";
import { mayCarrySignIn } from "./addresses.ts";
import { finishSignIn, pressSignIn, saveSourceToken, signOut, waitingSignIn } from "./oauth.ts";
import { ownCopyOf } from "./ownCopies.ts";
import { sourcesFor, type ThreadSource } from "./ThreadSources.ts";
import { readCredential, signInChanges, signInState, sourceAccess } from "./tokens.ts";

const isTaskError = Schema.is(TaskLeaseError);
const failure = (error: unknown) =>
  isTaskError(error)
    ? error
    : new TaskLeaseError({ reason: "failed", detail: "Could not access your company sign-ins." });

const joinedRelays = Effect.map(readForMemory, (workspaces) =>
  workspaces.flatMap((workspace) =>
    workspace.kind === "enterprise" && !workspace.deleted && workspace.relay
      ? [workspace.relay]
      : [],
  ),
);

const row = Effect.fn("BanneretSignIn.row")(function* (
  source: ThreadSource,
  company: string,
  threadId: ThreadId | undefined,
) {
  const { relayOrigin, company: published } = source;
  const { id, title, url, auth, help, issuer, check } = published;
  // The relay signs the person in without asking, so it is tried before any card says to.
  if (issuer === "relay") yield* sourceAccess(relayOrigin, published);
  const credential = auth === "none" ? undefined : yield* readCredential(relayOrigin, id);
  const now = yield* Clock.currentTimeMillis;
  const state =
    auth === "none"
      ? ("network" as const)
      : !mayCarrySignIn(url, relayOrigin, url)
        ? ("refused" as const)
        : signInState(credential, published, now);
  const problem =
    state !== "signed_in" && credential && "reason" in credential ? credential.reason : undefined;
  const authorizationUrl = auth === "oauth" ? waitingSignIn(relayOrigin, id, now) : undefined;
  const ownCopy = threadId ? ownCopyOf(threadId, id) : undefined;
  return {
    relayOrigin,
    company,
    sourceId: id,
    title,
    address: URL.parse(url)?.host ?? url,
    auth,
    state,
    ...(help ? { help } : {}),
    ...(issuer ? { issuer } : {}),
    ...(problem ? { problem } : {}),
    ...(authorizationUrl ? { authorizationUrl } : {}),
    ...(ownCopy ? { ownCopy } : {}),
    ...(check ? { check } : {}),
  } satisfies SourceSignIn;
});

/** The sources of one thread, or of every company this machine's workspaces joined. */
export const signInRows = Effect.fn("BanneretSignIn.rows")(function* (
  threadId: ThreadId | undefined,
) {
  const relays = yield* joinedRelays;
  let sources: ReadonlyArray<ThreadSource>;
  if (threadId) {
    const records = yield* (yield* ThreadManagementService).getThreadRecords(threadId, []);
    const plugins = yield* pluginsForThread(
      records.thread,
      yield* (yield* ServerEnvironment).getEnvironmentId,
    );
    sources = plugins.flatMap((plugin) => (plugin.company ? [plugin] : []));
  } else {
    const origins = yield* Effect.filter(
      [...new Set(relays.map((relay) => relay.origin))],
      (origin) =>
        Effect.gen(function* () {
          return (
            (yield* featureEnabled("providerIntegrations", origin)) &&
            (yield* featureEnabled("plugins", origin))
          );
        }),
    );
    sources = (yield* Effect.forEach(origins, sourcesFor)).flat();
  }
  return yield* Effect.forEach(sources, (source) =>
    row(
      source,
      relays.find((relay) => relay.origin === source.relayOrigin)?.displayName ?? "Your company",
      threadId,
    ),
  );
});

const act = Effect.fn("BanneretSignIn.act")(function* (action: SignInAction) {
  if (
    "relayOrigin" in action &&
    (!(yield* featureEnabled("providerIntegrations", action.relayOrigin)) ||
      !(yield* featureEnabled("plugins", action.relayOrigin)))
  )
    return yield* new TaskLeaseError({
      reason: "feature_unavailable",
      detail: "Company source sign-ins are off in this workspace.",
    });
  switch (action.kind) {
    case "start":
      yield* pressSignIn(action.relayOrigin, action.sourceId);
      return;
    case "finish":
      yield* finishSignIn(Redacted.value(action.callbackUrl));
      return;
    case "token":
      yield* saveSourceToken(
        action.relayOrigin,
        action.sourceId,
        Redacted.value(action.token).trim(),
      );
      return;
    case "sign_out":
      yield* signOut(action.relayOrigin, action.sourceId);
      return;
  }
});

export const signInHandlers = {
  "plugins.signIns": ({ threadId }: { threadId?: ThreadId | undefined }) =>
    Stream.unwrap(
      Effect.map(Features, (features) =>
        Stream.merge(signInChanges.pipe(Stream.map(() => undefined)), features.changes).pipe(
          Stream.mapEffect(() => signInRows(threadId)),
          Stream.mapError(failure),
        ),
      ),
    ),
  // The sign-in page and any outcome show up in the stream above.
  "plugins.signIn": ({ action }: { action: SignInAction }) =>
    act(action).pipe(Effect.mapError(failure)),
};
