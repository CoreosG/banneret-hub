// oxlint-disable effecttsgo/node-builtin-import -- a disposable home, and the entry point the macOS file worker runs.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, servedSkillsMethod } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { ServerConfig } from "../../config.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import * as Enrolment from "../relay/Enrolment.ts";
import * as Facts from "../relay/Facts.ts";
import * as RelayFeed from "../relay/RelayFeed.ts";
import * as BanneretRpc from "../rpc.ts";
import { withFake } from "../relay/relayHarness.testkit.ts";
import { readSetupFact } from "./served.ts";
import * as ServedSkills from "./ServedSkills.ts";

const environmentId = "env-served-1";
const alpha = (body: string) => ({
  name: "alpha",
  description: "Alpha.",
  text: `---\nname: alpha\ndescription: Alpha.\n---\n${body}\n`,
  locked: false,
});

it.live("installs on opt-in, then takes an admin's edit only once the running turn has ended", () =>
  withFake(
    (fake, relay) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        // The relay's last state write can still be landing when the Hub closes, so removal retries.
        const root = yield* Effect.acquireRelease(
          Effect.promise(async () =>
            NodeFSP.realpath(
              await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "banneret-served-")),
            ),
          ),
          (path) =>
            Effect.promise(() =>
              NodeFSP.rm(path, { recursive: true, force: true, maxRetries: 10 }),
            ),
        );
        const home = `${root}/home`;
        yield* fs.makeDirectory(home);
        const file = `${home}/.claude/skills/alpha/SKILL.md`;

        let running = false;
        // One entry each time the Hub asks whether a turn is running, just before it writes.
        const asked = yield* Queue.unbounded<void>();
        const events = yield* Queue.unbounded<unknown>();
        const threads = Layer.mock(ThreadManagementService)({
          listActiveShellIndex: () =>
            Queue.offer(asked, undefined).pipe(
              Effect.as(running ? ([{ id: "thread-1", mayBeLive: true }] as never) : []),
            ),
          getShellSnapshot: () =>
            Effect.succeed({ threads: [{ id: "thread-1", status: "running" }] } as never),
          streamDomainEvents: Stream.fromQueue(events) as never,
        });
        const providers = Layer.mock(ProviderInstanceRegistry)({
          listInstances: Effect.succeed([
            {
              snapshot: {
                getSnapshot: Effect.succeed({ driver: "claudeAgent", installed: true }),
              },
            },
          ] as never),
        });
        const hub = RelayFeed.layerWith({ retryMs: 30, maxRetryMs: 200 }).pipe(
          Layer.provideMerge(ServedSkills.layer),
          Layer.provideMerge(
            Enrolment.layerWith({ pollFloorMs: 20, healthIntervalMs: 100, counterSaveMs: 0 }),
          ),
          Layer.provideMerge(
            Layer.mergeAll(
              threads,
              providers,
              ServerSecretStore.layer,
              Layer.unwrap(
                Effect.map(ServerConfig, ({ stateDir }) =>
                  Facts.layerFromInputs({
                    environmentId,
                    workspaces: Effect.succeed([]),
                    projects: Effect.succeed([]),
                    threads: () => Effect.succeed([]),
                    providers: Effect.succeed([]),
                    policyFingerprint: Effect.succeed(null),
                    setup: (origin) => Effect.promise(() => readSetupFact(stateDir, origin)),
                  }),
                ),
              ),
              Layer.succeed(ServerEnvironmentIdentity, {
                getEnvironmentId: Effect.succeed(EnvironmentId.make(environmentId)),
              }),
            ),
          ),
          Layer.provideMerge(ServerConfig.layerTest(process.cwd(), `${root}/base`)),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
          Layer.provide(
            Layer.succeed(HostProcess.Arguments, [
              "node",
              NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url)),
            ]),
          ),
        );

        yield* Effect.gen(function* () {
          const enrolment = yield* Enrolment.BanneretEnrolment;
          const view = yield* enrolment.start({
            origin: relay.origin,
            label: "Ada laptop",
            kind: "laptop",
          });
          fake.approve(view.confirmCode!, { login: "ada-example", role: "founder" });
          for (;;) {
            const changed = yield* enrolment.nextChange;
            if ((yield* enrolment.status(relay.origin)).state === "configured") break;
            yield* changed;
          }
          // Starts the relay's feed, as the server does for every joined relay.
          yield* (yield* RelayFeed.BanneretRelayFeed).events(relay.origin).pipe(
            Stream.filter((state) => state.live),
            Stream.take(1),
            Stream.runDrain,
          );
          const served = yield* ServedSkills.ServedSkills;
          const person = ServedSkills.rpcHandlers(Effect.succeed(true))[servedSkillsMethod];
          const agent = ServedSkills.rpcHandlers(Effect.succeed(false))[servedSkillsMethod];

          // Before opting in, the settings page learns what the company offers.
          const offer = yield* served.run({ kind: "status", relayOrigin: relay.origin });
          expect(offer).toMatchObject({ relayOrigin: null, state: null });
          const preview = yield* person({ kind: "preview", relayOrigin: relay.origin });
          expect(preview.offeredSha).toBe(offer.offeredSha);
          expect(yield* agent({ kind: "offer", relayOrigin: relay.origin })).toMatchObject({
            offeredSha: offer.offeredSha,
          });
          const enable = {
            kind: "enable",
            relayOrigin: relay.origin,
            bundleSha: preview.offeredSha!,
          } as const;
          expect(yield* Effect.flip(agent(enable))).toMatchObject({ reason: "refused" });
          expect(yield* fs.exists(file)).toBe(false);
          expect(yield* person(enable)).toMatchObject({ state: "up_to_date" });
          expect(yield* fs.readFileString(file)).toBe(alpha("One.").text);

          /** Status waits for the check in progress, so each look follows one of the Hub's. */
          const until = (state: string) =>
            Effect.gen(function* () {
              for (;;) {
                yield* Queue.take(asked);
                const now = yield* served.run({ kind: "status" });
                if (now.state === state) return now;
              }
            }).pipe(Effect.timeout("10 seconds"));

          running = true;
          yield* Queue.clear(asked);
          const sha = fake.setSkills([alpha("Two.")]);
          expect(yield* until("outdated")).toMatchObject({ offeredSha: sha });
          expect(yield* fs.readFileString(file)).toBe(alpha("One.").text);

          running = false;
          yield* Queue.clear(asked);
          yield* Queue.offer(events, {
            type: "run.updated",
            payload: { status: "completed" },
          });
          expect(yield* until("up_to_date")).toMatchObject({ installedSha: sha });
          expect(yield* fs.readFileString(file)).toBe(alpha("Two.").text);

          // The relay accepts the heartbeat that says where this machine stands.
          for (;;) {
            const changed = yield* enrolment.nextChange;
            const reported = relay.requests.some(
              (request) =>
                request.url === "/relay/v1/facts" &&
                request.status === 200 &&
                request.body.includes(`"setup":{"state":"up_to_date","bundleSha":"${sha}"}`),
            );
            if (reported) break;
            yield* changed;
          }
          // And the company's machine list shows it back, for the Team page.
          expect((yield* enrolment.machines(relay.origin, undefined)).items).toMatchObject([
            { setup: { state: "up_to_date", bundleSha: sha } },
          ]);
        }).pipe(Effect.provide(hub));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { skills: [alpha("One.")] },
  ),
);

// A person's WebSocket session sees only the services `sessionServices` hands it; without this one
// every call, a joined company's included, fell back to the default and answered "unavailable".
it.effect("reaches a person's WebSocket session", () =>
  Effect.gen(function* () {
    const served = { run: () => Effect.die("served"), notice: () => Effect.void } as never;
    const session = yield* BanneretRpc.sessionServices.pipe(
      Effect.provideService(ServedSkills.ServedSkills, served),
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "hub-served-skills-rpc-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
      Effect.scoped,
    );
    expect(yield* ServedSkills.ServedSkills.pipe(Effect.provide(session))).toBe(served);
  }),
);
