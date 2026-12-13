// oxlint-disable effecttsgo/node-builtin-import -- a stand-in for the running server.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpClient, HttpRouter, HttpServer } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { restartImpactPath } from "./httpDispatchCatalog.ts";
import { restartImpactRoute } from "./linkedRestartImpact.ts";
import { confirmRestart, describeRestartImpact, restartWarning } from "./restartConfirm.ts";
import { RestartImpact } from "./restartImpact.ts";

const idle = { replies: 0, terminalCommands: 0, otherProcesses: 0, threads: 0, keptJobs: 2 };

it("says what a restart stops, and nothing when it stops nothing", () => {
  expect(describeRestartImpact(idle)).toBeUndefined();
  expect(describeRestartImpact({ ...idle, replies: 1, otherProcesses: 1, threads: 1 })).toBe(
    "This stops 1 agent turn running, 1 other process in 1 thread. 2 jobs keep running.",
  );
  expect(describeRestartImpact({ ...idle, terminalCommands: 2, threads: 2, keptJobs: 0 })).toBe(
    "This stops 2 terminal commands running in 2 threads.",
  );
  expect(describeRestartImpact("The database is locked.\n  at open")).toBe(
    "Count unavailable: The database is locked.",
  );
});

it.effect("asks only when something would stop, and needs --yes without a terminal", () =>
  Effect.gen(function* () {
    const question = "Restart anyway?";
    expect(yield* confirmRestart({ warning: undefined, assumeYes: false, question })).toBe(true);
    expect(yield* confirmRestart({ warning: "This stops 1.", assumeYes: true, question })).toBe(
      true,
    );
    const refused = yield* Effect.flip(
      confirmRestart({ warning: "This stops 1.", assumeYes: false, question }),
    );
    expect(refused.message).toContain("--yes");
  }).pipe(Effect.provide(NodeServices.layer)),
);

const listen = (server: NodeHttp.Server) =>
  Effect.acquireRelease(
    Effect.callback<number>((resume) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resume(Effect.succeed(typeof address === "object" ? address!.port : 0));
      });
    }),
    () => Effect.sync(() => void server.close()),
  );

/** The server's real route and authentication over a fake count, as one listening server. */
const serveCounts = Effect.fnUntraced(function* (
  config: ServerConfig.ServerConfig["Service"],
  cannotCount?: string,
) {
  const app = HttpRouter.serve(restartImpactRoute, {
    disableLogger: true,
    disableListenLog: true,
  }).pipe(
    Layer.provide(
      Layer.succeed(RestartImpact, {
        here: (_restart, options) => {
          if (cannotCount !== undefined) {
            options?.onUnknown?.(cannotCount);
            return Effect.succeed(null);
          }
          return Effect.succeed({
            ...idle,
            replies: 1,
            threads: 1,
            keptJobs: 0,
            threadTitles: ["Fix header spacing"],
          });
        },
      }),
    ),
    Layer.provide(EnvironmentAuth.layerRuntime.pipe(Layer.provide(ServerConfig.layer(config)))),
    Layer.provideMerge(NodeHttpServer.layer(NodeHttp.createServer, { port: 0, host: "127.0.0.1" })),
  );
  const { address } = Context.get(yield* Layer.build(app), HttpServer.HttpServer);
  if (address._tag === "UnixPathAddress") return yield* Effect.die("expected a TCP address");
  return address.port;
});

it.live("reads the counts from the service's running server", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    // Also creates the database before anything looks like a running server.
    const port = yield* serveCounts(config);
    const oldPort = yield* listen(
      // An older server answers the unknown path with its web page.
      NodeHttp.createServer((_request, response) => response.end("<!doctype html>")),
    );
    const record = (serverPort: number, serviceManaged: boolean) =>
      NodeFS.writeFileSync(
        config.serverRuntimeStatePath,
        JSON.stringify({
          version: 1,
          pid: process.pid,
          port: serverPort,
          origin: `http://127.0.0.1:${serverPort}`,
          startedAt: "2026-01-01T00:00:00.000Z",
          serviceManaged,
        }),
      );
    NodeFS.mkdirSync(NodePath.dirname(config.serverRuntimeStatePath), { recursive: true });

    // A record left by a server that no longer holds the home's lock.
    record(port, true);
    expect(yield* restartWarning(config)).toBeUndefined();
    yield* ServerOwnership.holdServerOwnershipLock(config.serverRuntimeStatePath);
    // A server run by hand does not stop with the service.
    record(port, false);
    expect(yield* restartWarning(config)).toBeUndefined();

    record(port, true);
    expect(yield* restartWarning(config)).toBe("This stops 1 agent turn running in 1 thread.");
    const unsigned = yield* HttpClient.get(`http://127.0.0.1:${port}${restartImpactPath}`).pipe(
      Effect.provide(FetchHttpClient.layer),
    );
    expect(unsigned.status).toBe(403);

    record(yield* serveCounts(config, "the server did not finish counting within 7s"), true);
    expect(yield* restartWarning(config)).toBe(
      "Count unavailable: the server did not finish counting within 7s.",
    );

    record(oldPort, true);
    expect(yield* restartWarning(config)).toBe(
      "Count unavailable: the running server sent no count, so it may be older than this command.",
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "restart-confirm-" }).pipe(
        Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);
