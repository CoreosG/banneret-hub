// @effect-diagnostics nodeBuiltinImport:off -- Reads the host credential from the temporary scenario home.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { BANNERET_RELAY_WS_METHODS } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import poolConfig from "../../../docs/banneret/relay-v1/examples/pool-config.json" with { type: "json" };
import poolFacts from "../../../docs/banneret/relay-v1/examples/pool-facts.json" with { type: "json" };
import { runPromise } from "../../scenarios/t3.ts";
import { HUB_HOME, test, WEB } from "./hub.ts";
import { startMachine } from "./machines.ts";
import { enrolPerson, fakeRelayModule } from "./relay-people.ts";
import { cliClient, pairedClient, personClient } from "./sessions.ts";
import { joinRelay } from "./support.ts";

const image = poolConfig.sandboxes.images[0]!.digest;
const prefix = "/relay/v1/pool";

test.skipIf((await runPromise(HostProcess.Platform)) !== "linux")(
  "Personal sandbox registration and bookings stay with the verified owner",
  WEB,
  async ({ app }) => {
    const { startFakeRelay, RelayClient, keyFromSeed } = await fakeRelayModule();
    const relay = await startFakeRelay({
      port: 0,
      retryAfterMs: 50,
      autoApprove: false,
      pool: {
        ...poolConfig,
        enabled: true,
        personal: {
          enabled: "on",
          sizes: poolConfig.sandboxes.sizes,
          sandbox_slots: { small: 1 },
          time_limit: "20m",
          idle_limit: "5m",
        },
      },
    });
    const home = HUB_HOME + "-personal-sandbox-host";
    const preload = new URL("./sandbox-test-home.mjs", import.meta.url);
    const machine = startMachine(
      app.baseUrl ?? "",
      "Personal sandbox host",
      {},
      {
        HOME: home,
        TMPDIR: NodeOS.tmpdir(),
        NODE_OPTIONS: `--import=${preload.href}`,
      },
    );
    try {
      const { host } = await machine.ready;
      await joinRelay(host, relay, "sandbox-owner", home);
      const registered = await runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const register = BANNERET_RELAY_WS_METHODS.poolRegisterPersonal;
            const input = { relayOrigin: relay.url };
            const cli = yield* cliClient(host, home);
            const botPairing = yield* pairedClient(host, home);
            const person = yield* personClient(host, home);
            for (const unverified of [cli, botPairing]) {
              const refusal = yield* Effect.flip(unverified[register](input));
              expect(refusal.message).toMatch(
                /only (?:a confirmed device|the owner.*confirmed session)/i,
              );
            }
            return yield* person[register](input);
          }),
        ),
      );

      const keyDirectory = NodeCrypto.createHash("sha256")
        .update(relay.url)
        .digest("hex")
        .slice(0, 16);
      const file = NodePath.join(
        home,
        ".local/state/banneret-pool",
        keyDirectory,
        "credential.json",
      );
      const credential = JSON.parse(await NodeFSP.readFile(file, "utf8")) as {
        machineId: string;
        token: string;
        key: string;
      };
      const relayClient = new RelayClient(relay.url);
      const signingKey = keyFromSeed(Buffer.from(credential.key, "base64"));
      const hostCall = (route: string, body: unknown) =>
        relayClient.send(signingKey, "POST", prefix + route, {
          token: credential.token,
          device: credential.machineId,
          body,
        });
      const facts = await hostCall("/hosts/facts", {
        ...poolFacts,
        limits: { ...poolFacts.limits, id: registered.hostId },
        workspaces: [],
        personalRuntime: { time_limit: "15m", idle_limit: "5m" },
      });
      expect(facts.status).toBe(200);

      const owner = await enrolPerson(relay, "sandbox-owner");
      const outsider = await enrolPerson(relay, "other-owner", "example/test@" + image);
      const booking = { hostId: registered.hostId, size: "small", image };
      expect(await outsider.send("POST", "pool/sandboxes", booking)).toMatchObject({
        status: 403,
        body: { error: { code: "not_offered" } },
      });
      expect(
        (
          await owner.send("POST", "pool/sandboxes", {
            ...booking,
            hostId: "unregistered-fixture",
          })
        ).status,
      ).toBeGreaterThanOrEqual(400);

      const booked = await owner.send("POST", "pool/sandboxes", booking);
      expect(booked.status).toBe(200);
      const { id } = booked.body as { id: string };
      const next = await hostCall("/hosts/next", { size: booking.size });
      expect(next.status).toBe(200);
      const { offer } = next.body as { offer: { id: string; offerId: string } };
      expect(offer.id).toBe(id);
      const update = (state: string, machineId: string | null) =>
        hostCall(`/sandboxes/${id}/state`, {
          offerId: offer.offerId,
          state,
          machineId,
          reason: null,
        });
      expect((await update("starting", null)).status).toBe(200);
      for (const candidate of [owner.machineId, outsider.machineId, "unregistered-fixture"]) {
        expect(await update("running", candidate)).toMatchObject({
          status: 403,
          body: { error: { code: "forbidden" } },
        });
      }
      const sandbox = await enrolPerson(relay, "sandbox-owner", "example/test@" + image);
      expect((await update("running", sandbox.machineId)).status).toBe(200);
      expect(await owner.call("GET", `pool/sandboxes/${id}`)).toMatchObject({
        state: "running",
        machineId: sandbox.machineId,
      });
    } finally {
      await machine.stop();
      await relay.close();
    }
  },
);
