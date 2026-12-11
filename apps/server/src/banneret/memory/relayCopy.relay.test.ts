// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - a real HTTP relay (the fake) behind a recording forwarder.
import * as NodeFS from "node:fs";
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { FakeRelay } from "@t3tools/banneret-relay-fake";
import { EnvironmentId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import * as Enrolment from "../relay/Enrolment.ts";
import * as Facts from "../relay/Facts.ts";
import { withFake } from "../relay/relayHarness.testkit.ts";
import { scanMemory } from "./files.ts";
import { COPY_FULL } from "./relayCopy.ts";
import { relayCopyCommands } from "./relayCopyService.ts";
import { machine } from "./relayCopy.testkit.ts";

const hubLayer = (baseDir: string) =>
  Enrolment.layerWith({
    pollFloorMs: 20,
    healthIntervalMs: 150,
    maxBackoffMs: 100,
    counterSaveMs: 0,
  }).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ServerSecretStore.layer,
        Layer.succeed(ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(EnvironmentId.make("env-copy")),
        }),
        Facts.layerFromInputs({
          environmentId: "env-copy",
          workspaces: Effect.succeed([]),
          projects: Effect.succeed([]),
          threads: () => Effect.succeed([]),
          providers: Effect.succeed([]),
          policyFingerprint: Effect.succeed(null),
        }),
      ),
    ),
    Layer.provideMerge(
      Layer.merge(
        ServerConfig.layerTest(process.cwd(), baseDir),
        NodeSqliteClient.layer({ filename: ":memory:" }),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, EffectNodeCrypto.layer)),
  );

const freshHub = <A, E, R>(effect: (baseDir: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "banneret-copy-" }));
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.flatMap((baseDir) => Effect.provide(effect(baseDir), hubLayer(baseDir))),
    Effect.scoped,
  );

/** A Hub enrolled with the fake relay, and note stores that copy to it. */
const enrolledHub = (fake: FakeRelay, relay: { origin: string }, baseDir: string) =>
  Effect.gen(function* () {
    const enrolment = yield* Enrolment.BanneretEnrolment;
    const view = yield* enrolment.start({
      origin: relay.origin,
      label: "Laptop",
      kind: "laptop",
    });
    fake.approve(view.confirmCode!, { login: "ada-example", role: "founder" });
    yield* Effect.gen(function* () {
      for (;;) {
        const changed = yield* enrolment.nextChange;
        if ((yield* enrolment.status(relay.origin)).state === "configured") return;
        yield* changed;
      }
    }).pipe(Effect.timeout(5000));
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- the copy service schedules its Promise work through this runner, as the server does.
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    const commands = (name: string) => {
      const notes = machine(baseDir, name, async () => ({ status: 0, body: undefined }));
      return {
        ...notes,
        copy: relayCopyCommands({
          file: notes.file,
          project: "project",
          now: () => 123,
          scan: async () => scanMemory,
          origin: relay.origin,
          run,
          relay: enrolment.relay,
          secrets: Option.some(secrets),
          delay: () => new Promise(() => {}),
          enabled: async () => true,
        }),
      };
    };
    return { commands };
  });

describe("relay memory copy", () => {
  it.live("sets up, syncs and restores through the signed client and the fake relay", () =>
    withFake(
      (fake, relay) =>
        freshHub((baseDir) =>
          Effect.gen(function* () {
            const { commands } = yield* enrolledHub(fake, relay, baseDir);
            const a = commands("a");
            const b = commands("b");
            a.add("style", "Prefer short answers.");
            const setup = yield* Effect.promise(() => a.copy.setup());
            const phrase = Redacted.value(setup.phrase!);
            yield* Effect.promise(() => a.copy.confirm(setup.pendingId!));
            const put = relay.requests.find(({ method }) => method === "PUT");
            expect(put?.headers["x-banneret-signature"]).toBeTruthy();
            expect(put?.body).not.toContain("Prefer");

            const unlocked = yield* Effect.promise(() => b.copy.unlock(Redacted.make(phrase)));
            expect(unlocked.preview).toMatchObject({ restore: 1, unreadable: 0 });
            yield* Effect.promise(() => b.copy.restore(unlocked.pendingId!));
            expect(b.notes()).toEqual([
              { key: "style", text: "Prefer short answers.", trust: "confirmed" },
            ]);
            expect(
              relay.requests.some(
                ({ body, url, headers }) =>
                  body.includes(phrase) ||
                  url.includes(phrase) ||
                  JSON.stringify(headers).includes(phrase),
              ),
            ).toBe(false);
            for (const file of NodeFS.readdirSync(baseDir, {
              recursive: true,
              withFileTypes: true,
            }))
              if (file.isFile())
                expect(
                  NodeFS.readFileSync(`${file.parentPath}/${file.name}`).includes(phrase),
                ).toBe(false);
            expect(yield* Effect.promise(() => a.copy.remove())).toEqual({
              state: "off",
              status: "",
            });
            expect((yield* Effect.promise(() => b.copy.view())).state).toBe("active");
          }),
        ),
      { memory: { relayCopy: true } },
    ),
  );

  it.live("reads the relay's 409 capacity as a full copy", () =>
    withFake(
      (fake, relay) =>
        freshHub((baseDir) =>
          Effect.gen(function* () {
            const { commands } = yield* enrolledHub(fake, relay, baseDir);
            const a = commands("a");
            a.add("style", "Prefer short answers.");
            a.add("tools", "Use the targeted checks.");
            const setup = yield* Effect.promise(() => a.copy.setup());
            expect(yield* Effect.promise(() => a.copy.confirm(setup.pendingId!))).toEqual({
              state: "active",
              status: COPY_FULL,
            });
          }),
        ),
      { memory: { relayCopy: true }, memoryCopyCap: { notes: 1 } },
    ),
  );
});
