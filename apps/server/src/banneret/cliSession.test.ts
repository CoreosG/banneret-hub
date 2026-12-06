import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { keepCliSessionAlive } from "./cliSession.ts";

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cli-session-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
);

it.effect(
  "a CLI session ends five minutes after its last renewal, and a crash leaves no long token",
  () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const issue = (shortLived: boolean) =>
        auth.issueMcpClientSession({
          label: "t3 thread cli",
          access: "full-access",
          peerLink: false,
          ...(shortLived ? { shortLived: true as const } : {}),
          client: { deviceType: "bot" },
        });
      const use = (token: string) =>
        auth
          .authenticateMcpClient({
            cookies: {},
            headers: { authorization: `Bearer ${token}` },
          } as unknown as Parameters<typeof auth.authenticateMcpClient>[0])
          .pipe(
            Effect.as("accepted" as const),
            Effect.catchTags({
              ServerAuthInvalidCredentialError: () => Effect.succeed("refused" as const),
            }),
          );
      const ordinary = yield* issue(false);
      const crashed = yield* issue(true);
      const kept = yield* issue(true);
      const revoked = yield* issue(true);
      expect(yield* use(crashed.token)).toBe("accepted");
      yield* auth.revokeSession(revoked.sessionId);
      expect(yield* use(revoked.token)).toBe("refused");
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* keepCliSessionAlive(kept.sessionId);
          for (let minute = 0; minute < 12; minute++) yield* TestClock.adjust("1 minute");
          // A command that is still running keeps its session past the first five minutes.
          expect(yield* use(kept.token)).toBe("accepted");
        }),
      );
      // A command that crashed never renewed: its token is dead five minutes on, not 30 days on.
      expect(yield* use(crashed.token)).toBe("refused");
      // Renewal ended with the command, and so does the session soon after.
      yield* TestClock.adjust("6 minutes");
      expect(yield* use(kept.token)).toBe("refused");
      // Other client sessions keep their own lifetime.
      expect(yield* use(ordinary.token)).toBe("accepted");
    }).pipe(Effect.provide(authLayer)),
);
