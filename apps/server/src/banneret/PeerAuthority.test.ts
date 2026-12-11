import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClientRequest, HttpServerRequest } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import type { McpClientCaller } from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import { crossWorkspaceGrants } from "./crossWorkspace.ts";
import { makePeerReach } from "./crossWorkspacePeers.ts";
import { seededGrant, testAuthority } from "./grantAuthority.testkit.ts";
import { pairingRedirect } from "./linkedOrchestratorProof.ts";
import { isPairedAgentSender, signPeerAgentRequest } from "./peerAgentSender.ts";
import { bindPeerLinkEnvironment } from "./peerLinkEnvironment.ts";
import { PeerSenderKeys } from "./peerSenderIdentity.ts";
import { WorkspacePolicySource } from "./workspacePolicy.ts";

const source = descriptorOf("origin-fixture", "Origin");
const destination = EnvironmentId.make("destination-fixture");
const sender = ThreadId.make("sender-fixture");
const receiver = ThreadId.make("receiver-fixture");
const link = {
  sessionId: "paired-fixture",
  label: "Origin",
  access: "full-access",
  linked: true,
  senderThread: { environmentId: source.environmentId, threadId: sender, title: "Plan" },
} satisfies McpClientCaller;

it.effect("admits an agent assertion signed by the paired host for this request", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* ServerSecretStore;
    yield* sql`CREATE TABLE auth_sessions (
      session_id TEXT PRIMARY KEY, client_label TEXT, scopes TEXT, expires_at TEXT, revoked_at TEXT
    )`;
    yield* sql`INSERT INTO auth_sessions VALUES (${link.sessionId}, 'Origin', '[]', '2999-01-01', NULL)`;
    const { redirectUri } = yield* pairingRedirect(
      "http://127.0.0.1/t3code-peer-link",
      { getDescriptor: Effect.succeed(source) },
      secrets,
      Effect.fail,
    )("https://destination.invalid", destination);
    yield* bindPeerLinkEnvironment(link.sessionId, { peerLink: true, redirectUri });
    const body = JSON.stringify({ method: "tools/call", params: { name: "t3_thread_read" } });
    const request = HttpClientRequest.post("https://destination.invalid/mcp").pipe(
      HttpClientRequest.setHeaders({
        authorization: "Bearer fixture-token",
        "mcp-session-id": "fixture-protocol-session",
        "t3-sender-thread": `${source.environmentId}/${sender}/Plan`,
      }),
      HttpClientRequest.bodyText(body),
    );
    const signed = yield* signPeerAgentRequest(request, destination);
    const inbound = (outgoing: HttpClientRequest.HttpClientRequest) =>
      HttpServerRequest.fromWeb(
        new Request("https://destination.invalid/mcp", {
          method: "POST",
          headers: outgoing.headers,
          body,
        }),
      );
    const accept = (incoming: HttpServerRequest.HttpServerRequest) =>
      isPairedAgentSender(link, destination).pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, incoming),
      );
    const admitted = inbound(signed);
    expect(yield* accept(inbound(request))).toBe(false);
    expect(yield* accept(admitted)).toBe(true);
    yield* TestClock.adjust("31 seconds");
    expect(yield* accept(admitted)).toBe(true);
    expect(yield* accept(inbound(signed))).toBe(false);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        Layer.mock(ServerSecretStore)({
          getOrCreateRandom: () => Effect.succeed(new Uint8Array(32)),
        }),
      ),
    ),
  ),
);

it.effect("checks the live grant at wait release without writing the display title", () =>
  Effect.gen(function* () {
    const grants = yield* crossWorkspaceGrants;
    yield* grants.ready;
    yield* grants.grant(sender, link.sessionId, seededGrant(sender, link.sessionId));
    const credential = Buffer.alloc(32, 13).toString("base64url");
    const digest = Buffer.from(
      yield* Effect.promise(() =>
        crypto.subtle.digest("SHA-256", new TextEncoder().encode(credential)),
      ),
    ).toString("base64url");
    const { reach } = yield* makePeerReach;
    const release = reach(
      link,
      liveThreadShell(receiver),
      "wait-result",
      Effect.succeed(null),
    ).pipe(
      Effect.provideService(PeerSenderKeys, {
        incoming: [{ sessionId: link.sessionId, threadId: sender, digest }],
        outgoing: [],
      }),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request("https://destination.invalid/mcp", { headers: { "x-api-key": credential } }),
        ),
      ),
    );
    expect(yield* release).toBe(true);
    expect((yield* grants.listLinks)[0]?.title).toBeNull();
    yield* grants.revoke({ id: "wait-revoke", threadId: sender, linkId: link.sessionId });
    expect(yield* release).toBe(false);
    // With no workspace policy the grant is not consulted.
    expect(yield* release.pipe(Effect.provideService(WorkspacePolicySource, () => undefined))).toBe(
      true,
    );
  }).pipe(
    Effect.provide(Layer.merge(NodeSqliteClient.layer({ filename: ":memory:" }), testAuthority)),
    Effect.provideService(WorkspacePolicySource, () => ({ crossWorkspaceGrants: true })),
  ),
);
