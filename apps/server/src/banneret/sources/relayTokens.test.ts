// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalFetchInEffect:off globalJsonInEffect:off - a local company MCP server and the fake relay.
// Relay-issued tokens: the Hub gets, renews, re-issues and ends a person's token for a company server
// without asking them for anything.
import * as NodeHttp from "node:http";

import { describe, expect, it } from "@effect/vitest";
import {
  type FakeRelay,
  generateMachineKey,
  RelayClient as FakeClient,
  startFakeRelay,
} from "@t3tools/banneret-relay-fake";
import { type SignInAction, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { McpServer } from "effect/ai";
import { TestClock } from "effect/testing";

import * as Secrets from "../../auth/ServerSecretStore.ts";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { RelayCallError } from "../relay/RelayClient.ts";
import { inThread, makeHub, ORIGIN, startTurn, TOOLS } from "./company.testkit.ts";
import { ownedSources } from "./ownership.ts";
import { signInHandlers, signInRows } from "./signInHandlers.ts";
import {
  applyCredential,
  readCredential,
  retrySignOuts,
  signInKey,
  signOutThroughRelay,
  sourceAccess,
} from "./tokens.ts";

const hub = makeHub(McpServer.McpServer);
const DAY = 86_400_000;
/** The testkit's source, and others so tests do not share what the Hub keeps in memory. */
const IDS = ["fixture-gw", "renew", "busy", "unasked", "offline", "slow", "ends"] as const;

/** A fake relay with this machine joined, and a company server that checks tokens with it. */
const company = async () => {
  const state = {
    /** The bearer token of every request the company server got. */
    seen: [] as string[],
    /** Answers 401 to every token. */
    closed: false,
    /** Tokens the company server no longer takes. */
    dropped: new Set<string>(),
    base: "",
    fake: undefined as FakeRelay | undefined,
  };
  const server = NodeHttp.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const sourceId = request.url!.slice(1);
    const token = request.headers.authorization?.replace("Bearer ", "") ?? "";
    state.seen.push(token);
    if (
      state.closed ||
      state.dropped.has(token) ||
      !state.fake!.introspectSource(sourceId, token).active
    )
      return response.writeHead(401).end();
    if (rpc.id === undefined) return response.writeHead(202).end();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: rpc.id,
        result:
          rpc.method === "tools/list"
            ? { tools: TOOLS }
            : {
                protocolVersion: "2025-06-18",
                capabilities: {},
                serverInfo: { name: "fixture" },
              },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  state.base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const url = (sourceId: string) => `${state.base}/${sourceId}`;
  const fake = await startFakeRelay({
    sources: IDS.map((id) => ({
      id,
      title: "Example gateway",
      // The relay takes no loopback address; the Hub reaches the local server below.
      url: `https://mcp.example.test/${id}`,
      provides: ["tasks" as const],
      auth: { kind: "bearer_per_person" as const, issuer: "relay" as const },
    })),
  });
  state.fake = fake;

  const client = new FakeClient(fake.url);
  const key = generateMachineKey();
  const started = (
    await client.send(key, "POST", "/relay/v1/enroll/start", {
      body: {
        publicKey: key.publicKey,
        machine: {
          environmentId: "env_relay_tokens",
          label: "machine-a",
          kind: "server",
          hostname: "test-host",
          os: "Ubuntu 24.04",
          hubVersion: "0.4.2",
          policyFingerprint: null,
          sandbox: { enabled: false, image: null },
        },
      },
    })
  ).body as { pairingId: string };
  const machine = (
    await client.send(key, "POST", "/relay/v1/enroll/poll", {
      body: { pairingId: started.pairingId },
    })
  ).body as { token: string; machineId: string };

  const relay = {
    /** Every token call the Hub made. */
    calls: [] as string[],
    /** Answers the next calls instead of the relay. */
    failure: undefined as RelayCallError | undefined,
    /** Limits `failure` to one method. */
    only: undefined as "POST" | "DELETE" | undefined,
  };
  const signedSourceToken: RelayEnrolment["signedSourceToken"] = (sourceId, method) =>
    Effect.suspend(() => {
      relay.calls.push(`${method} ${sourceId}`);
      if (relay.failure && (relay.only ?? method) === method) return Effect.fail(relay.failure);
      return Effect.promise(() =>
        client.send(key, method, `/relay/v1/sources/${sourceId}/token`, {
          token: machine.token,
          device: machine.machineId,
          ...(method === "POST" ? { body: {} } : {}),
        }),
      ).pipe(
        Effect.flatMap((reply) =>
          reply.status < 300
            ? Effect.succeed({
                status: reply.status,
                etag: undefined,
                body: reply.body,
                bytes: new Uint8Array(),
              })
            : Effect.fail(
                new RelayCallError({
                  status: reply.status,
                  code: (reply.body as { error: { code: string } }).error.code,
                  message: (reply.body as { error: { message: string } }).error.message,
                  retryable: false,
                }),
              ),
        ),
      );
    });
  return {
    state,
    relay,
    signedSourceToken,
    url,
    source: (id: (typeof IDS)[number]) => ({
      id,
      url: url(id),
      auth: "bearer_per_person" as const,
      issuer: "relay" as const,
    }),
    close: async () => {
      server.closeAllConnections();
      server.close();
      await fake.close();
    },
  };
};

type Company = Awaited<ReturnType<typeof company>>;

const withCompany = <A, E, R>(
  name: string,
  body: (fixture: Company, threadId: ThreadId) => Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.promise(company),
    (fixture) => {
      const threadId = ThreadId.make("relay-token-" + name);
      return inThread(threadId, body(fixture, threadId), {
        signedSourceToken: fixture.signedSourceToken,
      });
    },
    (fixture) => Effect.promise(fixture.close),
  );

/** The testkit's thread with its source switched to relay-issued tokens. */
const joinedHub = Effect.fn("Test.relayHub")(function* (threadId: ThreadId, fixture: Company) {
  const t = yield* hub({ threadId, url: fixture.url("fixture-gw"), auth: "bearer_per_person" });
  const owners = {
    tasks: { owner: "external", source: "fixture-gw", title: "Example", prefix: "fixture_" },
  } as const;
  yield* t.publish(owners, { ...t.source, issuer: "relay" });
  return t;
});

const target = { relayOrigin: ORIGIN, sourceId: "fixture-gw" };
const act = (action: SignInAction) => signInHandlers["plugins.signIn"]({ action });
const refusal = (action: SignInAction) =>
  act(action).pipe(
    Effect.flip,
    Effect.map((error) => ("detail" in error ? error.detail : "")),
  );
const onlyRow = (threadId: ThreadId) => Effect.map(signInRows(threadId), (rows) => rows[0]!);

const saved = (sourceId: string) =>
  Effect.map(readCredential(ORIGIN, sourceId), (credential) =>
    credential?.status === "signed_in" ? credential.token : credential?.status,
  );

/** Whether the Hub still has a sign-out to send. */
const owed = (sourceId: string) =>
  Effect.map(
    readCredential(ORIGIN, sourceId),
    (credential) => !!credential && "revokePending" in credential,
  );

const unreachable = (retryAfterMs: number) =>
  new RelayCallError({
    status: 0,
    code: "network",
    message: "The relay could not be reached.",
    retryable: true,
    retryAfterMs,
  });

const write = Effect.fn("Test.write")(function* (sourceId: string, record: object) {
  const store = yield* Secrets.make;
  yield* store.set(signInKey(ORIGIN, sourceId), new TextEncoder().encode(JSON.stringify(record)));
});

describe("relay-issued tokens", () => {
  it.live("signs the person in before any card asks, and agents use the token", () =>
    withCompany("signs-in", (fixture, threadId) =>
      Effect.gen(function* () {
        const t = yield* joinedHub(threadId, fixture);
        const rows = yield* Effect.all([onlyRow(threadId), onlyRow(threadId)], {
          concurrency: "unbounded",
        });
        for (const row of rows) expect(row).toMatchObject({ state: "signed_in", issuer: "relay" });
        // One token, however many ask at once, checked with the server before it was saved.
        expect(fixture.relay.calls).toEqual(["POST fixture-gw"]);
        const token = (yield* saved("fixture-gw"))!;
        expect(token).toMatch(/^rst_[A-Za-z0-9_-]{43}$/);
        expect(fixture.state.seen).toEqual([token]);

        expect(yield* t.names).toContain("fixture_tasks_claim");
        expect(fixture.state.seen.at(-1)).toBe(token);
        expect(fixture.relay.calls).toHaveLength(1);
        expect(JSON.stringify([rows, yield* t.issue])).not.toContain(token);
        expect(yield* refusal({ kind: "token", ...target, token: Redacted.make("own") })).toContain(
          "Your company issues this token",
        );
      }),
    ),
  );

  it.live("gets one new token after a 401, then counts the sign-in as expired", () =>
    withCompany("reissues", (fixture, threadId) =>
      Effect.gen(function* () {
        const t = yield* joinedHub(threadId, fixture);
        expect((yield* onlyRow(threadId)).state).toBe("signed_in");
        const first = (yield* saved("fixture-gw"))!;

        // The server stops taking it: the same request goes again with a new one.
        fixture.state.dropped.add(first);
        expect(yield* t.names).toContain("fixture_tasks_claim");
        const second = (yield* saved("fixture-gw"))!;
        expect(second).not.toBe(first);
        expect(fixture.relay.calls).toHaveLength(2);

        // The replacement is refused as well: no third token.
        fixture.state.dropped.add(second);
        startTurn("turn-2");
        expect((yield* t.rpc("tools/list")).text).toContain("needs your person to sign in");
        expect((yield* onlyRow(threadId)).state).toBe("expired");
        expect(fixture.relay.calls).toHaveLength(2);

        // The person presses Sign in.
        yield* act({ kind: "start", ...target });
        expect((yield* onlyRow(threadId)).state).toBe("signed_in");
        expect(fixture.relay.calls).toHaveLength(3);
        startTurn("turn-3");
        expect(yield* t.names).toContain("fixture_tasks_claim");
      }),
    ),
  );

  it.live("marks a server that refuses even a new token, and says so on Sign in", () =>
    withCompany("closed", (fixture, threadId) =>
      Effect.gen(function* () {
        yield* joinedHub(threadId, fixture);
        fixture.state.closed = true;
        expect((yield* onlyRow(threadId)).state).toBe("expired");
        expect((yield* onlyRow(threadId)).state).toBe("expired");
        expect(fixture.relay.calls).toHaveLength(1);
        expect(yield* refusal({ kind: "start", ...target })).toContain(
          "refused the token your company issued",
        );
      }),
    ),
  );

  it.live("signs out at the relay, and fetches nothing until the person signs in again", () =>
    withCompany("sign-out", (fixture, threadId) =>
      Effect.gen(function* () {
        yield* joinedHub(threadId, fixture);
        yield* onlyRow(threadId);
        const token = (yield* saved("fixture-gw"))!;
        yield* act({ kind: "sign_out", ...target });
        expect(fixture.relay.calls.at(-1)).toBe("DELETE fixture-gw");
        expect(fixture.state.fake!.introspectSource("fixture-gw", token)).toEqual({
          active: false,
        });
        expect((yield* onlyRow(threadId)).state).toBe("signed_out");
        expect(yield* sourceAccess(ORIGIN, fixture.source("fixture-gw"))).toEqual({
          state: "signed_out",
        });
        expect(fixture.relay.calls).toHaveLength(2);

        yield* act({ kind: "start", ...target });
        expect((yield* onlyRow(threadId)).state).toBe("signed_in");

        // A relay that does not answer the DELETE still leaves the person signed out.
        // No wait, so the later tests of this source are not held back.
        fixture.relay.failure = unreachable(0);
        yield* act({ kind: "sign_out", ...target });
        expect(yield* saved("fixture-gw")).toBe("signed_out");
        expect(yield* owed("fixture-gw")).toBe(true);
      }),
    ),
  );

  it.effect("sends a sign-out the relay missed once it answers again, after its wait", () =>
    withCompany("offline", (fixture) =>
      Effect.gen(function* () {
        const source = fixture.source("offline");
        yield* sourceAccess(ORIGIN, source);
        const token = (yield* saved("offline"))!;
        const active = () => fixture.state.fake!.introspectSource("offline", token).active;
        const retry = retrySignOuts(ORIGIN, fixture);

        fixture.relay.failure = unreachable(60_000);
        yield* signOutThroughRelay(ORIGIN, source);
        expect(yield* saved("offline")).toBe("signed_out");
        expect(yield* owed("offline")).toBe(true);
        expect(active()).toBe(true);

        // Not before the wait the relay asked for.
        yield* retry;
        expect(fixture.relay.calls).toEqual(["POST offline", "DELETE offline"]);

        // The company moves or drops the server: still no new token, and the sign-out is still owed.
        // `retry` is given no list of servers, so a dropped one is sent like any other.
        const moved = { ...source, url: source.url + "-moved" };
        expect(yield* sourceAccess(ORIGIN, moved)).toEqual({ state: "signed_out" });
        yield* applyCredential(ORIGIN, source.id, { type: "signed_out" });
        expect(yield* sourceAccess(ORIGIN, source)).toEqual({ state: "signed_out" });
        expect(yield* owed("offline")).toBe(true);
        expect(fixture.relay.calls).toHaveLength(2);

        fixture.relay.failure = undefined;
        yield* TestClock.adjust("1 minute");
        yield* retry;
        expect(active()).toBe(false);
        expect(yield* owed("offline")).toBe(false);
        expect(yield* saved("offline")).toBe("signed_out");
        yield* retry;
        expect(fixture.relay.calls).toEqual(["POST offline", "DELETE offline", "DELETE offline"]);
      }),
    ),
  );

  it.live("sends the missed sign-out before a new Sign in, which works even if that fails", () =>
    withCompany("pending", (fixture, threadId) =>
      Effect.gen(function* () {
        yield* joinedHub(threadId, fixture);
        yield* onlyRow(threadId);
        const first = (yield* saved("fixture-gw"))!;
        fixture.relay.failure = unreachable(60_000);
        yield* act({ kind: "sign_out", ...target });

        // The relay is still away: nothing is lost, and the Hub asks for no token on its own.
        fixture.relay.calls.length = 0;
        yield* refusal({ kind: "start", ...target });
        expect(fixture.relay.calls).toEqual(["DELETE fixture-gw", "POST fixture-gw"]);
        expect((yield* onlyRow(threadId)).state).toBe("signed_out");
        expect(yield* owed("fixture-gw")).toBe(true);
        expect(fixture.relay.calls).toHaveLength(2);

        fixture.relay.only = "DELETE";
        yield* act({ kind: "start", ...target });
        expect(fixture.relay.calls.slice(2)).toEqual(["DELETE fixture-gw", "POST fixture-gw"]);
        const second = (yield* saved("fixture-gw"))!;
        expect(yield* owed("fixture-gw")).toBe(false);
        expect(fixture.state.fake!.introspectSource("fixture-gw", first).active).toBe(false);

        // Nothing is left to send, so the new token is not ended later.
        fixture.relay.failure = undefined;
        yield* retrySignOuts(ORIGIN, fixture);
        expect(fixture.relay.calls).toHaveLength(4);
        expect(fixture.state.fake!.introspectSource("fixture-gw", second).active).toBe(true);
      }),
    ),
  );

  it.live("stops sending a sign-out the relay answers `not_found`", () =>
    withCompany("not-found", (fixture) =>
      Effect.gen(function* () {
        // The company's relay no longer issues for this source.
        fixture.relay.failure = unreachable(0);
        yield* signOutThroughRelay(ORIGIN, { ...fixture.source("fixture-gw"), id: "retired" });
        fixture.relay.failure = undefined;
        yield* retrySignOuts(ORIGIN, fixture);
        expect(yield* owed("retired")).toBe(false);
        expect(yield* saved("retired")).toBe("signed_out");
        yield* retrySignOuts(ORIGIN, fixture);
        expect(fixture.relay.calls).toEqual(["DELETE retired", "DELETE retired"]);
      }),
    ),
  );

  it.live("stops after a 403 to the sign-out, and the card says why", () =>
    withCompany("refused-sign-out", (fixture, threadId) =>
      Effect.gen(function* () {
        yield* joinedHub(threadId, fixture);
        yield* onlyRow(threadId);
        fixture.relay.failure = new RelayCallError({
          status: 403,
          code: "forbidden",
          message: "This machine may not do that.",
          retryable: false,
        });
        yield* act({ kind: "sign_out", ...target });
        expect(yield* owed("fixture-gw")).toBe(false);
        const row = yield* onlyRow(threadId);
        expect(row.state).toBe("signed_out");
        expect(row.problem).toContain("refused the sign-out");
        expect(row.problem).toContain("This machine may not do that.");

        yield* retrySignOuts(ORIGIN, fixture);
        expect(fixture.relay.calls).toEqual(["POST fixture-gw", "DELETE fixture-gw"]);
      }),
    ),
  );

  it.effect("doubles the wait between failed sign-outs, up to 30 minutes", () =>
    withCompany("backoff", (fixture) =>
      Effect.gen(function* () {
        fixture.relay.failure = new RelayCallError({
          status: 503,
          code: "unavailable",
          message: "Try later.",
          retryable: true,
        });
        yield* signOutThroughRelay(ORIGIN, fixture.source("slow"));
        const waits = [30, 60, 120, 240, 480, 960, 1800, 1800];
        for (const [index, seconds] of waits.entries()) {
          yield* TestClock.adjust(seconds * 1000 - 1);
          yield* retrySignOuts(ORIGIN, fixture);
          expect(fixture.relay.calls).toHaveLength(index + 1);
          yield* TestClock.adjust(1);
          yield* retrySignOuts(ORIGIN, fixture);
          expect(fixture.relay.calls).toHaveLength(index + 2);
        }
        expect(yield* owed("slow")).toBe(true);
      }),
    ),
  );

  it.effect("stops sending a sign-out once the token has ended by itself", () =>
    withCompany("token-ends", (fixture) =>
      Effect.gen(function* () {
        const source = fixture.source("ends");
        yield* write("ends", {
          url: source.url,
          status: "signed_in",
          kind: "bearer",
          issuer: "relay",
          token: "old",
          expiresAt: DAY,
        });
        fixture.relay.failure = unreachable(0);
        yield* signOutThroughRelay(ORIGIN, source);
        yield* TestClock.adjust(DAY - 1);
        yield* retrySignOuts(ORIGIN, fixture);
        expect(fixture.relay.calls).toHaveLength(2);

        yield* TestClock.adjust(1);
        yield* retrySignOuts(ORIGIN, fixture);
        expect(yield* owed("ends")).toBe(false);
        expect(yield* saved("ends")).toBe("signed_out");
        expect(fixture.relay.calls).toHaveLength(2);
      }),
    ),
  );

  it.live("renews with under 7 days left, and takes no pasted token for its own", () =>
    withCompany("renews", (fixture) =>
      Effect.gen(function* () {
        const source = fixture.source("renew");
        const record = { url: source.url, status: "signed_in", kind: "bearer", token: "old" };
        const now = yield* Clock.currentTimeMillis;
        yield* write("renew", { ...record, issuer: "relay", expiresAt: now + 8 * DAY });
        expect(yield* sourceAccess(ORIGIN, source)).toEqual({ state: "ready", token: "old" });
        expect(fixture.relay.calls).toEqual([]);

        yield* write("renew", { ...record, issuer: "relay", expiresAt: now + 6 * DAY });
        const renewed = yield* sourceAccess(ORIGIN, source);
        expect(renewed).toEqual({ state: "ready", token: yield* saved("renew") });
        expect(fixture.relay.calls).toEqual(["POST renew"]);

        // A token the person pasted before the company switched counts as no sign-in.
        yield* write("renew", record);
        expect(yield* sourceAccess(ORIGIN, source)).toMatchObject({ state: "ready" });
        expect(yield* saved("renew")).toMatch(/^rst_/);
        // And a relay-issued one is none once the company goes back to pasting.
        const { issuer: _, ...pasted } = source;
        expect(yield* sourceAccess(ORIGIN, pasted)).toEqual({ state: "signed_out" });
      }),
    ),
  );

  it.live("keeps the old token and waits while the relay is busy", () =>
    withCompany("busy", (fixture) =>
      Effect.gen(function* () {
        const source = fixture.source("busy");
        yield* write("busy", {
          url: source.url,
          status: "signed_in",
          kind: "bearer",
          issuer: "relay",
          token: "old",
          expiresAt: (yield* Clock.currentTimeMillis) + DAY,
        });
        fixture.relay.failure = new RelayCallError({
          status: 429,
          code: "rate_limited",
          message: "Wait.",
          retryable: true,
          retryAfterMs: 60_000,
        });
        const kept = { state: "ready", token: "old" };
        expect(yield* sourceAccess(ORIGIN, source)).toEqual(kept);
        fixture.relay.failure = undefined;
        expect(yield* sourceAccess(ORIGIN, source)).toEqual(kept);
        expect(fixture.relay.calls).toEqual(["POST busy"]);
      }),
    ),
  );

  it.live("leaves nothing saved when the relay does not answer and there is no token", () =>
    withCompany("unasked", (fixture) =>
      Effect.gen(function* () {
        fixture.relay.failure = new RelayCallError({
          status: 503,
          code: "unavailable",
          message: "Try later.",
          retryable: true,
          retryAfterMs: 60_000,
        });
        expect(yield* sourceAccess(ORIGIN, fixture.source("unasked"))).toEqual({
          state: "unreachable",
        });
        expect(yield* saved("unasked")).toBeUndefined();
      }),
    ),
  );

  it.live("shows why the relay gave none, and does not keep asking", () =>
    withCompany("forbidden", (fixture, threadId) =>
      Effect.gen(function* () {
        yield* joinedHub(threadId, fixture);
        fixture.relay.failure = new RelayCallError({
          status: 403,
          code: "forbidden",
          message: "Outside collaborators cannot use this company server.",
          retryable: false,
        });
        for (let read = 0; read < 2; read++)
          expect(yield* onlyRow(threadId)).toMatchObject({
            state: "refused",
            problem: "Outside collaborators cannot use this company server.",
          });
        expect(fixture.relay.calls).toHaveLength(1);
        expect(yield* refusal({ kind: "start", ...target })).toContain("Outside collaborators");
      }),
    ),
  );

  it.live("offers Sign in, without asking again, while the relay has not turned this on", () =>
    withCompany("unavailable", (fixture, threadId) =>
      Effect.gen(function* () {
        yield* joinedHub(threadId, fixture);
        fixture.relay.failure = new RelayCallError({
          status: 403,
          code: "feature_unavailable",
          message: "This relay does not issue tokens yet.",
          retryable: false,
        });
        for (let read = 0; read < 2; read++)
          expect(yield* onlyRow(threadId)).toMatchObject({
            state: "signed_out",
            problem: "This relay does not issue tokens yet.",
          });
        expect(yield* sourceAccess(ORIGIN, fixture.source("fixture-gw"))).toEqual({
          state: "signed_out",
        });
        expect(fixture.relay.calls).toHaveLength(1);

        // The company turns it on, and the person presses Sign in.
        fixture.relay.failure = undefined;
        yield* act({ kind: "start", ...target });
        expect((yield* onlyRow(threadId)).state).toBe("signed_in");
      }),
    ),
  );

  it("keeps `issuer` only on a bearer source", () => {
    const listed = (auth: object) =>
      ownedSources(
        {
          sources: [{ id: "a", title: "A", url: "https://a.example.test", provides: [], auth }],
        },
        { tasks: { owner: "external", source: "a", title: "A", prefix: "" } },
      )[0];
    expect(listed({ kind: "bearer_per_person", issuer: "relay" })?.issuer).toBe("relay");
    expect(listed({ kind: "bearer_per_person" })).not.toHaveProperty("issuer");
    expect(listed({ kind: "bearer_per_person", issuer: "other" })).not.toHaveProperty("issuer");
    expect(listed({ kind: "oauth", issuer: "relay" })).not.toHaveProperty("issuer");
  });
});
