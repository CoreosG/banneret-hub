import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  crossWorkspaceApprovalMessage,
  CROSS_WORKSPACE_WS_METHODS,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";
import { crossWorkspaceGrants } from "./crossWorkspace.ts";
import { crossWorkspaceRpcHandlers } from "./crossWorkspacePeers.ts";
import { connectGrantAuthority, GrantAuthority } from "./grantAuthority.ts";
import { serveGrantAuthority } from "./grantAuthorityCompanion.ts";
import { personRequests } from "./personRequests.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";

const threadId = ThreadId.make("approved-thread");
const linkId = "fixture-link";
const encode = (buffer: ArrayBuffer) => Buffer.from(buffer).toString("base64url");
const storage = Layer.merge(NodeServices.layer, NodeSqliteClient.layer({ filename: ":memory:" }));
const fixtureTime = Date.UTC(2026, 0, 1);
const fixtureThread = Layer.mock(ThreadManagementService)({
  getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
});

it.effect(
  "only a pinned browser signature can grant access, and CLI revocation fences old proofs",
  () =>
    Effect.gen(function* () {
      yield* TestClock.adjust(fixtureTime);
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "grant-authority-" });
      const key = yield* Effect.promise(() =>
        crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
          "sign",
          "verify",
        ]),
      );
      const deviceKey = yield* Effect.promise(() =>
        crypto.subtle.exportKey("spki", key.publicKey).then(encode),
      );
      expect(key.privateKey.extractable).toBe(false);
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeSqlite.DatabaseSync(directory + "/authority.sqlite")),
        (database) => Effect.sync(() => database.close()),
      );
      const socket = directory + "/authority.sock";
      yield* Effect.acquireRelease(
        Effect.callback<ReturnType<typeof serveGrantAuthority>>((resume) => {
          const server = serveGrantAuthority(
            db,
            () => [deviceKey],
            () => fixtureTime,
          );
          server.listen(socket, () => resume(Effect.succeed(server)));
        }),
        (server) =>
          Effect.callback<void>((resume) => {
            server.close(() => resume(Effect.void));
          }),
      );
      const live = connectGrantAuthority(socket);
      let reachable = true;
      const authority = {
        ...live,
        revoke: (target: Parameters<typeof live.revoke>[0]) =>
          reachable ? live.revoke(target) : Effect.succeed(false),
      };
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const grants = yield* crossWorkspaceGrants;
        const requests = yield* personRequests;
        const device = yield* crossWorkspaceRpcHandlers(Effect.succeed(true));
        const cli = yield* crossWorkspaceRpcHandlers(Effect.succeed(false));
        yield* requests.ready;
        yield* sql`CREATE TABLE auth_sessions (
          session_id TEXT PRIMARY KEY, client_label TEXT, issued_at TEXT NOT NULL,
          expires_at TEXT NOT NULL, revoked_at TEXT
        )`;
        // Rows in the app database are untrusted input even when both kinds of grant have rows.
        yield* sql`INSERT INTO banneret_cross_workspace_grants VALUES (${threadId})`;
        yield* sql`INSERT INTO banneret_cross_workspace_link_grants VALUES (${linkId}, ${threadId}, NULL)`;
        expect(yield* grants.has(threadId)).toBe(false);
        expect(yield* grants.hasLink(linkId, threadId)).toBe(false);
        expect((yield* device[CROSS_WORKSPACE_WS_METHODS.list]()).unconfirmed).toEqual([
          { threadId, linkId: null },
          { threadId, linkId },
        ]);

        const answer = (action: "grant" | "revoke", decision: "confirm" | "restore") =>
          Effect.gen(function* () {
            const listed = yield* device[CROSS_WORKSPACE_WS_METHODS.list]();
            const request = listed.requests.find((row) => row.action === action)!;
            const { id, threadId, linkId } = request;
            const approval = {
              ...request.approval!,
              id,
              threadId,
              linkId,
              expiresAt: Date.parse(request.expiresAt),
              action: decision === "restore" ? ("grant" as const) : action,
            };
            const signature = yield* Effect.promise(() =>
              crypto.subtle
                .sign(
                  { name: "ECDSA", hash: "SHA-256" },
                  key.privateKey,
                  new TextEncoder().encode(crossWorkspaceApprovalMessage(approval)),
                )
                .then(encode),
            );
            const input = {
              kind: "decide" as const,
              id,
              action,
              threadId,
              linkId,
              decision,
              proof: { deviceKey, signature },
            };
            expect(yield* Effect.flip(cli[CROSS_WORKSPACE_WS_METHODS.act](input))).toBeDefined();
            return { input, approval, proof: input.proof };
          });

        yield* requests.askFromCli("grant", threadId);
        const original = yield* answer("grant", "confirm");
        expect(
          yield* device[CROSS_WORKSPACE_WS_METHODS.act]({
            ...original.input,
            proof: { deviceKey, signature: "invalid" },
          }),
        ).toMatchObject({ state: "pending" });
        expect(yield* grants.has(threadId)).toBe(false);
        expect(yield* device[CROSS_WORKSPACE_WS_METHODS.act](original.input)).toEqual({
          state: "confirmed",
        });
        expect(yield* grants.has(threadId)).toBe(true);
        expect(yield* grants.hasLink(linkId, threadId)).toBe(false);
        // Roll back the Hub database transaction after the companion acknowledged the revoke.
        const rollback = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const revoked = yield* requests.askFromCli("revoke", threadId);
              expect(revoked.journaled).toBe(true);
              return yield* Effect.fail("restore Hub snapshot");
            }),
          )
          .pipe(Effect.flip);
        expect(rollback).toBe("restore Hub snapshot");
        expect(yield* sql`SELECT thread_id FROM banneret_cross_workspace_grants`).toEqual([
          { thread_id: threadId },
        ]);
        expect(yield* grants.has(threadId)).toBe(false);

        // A genuine device signature cannot acknowledge a revocation that exists only in Hub.
        const pending = yield* requests.askFromCli("revoke", threadId);
        yield* sql`UPDATE banneret_person_requests SET id = 'unrecorded' WHERE id = ${pending.id}`;
        const acknowledgement = yield* answer("revoke", "confirm");
        expect(yield* device[CROSS_WORKSPACE_WS_METHODS.act](acknowledgement.input)).toMatchObject({
          state: "pending",
        });
        yield* sql`UPDATE banneret_person_requests SET id = ${pending.id}, link_id = ${linkId}
          WHERE id = 'unrecorded'`;
        const wrongTarget = yield* answer("revoke", "confirm");
        expect(yield* device[CROSS_WORKSPACE_WS_METHODS.act](wrongTarget.input)).toMatchObject({
          state: "pending",
        });
        yield* sql`UPDATE banneret_person_requests SET link_id = NULL WHERE id = ${pending.id}`;
        const recorded = yield* answer("revoke", "confirm");
        expect(yield* device[CROSS_WORKSPACE_WS_METHODS.act](recorded.input)).toEqual({
          state: "confirmed",
        });

        const revokedBeforeRestore = yield* requests.askFromCli("revoke", threadId);
        expect(yield* grants.has(threadId)).toBe(false);
        yield* grants.grant(threadId, undefined, original);
        expect(yield* grants.has(threadId)).toBe(false);
        const restore = yield* answer("revoke", "restore");
        expect(yield* device[CROSS_WORKSPACE_WS_METHODS.act](restore.input)).toEqual({
          state: "confirmed",
        });
        expect(yield* live.revoke({ id: revokedBeforeRestore.id, threadId, linkId: null })).toBe(
          true,
        );
        expect(yield* grants.has(threadId)).toBe(true);

        reachable = false;
        const offline = yield* requests.askFromCli("revoke", threadId);
        expect(offline.journaled).toBe(false);
        expect(yield* grants.has(threadId)).toBe(false);
        reachable = true;
        yield* grants.grant(threadId, undefined, restore);
        expect(yield* grants.has(threadId)).toBe(false);
      }).pipe(Effect.provideService(GrantAuthority, authority), Effect.provide(fixtureThread));
    }).pipe(Effect.provide(storage)),
);
