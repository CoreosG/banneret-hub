import { NodeHttpServer } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { Tool, Toolkit } from "effect/ai";

import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { descriptorOf, layerLinkingEnvironment, servePeer } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { bindPeerLinkEnvironment, linkEnvironmentOf, linkSessions } from "./peerLinkEnvironment.ts";

const Bound = Schema.Struct({ environment: Schema.NullOr(Schema.String) });

const BoundToolkit = Toolkit.make(
  Tool.make("bound", {
    description: "Reports the environment the calling link session is bound to.",
    success: Bound,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [McpInvocationContext.McpInvocationContext],
  }),
);

const boundHandlers = McpToolAccess.toLayer(BoundToolkit, {
  bound: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      // The server's database, as the token exchange that bound the session saw it.
      const sql = yield* Effect.serviceOption(SqlClient.SqlClient).pipe(
        Effect.flatMap(Effect.fromOption),
      );
      const rows = yield* sql<{ readonly environment_id: string }>`SELECT environment_id
        FROM banneret_peer_link_sessions WHERE session_id = ${scope.client?.sessionId ?? ""}`;
      return { environment: rows[0]?.environment_id ?? null };
    }).pipe(Effect.orDie),
  ),
});

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box");

it.effect("binds a link's session on the linked side to the environment that linked", () =>
  Effect.scoped(
    Effect.gen(function* () {
      // As on a running server, its handlers see the server's database.
      const b = yield* servePeer(
        box,
        McpHttpServer.toolkitRegistration(BoundToolkit, boundHandlers),
      ).pipe(Effect.provideContext(yield* Layer.build(Sqlite.layerMemory)));
      const a = yield* Layer.build(layerLinkingEnvironment(laptop));
      const pairing = yield* b.auth.issuePairingCredential({
        access: "full-access",
        purpose: "peer-link",
      });
      yield* Context.get(a, PeerLinks.PeerLinks).link({
        url: b.url,
        pairingCode: pairing.credential,
        access: "full-access",
      });
      const answer = yield* Context.get(a, PeerMcpClient.PeerMcpClient).call({
        environmentId: box.environmentId,
        tool: "bound",
        arguments: {},
        limits: { runtimeMode: "full-access", interactionMode: "default" },
        success: Bound,
      });
      expect(answer).toEqual({ environment: laptop.environmentId });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("records the environment on a re-pair too, one session per pairing", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const database = yield* Layer.build(Sqlite.layerMemory);
      const b = yield* servePeer(
        box,
        McpHttpServer.toolkitRegistration(BoundToolkit, boundHandlers),
      ).pipe(Effect.provideContext(database));
      const a = yield* Layer.build(layerLinkingEnvironment(laptop));
      const links = Context.get(a, PeerLinks.PeerLinks);
      const pair = Effect.gen(function* () {
        const pairing = yield* b.auth.issuePairingCredential({
          access: "full-access",
          purpose: "peer-link",
        });
        yield* links.link({ url: b.url, pairingCode: pairing.credential, access: "full-access" });
      });
      yield* pair;
      yield* pair;
      const sql = Context.get(database, SqlClient.SqlClient);
      const rows = yield* sql<{ readonly environment_id: string }>`
        SELECT environment_id FROM banneret_peer_link_sessions`;
      // Each pairing is its own session on the linked side, and each names the environment that signed in.
      expect(rows.map((row) => row.environment_id)).toEqual([
        laptop.environmentId,
        laptop.environmentId,
      ]);
      const answer = yield* Context.get(a, PeerMcpClient.PeerMcpClient).call({
        environmentId: box.environmentId,
        tool: "bound",
        arguments: {},
        limits: { runtimeMode: "full-access", interactionMode: "default" },
        success: Bound,
      });
      expect(answer).toEqual({ environment: laptop.environmentId });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("fails the pairing when the link's environment cannot be recorded", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE banneret_peer_link_sessions (other TEXT)`;
    const failed = yield* Effect.flip(
      bindPeerLinkEnvironment("session", {
        peerLink: true,
        redirectUri: "http://127.0.0.1/t3code-peer-link?environment=laptop",
      }),
    );
    expect(failed.error).toBe("invalid_grant");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("records a pairing that claims no environment as a link, and nothing else", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const id of ["paired", "claimed", "ordinary", "named"])
      yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, client_label,
        issued_at, expires_at) VALUES (${id}, 'mcp-client', '', 'bearer-access-token',
        ${id === "named" ? "T3 Code · Named" : id}, '2026-01-01T00:00:00Z', '2999-01-01T00:00:00Z')`;
    yield* bindPeerLinkEnvironment("paired", {
      peerLink: true,
      redirectUri: "http://127.0.0.1/t3code-peer-link",
    });
    yield* bindPeerLinkEnvironment("claimed", {
      peerLink: true,
      redirectUri: "http://127.0.0.1/t3code-peer-link?environment=laptop",
    });
    yield* bindPeerLinkEnvironment("ordinary", {
      peerLink: false,
      redirectUri: "http://127.0.0.1/t3code-peer-link?environment=laptop",
    });
    const sessions = yield* linkSessions;
    const listed = yield* sessions.all;
    // A handshake with no claim is a link without an environment; a client that is no link, or only
    // carries a link's name, is not one.
    expect(listed.map(({ linkId, environmentId }) => [linkId, environmentId]).toSorted()).toEqual([
      ["claimed", "laptop"],
      ["paired", null],
    ]);
    expect(listed.every(({ pairedAt }) => /^\d{4}-\d\d-\d\dT/.test(pairedAt))).toBe(true);
    expect(yield* sessions.live("named")).toBeUndefined();
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it("reads the environment only from a link's own redirect", () => {
  expect(linkEnvironmentOf("http://127.0.0.1/t3code-peer-link?environment=laptop")).toBe("laptop");
  expect(linkEnvironmentOf("http://127.0.0.1/t3code-peer-link")).toBeUndefined();
  expect(linkEnvironmentOf("http://127.0.0.1/elsewhere?environment=laptop")).toBeUndefined();
  expect(linkEnvironmentOf("https://example.com/t3code-peer-link?environment=x")).toBeUndefined();
});
