import {
  BANNERET_RELAY_WS_METHODS,
  IssueTrackerKind,
  ProjectId,
  TASK_LEASE_WS_METHODS,
  ThreadId,
} from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import poolConfig from "../../../docs/banneret/relay-v1/examples/pool-config.json" with { type: "json" };
import poolFacts from "../../../docs/banneret/relay-v1/examples/pool-facts.json" with { type: "json" };
import { runPromise } from "../../scenarios/t3.ts";
import { test, WEB } from "./hub.ts";
import { enrolPerson, fakeRelayModule } from "./relay-people.ts";
import { cliClient, pairedClient, personClient } from "./sessions.ts";
import { joinRelay } from "./support.ts";

const login = "outside-owner";
const hostId = poolFacts.limits.id;

const serverSource = new URL("../../../apps/server/src/", import.meta.url);

async function checkOutsideTools() {
  const load = (path: string) => import(new URL(path, serverSource).href);
  const [{ callOutsideTool }, { ServerConfig }, { ThreadManagementService }] = await Promise.all([
    load("banneret/sandbox/OutsideChat.ts"),
    load("config.ts"),
    load("orchestration-v2/ThreadManagementService.ts"),
  ]);
  // No outside run can start with the gate off. Any access to these services fails the test.
  const required = Layer.mergeAll(
    Layer.mock(ServerConfig)({}),
    Layer.mock(ThreadManagementService)({}),
  );
  const thread = ThreadId.make("outside-sandbox-00000000-0000-4000-8000-000000000001");
  for (const operation of [
    { kind: "read", path: "example.txt" },
    { kind: "write", path: "example.txt", content: "fixture" },
  ] as const) {
    const call: Effect.Effect<
      { readonly ok: boolean; readonly output: string },
      { readonly code: string }
    > = callOutsideTool(thread, operation).pipe(Effect.provide(required));
    expect(await Effect.runPromise(Effect.flip(call))).toMatchObject({
      code: "outside_connection_unavailable",
    });
  }
}

test("Outside chat, tools and claims are refused with the gate off", WEB, async ({ app }) => {
  const { startFakeRelay, RelayClient, generateMachineKey } = await fakeRelayModule();
  const relay = await startFakeRelay({
    port: 0,
    retryAfterMs: 50,
    autoApprove: false,
    pool: {
      ...poolConfig,
      enabled: true,
      sandbox_control: true,
      hosts: [{ ...poolFacts.limits, noSeatBookings: "on" }],
    },
  });
  try {
    const origin = app.baseUrl ?? "";
    await joinRelay(origin, relay, login);
    const owner = await enrolPerson(relay, login);
    const relayClient = new RelayClient(relay.url);
    const key = generateMachineKey();
    const credentials = await relayClient.send(key, "POST", "/relay/v1/pool/hosts/enroll/start", {
      body: {
        publicKey: key.publicKey,
        machine: {
          environmentId: hostId,
          label: "Outside fixture host",
          kind: "server",
          hostname: "test-host",
          os: "Linux",
          hubVersion: "0.4.2",
          policyFingerprint: null,
          sandbox: { enabled: false, image: null },
        },
      },
    });
    expect(credentials.status).toBe(200);
    const { confirmCode, pairingId } = credentials.body as {
      confirmCode: string;
      pairingId: string;
    };
    await owner.call("POST", "pool/founder", { action: "confirm", pairingId, code: confirmCode });
    const polled = await relayClient.send(key, "POST", "/relay/v1/pool/hosts/enroll/poll", {
      body: { pairingId },
    });
    expect(polled.status).toBe(200);
    const { token, machineId } = polled.body as { token: string; machineId: string };
    const hostCall = (route: string, body: unknown) =>
      relayClient.send(key, "POST", "/relay/v1/pool" + route, { token, device: machineId, body });
    const facts = await hostCall("/hosts/facts", {
      ...poolFacts,
      workspaces: [],
      control: ["inside", "outside"],
      limits: { ...poolFacts.limits, noSeatBookings: "on" },
    });
    expect(facts.status).toBe(200);
    const image = poolConfig.sandboxes.images[0]!.digest;
    const booking = await owner.call("POST", "pool/sandboxes", {
      hostId,
      size: "small",
      image,
      control: "outside",
    });
    expect(booking).toMatchObject({ control: "outside", state: "waiting" });
    const { id: bookingId } = booking as { id: string };
    const next = await hostCall("/hosts/next", { size: "small" });
    expect(next.status).toBe(200);
    const { offer } = next.body as { offer: { id: string; offerId: string } };
    expect(offer.id).toBe(bookingId);
    const sandboxDevice = await enrolPerson(relay, login, "example/test@" + image);
    const update = (state: string, machineId: string | null) =>
      hostCall(`/sandboxes/${bookingId}/state`, {
        offerId: offer.offerId,
        state,
        machineId,
        reason: null,
      });
    expect((await update("starting", null)).status).toBe(200);
    expect((await update("running", sandboxDevice.machineId)).status).toBe(200);
    expect(await owner.call("GET", `pool/sandboxes/${bookingId}`)).toMatchObject({
      control: "outside",
      state: "running",
      machineId: sandboxDevice.machineId,
    });

    await runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const person = yield* personClient(origin);
          const chat = person[BANNERET_RELAY_WS_METHODS.sandboxChat];
          const preference = BANNERET_RELAY_WS_METHODS.sandboxControl;
          const sandbox = BANNERET_RELAY_WS_METHODS.sandbox;
          const state = yield* person[preference]({ kind: "read" });
          const cli = yield* cliClient(origin);
          const unconfirmed = yield* pairedClient(origin);

          for (const session of [cli, unconfirmed]) {
            const control = yield* Effect.flip(
              session[preference]({ kind: "set", control: "outside" }),
            );
            expect(control.message).toMatch(/only a confirmed device/i);
            const launch = yield* Effect.flip(
              session[sandbox]({
                relayOrigin: relay.url,
                action: { kind: "launch", hostId, size: "small", image, control: "outside" },
              }),
            );
            expect(launch.message).toMatch(/only a confirmed device/i);
          }
          expect(yield* person[preference]({ kind: "read" })).toBe(state);
          expect(yield* chat({ kind: "available" })).toEqual({ state: "unavailable" });
          expect(
            yield* chat({
              kind: "start",
              relayOrigin: relay.url,
              bookingId,
              projectId: ProjectId.make("outside-fixture-project"),
            }),
          ).toEqual({ state: "unavailable" });
          const claim = yield* Effect.flip(
            person[TASK_LEASE_WS_METHODS.take]({
              relayOrigin: relay.url,
              tracker: IssueTrackerKind.make("github"),
              host: "example.test",
              scope: "example/project",
              key: "1",
              outsideBookingId: bookingId,
            }),
          );
          expect(claim).toMatchObject({
            reason: "refused",
            detail: "This outside booking cannot claim the task.",
          });
        }),
      ),
    );
    await checkOutsideTools();
  } finally {
    await relay.close();
  }
});
