import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { BANNERET_RELAY_WS_METHODS, type AuthClientSession } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ServerConfig from "../config.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { handlers } from "./rpc.ts";
import * as Enrolment from "./relay/Enrolment.ts";

const layer = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "banneret-gates-test-" }),
  NodeSqliteClient.layer({ filename: ":memory:" }),
  Layer.mock(ThreadManagementService)({}),
  Layer.mock(ProjectService)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "" }),
  Layer.mock(ServerEnvironment)({}),
  Layer.mock(OrchestratorV2)({}),
  Layer.mock(ThreadLaunchService)({}),
  Layer.mock(ProviderRegistry)({}),
  Layer.mock(ScheduledTaskService)({}),
  Layer.mock(ServerSettingsService)({}),
  SecureRandom.layerWebCrypto,
).pipe(Layer.provideMerge(NodeServices.layer));

const row = (subject: string, deviceType = "desktop") =>
  ({
    sessionId: "s1",
    current: true,
    subject,
    client: { deviceType },
  }) as unknown as AuthClientSession;
const auth = (rows: ReadonlyArray<AuthClientSession>) =>
  ({ listClientSessions: () => Effect.succeed(rows) }) as never;
const session = { sessionId: "s1", scopes: [] } as never;
const decision = {
  relayOrigin: "https://relay.example",
  action: { action: "approve", requestId: "r1" },
} as const;
const outcome = (run: unknown) =>
  Effect.flip(run as Effect.Effect<never, { readonly message: string }>);

it.effect(
  "through the live handler table, a verified person decides a seat request and nothing else does",
  () =>
    Effect.gen(function* () {
      const method = BANNERET_RELAY_WS_METHODS.poolFounder;
      // The base table fails closed: it would refuse every decision if the overlay were ever missing.
      expect((yield* outcome(Enrolment.rpcHandlers[method](decision))).message).toContain(
        "Only a confirmed device",
      );

      const asPerson = (yield* handlers(session, auth([row("desktop-bootstrap")])))[method];
      // The person gets past the gate, to the relay call, which needs a joined company.
      expect((yield* outcome(asPerson(decision))).message).toContain("not joined the company");

      // An unconfirmed pairing, a CLI-issued session and a bot are refused before any relay call.
      for (const rows of [
        [row("one-time-token")],
        [row("cli-issued-session", "bot")],
        [row("desktop-bootstrap", "bot")],
      ]) {
        const refused = (yield* handlers(session, auth(rows)))[method];
        expect((yield* outcome(refused(decision))).message).toContain("Only a confirmed device");
      }
      // Reading the administrator's view is not a decision: no gate.
      const read = (yield* handlers(session, auth([row("one-time-token")])))[method];
      expect((yield* outcome(read({ relayOrigin: decision.relayOrigin }))).message).toContain(
        "not joined the company",
      );
    }).pipe(Effect.provide(layer)),
);
