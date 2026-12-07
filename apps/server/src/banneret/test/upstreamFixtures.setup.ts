import { EnvironmentId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { expect, vi } from "vite-plus/test";

const testPath = expect.getState().testPath?.replaceAll("\\", "/");
const launcherTests = [
  "/src/cli/install.test.ts",
  "/src/cli/invocation.test.ts",
  "/src/cli/uninstall.test.ts",
  "/src/cli/update.test.ts",
  "/src/cloud/pinnedRuntime.test.ts",
];
if (launcherTests.some((path) => testPath?.endsWith(path))) {
  vi.doMock("../service/launcherNames.ts", () => import("./launcher.ts"));
}
const bootServiceTest = testPath?.endsWith("/src/cloud/bootService.test.ts");
if (
  bootServiceTest ||
  testPath?.endsWith("/src/cloud/selfUpdate.test.ts") ||
  testPath?.endsWith("/src/serverRuntimeState.test.ts")
) {
  vi.doMock("../service/identity.ts", () => import("../service/test/identity.ts"));
}
if (bootServiceTest) {
  vi.doMock(import("../service/startAtSignIn.ts"), async (original) => {
    const actual = await original();
    return {
      ...actual,
      forgetStartAtSignIn: (systemRoot) => ({
        step: actual.forgetStartAtSignIn(systemRoot).step,
        run: Effect.void,
      }),
    };
  });
}
if (testPath?.endsWith("/src/cloud/servicePreflight.test.ts")) {
  vi.doMock("../service/installerUrls.ts", () => ({
    POSIX_INSTALLER_URL: "https://t3.codes/install.sh",
  }));
}
if (testPath?.endsWith("/src/device/sshDeviceScript.test.ts")) {
  vi.doMock("../deviceHome.ts", () => ({ DEVICE_DATA_HOME: ".t3" }));
}
if (testPath?.endsWith("/src/ws.test.ts")) {
  vi.doMock(import("../../ws.ts"), async (original) => {
    const ws = await original();
    const { EnvironmentAuth } = await import("../../auth/EnvironmentAuth.ts");
    const { makeUnsafe } = await import("effect/DateTime");
    // These desktop fixtures exercise scope checks and downstream work. Give the real person
    // check the session row that an authenticated desktop would have in the session store.
    const confirmedFixtures = new Set(["worktree-test", "layout-test", "git-test", "acp-test"]);
    return {
      ...ws,
      layerWsRpc: (...args: Parameters<typeof ws.layerWsRpc>) => {
        const [session] = args;
        const handlers = ws.layerWsRpc(...args);
        if (!confirmedFixtures.has(session.sessionId)) return handlers;
        const fixture = Layer.effect(
          EnvironmentAuth,
          Effect.map(EnvironmentAuth, (auth) => ({
            ...auth,
            listClientSessions: (current) =>
              Effect.succeed([
                {
                  sessionId: session.sessionId,
                  subject: "desktop-bootstrap",
                  method: session.method,
                  scopes: session.scopes,
                  client: { deviceType: "desktop" as const },
                  issuedAt: makeUnsafe(0),
                  expiresAt: makeUnsafe("2100-01-01T00:00:00Z"),
                  lastConnectedAt: null,
                  connected: true,
                  current: current === session.sessionId,
                },
              ]),
          })),
        );
        return handlers.pipe(Layer.provide(fixture));
      },
    };
  });
}
const namedProjectLaunchTests = [
  "/src/mcp/linkOrigin.test.ts",
  "/src/mcp/toolkits/project/handlers.test.ts",
  "/src/peer/PeerForwarding.test.ts",
  "/src/peer/RemoteDelegation.test.ts",
];
if (namedProjectLaunchTests.some((path) => testPath?.endsWith(path))) {
  // These launch fixtures model named projects and omit the scratch folder or shell lookup.
  vi.doMock(import("../scratchCreation.ts"), async (original) => ({
    ...(await original()),
    scratchWorkspaceForMcpLaunch: () => Effect.succeed(null),
  }));
}
if (
  testPath?.endsWith("/src/guest/GuestShareService.test.ts") ||
  testPath?.endsWith("/src/orchestration-v2/http.test.ts")
) {
  // These fixtures exercise guest filtering and transcript byte limits independently of secret scanning.
  vi.doMock(import("../safety/patterns.json"), () => ({ default: [] }));
}
if (testPath?.endsWith("/src/mcp/TaskCancelUsageLimit.integration.test.ts")) {
  // The fixed task-listed-delegate-* fixture identifiers match the provider API key pattern.
  vi.doMock(import("../safety/patterns.json"), async (original) => ({
    default: (await original()).default.filter(({ id }) => id !== "api_key"),
  }));
}
if (testPath?.endsWith("/src/storageCleanup.test.ts")) {
  vi.doMock(import("../worktrees/guard.ts"), async (original) => {
    const actual = await original();
    return {
      ...actual,
      AutomaticRemovalGuard: Context.Reference<typeof actual.UPSTREAM_TEST_GUARD>(
        actual.AutomaticRemovalGuard.key,
        { defaultValue: () => actual.UPSTREAM_TEST_GUARD },
      ),
      cleanUp: (git, clean) => {
        const run = actual.cleanUp(git, clean);
        return (cwd, rules, submodules) =>
          run(cwd, rules, submodules).pipe(
            Effect.provideService(actual.AutomaticRemovalGuard, actual.UPSTREAM_TEST_GUARD),
          );
      },
    };
  });
}

if (testPath?.endsWith("/src/peer/handoff/ThreadHandoff.test.ts")) {
  vi.doMock(import("../../peer/PeerLinks.testkit.ts"), async (original) =>
    (await import("../handoffPeers.ts")).handoffPeers(await original()),
  );
}

if (testPath?.endsWith("/src/mcp/McpGateway.test.ts")) {
  vi.doMock(import("../../mcp/McpGatewayHttp.ts"), async (original) =>
    (await import("../gatewayApproval.testkit.ts")).withFixtureApproval(await original()),
  );
}

if (testPath?.endsWith("/src/mcp/toolkits/workflow/handlers.test.ts")) {
  vi.doMock(import("../../mcp/McpHttpServer.ts"), async (original) => {
    const actual = await original();
    const { registerSensitiveCards } = await import("../sensitiveCards.ts");
    return {
      ...actual,
      layerInProcessMcpServer: Layer.merge(
        actual.layerInProcessMcpServer,
        Layer.effectDiscard(
          registerSensitiveCards(
            EnvironmentId.make("environment:workflow"),
            (card) => card.approve,
          ),
        ),
      ),
    };
  });
}

const partialMcpSuites = [
  "/src/banneret/peerLinkEnvironment.test.ts",
  "/src/mcp/McpHttpServer.test.ts",
  "/src/mcp/McpToolAccess.race.test.ts",
  "/src/mcp/McpToolAccess.test.ts",
  "/src/peer/PeerLinkRequests.test.ts",
  "/src/peer/PeerLinks.test.ts",
  "/src/peer/PeerMcpClient.test.ts",
];
if (partialMcpSuites.some((path) => testPath?.endsWith(path))) {
  // These suites register fixture-only tools against the transport or capability middleware.
  const optionalToolSearchFixture = testPath?.endsWith("/src/mcp/McpHttpServer.test.ts");
  vi.doMock(import("../sensitiveActions.ts"), async (original) => {
    const actual = await original();
    return {
      ...actual,
      dispatchKind: (...[surface, name, args]: Parameters<typeof actual.dispatchKind>) =>
        surface === "mcp" &&
        (!actual.knownDispatch(surface, name) ||
          (optionalToolSearchFixture && name === "schedule_task"))
          ? "read"
          : actual.dispatchKind(surface, name, args),
    };
  });
}

if (testPath?.endsWith("/src/cli/config.test.ts")) {
  vi.doMock("../../config.ts", async (original) => ({
    ...(await original<typeof import("../../config.ts")>()),
    DEFAULT_PORT: 3773,
  }));
}

if (testPath?.endsWith("/src/cli/app.test.ts")) {
  vi.doMock(import("../../os-jank.ts"), async (original) => {
    const actual = await original();
    return {
      ...actual,
      resolveBaseDir: (raw) =>
        raw?.trim()
          ? actual.resolveBaseDir(raw)
          : Effect.gen(function* () {
              const { join } = yield* Path.Path;
              return join(yield* HostProcess.HomeDirectory, ".t3");
            }),
    };
  });
}
