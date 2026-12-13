// oxlint-disable effecttsgo/global-fetch -- a person's token travels with redirects off, so it only reaches the address it was sent to.
// Banneret Hub: a person's sign-ins to company sources. They live in this machine's secret store and
// nowhere else. `sourceAccess` is the only way to read a token. The state table is in
// docs/banneret/agents.md, and `transitionCredential` is its only writer. For a source with
// `issuer: relay` the person types nothing: the Hub asks the company relay for their token.
// oxlint-disable effecttsgo/node-builtin-import -- hashes the relay and source for a secret-store filename.
import * as NodeCrypto from "node:crypto";

import { refreshAuthorization } from "@modelcontextprotocol/sdk/client/auth.js";
import {
  OAuthError,
  ServerError,
  TemporarilyUnavailableError,
  TooManyRequestsError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as Secrets from "../../auth/ServerSecretStore.ts";
import { BanneretEnrolment, type RelayEnrolment } from "../relay/Enrolment.ts";
import { mayCarrySignIn } from "./addresses.ts";
import type { SavedSource } from "./ownership.ts";

/** `url` is the source address the sign-in was made for. The token goes to no other. */
const url = Schema.String;
/** Set on every record of a source the company relay issues tokens for. */
const issuer = Schema.optionalKey(Schema.Literal("relay"));
const BearerSignIn = Schema.Struct({
  url,
  status: Schema.Literal("signed_in"),
  kind: Schema.Literal("bearer"),
  token: Schema.String,
  issuer,
  /** Epoch milliseconds. Only a relay-issued token says when it ends. */
  expiresAt: Schema.optionalKey(Schema.Finite),
});
const OAuthSignIn = Schema.Struct({
  url,
  status: Schema.Literal("signed_in"),
  kind: Schema.Literal("oauth"),
  /** The access token. */
  token: Schema.String,
  refreshToken: Schema.optionalKey(Schema.String),
  /** Epoch milliseconds. Absent when the server did not say. */
  expiresAt: Schema.optionalKey(Schema.Finite),
  authorizationServer: Schema.String,
  tokenEndpoint: Schema.String,
  authMethods: Schema.Array(Schema.String),
  clientId: Schema.String,
  clientSecret: Schema.optionalKey(Schema.String),
  clientAuthMethod: Schema.optionalKey(Schema.String),
  resource: Schema.optionalKey(Schema.String),
});
export type OAuthSignIn = typeof OAuthSignIn.Type;
const Closed = Schema.Struct({
  url,
  /** `signed_out` is kept only for a relay-issued source: with no record the Hub would get a new token. */
  status: Schema.Literals(["expired", "refused", "signed_out"]),
  issuer,
  /** Why the relay gave no token, in its own words. */
  reason: Schema.optionalKey(Schema.String),
  /** The relay has not confirmed a sign-out, so the token may still work: the Hub sends it again. */
  revokePending: Schema.optionalKey(Schema.Literal(true)),
  /** Epoch milliseconds: when that token ends by itself, so the Hub stops sending. */
  revokeUntil: Schema.optionalKey(Schema.Finite),
});
type Closed = typeof Closed.Type;
const Credential = Schema.Union([BearerSignIn, OAuthSignIn, Closed]);
export type Credential = typeof Credential.Type;
export type SignedIn = Extract<Credential, { status: "signed_in" }>;

const CredentialJson = Schema.fromJsonString(Credential);
const decodeCredential = Schema.decodeEffect(CredentialJson);
const encodeCredential = Schema.encodeEffect(CredentialJson);

export type CredentialEvent =
  | { readonly type: "signed_in"; readonly credential: SignedIn }
  | { readonly type: "sign_in_refused"; readonly url: string }
  | { readonly type: "refreshed"; readonly token: string; readonly credential: SignedIn }
  | { readonly type: "rejected"; readonly token: string; readonly as: "expired" | "refused" }
  /** A relay-issued sign-in that now waits for the person. */
  | {
      readonly type: "relay_closed";
      readonly url: string;
      readonly as: Closed["status"];
      readonly reason?: string;
      /** Set by a sign-out: the relay is owed it until the token ends. */
      readonly revokeUntil?: number;
    }
  /** The relay no longer holds the token a sign-out was about. */
  | { readonly type: "revoked" }
  /** The relay will not take the sign-out, so asking again cannot help. The card says why. */
  | { readonly type: "revoke_refused"; readonly reason: string }
  | { readonly type: "signed_out" };

const relayIssued = (credential: Credential) =>
  "issuer" in credential && credential.issuer === "relay";

const revokePending = (credential: Credential | undefined): credential is Closed =>
  credential !== undefined && "revokePending" in credential && credential.revokePending === true;

/** The record without the sign-out it owed. */
const settled = ({ revokePending: _, revokeUntil: __, ...rest }: Closed): Closed => rest;

/** Signed out is no record, except on a relay-issued source (`relay_closed`). */
export function transitionCredential(
  from: Credential | undefined,
  event: CredentialEvent,
): Credential | undefined {
  /** An answer about a token that has since been replaced changes nothing. */
  const current = (token: string) => from?.status === "signed_in" && from.token === token;
  switch (event.type) {
    case "signed_in":
      return event.credential;
    case "sign_in_refused":
      // A refused new attempt leaves a working sign-in for the same address alone.
      return from?.status === "signed_in" && from.url === event.url
        ? from
        : { url: event.url, status: "refused" };
    case "refreshed":
      return current(event.token) ? event.credential : from;
    case "rejected":
      return from && current(event.token)
        ? {
            url: from.url,
            status: event.as,
            ...(relayIssued(from) ? { issuer: "relay" as const } : {}),
          }
        : from;
    case "relay_closed":
      return {
        url: event.url,
        status: event.as,
        issuer: "relay",
        ...(event.reason ? { reason: event.reason } : {}),
        // Anything but a sign-out leaves an owed one as it is.
        ...(revokePending(from)
          ? {
              revokePending: true as const,
              ...(from.revokeUntil === undefined ? {} : { revokeUntil: from.revokeUntil }),
            }
          : {}),
        ...(event.revokeUntil === undefined
          ? {}
          : { revokePending: true as const, revokeUntil: event.revokeUntil }),
      };
    case "revoked":
      return revokePending(from) ? settled(from) : from;
    case "revoke_refused":
      return revokePending(from) ? { ...settled(from), reason: event.reason } : from;
    case "signed_out":
      // A record the relay still owes a sign-out for outlives its source and its address.
      return revokePending(from) ? from : undefined;
  }
}

const listeners = new Set<() => void>();
/** Tells open sign-in views to read again. */
export const notifySignIns = () => {
  for (const listener of listeners) listener();
};
/** One item at once, then one after each change. */
export const signInChanges = Stream.callback<void>(
  (queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = () => {
          Queue.offerUnsafe(queue, undefined);
        };
        listeners.add(listener);
        listener();
        return listener;
      }),
      (listener) => Effect.sync(() => listeners.delete(listener)),
    ),
  { bufferSize: 1, strategy: "sliding" },
);

export const signInKey = (relayOrigin: string, sourceId: string) =>
  "source-sign-in-" +
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([relayOrigin, sourceId]))
    .digest("hex");

const locks = new Map<string, Semaphore.Semaphore>();
/** Memory only: how many refreshes of a sign-in got no answer, so a request that waited behind one reuses it. */
const unanswered = new Map<string, number>();
/** Memory only: after a sign-in service stayed silent, when the Hub asks it again. */
const quietUntil = new Map<string, number>();
/** One change at a time for each sign-in: a rotating refresh token must be spent only once. */
const locked = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) => {
  let lock = locks.get(key);
  if (!lock) locks.set(key, (lock = Semaphore.makeUnsafe(1)));
  return lock.withPermits(1)(effect);
};

const secretStore = Effect.serviceOption(Secrets.ServerSecretStore).pipe(
  Effect.flatMap(Option.match({ onNone: () => Secrets.make, onSome: Effect.succeed })),
);

/** A damaged record reads as signed out. Its content is never logged. */
const load = Effect.fn("BanneretTokens.load")(function* (key: string) {
  const bytes = yield* (yield* secretStore).get(key);
  if (Option.isNone(bytes)) return undefined;
  return yield* decodeCredential(new TextDecoder().decode(bytes.value)).pipe(
    Effect.catch(() =>
      Effect.logWarning("Could not read a saved company sign-in.").pipe(Effect.as(undefined)),
    ),
  );
});

export const readCredential = (relayOrigin: string, sourceId: string) =>
  load(signInKey(relayOrigin, sourceId));

/** Read, transition and write. The caller holds the key's lock. */
const step = Effect.fn("BanneretTokens.step")(function* (key: string, event: CredentialEvent) {
  const from = yield* load(key);
  const to = transitionCredential(from, event);
  // A sign-out also removes a record that cannot be read.
  if (to === from && (to || event.type !== "signed_out")) return to;
  const store = yield* secretStore;
  if (to) yield* store.set(key, new TextEncoder().encode(yield* encodeCredential(to)));
  else yield* store.remove(key);
  quietUntil.delete(key);
  notifySignIns();
  return to;
});

/** How a change of a record can fail, and what it needs. */
type StoreError = Effect.Error<ReturnType<typeof step>>;
type StoreServices = Effect.Services<ReturnType<typeof step>>;

/** `wanted` is asked under the lock, so a sign-out that came first also wins. */
export const applyCredential = (
  relayOrigin: string,
  sourceId: string,
  event: CredentialEvent,
  wanted: () => boolean = () => true,
) => {
  const key = signInKey(relayOrigin, sourceId);
  return locked(
    key,
    Effect.uninterruptible(Effect.suspend(() => (wanted() ? step(key, event) : load(key)))),
  );
};

/** The fetch every sign-in request uses: checked address, no redirects, bounded. */
export const signInFetch =
  (relayOrigin: string, sourceUrl: string, timeoutMs: number, cancel?: AbortSignal) =>
  async (input: string | URL | Request, init?: RequestInit) => {
    const target = input instanceof Request ? input.url : String(input);
    if (!mayCarrySignIn(target, relayOrigin, sourceUrl))
      throw new Error("The Hub does not send sign-ins to this address.");
    const deadline = AbortSignal.timeout(timeoutMs);
    return fetch(input, {
      ...init,
      redirect: "error",
      signal: cancel ? AbortSignal.any([cancel, deadline]) : deadline,
    });
  };

/** Whether an authorization server's answer ends the grant. Anything else may work next time. */
export const grantRefused = (cause: unknown) =>
  cause instanceof OAuthError &&
  !(
    cause instanceof ServerError ||
    cause instanceof TemporarilyUnavailableError ||
    cause instanceof TooManyRequestsError
  );

type Tokens = Awaited<ReturnType<typeof refreshAuthorization>>;
type Grant = Omit<OAuthSignIn, "token" | "refreshToken" | "expiresAt">;

/** The record a token answer gives. */
export const withTokens = (grant: Grant, tokens: Tokens, now: number): OAuthSignIn => ({
  ...grant,
  token: tokens.access_token,
  ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
  ...(tokens.expires_in === undefined ? {} : { expiresAt: now + tokens.expires_in * 1000 }),
});

/** Refresh this long before the access token ends, so a call never leaves with a dying one. */
const REFRESH_EARLY_MS = 60_000;
/** Part of the thread's 10-second start limit: the source gets what is left (proxyGate.ts). */
const REFRESH_TIMEOUT = "5 seconds";
const QUIET_MS = 30_000;
/** The longest wait between two tries of a sign-out the relay keeps failing. */
const MAX_SIGN_OUT_WAIT_MS = 30 * 60_000;

export type Access =
  | { readonly state: "ready"; readonly token: string }
  | { readonly state: "signed_out" | "expired" | "refused" | "unreachable" };

type Target = Pick<SavedSource, "id" | "url" | "auth" | "issuer">;

/** What the record means for the source as the relay publishes it now. */
export const signInState = (
  credential: Credential | undefined,
  source: Pick<Target, "url" | "auth" | "issuer">,
  now: number,
) => {
  if (!credential || credential.url !== source.url) return "signed_out" as const;
  // A pasted token is no sign-in where the relay issues them, and the reverse.
  if (relayIssued(credential) !== (source.issuer === "relay")) return "signed_out" as const;
  if (credential.status !== "signed_in") return credential.status;
  if ((credential.kind === "oauth") !== (source.auth === "oauth")) return "signed_out" as const;
  return !(credential.kind === "oauth" && credential.refreshToken) &&
    credential.expiresAt !== undefined &&
    credential.expiresAt <= now
    ? ("expired" as const)
    : ("signed_in" as const);
};

const needsRefresh = (credential: SignedIn, now: number) =>
  credential.kind === "oauth" &&
  credential.expiresAt !== undefined &&
  credential.expiresAt - REFRESH_EARLY_MS <= now;

/** The grant stays. The old token serves while it lasts; after that there is nothing to send. */
const withoutAnswer = (credential: OAuthSignIn, now: number): Access =>
  credential.expiresAt !== undefined && credential.expiresAt <= now
    ? { state: "unreachable" }
    : { state: "ready", token: credential.token };

const isQuiet = (key: string, now: number) => (quietUntil.get(key) ?? 0) > now;

const refresh = Effect.fn("BanneretTokens.refresh")(function* (
  relayOrigin: string,
  source: Target,
  key: string,
  /** The unanswered count when the caller asked, before it waited for the lock. */
  seen: number,
) {
  const now = yield* Clock.currentTimeMillis;
  // Read again under the lock: another request may have refreshed, or the person signed out.
  const saved = yield* load(key);
  const state = signInState(saved, source, now);
  if (saved?.status !== "signed_in" || state !== "signed_in") {
    if (state === "expired" && saved?.status === "signed_in")
      yield* step(key, { type: "rejected", token: saved.token, as: "expired" });
    return { state: state === "signed_in" ? "signed_out" : state } satisfies Access;
  }
  const usable = { state: "ready", token: saved.token } satisfies Access;
  if (saved.kind !== "oauth" || !needsRefresh(saved, now) || !saved.refreshToken) return usable;
  if ((unanswered.get(key) ?? 0) !== seen || isQuiet(key, now)) return withoutAnswer(saved, now);
  const refreshToken = saved.refreshToken;
  const outcome = yield* Effect.tryPromise({
    try: (signal) =>
      refreshAuthorization(saved.authorizationServer, {
        metadata: {
          issuer: saved.authorizationServer,
          authorization_endpoint: saved.authorizationServer,
          response_types_supported: ["code"],
          token_endpoint: saved.tokenEndpoint,
          token_endpoint_auth_methods_supported: [...saved.authMethods],
        },
        clientInformation: {
          client_id: saved.clientId,
          ...(saved.clientSecret ? { client_secret: saved.clientSecret } : {}),
          ...(saved.clientAuthMethod ? { token_endpoint_auth_method: saved.clientAuthMethod } : {}),
        },
        refreshToken,
        ...(saved.resource ? { resource: new URL(saved.resource) } : {}),
        fetchFn: signInFetch(relayOrigin, source.url, 10_000, signal),
      }),
    catch: (cause) => ({ refused: grantRefused(cause) }),
  }).pipe(
    Effect.match({
      onSuccess: (tokens) => ({ tokens, refused: false, silent: false }),
      onFailure: ({ refused }) => ({ tokens: undefined, refused, silent: false }),
    }),
    Effect.timeoutOrElse({
      duration: REFRESH_TIMEOUT,
      orElse: () => Effect.succeed({ tokens: undefined, refused: false, silent: true }),
    }),
  );
  if (outcome.tokens) {
    const next = withTokens(saved, outcome.tokens, now);
    yield* step(key, { type: "refreshed", token: saved.token, credential: next });
    return { state: "ready", token: next.token } satisfies Access;
  }
  if (outcome.refused) {
    yield* step(key, { type: "rejected", token: saved.token, as: "expired" });
    return { state: "expired" } satisfies Access;
  }
  unanswered.set(key, seen + 1);
  const after = yield* Clock.currentTimeMillis;
  if (outcome.silent) quietUntil.set(key, after + QUIET_MS);
  return withoutAnswer(saved, after);
});

/** The MCP handshake, which is how a token is checked before it is saved. */
export const initializeRequest = (token?: string): RequestInit => ({
  method: "POST",
  headers: {
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    ...(token ? { authorization: "Bearer " + token } : {}),
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "Banneret Hub", version: "1" },
    },
  }),
});

/** The longest a relay-issued token lives (docs/banneret/relay-v1). */
const TOKEN_LIFE_MS = 30 * 24 * 60 * 60_000;
/** A relay-issued token is renewed once less than this is left of it. */
const RENEW_EARLY_MS = 7 * 24 * 60 * 60_000;
const CHECK_TIMEOUT_MS = 10_000;

const RelayToken = Schema.Struct({
  token: Schema.String.check(Schema.isPattern(/^rst_[A-Za-z0-9_-]{43}$/)),
  expiresAt: Schema.String,
});
const decodeRelayToken = Schema.decodeUnknownOption(RelayToken);

/** Memory only: the token last issued because the source refused the one before it. */
const reissued = new Map<string, string>();

/** Memory only: how many times in a row a sign-out got no answer that ends it. */
const signOutFailures = new Map<string, number>();

/**
 * The sources of a relay that may still be owed a sign-out. Saved apart from the capability owners,
 * so a source the company drops is still signed out.
 */
const owedKey = (relayOrigin: string) =>
  "source-sign-outs-" + NodeCrypto.createHash("sha256").update(relayOrigin).digest("hex");
const OwedJson = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeOwed = Schema.decodeEffect(OwedJson);
const encodeOwed = Schema.encodeEffect(OwedJson);

const owedSignOuts = Effect.fn("BanneretTokens.owed")(function* (relayOrigin: string) {
  const bytes = yield* (yield* secretStore).get(owedKey(relayOrigin));
  if (Option.isNone(bytes)) return [];
  return yield* decodeOwed(new TextDecoder().decode(bytes.value)).pipe(
    Effect.catch(() =>
      Effect.logWarning("Could not read the owed company sign-outs.").pipe(Effect.as([])),
    ),
  );
});

const setOwed = (relayOrigin: string, sourceId: string, owed: boolean) => {
  const key = owedKey(relayOrigin);
  return locked(
    key,
    Effect.gen(function* () {
      const others = (yield* owedSignOuts(relayOrigin)).filter((id) => id !== sourceId);
      const next = owed ? [...others, sourceId] : others;
      const store = yield* secretStore;
      if (next.length) yield* store.set(key, new TextEncoder().encode(yield* encodeOwed(next)));
      else yield* store.remove(key);
    }),
  );
};

/** What a relay-issued record answers on its own; undefined when it is time for a new token. */
const standing = (
  saved: Credential | undefined,
  source: Target,
  now: number,
): Access | undefined => {
  // No new token while a sign-out is unconfirmed, even where the server has moved.
  if (revokePending(saved) && saved?.url !== source.url) return { state: "signed_out" };
  if (!saved || saved.url !== source.url || !relayIssued(saved)) return undefined;
  if (saved.status !== "signed_in") return { state: saved.status };
  return saved.kind === "bearer" && (saved.expiresAt ?? 0) - RENEW_EARLY_MS > now
    ? { state: "ready", token: saved.token }
    : undefined;
};

/** While the relay gives no new token, the old one serves as long as it lasts. */
const keptToken = (saved: Credential | undefined, source: Target, now: number): Access =>
  saved?.status === "signed_in" && signInState(saved, source, now) === "signed_in"
    ? { state: "ready", token: saved.token }
    : { state: "unreachable" };

/**
 * Asks the relay for a new token, which ends the old one, and checks it with the source. `problem`
 * says why there is no new one, for a person who asked. The caller holds the key's lock.
 */
const issue = Effect.fn("BanneretTokens.issue")(function* (
  relayOrigin: string,
  source: Target,
  key: string,
): Effect.fn.Return<
  { readonly access: Access; readonly problem?: string },
  StoreError,
  StoreServices
> {
  const saved = yield* load(key);
  const enrolment = yield* (yield* BanneretEnrolment).relay(relayOrigin);
  const asked = enrolment
    ? yield* Effect.result(enrolment.signedSourceToken(source.id, "POST"))
    : undefined;
  const answer =
    asked && Result.isSuccess(asked)
      ? Option.getOrUndefined(decodeRelayToken(asked.success.body))
      : undefined;
  const expiresAt = answer ? Date.parse(answer.expiresAt) : Number.NaN;
  if (!answer || Number.isNaN(expiresAt)) {
    const error = asked && Result.isFailure(asked) ? asked.failure : undefined;
    // The relay's own no, to this person (`forbidden`) or because it has not turned this on
    // (`feature_unavailable`): no token, the person reads why, and only their Sign in asks again.
    if (error?.code === "forbidden" || error?.code === "feature_unavailable") {
      const as = error.code === "forbidden" ? "refused" : "signed_out";
      const reason = error.message.replace(/\s+/g, " ").trim();
      yield* step(key, { type: "relay_closed", url: source.url, as, reason });
      return { access: { state: as }, problem: reason };
    }
    const now = yield* Clock.currentTimeMillis;
    quietUntil.set(key, now + (error?.retryAfterMs ?? QUIET_MS));
    return {
      access: keptToken(saved, source, now),
      problem:
        error?.status === 404
          ? "The company no longer asks for this sign-in. Reload and try again."
          : (error?.message ?? "Could not get a token from your company relay."),
    };
  }
  // The new token ended any older one.
  yield* step(key, { type: "revoked" });
  // 0 when the source did not answer.
  const status = yield* Effect.tryPromise({
    try: async (signal) => {
      const send = signInFetch(relayOrigin, source.url, CHECK_TIMEOUT_MS, signal);
      const response = await send(source.url, initializeRequest(answer.token));
      await response.body?.cancel();
      return response.status;
    },
    catch: () => ({ unanswered: true }),
  }).pipe(Effect.orElseSucceed(() => 0));
  if (status === 401 || status === 403) {
    const as = status === 401 ? "expired" : "refused";
    yield* step(key, { type: "relay_closed", url: source.url, as });
    return {
      access: { state: as },
      problem: "The server refused the token your company issued. Tell your company's admin.",
    };
  }
  // A server that did not answer the check keeps the new token: issuing it already ended the old one.
  yield* step(key, {
    type: "signed_in",
    credential: {
      url: source.url,
      status: "signed_in",
      kind: "bearer",
      issuer: "relay",
      token: answer.token,
      expiresAt,
    },
  });
  return { access: { state: "ready", token: answer.token } };
});

const renew = Effect.fn("BanneretTokens.renew")(function* (
  relayOrigin: string,
  source: Target,
  key: string,
) {
  // Read again under the lock: another request may have renewed, or the person signed out.
  const saved = yield* load(key);
  const now = yield* Clock.currentTimeMillis;
  const answered = standing(saved, source, now);
  if (answered) return answered;
  if (isQuiet(key, now)) return keptToken(saved, source, now);
  return (yield* issue(relayOrigin, source, key)).access;
});

/** `sourceAccess` for a relay-issued source: it gets a token when there is none, and renews it early. */
const relayAccess = Effect.fn("BanneretTokens.relayAccess")(function* (
  relayOrigin: string,
  source: Target,
  key: string,
) {
  const saved = yield* load(key);
  const now = yield* Clock.currentTimeMillis;
  const answered = standing(saved, source, now);
  if (answered) return answered;
  if (isQuiet(key, now)) return keptToken(saved, source, now);
  // Its own fiber: the relay ends the old token as it issues one, so the new one must be saved.
  const running = yield* Effect.forkDetach(locked(key, renew(relayOrigin, source, key)));
  return yield* Fiber.join(running).pipe(
    Effect.timeoutOrElse({
      duration: REFRESH_TIMEOUT,
      orElse: () => Effect.succeed(keptToken(saved, source, now)),
    }),
  );
});

/** The source answered 401 to `rejected`: one new token, and after that it counts as expired. */
const reissue = Effect.fn("BanneretTokens.reissue")(function* (
  relayOrigin: string,
  source: Target,
  key: string,
  rejected: string,
): Effect.fn.Return<Access, StoreError, StoreServices> {
  const saved = yield* load(key);
  if (!saved || saved.url !== source.url || !relayIssued(saved)) return { state: "signed_out" };
  if (saved.status !== "signed_in") return { state: saved.status };
  // Another request already renewed it.
  if (saved.token !== rejected) return { state: "ready", token: saved.token };
  if (reissued.get(key) === rejected) {
    yield* step(key, { type: "rejected", token: rejected, as: "expired" });
    return { state: "expired" };
  }
  if (isQuiet(key, yield* Clock.currentTimeMillis)) return { state: "unreachable" };
  const { access } = yield* issue(relayOrigin, source, key);
  if (access.state !== "ready") return access;
  // The old token again means the relay gave none: the sign-in stays for a later try.
  if (access.token === rejected) return { state: "unreachable" };
  reissued.set(key, access.token);
  return access;
});

/**
 * Sends a request with the person's token. When a source answers 401 to a relay-issued one, the Hub
 * gets one new token and sends once more. `token` is the one the returned answer is about.
 * `undecided`: the relay gave no new token, so the sign-in must stay as it is.
 */
export const sendAsPerson = Effect.fn("BanneretTokens.send")(function* <E, R>(
  relayOrigin: string,
  source: Target,
  token: string,
  send: (token: string) => Effect.Effect<Response, E, R>,
) {
  const response = yield* send(token);
  if (response.status !== 401 || source.issuer !== "relay")
    return { response, token, undecided: false };
  const key = signInKey(relayOrigin, source.id);
  const running = yield* Effect.forkDetach(locked(key, reissue(relayOrigin, source, key, token)));
  const next = yield* Fiber.join(running).pipe(
    Effect.orElseSucceed((): Access => ({ state: "unreachable" })),
  );
  if (next.state !== "ready") return { response, token, undecided: next.state === "unreachable" };
  yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve()).pipe(Effect.ignore);
  return { response: yield* send(next.token), token: next.token, undecided: false };
});

/**
 * Ends the person's token at the relay. A 403 ends the asking too. Any other failure leaves
 * `revokePending`, and `retrySignOuts` asks again after the relay's `Retry-After`, or after a wait
 * that doubles. The caller holds the key's lock.
 */
const revoke = Effect.fn("BanneretTokens.revoke")(function* (
  enrolment: Pick<RelayEnrolment, "signedSourceToken"> | undefined,
  sourceId: string,
  key: string,
) {
  const asked = enrolment
    ? yield* Effect.result(enrolment.signedSourceToken(sourceId, "DELETE"))
    : undefined;
  const error = asked && Result.isFailure(asked) ? asked.failure : undefined;
  // The relay answers 204 also when there is no token, and `not_found` when it issues none here.
  if (asked && (!error || (error.status === 404 && error.code === "not_found"))) {
    signOutFailures.delete(key);
    yield* step(key, { type: "revoked" });
    return;
  }
  if (error?.status === 403) {
    signOutFailures.delete(key);
    yield* Effect.logWarning("The relay refused a sign-out, so the Hub stops sending it.");
    const reason =
      "Your company relay refused the sign-out, so the old token may work until it expires. " +
      error.message.replace(/\s+/g, " ").trim();
    yield* step(key, { type: "revoke_refused", reason });
    return;
  }
  yield* Effect.logWarning("The relay did not confirm a sign-out.");
  const failures = signOutFailures.get(key) ?? 0;
  signOutFailures.set(key, failures + 1);
  const wait = error?.retryAfterMs ?? Math.min(QUIET_MS * 2 ** failures, MAX_SIGN_OUT_WAIT_MS);
  quietUntil.set(key, (yield* Clock.currentTimeMillis) + wait);
});

/**
 * The relay is answering: sends each sign-out it has not confirmed whose wait is over, also for
 * sources it no longer names. One whose token has ended by itself is dropped.
 */
export const retrySignOuts = Effect.fn("BanneretTokens.retrySignOuts")(function* (
  relayOrigin: string,
  enrolment: Pick<RelayEnrolment, "signedSourceToken">,
) {
  for (const sourceId of yield* owedSignOuts(relayOrigin)) {
    const key = signInKey(relayOrigin, sourceId);
    const ended = (saved: Closed, now: number) => (saved.revokeUntil ?? Infinity) <= now;
    const seen = yield* load(key);
    const before = yield* Clock.currentTimeMillis;
    if (revokePending(seen) && !ended(seen, before) && isQuiet(key, before)) continue;
    yield* locked(
      key,
      Effect.gen(function* () {
        // Read under the lock: a Sign in may have come first.
        const saved = yield* load(key);
        const now = yield* Clock.currentTimeMillis;
        if (revokePending(saved)) {
          if (ended(saved, now)) yield* step(key, { type: "revoked" });
          else if (!isQuiet(key, now)) yield* revoke(enrolment, sourceId, key);
        }
        if (!revokePending(yield* load(key))) yield* setOwed(relayOrigin, sourceId, false);
      }).pipe(Effect.uninterruptible),
    );
  }
});

/**
 * The person pressed Sign in on a relay-issued source: a new token, whatever the record says. Returns
 * why there is none. An unconfirmed sign-out goes first; its failure does not stop the sign-in.
 */
export const signInThroughRelay = Effect.fn("BanneretTokens.signIn")(function* (
  relayOrigin: string,
  source: Target,
) {
  const key = signInKey(relayOrigin, source.id);
  const running = yield* Effect.forkDetach(
    locked(
      key,
      Effect.gen(function* () {
        reissued.delete(key);
        if (revokePending(yield* load(key))) {
          const enrolment = yield* (yield* BanneretEnrolment).relay(relayOrigin);
          yield* revoke(enrolment, source.id, key);
        }
        return yield* issue(relayOrigin, source, key);
      }),
    ),
  );
  return (yield* Fiber.join(running)).problem;
});

/**
 * Records the sign-out, then ends the token at the relay. The record is written first, so the relay is
 * still owed the sign-out if it does not answer or the Hub stops.
 */
export const signOutThroughRelay = (relayOrigin: string, source: Target) => {
  const key = signInKey(relayOrigin, source.id);
  return locked(
    key,
    Effect.gen(function* () {
      reissued.delete(key);
      signOutFailures.delete(key);
      const saved = yield* load(key);
      // The token's own end. Where the Hub no longer knows it, the longest it can be.
      const revokeUntil =
        (saved?.status === "signed_in" && relayIssued(saved) ? saved.expiresAt : undefined) ??
        (revokePending(saved) ? saved.revokeUntil : undefined) ??
        (yield* Clock.currentTimeMillis) + TOKEN_LIFE_MS;
      // Listed first: a stop in between leaves an entry with nothing to send, never the reverse.
      yield* setOwed(relayOrigin, source.id, true);
      yield* step(key, { type: "relay_closed", url: source.url, as: "signed_out", revokeUntil });
      yield* revoke(yield* (yield* BanneretEnrolment).relay(relayOrigin), source.id, key);
    }).pipe(Effect.uninterruptible),
  );
};

/** The token to send a source now, refreshed first when it is about to end. */
export const sourceAccess = Effect.fn("BanneretTokens.access")(function* (
  relayOrigin: string,
  source: Target,
) {
  if (source.auth === "none") return { state: "ready", token: "" } satisfies Access;
  if (!mayCarrySignIn(source.url, relayOrigin, source.url))
    return { state: "refused" } satisfies Access;
  const key = signInKey(relayOrigin, source.id);
  if (source.issuer === "relay") return yield* relayAccess(relayOrigin, source, key);
  const seen = unanswered.get(key) ?? 0;
  const saved = yield* load(key);
  const now = yield* Clock.currentTimeMillis;
  const state = signInState(saved, source, now);
  if (state === "signed_out") return { state } satisfies Access;
  if (state === "signed_in" && saved?.status === "signed_in") {
    if (!needsRefresh(saved, now)) return { state: "ready", token: saved.token } satisfies Access;
    if (saved.kind === "oauth" && isQuiet(key, now)) return withoutAnswer(saved, now);
  }
  // Its own fiber: a caller that goes away must not lose a token the company has already rotated.
  const running = yield* Effect.forkDetach(locked(key, refresh(relayOrigin, source, key, seen)));
  return yield* Fiber.join(running);
});
