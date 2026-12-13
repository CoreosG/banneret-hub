import * as NodeURL from "node:url";
import { queuedEditAttribution, VerifiedInputAuthor } from "./messageProvenance.ts";
import { prepareEvent } from "./orchestratorHooks.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  BANNERET_RELAY_WS_METHODS,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  BANNERET_SETTINGS_WS_METHODS,
  BANNERET_WORKSPACES_WS_METHODS,
  DEFAULT_ORCHESTRATOR_WATCH_SETTINGS,
  ORCHESTRATOR_WATCH_METHOD,
  CommandId,
  MessageId,
  ThreadId,
  AuthSessionId,
  type OrchestrationV2Actor,
  type OrchestrationV2Command,
  type OrchestrationV2ServerCommand,
  type AuthClientSession,
  type PersonDeviceRequest,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { HttpServerRequest } from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { SessionStore } from "../auth/SessionStore.ts";
import { pairingLifecycleOf } from "./pairingActivity.ts";
import { beginAdditionalDevice, deviceFingerprint } from "./firstDevice.ts";
import { applyDeviceRevocation, reviewDeviceRevocation } from "./deviceRevocation.ts";
import { updatePersonDevices } from "./personDeviceStore.ts";
import * as ServerConfig from "../config.ts";
import { webSocketProvenance } from "./webSocketThreadIntake.ts";
import { saveDesignations } from "./OrchestratorState.ts";
import {
  countsAsPerson,
  enableRevocationGuard,
  firstDeviceChanges,
  guardRevocation,
  guardRevokeOthers,
  isVerifiedPersonSession,
  personDevicesHandler,
  sweepUnusedPairings,
} from "./personSession.ts";
import { Features } from "./Features.ts";
import {
  BanneretEnrolment,
  rpcHandlers as enrolmentHandlers,
  type RelayEnrolment,
} from "./relay/Enrolment.ts";
import { personGatedHandlers } from "./personGates.ts";
import { bookingControl } from "./sandbox/control.ts";
import { rpcHandlers as watchHandlers } from "./OrchestratorWatch.ts";
import { scratchOwnershipRpcHandlers } from "./ScratchOwnership.ts";
import * as ThreadSettings from "./plugins/threadSettings.ts";
import * as LeaseService from "./lease/LeaseService.ts";
import * as UsageGuardService from "./usageGuard/Service.ts";

import { WorkspacePolicySource } from "./workspacePolicy.ts";
import { everyToolAsks } from "./safeguards.testkit.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  deviceConfirmation: true,
  approvals: everyToolAsks,
}));

const layer = ServerConfig.layerTest(process.cwd(), { prefix: "banneret-person-test-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

/** Sessions the server lists: what the server set, plus the device type a client claimed. */
const row = (sessionId: string, subject: string, deviceType: string, current = false) =>
  ({
    sessionId: AuthSessionId.make(sessionId),
    current,
    subject,
    scopes: [AuthAccessReadScope, AuthAccessWriteScope],
    method: "bearer-access-token",
    expiresAt: DateTime.makeUnsafe(86_400_000),
    client: { deviceType },
    issuedAt: DateTime.makeUnsafe(0),
    lastConnectedAt: null,
    connected: false,
  }) as AuthClientSession;
const listing = (rows: ReadonlyArray<AuthClientSession>) => ({
  listClientSessions: (currentId: string) =>
    Effect.succeed(rows.map((entry) => ({ ...entry, current: entry.sessionId === currentId }))),
});
const caller = (sessionId: string, write = true) => ({
  sessionId: sessionId as never,
  scopes: (write ? [AuthAccessReadScope, AuthAccessWriteScope] : [AuthAccessReadScope]) as never,
});
const as = (sessionId: string, rows: ReadonlyArray<AuthClientSession>) =>
  isVerifiedPersonSession({ sessionId: sessionId as never }, listing(rows));
const devices = (sessionId: string, rows: ReadonlyArray<AuthClientSession>, write = true) =>
  personDevicesHandler(caller(sessionId, write), listing(rows));
const call = (handler: ReturnType<typeof devices>, input: PersonDeviceRequest) => handler(input);

const revoke = (rows: ReadonlyArray<AuthClientSession>, current: string, target?: string) =>
  Effect.flatMap(ServerConfig.ServerConfig, (config) =>
    guardRevocation(
      config,
      listing(rows).listClientSessions as never,
      current as never,
      target as never,
    ),
  );

it.effect("the revocation guard is off until the Hub's server turns it on", () =>
  Effect.gen(function* () {
    // Upstream's own tests and the CLI run without it.
    const rows = [row("agent", "cli-issued", "bot"), row("other", "one-time-token", "desktop")];
    yield* revoke(rows, "agent", "other");
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("the desktop launch and the startup link are the person's roots", () =>
  Effect.gen(function* () {
    for (const subject of ["desktop-bootstrap", "administrative-bootstrap"])
      expect(yield* as("s1", [row("s1", subject, "desktop")])).toBe(true);
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect(
  "T3 Connect and a pairing link wait for a confirmation, so approving a Connect request mints no root",
  () =>
    Effect.gen(function* () {
      for (const subject of ["cloud-connect", "one-time-token"])
        expect(yield* as("s1", [row("s1", subject, "desktop")])).toBe(false);
    }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("WebSocket sends and initial messages use verified person provenance", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread");
    const messageId = MessageId.make("message");
    const command = {
      type: "message.dispatch",
      commandId: CommandId.make("send"),
      threadId,
      messageId,
      text: "Hello",
      createdBy: "user",
      creationSource: "mobile",
    } as const;
    const rows = [
      row("owner", "desktop-bootstrap", "desktop"),
      row("paired", "one-time-token", "desktop"),
    ];
    let actor: OrchestrationV2Actor | undefined;
    let creationSource: string | undefined;
    let personVerified: boolean | undefined;
    const writtenMessage = (createdBy: OrchestrationV2Actor | undefined) =>
      Effect.map(
        prepareEvent(command as OrchestrationV2ServerCommand, {
          type: "message.updated",
          payload: {
            id: messageId,
            role: "user",
            createdBy,
            personVerified: undefined as true | undefined,
          },
        }),
        (event) => {
          personVerified = event.payload?.personVerified;
        },
      );
    const intake = {
      dispatchCommand: (input: OrchestrationV2Command) =>
        Effect.gen(function* () {
          actor = "createdBy" in input ? input.createdBy : yield* VerifiedInputAuthor;
          if ("creationSource" in input) creationSource = input.creationSource;
          if (input.type === "message.dispatch") yield* writtenMessage(actor);
        }),
      launchThread: (input: {
        readonly createdBy?: OrchestrationV2Actor;
        readonly creationSource?: string;
      }) =>
        Effect.gen(function* () {
          actor = input.createdBy;
          creationSource = input.creationSource;
          yield* writtenMessage(actor);
        }),
    };
    for (const [session, expected] of [
      ["paired", "agent"],
      ["owner", "user"],
    ] as const) {
      const ws = webSocketProvenance(caller(session), listing(rows), intake);
      expect(yield* ws.asCaller(VerifiedInputAuthor)).toBe(expected);
      yield* ws.dispatchCommand(command as never, { managesProviders: false });
      expect(actor).toBe(expected);
      expect(creationSource).toBe("mobile");
      expect(personVerified).toBe(expected === "user" ? true : undefined);
      for (const type of ["runtime-request.respond", "queued-run.edit"] as const) {
        yield* ws.dispatchCommand({ type, threadId } as never, { managesProviders: false });
        expect(actor).toBe(expected);
      }
      const feedback = yield* ws.asCaller(
        prepareEvent({ type: "runtime-request.respond" } as OrchestrationV2ServerCommand, {
          type: "message.updated",
          payload: { role: "user", createdBy: "user" },
        }),
      );
      expect(feedback.payload).toEqual({
        role: "user",
        createdBy: expected,
        ...(expected === "user" ? { personVerified: true } : {}),
      });
      expect(yield* ws.asCaller(queuedEditAttribution)).toEqual(
        expected === "user"
          ? { createdBy: "user", personVerified: true }
          : { createdBy: "agent", senderThreadId: undefined, personVerified: undefined },
      );
      personVerified = undefined;
      yield* ws.launchThread({ ...command, initialMessage: { text: "Hello" } } as never);
      expect(actor).toBe(expected);
      expect(personVerified).toBe(expected === "user" ? true : undefined);
    }
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it("the dev token counts only when the server runs from source", () => {
  for (const subject of ["reusable-dev-token", "reusable-dev-token-child"]) {
    const dev = row("d", subject, "unknown");
    expect(countsAsPerson(dev, new Set(), true)).toBe(true);
    expect(countsAsPerson(dev, new Set(), false)).toBe(false);
    expect(countsAsPerson(row("d", subject, "bot"), new Set(), true)).toBe(false);
  }
});

it.effect("a CLI-issued session is never a person, whatever subject it was given", () =>
  Effect.gen(function* () {
    // `t3 session issue --subject desktop-bootstrap` makes a bot session with that subject.
    for (const subject of ["desktop-bootstrap", "one-time-token", "administrative-bootstrap"])
      expect(yield* as("s1", [row("s1", subject, "bot")])).toBe(false);
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect(
  "an agent that pairs itself is a bot until a person confirms it, even claiming a desktop",
  () =>
    Effect.gen(function* () {
      const rows = [
        row("root", "desktop-bootstrap", "desktop"),
        row("agent", "one-time-token", "desktop"),
        row("phone", "one-time-token", "mobile"),
      ];
      expect(yield* as("agent", rows)).toBe(false);
      expect(yield* as("phone", rows)).toBe(false);

      // The agent cannot confirm itself or another device, with or without the write scope.
      for (const write of [true, false])
        expect(
          yield* Effect.flip(
            call(devices("agent", rows, write), {
              action: "confirm",
              sessionId: "agent" as never,
              confirmed: true,
            }),
          ),
        ).toMatchObject({ code: "not_person" });
      expect(yield* as("agent", rows)).toBe(false);

      // The person, on the desktop, confirms the phone and only the phone.
      const after = yield* call(devices("root", rows), {
        action: "confirm",
        sessionId: "phone" as never,
        confirmed: true,
      });
      expect(after.devices.find((device) => device.sessionId === "phone")).toMatchObject({
        counts: true,
        confirmable: false,
      });
      expect(yield* as("phone", rows)).toBe(true);
      expect(yield* as("agent", rows)).toBe(false);

      // A confirmed phone confirms the next device; taking the confirmation back ends it.
      yield* call(devices("phone", rows), {
        action: "confirm",
        sessionId: "agent" as never,
        confirmed: true,
      });
      expect(yield* as("agent", rows)).toBe(true);
      yield* call(devices("root", rows), {
        action: "confirm",
        sessionId: "agent" as never,
        confirmed: false,
      });
      expect(yield* as("agent", rows)).toBe(false);
    }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect(
  "a confirmation needs the write scope, and only link or Connect devices can be confirmed",
  () =>
    Effect.gen(function* () {
      const rows = [
        row("root", "desktop-bootstrap", "desktop"),
        row("cli", "cli-issued", "bot"),
        row("peer", "peer-link:full-access", "desktop"),
        row("phone", "one-time-token", "mobile"),
        row("connect", "cloud-connect", "desktop"),
      ];
      const confirm = devices("root", rows);
      for (const target of ["cli", "peer"])
        expect(
          yield* Effect.flip(
            call(confirm, { action: "confirm", sessionId: target as never, confirmed: true }),
          ),
        ).toMatchObject({ code: "not_confirmable" });
      expect(
        yield* Effect.flip(
          call(confirm, { action: "confirm", sessionId: "gone" as never, confirmed: true }),
        ),
      ).toMatchObject({ code: "not_found" });
      expect(
        yield* Effect.flip(
          call(devices("root", rows, false), {
            action: "confirm",
            sessionId: "phone" as never,
            confirmed: true,
          }),
        ),
      ).toMatchObject({ code: "not_person" });
      yield* call(confirm, { action: "confirm", sessionId: "connect" as never, confirmed: true });
      expect(yield* as("connect", rows)).toBe(true);
      // The phone is revoked: nothing the file still says about it makes a new session of that id a person.
      yield* call(confirm, { action: "confirm", sessionId: "phone" as never, confirmed: true });
      expect(
        yield* as(
          "phone",
          rows.filter((entry) => entry.sessionId !== "phone"),
        ),
      ).toBe(false);
    }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("unconfirming the last confirmed device requires confirming another first", () =>
  Effect.gen(function* () {
    const root = row("root", "desktop-bootstrap", "desktop");
    const phone = row("phone", "one-time-token", "mobile");
    const laptop = row("laptop", "one-time-token", "desktop");
    yield* call(devices("root", [root, phone]), {
      action: "confirm",
      sessionId: phone.sessionId,
      confirmed: true,
    });
    const fromPhone = devices("phone", [phone, laptop]);
    const unconfirm = { action: "confirm", sessionId: phone.sessionId, confirmed: false } as const;
    expect(yield* Effect.flip(call(fromPhone, unconfirm))).toMatchObject({
      code: "last_counting_device",
    });
    yield* call(fromPhone, { action: "confirm", sessionId: laptop.sessionId, confirmed: true });
    const after = yield* call(fromPhone, unconfirm);
    expect(after).toMatchObject({ canConfirm: false, firstDeviceAvailable: false });
    expect(yield* as("laptop", [phone, laptop])).toBe(true);
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("the device list says which devices count, and who may confirm", () =>
  Effect.gen(function* () {
    const rows = [
      row("root", "desktop-bootstrap", "desktop"),
      row("phone", "one-time-token", "mobile"),
      row("cli", "cli-issued", "bot"),
    ];
    const listed = yield* call(devices("root", rows), { action: "list" });
    expect(listed.canConfirm).toBe(true);
    expect(
      listed.devices.map(({ sessionId, counts, confirmable, current }) => ({
        sessionId,
        counts,
        confirmable,
        current,
      })),
    ).toEqual([
      { sessionId: "root", counts: true, confirmable: false, current: true },
      { sessionId: "phone", counts: false, confirmable: true, current: false },
      // A CLI-issued session is not a paired device: nothing to confirm.
      { sessionId: "cli", counts: false, confirmable: false, current: false },
    ]);
    expect((yield* call(devices("phone", rows), { action: "list" })).canConfirm).toBe(false);
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("a session that does not count gets the number of waiting devices, not their names", () =>
  Effect.gen(function* () {
    const rows = [
      row("root", "desktop-bootstrap", "desktop"),
      row("agent", "one-time-token", "desktop"),
      row("phone", "one-time-token", "mobile"),
    ];
    const seen = yield* call(devices("agent", rows), { action: "list" });
    expect(seen).toEqual({
      canConfirm: false,
      confirmFrom: "the local desktop app",
      firstDeviceAvailable: false,
      firstDeviceCode: null,
      unconfirmed: 2,
      unused: 0,
      devices: [],
    });
    expect(JSON.stringify(seen)).not.toContain("phone");
    const mine = yield* call(devices("root", rows), { action: "list" });
    expect(mine.unconfirmed).toBe(2);
    expect(mine.devices.map((device) => device.sessionId)).toEqual(["root", "agent", "phone"]);
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("only a confirmed device with write access can remove stale unconfirmed pairings", () =>
  Effect.gen(function* () {
    yield* TestClock.adjust("8 days");
    const now = yield* DateTime.now;
    let rows = [
      row("root", "desktop-bootstrap", "desktop"),
      row("stale", "one-time-token", "mobile"),
      row("confirmed", "cloud-connect", "desktop"),
      { ...row("active", "one-time-token", "mobile"), connected: true },
      { ...row("recent", "one-time-token", "mobile"), lastConnectedAt: now },
      { ...row("new", "one-time-token", "mobile"), issuedAt: now },
      row("other", "peer-link:full-access", "desktop"),
    ];
    const auth = {
      listClientSessions: (current: AuthSessionId) => listing(rows).listClientSessions(current),
    };
    const removed: AuthSessionId[] = [];
    const cleanup = {
      listActive: () => Effect.succeed(rows),
      revokeInactive: (sessionId: AuthSessionId) =>
        Effect.sync(() => {
          removed.push(sessionId);
          rows = rows.filter((entry) => entry.sessionId !== sessionId);
          return true;
        }),
    };
    const root = personDevicesHandler(caller("root"), auth, cleanup);
    yield* root({ action: "confirm", sessionId: AuthSessionId.make("confirmed"), confirmed: true });
    const action = { action: "remove-unused" } as const;
    for (const session of [caller("stale"), caller("root", false)]) {
      expect((yield* Effect.flip(personDevicesHandler(session, auth, cleanup)(action)))._tag).toBe(
        "PersonDeviceError",
      );
    }
    expect(removed).toEqual([]);
    yield* beginAdditionalDevice(Effect.succeed(rows), deviceFingerprint("stale"));
    expect((yield* root({ action: "list" })).unused).toBe(0);
    expect((yield* root(action)).unused).toBe(0);
    expect(removed).toEqual([]);
    yield* TestClock.adjust("5 minutes");
    expect((yield* root({ action: "list" })).unused).toBe(1);
    expect((yield* root(action)).unused).toBe(0);
    expect(removed).toEqual(["stale"]);
    yield* root(action);
    expect(removed).toEqual(["stale"]);
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const audit = yield* fs.readFileString(`${stateDir}/banneret/pairing-cleanup-audit.jsonl`);
    expect(
      audit
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([
      {
        event: "unused-pairing-removed",
        at: (yield* DateTime.now).epochMilliseconds,
        fingerprint: expect.stringMatching(/^[a-f0-9]{12}$/),
        reason: "manual",
      },
    ]);
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect(
  "the sweep expires unattended pairings after the inactivity window and write interval",
  () =>
    Effect.gen(function* () {
      yield* TestClock.adjust("7 days");
      yield* TestClock.adjust("4 minutes");
      let rows = [row("waiting", "one-time-token", "mobile")];
      const sessions = {
        listActive: () => Effect.succeed(rows),
        revokeInactive: (sessionId: AuthSessionId) =>
          Effect.sync(() => {
            rows = rows.filter((entry) => entry.sessionId !== sessionId);
            return true;
          }),
      };
      yield* sweepUnusedPairings(sessions);
      expect(rows).toHaveLength(1);

      yield* TestClock.adjust("1 minute");
      yield* sweepUnusedPairings(sessions);
      expect(rows).toEqual([]);
      const at = yield* DateTime.now;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const audit = yield* fs.readFileString(`${stateDir}/banneret/pairing-cleanup-audit.jsonl`);
      expect(JSON.parse(audit.trim())).toMatchObject({
        event: "unused-pairing-removed",
        at: at.epochMilliseconds,
        reason: "expiry",
      });
    }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("the session store preserves a newly active pairing when cleanup reaches its write", () =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const cleanup = pairingLifecycleOf(sessions);
    if (!cleanup) throw new Error("Missing pairing cleanup in the auth runtime");
    const issue = () =>
      sessions.issue({
        subject: "one-time-token",
        method: "bearer-access-token",
        ttl: Duration.days(30),
        client: { deviceType: "mobile" },
      });
    const stale = yield* issue();
    const active = yield* issue();
    const refreshed = yield* issue();
    yield* TestClock.adjust("8 days");
    const at = yield* DateTime.now;
    const cutoff = DateTime.subtract(at, { days: 7 }).epochMilliseconds;
    yield* sessions.markConnected(active.sessionId);
    yield* auth.authenticateHttpRequest(
      HttpServerRequest.fromWeb(
        new Request("http://127.0.0.1/", {
          headers: { authorization: `Bearer ${refreshed.token}` },
        }),
      ),
    );
    expect(yield* cleanup.revokeInactive(active.sessionId, at.epochMilliseconds)).toBe(false);
    expect(yield* cleanup.revokeInactive(refreshed.sessionId, cutoff)).toBe(false);
    expect(yield* cleanup.revokeInactive(stale.sessionId, cutoff)).toBe(true);
    expect((yield* sessions.listActive()).map(({ sessionId }) => sessionId).sort()).toEqual(
      [active.sessionId, refreshed.sessionId].sort(),
    );
  }).pipe(
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(Layer.provideMerge(layer), Layer.provide(NodeCrypto.layer)),
    ),
    withCompanyPolicy,
  ),
);

it.effect("revoking another session is the person's, and never leaves no counting session", () =>
  Effect.gen(function* () {
    enableRevocationGuard();
    const rows = [
      row("root", "desktop-bootstrap", "desktop"),
      row("agent", "one-time-token", "desktop"),
      row("cli", "cli-issued", "bot"),
      row("phone", "one-time-token", "mobile"),
    ];
    // An agent's session, a CLI session and an unconfirmed pairing may not revoke anyone, or everyone else.
    for (const caller of ["agent", "cli", "phone"]) {
      yield* Effect.flip(revoke(rows, caller, "root"));
      yield* Effect.flip(revoke(rows, caller));
    }
    const others = (current: string) =>
      Effect.flatMap(ServerConfig.ServerConfig, (config) =>
        guardRevokeOthers(config, listing(rows).listClientSessions as never, current as never),
      );
    expect((yield* Effect.flip(others("agent")))._tag).toBe(
      "ServerAuthOtherSessionsRevocationError",
    );
    yield* others("root");
    // The person, on a device that counts, may revoke another and all the others.
    yield* revoke(rows, "root", "agent");
    yield* revoke(rows, "root");
    // A revoke that would end the last counting session is refused with the same error.
    yield* Effect.flip(revoke(rows, "root", "root"));
    // A confirmed phone counts: it may revoke too.
    yield* call(devices("root", rows), {
      action: "confirm",
      sessionId: "phone" as never,
      confirmed: true,
    });
    yield* revoke(rows, "phone", "agent");
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("seat request decisions and feature preferences are the person's", () =>
  Effect.gen(function* () {
    const gated = personGatedHandlers(notPerson);
    const decide = gated[BANNERET_RELAY_WS_METHODS.poolFounder]({
      relayOrigin: "https://relay.example",
      action: { action: "approve", requestId: "r1" },
    });
    expect((yield* refusal(decide)).message).toContain("Only a confirmed device");
    // Reading the administrator's view is not a decision: it goes on to the relay call, which needs a join.
    const read = gated[BANNERET_RELAY_WS_METHODS.poolFounder]({
      relayOrigin: "https://relay.example",
    });
    expect((yield* refusal(read)).message).not.toContain("Only a confirmed device");
    const set = gated["server.banneretFeaturesSet"]({
      workspaceId: null,
      feature: "orchestrators",
      enabled: false,
    });
    expect((yield* refusal(set)).message).toContain("Only a confirmed device");
    // A session that counts reaches the real handler.
    const allowed = personGatedHandlers(Effect.succeed(true))[
      BANNERET_RELAY_WS_METHODS.poolFounder
    ]({
      relayOrigin: "https://relay.example",
      action: { action: "approve", requestId: "r1" },
    });
    expect((yield* refusal(allowed)).message).not.toContain("Only a confirmed device");
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("an unreadable session list is no person", () =>
  Effect.gen(function* () {
    expect(
      yield* isVerifiedPersonSession(
        { sessionId: "s1" as never },
        { listClientSessions: () => Effect.fail("down") as never },
      ),
    ).toBe(false);
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

const notPerson = Effect.succeed(false);
/** What a refused call fails with. The handlers' own service needs are not the point here. */
const refusal = (run: unknown) =>
  Effect.flip(
    run as Effect.Effect<
      never,
      { readonly message?: string; readonly code?: string; readonly detail?: string }
    >,
  );

it.effect("every person-only action refuses a session that is not the person's", () =>
  Effect.gen(function* () {
    yield* saveDesignations("personal", { main: ThreadId.make("t"), projects: {} });
    // Orchestrator mode.
    const watch = watchHandlers(notPerson)[ORCHESTRATOR_WATCH_METHOD];
    expect(
      yield* refusal(
        watch({
          scope: "personal",
          threadId: ThreadId.make("t"),
          patch: DEFAULT_ORCHESTRATOR_WATCH_SETTINGS,
        }),
      ),
    ).toMatchObject({ code: "not_a_person" });
    // Scratch-owner repair.
    const repair =
      scratchOwnershipRpcHandlers(notPerson)[BANNERET_WORKSPACES_WS_METHODS.scratchOwnersRepair];
    expect((yield* refusal(repair({ choice: "personal" } as never))).message).toContain(
      "Only a person",
    );
    // Thread settings.
    const set = ThreadSettings.rpcHandlers(notPerson)[BANNERET_SETTINGS_WS_METHODS.set];
    expect(
      (yield* refusal(set({ target: null, id: "banneret_task", value: "off" } as never))).message,
    ).toContain("Only a person");
    // Usage guard thresholds and resume.
    const guard = UsageGuardService.rpcHandlers(notPerson);
    expect(
      yield* refusal(
        guard["server.banneretUsageGuardSet"]({
          accountKey: "a",
          enabled: true,
          thresholds: {},
        } as never),
      ),
    ).toMatchObject({ code: "not_person" });
    expect(
      yield* refusal(
        guard["server.banneretUsageGuardResume"]({ accountKey: "a", workspaceId: "w" }),
      ),
    ).toMatchObject({ code: "not_person" });
    // Lease take and memory confirmation.
    const lease = LeaseService.sessionHandlers(
      { sessionId: "s" as never } as never,
      listing([]) as never,
      notPerson,
    );
    expect(
      (yield* refusal(lease["leases.take"]({ choice: { kind: "claim_only" } } as never))).detail,
    ).toContain("Only the person at the app");
    for (const action of [
      "plugins.view",
      "plugins.preview",
      "plugins.signIn",
      "plugins.add",
      "plugins.remove",
    ] as const)
      expect((yield* refusal(lease[action]({} as never))).detail).toContain(
        "Only a person at a confirmed device",
      );
    expect((yield* refusal(lease["memory.confirmProposals"]({} as never))).detail).toContain(
      "Only a person can confirm or change memory",
    );
    for (const enabled of [true, false])
      expect((yield* refusal(lease["memory.setSetting"]({ enabled }))).detail).toContain(
        "Only a person can confirm or change memory",
      );
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("every person-only action is wired to the policy-aware person check", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    // `URL.pathname` is `/D:/...` on Windows, which resolves to `D:\D:\...`.
    const rpc = yield* fs.readFileString(
      NodeURL.fileURLToPath(new URL("./rpc.ts", import.meta.url)),
    );
    expect(rpc).toMatch(/\bconst\s+person\s*=\s*isVerifiedPersonSession\s*\(/);
    for (const factory of [
      "scratchOwnershipRpcHandlers",
      "scratchContinueRpcHandlers",
      "ThreadSettings.rpcHandlers",
      "openItemRpcHandlers",
      "crossWorkspaceRpcHandlers",
      "OrchestratorWatch.rpcHandlers",
      "projectOrchestratorRpcHandlers",
      "UsageGuardService.rpcHandlers",
      "needsResolveRpcHandlers",
      "BanneretRelayFeed.sessionRpcHandlers",
    ])
      expect(rpc).toMatch(new RegExp(`${factory.replace(".", "\\.")}\\(person\\)`));
    expect(rpc).toMatch(/personGatedHandlers\(\s*person,/);
    expect(rpc).toMatch(
      /LeaseService\.sessionHandlers\(\s*session\s*,\s*serverAuth\s*,\s*person\s*\)/,
    );
    // OrchestratorSetup.test.ts exercises the session handler with and without workspace policy.
  }).pipe(Effect.provide(layer)),
);

it.effect("only a person can enter or leave outside sandbox control", () =>
  Effect.gen(function* () {
    const rows = [
      row("person", "desktop-bootstrap", "desktop"),
      row("agent", "one-time-token", "desktop"),
    ];
    const config = yield* ServerConfig.ServerConfig;
    const person = (id: string) =>
      as(id, rows).pipe(Effect.provideService(ServerConfig.ServerConfig, config));
    const setting = (id: string) =>
      personGatedHandlers(person(id))[BANNERET_RELAY_WS_METHODS.sandboxControl];
    const refusal = { code: "not_person" };
    expect(yield* setting("person")({ kind: "read" })).toBe("inside");
    expect(yield* Effect.flip(setting("agent")({ kind: "set", control: "outside" }))).toMatchObject(
      refusal,
    );
    // Nothing saved: the booking is left to the company's default.
    expect(yield* bookingControl(undefined, person("agent"))).toBeUndefined();
    expect(yield* bookingControl("outside", person("person"))).toBe("outside");
    expect(yield* setting("person")({ kind: "read" })).toBe("inside");

    for (const defaultMode of ["inside", "outside"] as const) {
      expect(yield* setting("person")({ kind: "set", control: defaultMode })).toBe(defaultMode);
      expect(yield* bookingControl(undefined, person("agent"))).toBe(defaultMode);
      for (const explicit of ["inside", "outside"] as const) {
        expect(yield* Effect.flip(bookingControl(explicit, person("agent")))).toMatchObject(
          refusal,
        );
      }
    }
    expect(yield* Effect.flip(setting("agent")({ kind: "set", control: "inside" }))).toMatchObject(
      refusal,
    );
    expect(yield* setting("person")({ kind: "set", control: "inside" })).toBe("inside");
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("only a confirmed person can sign a connection proof for an outside sandbox", () =>
  Effect.gen(function* () {
    const rows = [
      row("person", "desktop-bootstrap", "desktop"),
      row("agent", "one-time-token", "desktop"),
    ];
    const config = yield* ServerConfig.ServerConfig;
    const input = { relayOrigin: "https://relay.example.com", id: "booking" };
    const method = BANNERET_RELAY_WS_METHODS.sandboxConnect;
    let lookups = 0;
    let probes = 0;
    const relayStub = {
      connectSandbox: (id: string) =>
        Effect.sync(() => {
          probes++;
          return { bookingId: id, sandboxMachineId: "sandbox" };
        }),
    } satisfies Pick<RelayEnrolment, "connectSandbox">;
    const services = Layer.merge(
      Layer.succeed(Features, { ...Features.defaultValue(), enabled: () => Effect.succeed(true) }),
      Layer.succeed(BanneretEnrolment, {
        ...BanneretEnrolment.defaultValue(),
        relay: () =>
          Effect.sync(() => {
            lookups++;
            return relayStub as unknown as RelayEnrolment;
          }),
      }),
    );
    const handlers = (sessionId: string) =>
      personGatedHandlers(
        as(sessionId, rows).pipe(Effect.provideService(ServerConfig.ServerConfig, config)),
      );
    const test = Effect.gen(function* () {
      expect(yield* Effect.flip(enrolmentHandlers[method](input))).toMatchObject({
        code: "not_person",
      });
      expect(yield* Effect.flip(handlers("agent")[method](input))).toMatchObject({
        code: "not_person",
      });
      expect(lookups).toBe(0);
      expect(probes).toBe(0);
      expect(yield* handlers("person")[method](input)).toEqual({
        bookingId: "booking",
        sandboxMachineId: "sandbox",
      });
      expect(lookups).toBe(1);
      expect(probes).toBe(1);
    });
    yield* test.pipe(Effect.provide(services));
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("a desktop re-registration removes only older, unused localhost attachments", () =>
  Effect.gen(function* () {
    const store = yield* SessionStore;
    const create = (ipAddress: string) =>
      store.issue({
        subject: "one-time-token",
        method: "bearer-access-token",
        client: { label: "Desktop app on this computer", deviceType: "desktop", ipAddress },
      });
    const dead = yield* create("127.0.0.1");
    const active = yield* create("127.0.0.1");
    const remote = yield* create("192.0.2.3");
    const confirmed = yield* create("127.0.0.1");
    yield* updatePersonDevices((state) =>
      Effect.succeed({ next: { ...state, confirmed: [confirmed.sessionId] }, value: undefined }),
    );
    yield* store.markConnected(active.sessionId);
    const fresh = yield* store.issue({
      subject: "desktop-bootstrap",
      method: "bearer-access-token",
      client: { deviceType: "desktop", ipAddress: "127.0.0.1" },
    });
    expect((yield* store.listActive()).map(({ sessionId }) => sessionId).toSorted()).toEqual(
      [active.sessionId, remote.sessionId, confirmed.sessionId, fresh.sessionId].toSorted(),
    );
    expect((yield* store.verify(dead.token).pipe(Effect.result))._tag).toBe("Failure");
  }).pipe(
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(Layer.provideMerge(layer), Layer.provide(NodeCrypto.layer)),
    ),
    withCompanyPolicy,
  ),
);

it.effect(
  "terminal revocation reviews a single fingerprint and filters stale and duplicate pairings",
  () =>
    Effect.gen(function* () {
      const store = yield* SessionStore;
      const issue = (subject = "one-time-token", label?: string) =>
        store.issue({
          subject,
          scopes: [AuthAccessReadScope, AuthAccessWriteScope],
          ttl: Duration.days(30),
          method: "bearer-access-token",
          client: { deviceType: "desktop", ipAddress: "127.0.0.1", ...(label && { label }) },
        });
      const root = yield* issue("administrative-bootstrap");
      const stale = yield* issue();
      const connected = yield* issue();
      yield* store.markConnected(connected.sessionId);
      yield* TestClock.adjust("8 days");
      const fresh = yield* issue();
      const older = yield* issue("one-time-token", "Desktop app on this computer");
      yield* TestClock.adjust(1);
      const newest = yield* issue("one-time-token", "Desktop app on this computer");
      const staleTarget = { kind: "stale" as const };
      const review = yield* reviewDeviceRevocation(staleTarget);
      expect(review.map(({ sessionId }) => sessionId).toSorted()).toEqual(
        [stale.sessionId, older.sessionId].toSorted(),
      );
      expect(
        yield* applyDeviceRevocation(
          staleTarget,
          review.map(({ sessionId }) => sessionId),
        ),
      ).toBe(2);
      const target = { kind: "device" as const, fingerprint: deviceFingerprint(fresh.sessionId) };
      expect((yield* reviewDeviceRevocation(target))[0]?.sessionId).toBe(fresh.sessionId);
      expect(yield* applyDeviceRevocation(target, [fresh.sessionId])).toBe(1);
      expect(
        (yield* applyDeviceRevocation(
          { kind: "device", fingerprint: deviceFingerprint(root.sessionId) },
          [root.sessionId],
        ).pipe(Effect.result))._tag,
      ).toBe("Failure");
      expect((yield* store.listActive()).map(({ sessionId }) => sessionId).toSorted()).toEqual(
        [root.sessionId, newest.sessionId, connected.sessionId].toSorted(),
      );
    }).pipe(
      Effect.provide(
        EnvironmentAuth.layerRuntime.pipe(
          Layer.provideMerge(layer),
          Layer.provide(NodeCrypto.layer),
        ),
      ),
      withCompanyPolicy,
    ),
);

it.effect("an existing pending pairing needs no challenge or confirmation notice by default", () =>
  Effect.gen(function* () {
    const sessionId = "pending-device";
    const paired = row(sessionId, "one-time-token", "phone");
    yield* beginAdditionalDevice(Effect.succeed([paired]), deviceFingerprint(sessionId));
    expect(
      yield* firstDeviceChanges(caller(sessionId), listing([paired])).pipe(Stream.runHead),
    ).toMatchObject({
      _tag: "Some",
      value: { firstDeviceAvailable: false, confirmedAt: null, challenge: null },
    });
    const states = yield* call(devices(sessionId, [paired]), { action: "list" });
    expect(states).toMatchObject({
      canConfirm: true,
      firstDeviceAvailable: false,
      firstDeviceCode: null,
      unconfirmed: 0,
    });
    expect(yield* as(sessionId, [paired])).toBe(true);
    expect(yield* as(sessionId, [row(sessionId, "one-time-token", "bot")])).toBe(false);
  }).pipe(Effect.provide(layer)),
);
