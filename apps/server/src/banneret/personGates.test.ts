import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthSettingsWriteScope,
  BANNERET_RELAY_WS_METHODS,
  type AuthClientSession,
  type SandboxAction,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ServerConfig from "../config.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProcessRunner from "../processRunner.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { handlers } from "./rpc.ts";
import * as Enrolment from "./relay/Enrolment.ts";
import { WorkspacePolicySource } from "./workspacePolicy.ts";
import { Features } from "./Features.ts";
import poolFixture from "../../../../docs/banneret/relay-v1/examples/pool.json" with { type: "json" };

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
  Layer.mock(HostResources.HostResources)({}),
  Layer.mock(PeerLinks.PeerLinks)({}),
  Layer.mock(ProcessRunner.ProcessRunner)({}),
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

it.effect("settings writers need device confirmation only in the managed workspace", () =>
  Effect.gen(function* () {
    const written: string[] = [];
    const features = yield* Features;
    const browser = { ...row("one-time-token", "browser"), scopes: [AuthSettingsWriteScope] };
    const set = (yield* handlers(
      { sessionId: "s1", scopes: [AuthSettingsWriteScope] } as never,
      auth([browser]),
    ))["server.banneretFeaturesSet"];
    const change = { feature: "orchestrators", enabled: false } as const;
    const store = Effect.provideService(Features, {
      ...features,
      set: ({ workspaceId }) =>
        Effect.sync(() => {
          written.push(workspaceId!);
        }),
    });
    yield* set({ ...change, workspaceId: "personal" }).pipe(store);
    expect(yield* outcome(set({ ...change, workspaceId: "company" }).pipe(store))).toMatchObject({
      message: expect.stringContaining("Only a confirmed device"),
    });
    expect(written).toEqual(["personal"]);
  }).pipe(
    Effect.provide(layer),
    Effect.provideService(WorkspacePolicySource, ({ workspaceId }) =>
      workspaceId === "company" ? { deviceConfirmation: true } : undefined,
    ),
  ),
);

it.effect("requires a verified person to launch or cancel a company personal sandbox", () =>
  Effect.gen(function* () {
    const calls: (typeof SandboxAction.Type)[] = [];
    const relay = {
      signedGet: (path: string) => {
        expect(path).toBe("/relay/v1/pool");
        return Effect.succeed({
          status: 200,
          etag: undefined,
          bytes: new Uint8Array(),
          body: {
            ...poolFixture,
            bookings: [
              { id: "personal-booking", hostId: "personal-machine" },
              { id: "shared-booking", hostId: "shared-machine" },
            ],
          },
        });
      },
      sandbox: (action: typeof SandboxAction.Type) =>
        Effect.sync(() => {
          calls.push(action);
          return {
            id: "receipt",
            state: "running",
            taskId: null,
            place: null,
            waitSeconds: null,
            endsAt: null,
            machineId: null,
            reason: null,
          } as const;
        }),
    } satisfies Pick<Enrolment.RelayEnrolment, "signedGet" | "sandbox">;
    const services = Layer.merge(
      Layer.succeed(Features, { ...Features.defaultValue(), enabled: () => Effect.succeed(true) }),
      Layer.succeed(Enrolment.BanneretEnrolment, {
        ...Enrolment.BanneretEnrolment.defaultValue(),
        relay: () => Effect.succeed(relay as unknown as Enrolment.RelayEnrolment),
      }),
    );
    const exercise = Effect.gen(function* () {
      const { sandbox, sandboxControl } = BANNERET_RELAY_WS_METHODS;
      const person = yield* handlers(session, auth([row("desktop-bootstrap")]));
      const agent = yield* handlers(session, auth([row("one-time-token")]));
      const relayOrigin = "https://relay.example";
      const launch = {
        kind: "launch",
        hostId: "personal-machine",
        size: "small",
        image: "image",
      } as const;
      const cancel = { kind: "cancel", id: "personal-booking" } as const;

      yield* person[sandboxControl]({ kind: "set", control: "outside" });
      for (const action of [launch, { ...launch, control: "outside" } as const, cancel]) {
        expect(yield* Effect.flip(agent[sandbox]({ relayOrigin, action }))).toMatchObject({
          code: "not_person",
        });
      }
      yield* Effect.flip(agent[sandbox]({ relayOrigin, action: { ...cancel, id: "unknown" } }));
      expect(calls).toEqual([]);

      const sharedLaunch = { ...launch, hostId: "shared-machine" };
      const sharedCancel = { ...cancel, id: "shared-booking" };
      const read = { ...cancel, kind: "read" } as const;
      yield* person[sandbox]({ relayOrigin, action: launch });
      yield* person[sandbox]({ relayOrigin, action: cancel });
      yield* agent[sandbox]({ relayOrigin, action: sharedLaunch });
      yield* agent[sandbox]({ relayOrigin, action: sharedCancel });
      yield* agent[sandbox]({ relayOrigin, action: read });
      expect(calls).toEqual([
        { ...launch, control: "outside" },
        cancel,
        { ...sharedLaunch, control: "outside" },
        sharedCancel,
        read,
      ]);
    });
    yield* exercise.pipe(Effect.provide(services));
  }).pipe(Effect.provide(layer)),
);
