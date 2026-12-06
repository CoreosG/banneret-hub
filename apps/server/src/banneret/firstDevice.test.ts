import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AuthAccessReadScope, AuthSessionId, type AuthClientSession } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ServerConfig } from "../config.ts";
import { ownsDeviceTerminal } from "./deviceCli.ts";
import {
  beginFirstDevice,
  deviceFingerprint,
  firstDeviceCandidates,
  submitFirstDevice,
} from "./firstDevice.ts";
import { readPersonDevices } from "./personDeviceStore.ts";
import {
  firstDeviceChanges,
  isVerifiedPersonSession,
  personDevicesHandler,
} from "./personSession.ts";

const layers = ServerConfig.layerTest(process.cwd(), { prefix: "confirm-first-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);
const id = (value: string) => AuthSessionId.make(value);
const row = (
  sessionId: string,
  subject = "one-time-token",
  deviceType: AuthClientSession["client"]["deviceType"] = "desktop",
): AuthClientSession => ({
  sessionId: id(sessionId),
  subject,
  scopes: [AuthAccessReadScope],
  method: "bearer-access-token",
  client: { deviceType },
  issuedAt: DateTime.makeUnsafe(0),
  expiresAt: DateTime.makeUnsafe(86400000),
  lastConnectedAt: null,
  connected: false,
  current: false,
});

const paired = row("paired");
const other = row("other");
const sessions = Effect.succeed([paired, other, row("bot", "one-time-token", "bot")]);

const session = (sessionId: AuthSessionId) => ({
  caller: { sessionId, scopes: [AuthAccessReadScope] },
  auth: {
    listClientSessions: () =>
      Effect.map(sessions, (rows) =>
        rows.map((client) => ({ ...client, current: client.sessionId === sessionId })),
      ),
  },
});
const status = (sessionId: AuthSessionId) => {
  const { caller, auth } = session(sessionId);
  return personDevicesHandler(caller, auth)({ action: "list" });
};

it("needs both terminal streams and a matching OS account", () => {
  const input = { stdin: true, stdout: true, uid: 1000, owner: 1000 };
  expect(ownsDeviceTerminal(input)).toBe(true);
  for (const change of [{ stdin: false }, { stdout: false }, { uid: undefined }, { owner: 0 }])
    expect(ownsDeviceTerminal({ ...input, ...change })).toBe(false);
});

it.effect("only the chosen session sees the code and only it counts, with a durable notice", () =>
  Effect.gen(function* () {
    expect((yield* firstDeviceCandidates(sessions)).map((row) => row.sessionId)).toEqual([
      paired.sessionId,
      other.sessionId,
    ]);
    const attemptedBot = yield* Effect.flip(beginFirstDevice(sessions, "bot"));
    expect(attemptedBot.message).toContain("no longer paired");
    expect(yield* status(paired.sessionId)).toMatchObject({
      firstDeviceAvailable: true,
      firstDeviceCode: null,
      devices: [],
    });
    const challenge = yield* beginFirstDevice(sessions, paired.sessionId);
    expect(yield* Effect.flip(beginFirstDevice(sessions, other.sessionId))).toMatchObject({
      message: expect.stringContaining("already open"),
    });
    const { firstDeviceCode } = yield* status(paired.sessionId);
    expect(firstDeviceCode).toMatch(/^\d{6}$/);
    expect((yield* status(other.sessionId)).firstDeviceCode).toBeNull();
    expect(yield* submitFirstDevice(sessions, challenge.id, firstDeviceCode!)).toBe("confirmed");
    expect(
      yield* Effect.flip(submitFirstDevice(sessions, challenge.id, firstDeviceCode!)),
    ).toMatchObject({
      message: expect.stringContaining("already used"),
    });
    for (const [member, expected] of [
      [paired, true],
      [other, false],
    ] as const) {
      const { caller, auth } = session(member.sessionId);
      expect(yield* isVerifiedPersonSession(caller, auth)).toBe(expected);
      const event = yield* Stream.runHead(firstDeviceChanges(caller, auth));
      expect(event).toMatchObject({ value: { confirmedAt: 0, challenge: null } });
    }
    expect(yield* readPersonDevices).toMatchObject({
      confirmed: [paired.sessionId],
      first: { kind: "confirmed", fingerprint: deviceFingerprint(paired.sessionId) },
    });
    expect(yield* Effect.flip(beginFirstDevice(sessions, other.sessionId))).toMatchObject({
      message: expect.stringContaining("already counts"),
    });
  }).pipe(Effect.provide(layers)),
);

it.effect(
  "five wrong attempts lock the challenge until expiry, including from another command",
  () =>
    Effect.gen(function* () {
      const challenge = yield* beginFirstDevice(sessions, paired.sessionId);
      const code = (yield* status(paired.sessionId)).firstDeviceCode!;
      for (let attempt = 0; attempt < 4; attempt++)
        expect(yield* submitFirstDevice(sessions, challenge.id, "wrong")).toBe("wrong");
      expect(yield* submitFirstDevice(sessions, challenge.id, "wrong")).toBe("locked");
      expect((yield* status(paired.sessionId)).firstDeviceCode).toBeNull();
      expect(yield* submitFirstDevice(sessions, challenge.id, code)).toBe("locked");
      expect(yield* Effect.flip(beginFirstDevice(sessions, other.sessionId))).toMatchObject({
        message: expect.stringContaining("already open"),
      });
      yield* TestClock.adjust("5 minutes");
      expect(yield* Effect.flip(submitFirstDevice(sessions, challenge.id, code))).toMatchObject({
        message: expect.stringContaining("expired"),
      });
      expect((yield* beginFirstDevice(sessions, other.sessionId)).id).not.toBe(challenge.id);
    }).pipe(Effect.provide(layers)),
);

it.effect("refuses a first confirmation when a root device counts or the target leaves", () =>
  Effect.gen(function* () {
    const root = row("desktop", "desktop-bootstrap");
    const counting = Effect.succeed([paired, other, root]);
    expect(yield* Effect.flip(firstDeviceCandidates(counting))).toMatchObject({
      message: expect.stringContaining("already counts"),
    });
    const challenge = yield* beginFirstDevice(sessions, paired.sessionId);
    const code = (yield* status(paired.sessionId)).firstDeviceCode!;
    expect(yield* Effect.flip(submitFirstDevice(counting, challenge.id, code))).toMatchObject({
      message: expect.stringContaining("already counts"),
    });
    expect(
      yield* Effect.flip(submitFirstDevice(Effect.succeed([other]), challenge.id, code)),
    ).toMatchObject({
      message: expect.stringContaining("no longer paired"),
    });
    yield* TestClock.adjust("5 minutes");
    expect((yield* status(paired.sessionId)).firstDeviceCode).toBeNull();
  }).pipe(Effect.provide(layers)),
);

it.effect("publishes an update to a different session already listening", () =>
  Effect.gen(function* () {
    const challenge = yield* beginFirstDevice(sessions, paired.sessionId);
    const code = (yield* status(paired.sessionId)).firstDeviceCode!;
    const { caller, auth } = session(other.sessionId);
    const subscribed = yield* Deferred.make<void>();
    const listening = yield* firstDeviceChanges(caller, auth).pipe(
      Stream.tap(() => Deferred.succeed(subscribed, undefined)),
      Stream.runCollect,
      Effect.forkChild,
    );
    yield* Deferred.await(subscribed);
    expect(yield* submitFirstDevice(sessions, challenge.id, code)).toBe("confirmed");
    yield* TestClock.adjust("1 second");
    expect(yield* Fiber.join(listening)).toEqual([
      { confirmedAt: null, challenge: null },
      { confirmedAt: 0, challenge: null },
    ]);
  }).pipe(Effect.provide(layers)),
);
