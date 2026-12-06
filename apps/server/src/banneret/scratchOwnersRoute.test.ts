import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpRouter } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { readScratchOwners } from "./ScratchOwnership.ts";
import { makeScratchOwnersRepairRoute, SCRATCH_OWNERS_REPAIR_ROUTE } from "./scratchOwnersRoute.ts";
import { workspacesFilePath } from "./Workspaces.ts";

const lost = ThreadId.make("lost");
const listing = Effect.succeed({
  threads: [{ threadId: lost, title: "Notes" }],
  targets: [{ id: "personal", name: "Personal" }],
});
const platform = NodeHttpPlatform.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "scratch-route-" })),
  Layer.provideMerge(NodeServices.layer),
);
const session = (over: Partial<EnvironmentAuth.McpClientSession>) =>
  ({
    sessionId: "s",
    label: "client",
    access: "full-access",
    peerLink: false,
    localCli: true,
    ...over,
  }) as EnvironmentAuth.McpClientSession;

const call = (client: EnvironmentAuth.McpClientSession | null, body: unknown = {}) =>
  Effect.gen(function* () {
    // The handler shares this test's own state directory.
    const state = Layer.succeedContext(yield* Effect.context<Layer.Success<typeof platform>>());
    const auth = Layer.mock(EnvironmentAuth.EnvironmentAuth, {
      authenticateMcpClient: () =>
        client
          ? Effect.succeed(client)
          : Effect.fail(new EnvironmentAuth.ServerAuthInvalidCredentialError({})),
    });
    const handler = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          makeScratchOwnersRepairRoute(listing).pipe(
            Layer.provideMerge(state),
            Layer.provideMerge(auth),
          ),
          { disableLogger: true },
        ),
      ),
      ({ dispose }) => Effect.promise(dispose),
    );
    const response = yield* Effect.promise(() =>
      handler.handler(
        new Request(`http://t3.test${SCRATCH_OWNERS_REPAIR_ROUTE}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer token" },
          body: JSON.stringify(body),
        }),
      ),
    );
    const text = yield* Effect.promise(() => response.text());
    return {
      status: response.status,
      text,
      body: text === "" ? undefined : (JSON.parse(text) as any),
    };
  });

it.effect("answers only the person's own local CLI session", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(path.dirname(yield* workspacesFilePath), "scratch-owners.json");
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "{broken");
    const none = yield* call(null);
    expect(none.status).toBe(401);
    for (const refused of [
      session({ localCli: false }),
      session({ peerLink: true }),
      session({ access: "approval-required" }),
    ])
      expect((yield* call(refused)).status).toBe(403);
    expect((yield* call(session({}), { assign: "no" })).status).toBe(400);
    expect(yield* fs.readFileString(file)).toBe("{broken");

    const preview = yield* call(session({}));
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ state: "preview", unassigned: [{ threadId: lost }] });
    const applied = yield* call(session({}), { confirm: preview.body.fingerprint });
    expect(applied.body.state).toBe("repaired");
    expect(yield* readScratchOwners).toEqual({ [lost]: "unassigned" });
    const stale = yield* call(session({}), { confirm: "stale" });
    expect(stale.status).toBe(409);
  }).pipe(Effect.provide(platform), Effect.scoped),
);
