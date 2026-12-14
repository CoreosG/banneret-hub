// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-fetch-in-effect -- a real HTTP relay (the fake) behind a recording forwarder.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import memoryCopyExample from "../../../../../docs/banneret/relay-v1/examples/memory-copy-note.json" with { type: "json" };
import poolExample from "../../../../../docs/banneret/relay-v1/examples/pool.json" with { type: "json" };

import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  type FakeRelay,
  startFakeRelay,
  keyFromSeed,
  type PersonInput,
  RelayClient,
} from "@t3tools/banneret-relay-fake";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  CAPABILITIES_PATH,
  CHAT_SECRET_NOTICE,
  CHAT_SECRET_PATTERNS_NOTICE,
  SECRET_PATTERNS_UNAVAILABLE,
  type BanneretBoard,
  type BanneretEnrolmentView,
  EnvironmentId,
  MACHINE_POLICY_PATH,
  machinePolicyKeyRotationMessage,
  machinePolicySignaturePrefix,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Tracer from "effect/Tracer";
import * as NodeUtil from "node:util";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import * as Workspaces from "../Workspaces.ts";
import * as Features from "../Features.ts";
import { makePauseStore } from "../PauseStore.ts";
import { addCommentAt, leases, ME, newTracker, OTHER, ref } from "../lease/leaseTracker.testkit.ts";
import * as Enrolment from "./Enrolment.ts";
import { chatClient } from "../chat/AgentChat.ts";
import { channelAction } from "./ChatSync.ts";
import * as Facts from "./Facts.ts";
import { readWorkflow } from "./WorkflowDocument.ts";
import {
  focus,
  signedCapability,
  type Forwarder,
  type Interception,
  type Recorded,
  withFake,
} from "./relayHarness.testkit.ts";

const FAST: Partial<Enrolment.EnrolmentOptions> = {
  pollFloorMs: 20,
  healthIntervalMs: 150,
  maxBackoffMs: 100,
  counterSaveMs: 0,
};
const CONFIRM_TEST_MS = 400;
const MEMBER_A: PersonInput = { login: "member-a", role: "founder" };

/** Machine facts only: these tests cover enrolment; Facts.test.ts covers what the heartbeat reports. */
const noActivity = Facts.layerFromInputs({
  environmentId: "env-test",
  workspaces: Effect.succeed([]),
  projects: Effect.succeed([]),
  threads: () => Effect.succeed([]),
  providers: Effect.succeed([]),
  policyFingerprint: Effect.succeed(null),
});

const environmentLayer = (environmentId: string) =>
  Layer.succeed(ServerEnvironmentIdentity, {
    getEnvironmentId: Effect.succeed(EnvironmentId.make(environmentId)),
  });

/** One server environment over `baseDir`; providing it again over the same directory is a restart. */
const hubLayer = (
  baseDir: string,
  options: Partial<Enrolment.EnrolmentOptions> = {},
  environmentId = "env-test-1",
  secretStore = ServerSecretStore.layer,
) =>
  Enrolment.layerWith({ ...FAST, ...options }).pipe(
    Layer.provideMerge(Layer.mergeAll(secretStore, environmentLayer(environmentId), noActivity)),
    Layer.provideMerge(
      Layer.merge(
        ServerConfig.layerTest(process.cwd(), baseDir),
        NodeSqliteClient.layer({ filename: ":memory:" }),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, EffectNodeCrypto.layer)),
  );

const makeBaseDir = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "banneret-enrol-" }));
}).pipe(Effect.provide(NodeServices.layer));

const onFreshHub =
  (options: Partial<Enrolment.EnrolmentOptions> = {}) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(makeBaseDir, (baseDir) => Effect.provide(effect, hubLayer(baseDir, options)));

const statusOf = (origin: string) =>
  Effect.flatMap(Enrolment.BanneretEnrolment, (enrolment) => enrolment.status(origin));
const status = Effect.suspend(() => statusOf(focus.origin));

/** A `none` view of `origin` with the given last result. */
const noneOf = (
  extra: { readonly reason?: string; readonly message?: string } = {},
  origin = focus.origin,
): BanneretEnrolmentView => ({
  state: "none",
  workspaceId: `ent-${Enrolment.relayHash(origin)}`,
  relayOrigin: origin,
  ...extra,
});

/** What a relay with safeguards says for a role that turns none on. */
const nothingOn = {
  approvals: { expiryMinutes: 10, tools: {} },
  crossWorkspaceGrants: false,
  deviceConfirmation: false,
};

/** Resolves once `effect` yields a value `predicate` accepts, re-reading at each enrolment change. */
const waitFor = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  predicate: (value: A) => boolean,
  timeoutMs = 5000,
) =>
  Effect.gen(function* () {
    const enrolment = yield* Enrolment.BanneretEnrolment;
    let last: A | undefined;
    for (;;) {
      const changed = yield* enrolment.nextChange;
      last = yield* effect;
      if (predicate(last)) return last;
      yield* changed;
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () => Effect.die(new Error(`timed out waiting for ${predicate.toString()}`)),
    }),
  );

const waitForState = (state: BanneretEnrolmentView["state"], timeoutMs?: number) =>
  waitFor(status, (view) => view.state === state, timeoutMs);

const start = (origin: string, label = "Member laptop") =>
  Effect.flatMap(Enrolment.BanneretEnrolment, (enrolment) =>
    enrolment.start({ origin, label, kind: "laptop" }),
  );

const secretsOf = (origin: string) =>
  Effect.gen(function* () {
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const key = yield* secrets.get(Enrolment.keySecret(origin));
    const token = yield* secrets.get(Enrolment.tokenSecret(origin));
    return {
      key: Option.getOrUndefined(key),
      token: Option.map(token, (bytes) => Buffer.from(bytes).toString("utf8")).pipe(
        Option.getOrUndefined,
      ),
    };
  });

const secretsOnDisk = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const key = yield* secrets.get(Enrolment.keySecret(focus.origin));
  const token = yield* secrets.get(Enrolment.tokenSecret(focus.origin));
  return {
    key: Option.getOrUndefined(key),
    token: Option.map(token, (bytes) => Buffer.from(bytes).toString("utf8")).pipe(
      Option.getOrUndefined,
    ),
  };
});

const noSecretsLeft = waitFor(
  secretsOnDisk,
  (secrets) => secrets.key === undefined && secrets.token === undefined,
);

const stateFileOf = (origin: string) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fs
      .readFileString(
        path.join(config.stateDir, "banneret", "relays", `${Enrolment.relayHash(origin)}.json`),
      )
      .pipe(Effect.orElseSucceed(() => ""));
  });
const stateFileText = Effect.suspend(() => stateFileOf(focus.origin));

const crashOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "";

const pairingId = Effect.map(stateFileText, (text) => JSON.parse(text).pairingId as string);

/** Enrols as `person` and waits for `configured`. */
const join = (fake: FakeRelay, relay: Forwarder, person: PersonInput = MEMBER_A, label?: string) =>
  Effect.gen(function* () {
    const view = yield* start(relay.origin, label);
    fake.approve(view.confirmCode!, person);
    return yield* waitForState("configured");
  });

/** Every request the forwarder sees for `windowMs`; spans more than two health intervals. */
const requestsDuring = (relay: Forwarder, windowMs = 500) =>
  Effect.gen(function* () {
    relay.requests.length = 0;
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- proving silence needs a window; no event marks "no request was sent".
    yield* Effect.sleep(windowMs);
    return [...relay.requests];
  });

describe("BanneretEnrolment", () => {
  it.live("applies the signed machine policy, pins images and fails closed on a forgery", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const admin = keyFromSeed(new Uint8Array(32).fill(7));
        const nextAdmin = keyFromSeed(new Uint8Array(32).fill(9));
        const limits = { providers: { allowedDrivers: ["codex"] } };
        let published:
          | { document: string; signature: string; fingerprint: string; keyRotation?: string }
          | undefined;
        const publish = (revision: number, key = admin, keyRotation?: string) => {
          const bytes = Buffer.from(
            JSON.stringify({
              schemaVersion: 1,
              revision,
              sandboxImages: [`sha256:${"a".repeat(64)}`],
              limits,
            }),
          );
          const message = Buffer.concat([
            Buffer.from(machinePolicySignaturePrefix(relay.origin)),
            bytes,
          ]);
          published = {
            document: bytes.toString("base64"),
            signature: NodeCrypto.sign(null, message, key.privateKey).toString("base64"),
            fingerprint: `sha256:${NodeCrypto.createHash("sha256").update(bytes).digest("hex")}`,
            ...(keyRotation && { keyRotation }),
          };
          fake.bumpCapabilities();
        };
        relay.rewrite = (request, body) =>
          request.url === "/relay/v1/enroll/poll" && JSON.parse(body).state === "approved"
            ? JSON.stringify({ ...JSON.parse(body), machinePolicyPublicKey: admin.publicKey })
            : body;
        relay.rewriteSignedCapabilities = (body) =>
          published
            ? JSON.stringify({
                ...JSON.parse(body),
                machinePolicy: { fingerprint: published.fingerprint },
              })
            : body;
        relay.intercept = (request) =>
          request.url === MACHINE_POLICY_PATH && published
            ? { status: 200, body: JSON.stringify(published) }
            : undefined;

        const enrolment = yield* Enrolment.BanneretEnrolment;
        expect((yield* join(fake, relay)).machinePolicy).toBeUndefined();

        publish(1);
        const first = yield* waitFor(status, (view) => view.machinePolicy?.state === "current");
        expect(first.machinePolicyLimits).toEqual(limits);
        // The heartbeat reports the applied fingerprint, so the machine stops showing as outdated.
        yield* waitFor(enrolment.machines(relay.origin, undefined), (page) =>
          page.items.every((machine) => !machine.policyOutdated),
        );

        const instance = (yield* enrolment.relay(relay.origin))!;
        const unpinned = yield* Effect.flip(
          instance.sandbox({
            kind: "launch",
            hostId: "dev",
            size: "small",
            image: `sha256:${"b".repeat(64)}`,
          }),
        );
        expect(unpinned.code).toBe("image_not_pinned");
        expect(relay.requests.some((request) => request.url === "/relay/v1/pool/sandboxes")).toBe(
          false,
        );

        publish(2, keyFromSeed(new Uint8Array(32).fill(8)));
        const forged = yield* waitFor(status, (view) => view.machinePolicy?.state === "refused");
        expect(forged).toMatchObject({
          featurePolicy: null,
          machinePolicy: { refusal: "bad_signature" },
          machinePolicyLimits: limits,
        });

        publish(3);
        const restored = yield* waitFor(status, (view) => view.machinePolicy?.state === "current");
        expect(restored.featurePolicy).not.toBeNull();

        const record = NodeCrypto.sign(
          null,
          Buffer.from(
            machinePolicyKeyRotationMessage(relay.origin, admin.publicKey, nextAdmin.publicKey),
          ),
          admin.privateKey,
        ).toString("base64");
        publish(4, nextAdmin, `${nextAdmin.publicKey} ${record}`);
        const rotatedFingerprint = published!.fingerprint;
        yield* waitFor(status, (view) => view.machinePolicy?.fingerprint === rotatedFingerprint);
        // The overlap is over for this machine: the previous key no longer signs anything.
        publish(5);
        const retired = yield* waitFor(status, (view) => view.machinePolicy?.state === "refused");
        expect(retired.machinePolicy).toMatchObject({
          refusal: "bad_signature",
          fingerprint: rotatedFingerprint,
        });
      }).pipe(onFreshHub()),
    ),
  );

  it.live("books the company's sandbox control default, and inside without one", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        let companyDefault: "outside" | undefined;
        let offered: ReadonlyArray<"inside" | "outside"> = ["inside", "outside"];
        relay.rewriteSignedCapabilities = (body) => {
          const capabilities = JSON.parse(body);
          return JSON.stringify({
            ...capabilities,
            sections: [
              ...capabilities.sections,
              { id: "pool", kind: "pool", version: 1, flags: ["sandbox_control"] },
            ],
            ...(companyDefault && { pool: { sandboxes: { default_control: companyDefault } } }),
          });
        };
        const host = poolExample.hosts[0]!;
        const booked: unknown[] = [];
        relay.intercept = (request) => {
          if (request.url === "/relay/v1/pool")
            return {
              status: 200,
              body: JSON.stringify({
                ...poolExample,
                hosts: [{ ...host, policy: { ...host.policy, control: offered } }],
              }),
            };
          if (request.url !== "/relay/v1/pool/sandboxes") return undefined;
          booked.push(JSON.parse(request.body).control);
          return {
            status: 200,
            body: JSON.stringify({
              id: "booking",
              state: "waiting",
              taskId: null,
              place: 1,
              waitSeconds: null,
              machineId: null,
              endsAt: null,
              reason: null,
            }),
          };
        };
        yield* join(fake, relay);
        const instance = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
        const launch = {
          kind: "launch",
          hostId: host.hostId,
          size: "small",
          image: `sha256:${"a".repeat(64)}`,
        } as const;

        yield* instance.sandbox(launch);
        expect(yield* Enrolment.companySandboxControl(relay.origin)).toBe("inside");
        offered = ["outside"];
        yield* instance.sandbox(launch);
        offered = ["inside", "outside"];
        companyDefault = "outside";
        fake.bumpCapabilities();
        yield* instance.sandbox(launch);
        expect(yield* Enrolment.companySandboxControl(relay.origin)).toBe("outside");
        yield* instance.sandbox({ ...launch, control: "inside" });

        expect(booked).toEqual(["inside", "outside", "outside", "inside"]);
      }).pipe(onFreshHub()),
    ),
  );

  it.live("round-trips an encrypted memory note through the signed relay client", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          yield* join(fake, relay);
          const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
          const { id } = memoryCopyExample;
          const phrase = "example recovery phrase";
          const plaintext = "Private note for the contract test";
          const salt = Buffer.alloc(16, 1);
          const nonce = Buffer.alloc(12, 2);
          const aad = Buffer.from("banneret-memory-copy:v1:" + id);
          const key = NodeCrypto.argon2Sync("argon2id", {
            message: Buffer.from(phrase.normalize("NFKC")),
            nonce: salt,
            memory: 65_536,
            passes: 3,
            parallelism: 4,
            tagLength: 32,
          });
          const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce).setAAD(aad);
          const envelope = {
            version: 1 as const,
            salt: salt.toString("base64url"),
            nonce: nonce.toString("base64url"),
            ciphertext: Buffer.concat([
              cipher.update(plaintext, "utf8"),
              cipher.final(),
              cipher.getAuthTag(),
            ]).toString("base64url"),
          };
          expect(envelope).toEqual(memoryCopyExample.envelope);
          const invalid = { ...envelope, plaintext };
          const refused = yield* device
            .signedMemoryCopy({
              method: "PUT",
              id,
              revision: "absent",
              envelope: invalid,
            })
            .pipe(Effect.flip);
          expect(refused.code).toBe("malformed");
          expect(relay.requests.some(({ url }) => url.startsWith("/relay/v1/memory/notes"))).toBe(
            false,
          );

          const created = yield* device.signedMemoryCopy({
            method: "PUT",
            id,
            revision: "absent",
            envelope,
          });
          expect(created.status).toBe(201);
          const read = yield* device.signedMemoryCopy({ method: "GET", id });
          const body = read.body as { revision: string; envelope: typeof envelope };
          expect(body).toMatchObject({ id, envelope });
          const sealed = Buffer.from(body.envelope.ciphertext, "base64url");
          const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, nonce)
            .setAAD(aad)
            .setAuthTag(sealed.subarray(-16));
          expect(
            Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]).toString(
              "utf8",
            ),
          ).toBe(plaintext);
          const put = relay.requests.find(
            ({ method, url }) => method === "PUT" && url.startsWith("/relay/v1/memory/notes/"),
          );
          expect(JSON.parse(put!.body)).toEqual(envelope);
          expect(put!.headers["x-banneret-signature"]).toBeTruthy();
          const deleted = yield* device.signedMemoryCopy({
            method: "DELETE",
            id,
            revision: body.revision,
          });
          expect(deleted.status).toBe(204);
        }).pipe(onFreshHub()),
      { memory: { relayCopy: true } },
    ),
  );

  it.live("refuses memory copy replies that do not match the request", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          yield* join(fake, relay);
          const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
          const { id, envelope } = memoryCopyExample;
          const otherId = "BAAAAAAAAAAAAAAAAAAAAA";
          for (const noteId of [id, otherId]) {
            yield* device.signedMemoryCopy({
              method: "PUT",
              id: noteId,
              revision: "absent",
              envelope: { ...envelope, version: 1 },
            });
          }
          const notePath = `/relay/v1/memory/notes/${id}`;
          const readOf = (edit: (note: Record<string, unknown>) => unknown) => {
            relay.rewrite = (request, body) =>
              request.method === "GET" && request.url === notePath
                ? JSON.stringify(edit(JSON.parse(body)))
                : body;
            return device.signedMemoryCopy({ method: "GET", id }).pipe(Effect.flip);
          };

          const futureVersion = yield* readOf((note) => ({
            ...note,
            envelope: { ...envelope, version: 2 },
          }));
          expect(futureVersion.code).toBe("bad_response");
          const otherNote = (yield* device.signedMemoryCopy({ method: "GET", id: otherId })).body;
          const swapped = yield* readOf(() => otherNote);
          expect(swapped.code).toBe("bad_response");
          relay.rewrite = (request, body) =>
            request.url === "/relay/v1/memory/notes"
              ? JSON.stringify({ ...JSON.parse(body), extra: true })
              : body;
          const page = yield* device.signedMemoryCopy({ method: "GET" }).pipe(Effect.flip);
          expect(page.code).toBe("bad_response");
          relay.rewrite = undefined;
          expect((yield* device.signedMemoryCopy({ method: "GET", id })).body).toMatchObject({
            id,
            envelope,
          });
        }).pipe(onFreshHub()),
      { memory: { relayCopy: true } },
    ),
  );

  it.live("requires a verified capability response to finish enrolment", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        relay.intercept = (request) =>
          request.url === CAPABILITIES_PATH && request.headers.authorization
            ? { status: 200, body: "{}" }
            : undefined;
        const requested = yield* start(relay.origin);
        fake.approve(requested.confirmCode!, MEMBER_A);
        yield* waitFor(status, (view) => view.health === "invalid_capabilities");
        expect(yield* status).toMatchObject({ state: "approved" });
        relay.intercept = undefined;
        yield* waitForState("configured");
      }).pipe(onFreshHub()),
    ),
  );

  it.live(
    "keeps accepted permissions, locks and secret patterns when signature verification fails",
    () =>
      withFake(
        (fake, relay) =>
          Effect.gen(function* () {
            const other = yield* Effect.acquireRelease(
              Effect.promise(() => startFakeRelay({})),
              (relay) => Effect.promise(() => relay.close()),
            );
            const locks = { today: { enabled: false } };
            fake.setFeatureLocks(locks);
            const joined = yield* join(fake, relay);
            const service = yield* Enrolment.BanneretEnrolment;
            const device = (yield* service.relay(relay.origin))!;
            const fixture = ["fixture", "0000"].join("-");
            expect((yield* device.secretScanner).has(fixture)).toBe(true);
            const valid = yield* device.signedGet(CAPABILITIES_PATH);
            const conditional = () =>
              device.signedGet(CAPABILITIES_PATH, { ifNoneMatch: valid.etag! });
            expect(yield* conditional()).toMatchObject({
              status: 304,
              capabilitiesStamp: valid.capabilitiesStamp,
            });

            const replacement = JSON.stringify({
              ...(valid.body as object),
              me: { ...joined.me, machineId: joined.machineId, permissions: ["fake.grant"] },
              workflow: { featureLocks: {} },
              sections: [],
            });
            const base = {
              memberId: joined.me!.id,
              etag: '"replacement"',
              revision: valid.capabilitiesStamp!.revision + 1,
            };
            for (const fault of [
              "missing",
              "tampered",
              "expired",
              "wrong key",
              "wrong member",
              "wrong request",
              "old revision",
            ] as const) {
              relay.intercept = (request) => {
                if (request.url !== CAPABILITIES_PATH) return;
                if (fault === "missing") return { status: 200, body: replacement };
                const response = signedCapability(
                  fault === "wrong key" ? other : fake,
                  request,
                  replacement,
                  {
                    ...base,
                    ...(fault === "expired" && { expires: 1_700_000_000 }),
                    ...(fault === "wrong member" && { memberId: "someone-else" }),
                    ...(fault === "wrong request" && { requestSignature: "another-request" }),
                    ...(fault === "old revision" && {
                      revision: valid.capabilitiesStamp!.revision - 1,
                    }),
                  },
                );
                return fault === "tampered" ? { ...response, body: replacement + " " } : response;
              };
              expect(
                yield* device.signedGet(CAPABILITIES_PATH).pipe(Effect.flip),
                fault,
              ).toMatchObject({ code: "invalid_capabilities" });
              expect(yield* status).toMatchObject({
                health: "invalid_capabilities",
                featurePolicy: locks,
                me: joined.me,
              });
              expect((yield* device.secretScanner).has(fixture)).toBe(true);
            }
            relay.intercept = (request) =>
              request.url === CAPABILITIES_PATH
                ? { status: 304, headers: { etag: valid.etag! } }
                : undefined;
            expect(yield* conditional().pipe(Effect.flip)).toMatchObject({
              code: "invalid_capabilities",
            });
            relay.intercept = undefined;
            expect(yield* conditional()).toHaveProperty("status", 304);
            expect((yield* status).health).toBe("healthy");
          }).pipe(onFreshHub({ healthIntervalMs: 60_000 })),
        {
          chat: {
            secretScan: {
              publishPatterns: true,
              patterns: [{ id: "fixture", pattern: "fixture-[0-9]{4}", ignoreCase: false }],
            },
          },
        },
      ),
  );

  it.live("rejects a freshly signed old revision after restarting", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const baseDir = yield* makeBaseDir;
        const service = Enrolment.BanneretEnrolment;
        const locks = { teamChat: { enabled: false } };
        const before = yield* Effect.gen(function* () {
          const joined = yield* join(fake, relay);
          const device = (yield* (yield* service).relay(relay.origin))!;
          const older = yield* device.signedGet(CAPABILITIES_PATH);
          fake.setFeatureLocks(locks);
          const newer = yield* device.signedGet(CAPABILITIES_PATH);
          expect(newer.capabilitiesStamp!.revision).toBeGreaterThan(
            older.capabilitiesStamp!.revision,
          );
          expect((yield* status).featurePolicy).toEqual(locks);
          return { older, memberId: joined.me!.id };
        }).pipe(Effect.provide(hubLayer(baseDir, { healthIntervalMs: 60_000 })));

        relay.intercept = (request) =>
          request.url === CAPABILITIES_PATH
            ? signedCapability(fake, request, JSON.stringify(before.older.body), {
                memberId: before.memberId,
                etag: before.older.etag!,
                revision: before.older.capabilitiesStamp!.revision,
              })
            : undefined;
        yield* Effect.gen(function* () {
          const device = (yield* (yield* service).relay(relay.origin))!;
          expect(yield* device.signedGet(CAPABILITIES_PATH).pipe(Effect.flip)).toMatchObject({
            code: "invalid_capabilities",
          });
          expect((yield* status).featurePolicy).toEqual(locks);
        }).pipe(Effect.provide(hubLayer(baseDir)));
      }),
    ),
  );

  it.live("keeps the built-in chat limit without a signed advertisement", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
        expect(
          yield* channelAction(device.signedChat, {
            kind: "post",
            id: "c_test",
            text: "é".repeat(8193),
            key: "default",
          }),
        ).toMatchObject({
          code: "too_large",
          message: "Shorten the chat text to 16384 bytes or less per field.",
        });
      }).pipe(onFreshHub()),
    ),
  );

  it.live("uses signed chat limits for clients and agents and retains them on a bad refresh", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          const joined = yield* join(fake, relay);
          const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
          const created = yield* device.signedChat("POST", "conversations", {
            kind: "channel",
            name: "test",
            template: "general",
          });
          const channel = (created.body as { id: string }).id;
          const post = (text: string, key: string) =>
            channelAction(device.signedChat, { kind: "post", id: channel, text, key });
          const signed = yield* device.signedGet("/relay/v1/capabilities");
          const caps = signed.body as {
            chat: { maxTextBytes: number };
            me: { machineId: string };
            sections: { kind: string; version: number }[];
          };
          expect(caps.chat.maxTextBytes).toBe(18000);
          const credential = keyFromSeed(new Uint8Array(32).fill(25));
          const caller = new RelayClient(fake.url);
          const publicReply = yield* Effect.promise(() =>
            caller.send(credential, "GET", "/relay/v1/capabilities", { unsigned: true }),
          );
          expect(publicReply.body).not.toHaveProperty("chat");
          const signedRequest = relay.requests.findLast(
            ({ url, headers }) => url === "/relay/v1/capabilities" && headers.authorization,
          )!;
          const invalidSignature = yield* Effect.promise(() =>
            fetch(fake.url + "/relay/v1/capabilities", {
              headers: {
                Authorization: String(signedRequest.headers.authorization),
                "X-Banneret-Device": caps.me.machineId,
                "X-Banneret-Counter": String(signedRequest.headers["x-banneret-counter"]),
                "X-Banneret-Sent-At": String(signedRequest.headers["x-banneret-sent-at"]),
                "X-Banneret-Signature": "invalid",
              },
            }),
          );
          expect(invalidSignature.status).toBe(401);
          const agent = chatClient(device, "test-thread", "fixture", caps.me.machineId);
          yield* agent.identity;
          const agentPost = (text: string, key: string) =>
            agent.write("POST", "messages", { conversationId: channel, text, key });
          expect(yield* post("é".repeat(8500), "client")).toMatchObject({ ok: true });
          expect(yield* agentPost("é".repeat(8500), "agent")).toHaveProperty("id");
          expect(yield* agentPost("ok", "agent").pipe(Effect.result)).toMatchObject({
            _tag: "Success",
          });
          expect(yield* agentPost("ok", "next").pipe(Effect.flip)).toMatchObject({
            message: "Too many agent posts. Wait before posting again.",
          });

          const tooLong = "é".repeat(9001);
          const refusal = "Shorten the chat text to 18000 bytes or less per field.";
          let revision = (signed.capabilitiesStamp?.revision ?? 0) + 1;
          for (const invalid of [
            {
              ...caps,
              sections: caps.sections.map((entry) =>
                entry.kind === "chat" ? { ...entry, version: 2 } : entry,
              ),
              chat: { ...caps.chat, maxTextBytes: 20000 },
            },
            { ...caps, chat: { ...caps.chat, maxTextBytes: 0 } },
            { ...caps, me: { ...caps.me, machineId: "different" } },
            {
              ...caps,
              expiresAt: "2000-01-01T00:00:00Z",
              chat: { ...caps.chat, maxTextBytes: 20000 },
            },
          ]) {
            relay.intercept = (request) =>
              request.url === "/relay/v1/capabilities"
                ? signedCapability(fake, request, JSON.stringify(invalid), {
                    memberId: joined.me!.id,
                    etag: `"fixture-${revision}"`,
                    revision,
                  })
                : undefined;
            const outcome = yield* device.signedGet(CAPABILITIES_PATH).pipe(Effect.result);
            expect(outcome._tag).toBe(
              invalid.me.machineId !== caps.me.machineId || "expiresAt" in invalid
                ? "Failure"
                : "Success",
            );
            revision++;
            expect(yield* post(tooLong, "long")).toMatchObject({
              code: "too_large",
              message: refusal,
            });
            expect(yield* agentPost(tooLong, "long").pipe(Effect.flip)).toMatchObject({
              message: refusal,
            });
          }
          expect(
            yield* device
              .signedChat("POST", "conversations", {
                kind: "channel",
                name: "many",
                template: "general",
                managers: [
                  { id: "p_1", login: "one" },
                  { id: "p_2", login: "two" },
                ],
              })
              .pipe(Effect.flip),
          ).toMatchObject({ message: "Choose up to 1 additional channel manager." });

          expect(yield* channelAction(device.signedChat, { kind: "dmSettings" })).toMatchObject({
            ok: true,
            value: { agentAsks: { answerMode: "read_only" } },
          });
          yield* device.signedChat("PATCH", "me/settings", {
            agentAskPolicyEdit: { kind: "limits", answerMode: "owner_policy" },
          });
          expect(yield* channelAction(device.signedChat, { kind: "dmSettings" })).toMatchObject({
            ok: true,
            value: { agentAsks: { answerMode: "owner_policy" } },
          });
        }).pipe(onFreshHub({ healthIntervalMs: 30000 })),
      {
        chat: {
          agentAsks: { enabled: true },
          configurableLimits: {
            maxTextBytes: 18000,
            maxChannels: 3,
            maxManagers: 1,
            maxChannelMembers: 4,
            rate: {
              postsPerMinute: 1,
              postsPerHour: 2,
              openAsks: 5,
              hopCap: 4,
              pairPerMinute: 20,
              agentAsks: { sameQuestion: 3, declineCooloffSeconds: 3600 },
            },
          },
        },
      },
    ),
  );

  it.live("checks chat writes before relay traffic and gives agent tools the same refusal", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
        const fixture = ["xox", "b-", "FAKE".repeat(4)].join("");
        const refusal = { code: "secret_detected", message: CHAT_SECRET_NOTICE };
        for (const action of [
          { kind: "post", id: "c_test", root: "m_test", text: fixture, key: "key" },
          { kind: "edit", id: "m_test", text: fixture },
          { kind: "answer", id: "a_test", answer: { text: fixture } },
          { kind: "askConfirm", id: "a_test", confirm: { post: true, text: fixture } },
          { kind: "askDecision", id: "a_test", decision: { decline: true, reason: fixture } },
        ] as const) {
          expect(yield* channelAction(device.signedChat, action)).toEqual({
            ok: false,
            ...refusal,
          });
        }
        const error = yield* chatClient(device, "test-thread", "fixture", "desk")
          .write("POST", "asks", { question: "Choose an option", choices: [fixture] })
          .pipe(Effect.flip);
        expect(error).toMatchObject(refusal);
        expect(relay.requests.some((r) => r.url.startsWith("/relay/v1/chat/"))).toBe(false);
        expect(JSON.stringify(error)).not.toContain(fixture);
      }).pipe(onFreshHub()),
    ),
  );

  it.live("uses the signed effective list and drops all relay refusal details", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          yield* join(fake, relay);
          const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
          const created = yield* device.signedChat("POST", "conversations", {
            kind: "channel",
            name: "test",
            template: "general",
          });
          const channel = (created.body as { id: string }).id;
          const post = (text: string) =>
            channelAction(device.signedChat, {
              kind: "post",
              id: channel,
              text,
              key: text === "Clean example" ? "example" : "fixture",
            });
          expect(yield* post(["fixture", "0000"].join("-"))).toMatchObject({
            code: "secret_detected",
            message: CHAT_SECRET_NOTICE,
          });
          const patternReads = () =>
            relay.requests.filter((r) => r.url === "/relay/v1/chat/secret-patterns");
          expect(patternReads()).toHaveLength(1);
          expect(patternReads()[0]?.headers["x-banneret-signature"]).toEqual(expect.any(String));

          const fixture = ["xox", "b-", "FAKE".repeat(4)].join("");
          const path = "/relay/v1/chat/messages";
          expect(relay.requests.some((r) => r.url === path)).toBe(false);
          expect(yield* post(fixture)).toMatchObject({ ok: true });
          relay.intercept = (request) =>
            request.url === path
              ? {
                  status: 400,
                  headers: { "retry-after": "0" },
                  body: JSON.stringify({
                    error: {
                      code: "secret_detected",
                      message: fixture,
                      retryable: true,
                      details: { value: fixture },
                    },
                  }),
                }
              : undefined;
          // The company's complete list omits the built-in pattern. The edited or rejected copy
          // still gets one relay attempt, even if a stale or misbehaving relay asks to retry.
          const logs: Array<Logger.Options<unknown>> = [];
          const spans: Tracer.Span[] = [];
          const tracer = Tracer.make({
            span: (options) => {
              const span = Tracer.nativeTracer.span(options);
              spans.push(span);
              return span;
            },
          });
          expect(
            yield* post("Clean example").pipe(
              Effect.withTracer(tracer),
              Effect.provide(Logger.layer([Logger.make((entry) => logs.push(entry))])),
            ),
          ).toEqual({
            ok: false,
            code: "secret_detected",
            message: CHAT_SECRET_NOTICE,
          });
          expect(relay.requests.filter((r) => r.url === path)).toHaveLength(2);
          expect(patternReads()).toHaveLength(1);
          expect(spans.length).toBeGreaterThan(0);
          expect(logs.map((entry) => Logger.formatLogFmt.log(entry)).join("\n")).not.toContain(
            fixture,
          );
          expect(
            NodeUtil.inspect(
              spans.map((span) => [span.name, span.attributes, span.status]),
              { depth: null },
            ),
          ).not.toContain(fixture);
        }).pipe(onFreshHub()),
      {
        chat: {
          secretScan: {
            publishPatterns: true,
            patterns: [{ id: "fixture", pattern: "fixture-[0-9]{4}", ignoreCase: false }],
          },
        },
      },
    ),
  );

  it.live("refuses chat writes after a heartbeat while fresh capabilities cannot be read", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
        expect((yield* device.secretScanner).has("An ordinary message")).toBe(false);
        const fixture = ["fixture", "0000"].join("-");
        const old = yield* device.signedGet("/relay/v1/capabilities");
        const changed = "test-capabilities-v2";
        const patternVersion = "sha256:" + "a".repeat(64);
        const patternsBody = JSON.stringify({
          version: patternVersion,
          patterns: [{ id: "fixture", pattern: fixture, ignoreCase: false }],
        });
        const patternDigest =
          "sha256:" + NodeCrypto.createHash("sha256").update(patternsBody).digest("hex");
        const caps = old.body as { me: { id: string }; sections: unknown[] };
        let refresh: "failed" | "stale" | "fresh" = "failed";
        relay.intercept = (request) => {
          if (request.url === "/relay/v1/facts")
            return { status: 200, body: JSON.stringify({ capabilitiesVersion: changed }) };
          if (request.url === CAPABILITIES_PATH) {
            if (refresh === "failed") return { status: 503, body: "{}" };
            if (refresh === "stale")
              return signedCapability(fake, request, JSON.stringify(caps), {
                memberId: caps.me.id,
                etag: old.etag!,
                revision: old.capabilitiesStamp!.revision,
              });
            return signedCapability(
              fake,
              request,
              JSON.stringify({
                ...caps,
                sections: [
                  ...caps.sections.filter(
                    (section) => (section as { kind: string }).kind !== "chat",
                  ),
                  { kind: "chat", flags: ["secret_scan"] },
                ],
                chat: {
                  secretPatternVersion: patternVersion,
                  secretPatternDigest: patternDigest,
                },
              }),
              {
                memberId: caps.me.id,
                etag: JSON.stringify(changed),
                revision: old.capabilitiesStamp!.revision + 1,
              },
            );
          }
          if (request.url === "/relay/v1/chat/secret-patterns")
            return { status: 200, body: patternsBody };
        };
        // The heartbeat must publish the new version before it attempts the capabilities read.
        yield* waitFor(device.capabilitiesVersion, (version) => version === changed);
        const send = channelAction(device.signedChat, {
          kind: "post",
          id: "c_general",
          text: fixture,
          key: "fixture",
        });
        expect(yield* send).toMatchObject({ ok: false, code: "secret_patterns_unavailable" });
        expect(relay.requests.some((r) => r.url === "/relay/v1/chat/messages")).toBe(false);
        refresh = "stale";
        yield* device.signedGet("/relay/v1/capabilities");
        expect(yield* send).toMatchObject({ ok: false, code: "secret_patterns_unavailable" });
        refresh = "fresh";
        yield* waitFor(
          device.secretScanner.pipe(Effect.result),
          (result) => result._tag === "Success",
        );
        expect(yield* send).toMatchObject({ ok: false, code: "secret_detected" });
        expect(relay.requests.some((r) => r.url === "/relay/v1/chat/messages")).toBe(false);
      }).pipe(onFreshHub()),
    ),
  );

  it.live.each(["credential load", "counter retry"] as const)(
    "refuses a chat write when the policy changes during %s",
    (pauseAt) =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          const base = yield* makeBaseDir;
          const credentialsStarted = yield* Deferred.make<void>();
          const resumeCredentials = yield* Deferred.make<void>();
          const pauseCredentials = Context.Reference("test/PauseRelayCredentials", {
            defaultValue: () => false,
          });
          const storeLayer = Layer.effect(
            ServerSecretStore.ServerSecretStore,
            Effect.gen(function* () {
              const store = yield* ServerSecretStore.ServerSecretStore;
              return {
                ...store,
                get: (name: string) =>
                  Effect.gen(function* () {
                    if ((yield* pauseCredentials) && name === Enrolment.tokenSecret(relay.origin)) {
                      yield* Deferred.succeed(credentialsStarted, undefined);
                      yield* Deferred.await(resumeCredentials);
                    }
                    return yield* store.get(name);
                  }),
              };
            }),
          ).pipe(Layer.provide(ServerSecretStore.layer));
          yield* Effect.gen(function* () {
            yield* join(fake, relay);
            const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
            yield* device.secretScanner;
            const capabilities = yield* device.signedGet("/relay/v1/capabilities");
            const changed = "chat-policy-changed";
            const posts = "/relay/v1/chat/messages";
            const retryStarted = Promise.withResolvers<void>();
            const resumeRetry = Promise.withResolvers<{
              status: number;
              body: string;
            }>();
            let policyChanged = false;
            relay.intercept = (request) => {
              if (request.url === posts && pauseAt === "counter retry" && !policyChanged) {
                retryStarted.resolve();
                return resumeRetry.promise;
              }
              if (policyChanged && request.url === "/relay/v1/facts")
                return { status: 200, body: JSON.stringify({ capabilitiesVersion: changed }) };
              if (policyChanged && request.url === "/relay/v1/capabilities") {
                if (pauseAt === "credential load") return { status: 503, body: "{}" };
                return signedCapability(fake, request, JSON.stringify(capabilities.body), {
                  memberId: (capabilities.body as { me: { id: string } }).me.id,
                  etag: JSON.stringify(changed),
                  revision: capabilities.capabilitiesStamp!.revision + 1,
                });
              }
            };

            const fixture = ["fixture", "0000"].join("-");
            const write = yield* channelAction(device.signedChat, {
              kind: "post",
              id: "c_general",
              text: fixture,
              key: "chat-policy-race",
            }).pipe(
              Effect.provideService(pauseCredentials, pauseAt === "credential load"),
              Effect.forkScoped,
            );
            if (pauseAt === "credential load") yield* Deferred.await(credentialsStarted);
            else yield* Effect.promise(() => retryStarted.promise);

            policyChanged = true;
            yield* waitFor(device.capabilitiesVersion, (version) => version === changed);
            if (pauseAt === "credential load") {
              yield* Deferred.succeed(resumeCredentials, undefined);
            } else {
              yield* device.signedGet("/relay/v1/capabilities");
              resumeRetry.resolve({
                status: 401,
                body: JSON.stringify({
                  error: { code: "counter_reused", message: "Seen.", retryable: false },
                }),
              });
            }
            const result = yield* Fiber.join(write);
            expect(relay.requests.filter((request) => request.url === posts)).toHaveLength(
              pauseAt === "credential load" ? 0 : 1,
            );
            expect(result).toEqual({
              ok: false,
              code: "secret_patterns_unavailable",
              message: CHAT_SECRET_PATTERNS_NOTICE,
            });
          }).pipe(Effect.provide(hubLayer(base, {}, "env-test-1", storeLayer)), Effect.scoped);
        }),
      ),
  );

  it.live("scans the serialized chat write", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
        const fixture = ["xox", "b-", "FAKE".repeat(4)].join("");
        const error = yield* device
          .signedChat("POST", "messages", {
            text: "Ordinary message",
            toJSON: () => ({ conversationId: "c_general", text: fixture, key: "serialized" }),
          })
          .pipe(Effect.flip);
        expect(relay.requests.some((r) => r.url === "/relay/v1/chat/messages")).toBe(false);
        expect(error).toMatchObject({ code: "secret_detected", message: CHAT_SECRET_NOTICE });
      }).pipe(onFreshHub()),
    ),
  );

  it.live("refuses a role name and an office status with zero relay calls", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          yield* join(fake, relay);
          const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
          yield* device.secretScanner;
          const fixture = ["fixture", "0000"].join("-");
          const before = relay.requests.length;
          expect(
            yield* channelAction(device.signedChat, {
              kind: "roles",
              action: {
                op: "save",
                id: "helper",
                role: { name: fixture, forOutside: false, permissions: {} },
              },
            }),
          ).toEqual({ ok: false, code: "secret_detected", message: CHAT_SECRET_NOTICE });
          const refusal = yield* device
            .officeEdit({ kind: "presence", status: { text: fixture } })
            .pipe(Effect.flip);
          expect(refusal.message).toBe(CHAT_SECRET_NOTICE);
          expect(relay.requests).toHaveLength(before);
        }).pipe(onFreshHub({ healthIntervalMs: 60_000 })),
      {
        chat: {
          secretScan: {
            publishPatterns: true,
            patterns: [{ id: "fixture", pattern: "fixture-[0-9]{4}", ignoreCase: false }],
          },
        },
      },
    ),
  );

  it.live("keeps the fake board and Hub on the transferred holder with takeovers off", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay, { ...MEMBER_A, login: ME });
        const tracker = newTracker({ assignees: [OTHER], labels: ["claimed"] });
        const now = Date.UTC(2026, 2, 20);
        const day = 86_400_000;
        const requestedAt = now - 2 * day;
        const requestId = "936e9e9a-b03b-439a-8fb0-2b341efd9dbb";
        addCommentAt(tracker, OTHER, `claim: ${OTHER}/person`, now - 12 * day);
        addCommentAt(
          tracker,
          ME,
          `takeover: ${ME}/person\nTakeover request: ${requestId}`,
          requestedAt,
        );
        const client = new RelayClient(fake.url);
        yield* Effect.promise(() =>
          client.control("/board/seed", {
            boards: [{ id: "lease", title: "Lease" }],
            tasks: [
              {
                id: "transferred",
                assignees: tracker.assignees,
                labels: tracker.labels,
                trackerWriters: [ME],
                comments: tracker.comments.map((comment, index) => ({
                  id: String(5000 + index),
                  author: comment.author!.login,
                  body: comment.body,
                  createdAt: comment.createdAt,
                  ...(index === 1 && {
                    takeoverAttestation: {
                      commentId: "5001",
                      acceptedAt: new Date(requestedAt).toISOString(),
                      deadline: new Date(requestedAt + day).toISOString(),
                      policy: {
                        person: {
                          staleDays: 3,
                          expiryDays: 7,
                          weekdays: [1, 2, 3, 4, 5],
                          timeZone: "UTC",
                        },
                        objectionSeconds: day / 1000,
                      },
                    },
                  }),
                })),
              },
            ],
          }),
        );
        yield* Effect.promise(() => client.rebuildSnapshot(ME));
        const enrolment = yield* Enrolment.BanneretEnrolment;
        const connection = (yield* enrolment.relay(relay.origin))!;
        const capabilities = yield* connection.signedGet("/relay/v1/capabilities");
        const workflow = readWorkflow(capabilities.body);
        expect(workflow.leaseTakeover).toBeUndefined();
        const head = yield* connection.signedGet("/relay/v1/snapshot/head");
        const boardRef = (head.body as { files: Record<string, string> }).files["board.lease"]!;
        const board = yield* connection.signedGet(`/relay/v1/snapshot/files/${boardRef.slice(7)}`);
        const boardHolder = (board.body as BanneretBoard).cards[0]?.lease?.holder.login;
        const hub = yield* leases(
          tracker,
          Layer.succeed(Enrolment.BanneretEnrolment, enrolment),
          undefined,
          workflow,
        );
        const task = { ...ref, relayOrigin: relay.origin, key: "1" };
        const status = yield* hub.check(task);
        expect(boardHolder).toBe(ME);
        expect(status.lease?.holder).toBe(boardHolder);
        expect(status.actions.takeover).toBeUndefined();
        const newRequestId = "10a90ade-9286-4f20-9d23-ef9f3b2b363f";
        const request = yield* connection.signedTakeover(task, newRequestId).pipe(Effect.result);
        expect(request._tag).toBe("Failure");
      }).pipe(onFreshHub()),
    ),
  );

  it.live(
    "joins through confirmPairing, writes the workspace, and keeps every secret on the server",
    () =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          const logs: Array<Logger.Options<unknown>> = [];
          const baseDir = yield* makeBaseDir;
          yield* Effect.gen(function* () {
            const requested = yield* start(relay.origin);
            expect(requested.state).toBe("requested");
            expect(requested.displayName).toBe("Example Company");
            expect(requested.confirmCode).toMatch(/^[A-Z2-7]{8}$/);
            expect(new URL(requested.browserUrl!).origin).toBe(relay.origin);
            expect(requested.browserUrl).not.toContain(requested.confirmCode!);
            expect(requested.workspaceId).toMatch(/^ent-[0-9a-f]{16}$/);
            // Support matches the join to the relay's `pairings list` by these.
            expect(requested.pairingId).toBe(yield* pairingId);
            const machine = yield* Effect.flatMap(
              Enrolment.BanneretEnrolment,
              (enrolment) => enrolment.machine,
            );
            expect(machine.environmentId).not.toBe("");
            expect(machine.hostname).toMatch(/^[A-Za-z0-9]/);

            expect(fake.confirmPairing(yield* pairingId, requested.confirmCode!, MEMBER_A)).toBe(
              "approved",
            );
            const configured = yield* waitForState("configured");
            expect(configured.me).toMatchObject({
              login: "member-a",
              role: { id: "founder" },
              admission: "member",
            });
            expect(configured.label).toBe("Member laptop");
            yield* waitFor(status, (view) => view.health === "healthy");

            const workspaces = (yield* Workspaces.list()).workspaces;
            expect(workspaces).toEqual([
              expect.objectContaining({
                id: requested.workspaceId,
                name: "Example Company",
                kind: "enterprise",
                relay: { origin: relay.origin, displayName: "Example Company" },
              }),
            ]);

            // The token and the key never leave the server: not in a reply, not in the state file.
            const { key, token } = yield* secretsOnDisk;
            expect(key).toBeDefined();
            expect(token).toBeDefined();
            const secretsAsText = [
              token!,
              Buffer.from(key!).toString("base64"),
              Buffer.from(key!).toString("hex"),
              Buffer.from(key!).toString("base64url"),
            ];
            const replies = JSON.stringify([requested, configured, yield* status]);
            const stateFile = yield* stateFileText;
            // The configured write keeps the counter mark the setup calls saved.
            expect(JSON.parse(stateFile).counterMark).toMatch(/^[1-9][0-9]{15,18}$/);
            for (const secret of secretsAsText) {
              expect(replies).not.toContain(secret);
              expect(stateFile).not.toContain(secret);
            }

            // No local path leaves the machine.
            const bodies = relay.requests
              .map((request) => `${request.url} ${request.body}`)
              .join("\n");
            expect(bodies).not.toContain(NodeOS.homedir());
            expect(bodies).not.toContain(process.cwd());
            expect(bodies).not.toContain(baseDir);
            // The code is never in a URL the Hub requests, nor in its logs.
            for (const request of relay.requests) {
              expect(request.url).not.toContain(requested.confirmCode!);
            }
            const logText = logs.map((entry) => Logger.formatLogFmt.log(entry)).join("\n");
            expect(logText).not.toContain(requested.confirmCode!);
            expect(logText).not.toContain(token!);
          }).pipe(
            Effect.provide(
              hubLayer(baseDir).pipe(
                Layer.provideMerge(
                  Logger.layer([Logger.make((entry) => logs.push(entry))], {
                    mergeWithExisting: false,
                  }),
                ),
              ),
            ),
          );
        }),
      ),
  );

  it.live("waits for a founder, then finishes", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const requested = yield* start(relay.origin);
        expect(
          fake.confirmPairing(yield* pairingId, requested.confirmCode!, {
            login: "new-person",
            awaitFounder: true,
          }),
        ).toBe("awaiting_approval");
        const awaiting = yield* waitForState("awaiting_approval");
        expect(Date.parse(awaiting.expiresAt!) - Date.parse(requested.expiresAt!)).toBeGreaterThan(
          6 * 86_400_000,
        );
        expect(fake.approvePairing(yield* pairingId)).toBe("approved");
        const configured = yield* waitForState("configured");
        expect(configured.me).toMatchObject({
          login: "new-person",
          role: { id: "staff" },
          admission: "member",
        });
      }).pipe(onFreshHub()),
    ),
  );

  it.live.each([
    ["declined", "refuse"],
    ["not_staff", "refuse"],
    ["outside_grant_lost", "refuse"],
    ["outside_entry_removed", "refuse"],
    ["outside_2fa_off", "refuse"],
    ["outside_identity_mismatch", "refuse"],
    ["code_expired", "expire"],
    ["approval_expired", "expire-awaiting"],
    ["too_many_attempts", "wrong-codes"],
  ] as const)("ends in none with reason %s and deletes the key", ([reason, how]) =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const requested = yield* start(relay.origin);
        const id = yield* pairingId;
        if (how === "refuse") {
          fake.confirmPairing(id, requested.confirmCode!, {
            login: "newcomer",
            awaitFounder: true,
          });
          fake.refusePairing(id, reason);
        }
        if (how === "expire") fake.expirePairing(id);
        if (how === "expire-awaiting") {
          fake.confirmPairing(id, requested.confirmCode!, {
            login: "newcomer",
            awaitFounder: true,
          });
          yield* waitForState("awaiting_approval");
          fake.expirePairing(id);
        }
        if (how === "wrong-codes") {
          for (let attempt = 0; attempt < 5; attempt += 1)
            fake.confirmPairing(id, "AAAAAAAA", MEMBER_A);
        }
        const none = yield* waitForState("none");
        expect(none.reason).toBe(reason);
        if (how === "refuse") expect(none.refusedLogin).toBe("newcomer");
        yield* noSecretsLeft;
      }).pipe(onFreshHub()),
    ),
  );

  it.live("an expired code keeps the machine name and type, and a new start gets a new code", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        const requested = yield* start(relay.origin, "Renewed laptop");
        fake.expirePairing(yield* pairingId);
        const expired = yield* waitForState("none");
        expect(expired).toEqual({
          ...noneOf({ reason: "code_expired" }),
          displayName: requested.displayName,
          label: "Renewed laptop",
          kind: "laptop",
        });
        const renewed = yield* enrolment.start({
          origin: expired.relayOrigin,
          label: expired.label!,
          kind: expired.kind!,
        });
        expect(renewed.state).toBe("requested");
        expect(renewed.label).toBe("Renewed laptop");
        expect(renewed.confirmCode).not.toBe(requested.confirmCode);
        expect(renewed.pairingId).not.toBe(requested.pairingId);
      }).pipe(onFreshHub()),
    ),
  );

  it.live("cancels a request and refuses a second start while one is open", () =>
    withFake((_fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        yield* start(relay.origin);
        const second = yield* Effect.exit(start(relay.origin));
        expect(Exit.isFailure(second)).toBe(true);
        expect(JSON.stringify(second)).toContain("already joining or has joined");
        const cancelled = yield* enrolment.cancel(focus.origin);
        expect(cancelled).toEqual(noneOf({ reason: "cancelled" }));
        yield* noSecretsLeft;
      }).pipe(onFreshHub()),
    ),
  );

  it.live("a new start clears the last result, even when that start fails", () =>
    withFake((_fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        yield* start(relay.origin);
        yield* enrolment.cancel(focus.origin);
        expect(yield* status).toEqual(noneOf({ reason: "cancelled" }));

        // The relay is down: the start fails, and the old "cancelled" is gone all the same.
        relay.intercept = (request) =>
          request.url === "/relay/v1/enroll/start" ? { status: 503 } : undefined;
        const failed = yield* Effect.exit(start(relay.origin));
        expect(JSON.stringify(failed)).toContain("unavailable");
        expect(yield* status).toEqual(noneOf());
        expect(JSON.parse(yield* stateFileText)).toEqual({
          state: "none",
          relayOrigin: relay.origin,
        });

        relay.intercept = undefined;
        const requested = yield* start(relay.origin);
        expect(requested.state).toBe("requested");
        expect(requested.reason).toBeUndefined();
      }).pipe(onFreshHub()),
    ),
  );

  it.live("a same-owner re-enrolment replaces the old machine, whose Hub lands in revoked", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        // Unpinned: a relay from before signing; pinned joins keep credentials.
        relay.unsigned = true;
        const oldHub = yield* makeBaseDir;
        const newHub = yield* makeBaseDir;
        yield* join(fake, relay, MEMBER_A, "Old laptop").pipe(Effect.provide(hubLayer(oldHub)));
        // The same environment (a Hub that lost its files) joins again as the same person.
        const replaced = yield* join(fake, relay, MEMBER_A, "New laptop").pipe(
          Effect.provide(hubLayer(newHub)),
        );
        expect(replaced.replacedLabel).toBe("Old laptop");
        const revoked = yield* waitForState("revoked").pipe(Effect.provide(hubLayer(oldHub)));
        expect(revoked).toMatchObject({ reason: "removed", displayName: "Example Company" });
        expect(yield* secretsOnDisk.pipe(Effect.provide(hubLayer(oldHub)))).toEqual({
          key: undefined,
          token: undefined,
        });
      }),
    ),
  );

  it.live("a different owner of the same environment is refused with environment_enrolled", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay).pipe(onFreshHub());
        const none = yield* Effect.gen(function* () {
          const view = yield* start(relay.origin);
          fake.approve(view.confirmCode!, { login: "grace-example" });
          return yield* waitForState("none");
        }).pipe(onFreshHub());
        expect(none.reason).toBe("environment_enrolled");
      }),
    ),
  );

  it.live("says 'replaced' when token_revoked details carry that reason", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        // Unpinned: a relay from before signing; pinned joins keep credentials.
        relay.unsigned = true;
        yield* join(fake, relay);
        relay.intercept = (request) =>
          request.url === "/relay/v1/facts"
            ? {
                status: 401,
                body: JSON.stringify({
                  error: {
                    code: "token_revoked",
                    message: "Replaced.",
                    retryable: false,
                    details: { reason: "replaced" },
                  },
                }),
              }
            : undefined;
        expect((yield* waitForState("revoked")).reason).toBe("replaced");
      }).pipe(onFreshHub()),
    ),
  );

  it.live("removeStaff revokes the machine; afterwards the environment makes no relay call", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        // Unpinned: a relay from before signing; pinned joins keep credentials.
        relay.unsigned = true;
        yield* join(fake, relay);
        fake.removeStaff("member-a");
        expect((yield* waitForState("revoked")).reason).toBe("removed");
        expect(yield* requestsDuring(relay)).toEqual([]);
      }).pipe(onFreshHub()),
    ),
  );

  it.live(
    "keeps the outside workspace through a pending check and names the account on revocation",
    () =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          // Unpinned: a relay from before signing; pinned joins keep credentials.
          relay.unsigned = true;
          const login = "rosa-dev";
          yield* join(fake, relay, { login, role: "outside", admission: "outside" });
          const client = new RelayClient(fake.url);
          const check = (reason: string | null) =>
            Effect.promise(() => client.control("/outside/check", { login, reason }));
          yield* check("outside_check_pending");
          const paused = yield* waitFor(status, (v) => v.health === "outside_check_pending");
          expect(paused.state).toBe("configured");
          expect(paused.me?.login).toBe(login);
          yield* check(null);
          yield* waitFor(status, (v) => v.health === "healthy");
          yield* check("outside_grant_lost");
          expect(yield* waitForState("revoked")).toMatchObject({
            refusedLogin: login,
            reason: "outside_grant_lost",
          });
        }).pipe(onFreshHub()),
      ),
  );
  it.live("goes unreachable while the relay is down and healthy again when it returns", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        yield* Effect.promise(() => relay.close());
        const down = yield* waitFor(status, (view) => view.health === "unreachable");
        expect(down.unreachableSince).toBeDefined();
        yield* Effect.promise(() => relay.reopen());
        const up = yield* waitFor(status, (view) => view.health === "healthy");
        expect(up.unreachableSince).toBeUndefined();
      }).pipe(onFreshHub()),
    ),
  );

  it.live(
    "retains the last valid feature locks across malformed refreshes and an offline restart",
    () =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          const baseDir = yield* makeBaseDir;
          const locks = { teamChat: { enabled: false } };
          yield* Effect.gen(function* () {
            fake.setFeatureLocks(locks);
            const joined = yield* join(
              fake,
              relay,
              { login: "member", role: "founder" },
              "Test machine",
            );
            expect(joined.featurePolicy).toEqual(locks);
            const enrolment = yield* Enrolment.BanneretEnrolment;
            const enrolled = yield* enrolment.relay(relay.origin);
            const path = "/relay/v1/capabilities";
            for (const candidate of [{ pause: { enabled: false } }, {}]) {
              fake.setFeatureLocks(candidate);
              for (const invalid of [
                "malformed",
                "expired",
                "missing",
                "unadvertised",
                "bad identity",
              ]) {
                relay.rewrite = (request, body) => {
                  if (request.url !== path || !body) return body;
                  const capabilities = JSON.parse(body);
                  switch (invalid) {
                    case "malformed":
                      capabilities.workflow.featureLocks.pause = { enabled: "false" };
                      break;
                    case "expired":
                      capabilities.expiresAt = "2000-01-01T00:00:00Z";
                      break;
                    case "missing":
                      delete capabilities.workflow.featureLocks;
                      break;
                    case "unadvertised":
                      delete capabilities.featureSwitchLocks;
                      break;
                    case "bad identity":
                      delete capabilities.me;
                      break;
                  }
                  return JSON.stringify(capabilities);
                };
                expect(yield* enrolled!.signedGet(path).pipe(Effect.flip)).toMatchObject({
                  code: "invalid_capabilities",
                });
                expect((yield* status).featurePolicy, invalid).toEqual(locks);
              }
              relay.intercept = (request) =>
                request.url === path
                  ? { status: 307, headers: { location: fake.url + path } }
                  : undefined;
              expect(yield* Effect.flip(enrolled!.signedGet(path))).toMatchObject({
                code: "redirect",
              });
              expect((yield* status).featurePolicy).toEqual(locks);
              relay.intercept = undefined;
            }
            yield* Effect.promise(() => relay.close());
          }).pipe(Effect.provide(hubLayer(baseDir)));
          yield* Effect.gen(function* () {
            expect((yield* status).featurePolicy).toEqual(locks);
            fake.setFeatureLocks({});
            relay.rewrite = undefined;
            yield* Effect.promise(() => relay.reopen());
            yield* waitFor(
              status,
              (view) =>
                view.featurePolicy !== undefined &&
                view.featurePolicy !== null &&
                Object.keys(view.featurePolicy).length === 0,
            );
            fake.setFeatureLocks({ teamChat: { enabled: true } });
            yield* waitFor(status, (view) => view.featurePolicy?.teamChat?.enabled === true);
          }).pipe(Effect.provide(hubLayer(baseDir)));
        }),
      ),
  );

  it.live("suspends advertised features before the first valid policy", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        fake.setFeatureLocks({ teamChat: { enabled: false } });
        const path = "/relay/v1/capabilities";
        relay.rewriteSignedCapabilities = (body) => {
          const capabilities = JSON.parse(body);
          if (capabilities.workflow) delete capabilities.workflow.featureLocks;
          return JSON.stringify(capabilities);
        };
        expect((yield* join(fake, relay)).featurePolicy).toBeNull();
        const enrolment = yield* Enrolment.BanneretEnrolment;
        const enrolled = (yield* enrolment.relay(relay.origin))!;
        relay.rewriteSignedCapabilities = undefined;
        fake.bumpCapabilities();
        yield* enrolled.signedGet(path);
        expect((yield* status).featurePolicy).toEqual({ teamChat: { enabled: false } });
      }).pipe(onFreshHub()),
    ),
  );

  it.live("refreshes advertised permission keys when the caller's grants stay the same", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        const joined = yield* join(fake, relay);
        expect(joined.me?.namedPermissions).toContain("leases.releaseOthers");

        fake.bumpCapabilities();
        relay.rewriteSignedCapabilities = (body) => {
          const capabilities = JSON.parse(body);
          delete capabilities.me.namedPermissions;
          return JSON.stringify(capabilities);
        };
        const enrolled = yield* enrolment.relay(relay.origin);
        yield* enrolled!.signedGet("/relay/v1/capabilities");
        const refreshed = yield* status;
        expect(refreshed.me?.permissions).toEqual(joined.me?.permissions);
        expect(refreshed.me?.namedPermissions).toBeUndefined();
      }).pipe(onFreshHub()),
    ),
  );

  const refuse = (code: string) => ({
    status: 403,
    body: JSON.stringify({ error: { code, message: "No.", retryable: false } }),
  });

  type ItemCall = (
    relay: Enrolment.RelayEnrolment,
  ) => Effect.Effect<unknown, { readonly message: string }>;
  it.live.each<[string, string, ItemCall]>([
    [
      "a source's token request",
      "/relay/v1/sources/tracker/token",
      (relay) => relay.signedSourceToken("tracker", "POST"),
    ],
    [
      "a source's sign-out",
      "/relay/v1/sources/tracker/token",
      (relay) => relay.signedSourceToken("tracker", "DELETE"),
    ],
    [
      "removing another machine",
      "/relay/v1/machines/m_other",
      (relay) => relay.revokeMachine("m_other"),
    ],
    [
      "an approval request",
      "/relay/v1/approval-requests/apr_1",
      (relay) => relay.signedGet("/relay/v1/approval-requests/apr_1"),
    ],
    [
      "an approval decision",
      "/relay/v1/approval-requests/apr_1/decide",
      (relay) =>
        relay.signedApprovalDecision("apr_1", { outcome: "approved", fingerprint: "f".repeat(64) }),
    ],
    [
      "a persona command",
      "/relay/v1/personas/p_1",
      (relay) => relay.signedPersona("p_1", { type: "release" } as never),
    ],
    [
      "a lease takeover",
      "/relay/v1/leases/takeover",
      (relay) => relay.signedTakeover(ref, "request-1"),
    ],
    ["a task", "/relay/v1/tasks/T-1", (relay) => relay.signedGet("/relay/v1/tasks/T-1")],
    [
      "a snapshot file",
      "/relay/v1/snapshot/files/abc",
      (relay) => relay.signedGet("/relay/v1/snapshot/files/abc"),
    ],
    [
      "a memory note",
      "/relay/v1/memory/notes/n_1",
      (relay) => relay.signedGet("/relay/v1/memory/notes/n_1"),
    ],
    [
      "a sandbox",
      "/relay/v1/pool/sandboxes/sbx_1",
      (relay) => relay.sandbox({ kind: "read", id: "sbx_1" }),
    ],
    [
      "a workspace on a host",
      "/relay/v1/pool/workspaces",
      (relay) => relay.requestWorkspace("host_1"),
    ],
    [
      "a conversation",
      "/relay/v1/chat/conversations/c_1/messages?limit=50",
      (relay) => relay.signedChat("GET", "conversations/c_1/messages?limit=50"),
    ],
    [
      "a message post",
      "/relay/v1/chat/messages",
      (relay) => relay.signedChat("POST", "messages", { conversationId: "c_1", text: "Hi" }),
    ],
    [
      "an ask's answer",
      "/relay/v1/chat/asks/a_1/answer",
      (relay) => relay.signedChat("POST", "asks/a_1/answer", { text: "Yes" }),
    ],
    [
      "a pause switch",
      "/relay/v1/chat/pause/company",
      (relay) => relay.signedChat("PUT", "pause/company", { paused: true }),
    ],
    [
      "a role",
      "/relay/v1/roles/r_1",
      (relay) => relay.signedChat("DELETE", "roles/r_1", undefined, "roles"),
    ],
    [
      "an orchestrator slot",
      "/relay/v1/orchestrators/main?revision=r1",
      (relay) => relay.signedChat("DELETE", "orchestrators/main?revision=r1", undefined, "roles"),
    ],
    [
      "the founder pool view without permission",
      "/relay/v1/pool/founder",
      (relay) => relay.poolFounder(),
    ],
    [
      "a list for a feature the company locked off",
      "/relay/v1/chat/conversations?limit=50",
      (relay) => relay.signedChat("GET", "conversations?limit=50"),
    ],
    [
      "a route added later",
      "/relay/v1/not-yet-added",
      (relay) => relay.signedGet("/relay/v1/not-yet-added"),
    ],
  ])("stays healthy when the relay refuses %s", ([, path, call]) =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        const enrolment = yield* Enrolment.BanneretEnrolment;
        const enrolled = (yield* enrolment.relay(relay.origin))!;
        let refused = 0;
        relay.intercept = (request) => {
          if (request.url !== path) return undefined;
          refused++;
          return refuse("forbidden");
        };
        // Whoever asked gets the relay's message, except that removing a machine words its own.
        expect((yield* call(enrolled).pipe(Effect.asVoid, Effect.flip)).message).toMatch(
          /No\.|Only the machine's owner/,
        );
        expect(refused).toBe(1);
        // No health check came in between to repair it.
        expect((yield* status).health).toBe("healthy");
      }).pipe(onFreshHub({ healthIntervalMs: 60_000 })),
    ),
  );

  it.live.each<[string, string, string, ItemCall]>([
    [
      "this machine's network identity on a source's token request",
      "/relay/v1/sources/tracker/token",
      "network_identity_mismatch",
      (relay) => relay.signedSourceToken("tracker", "POST"),
    ],
    [
      "this machine's network identity on a list",
      "/relay/v1/pool",
      "network_identity_mismatch",
      (relay) => relay.signedGet("/relay/v1/pool"),
    ],
    [
      "the capabilities read",
      "/relay/v1/capabilities",
      "forbidden",
      (relay) => relay.signedGet("/relay/v1/capabilities"),
    ],
  ])("shows the connection as forbidden when the relay refuses %s", ([, path, code, call]) =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        const enrolment = yield* Enrolment.BanneretEnrolment;
        const enrolled = (yield* enrolment.relay(relay.origin))!;
        relay.intercept = (request) => (request.url === path ? refuse(code) : undefined);
        yield* call(enrolled).pipe(Effect.asVoid, Effect.flip);
        expect((yield* status).health).toBe("forbidden");
      }).pipe(onFreshHub({ healthIntervalMs: 60_000 })),
    ),
  );

  it.live("shows the connection as forbidden when the relay refuses the heartbeat", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        relay.intercept = (request) =>
          request.url === "/relay/v1/facts" ? refuse("forbidden") : undefined;
        yield* waitFor(status, (view) => view.health === "forbidden");
      }).pipe(onFreshHub()),
    ),
  );

  it.live(
    "shows the connection as forbidden when the relay refuses to let this machine leave",
    () =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          const joined = yield* join(fake, relay);
          const enrolment = yield* Enrolment.BanneretEnrolment;
          relay.intercept = (request) =>
            request.url === `/relay/v1/machines/${joined.machineId}`
              ? refuse("forbidden")
              : undefined;
          yield* enrolment.leave(relay.origin, "revoke").pipe(Effect.flip);
          // Forget is offered only while the connection is not healthy.
          expect((yield* status).health).toBe("forbidden");
        }).pipe(onFreshHub({ healthIntervalMs: 60_000 })),
      ),
  );

  it.live("refreshes a saved string-role identity after restart without rejoining", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const base = yield* makeBaseDir;
        const joined = yield* join(fake, relay).pipe(Effect.provide(hubLayer(base)));
        const fs = yield* FileSystem.FileSystem;
        const file =
          base + "/userdata/banneret/relays/" + Enrolment.relayHash(relay.origin) + ".json";
        const saved = JSON.parse(yield* fs.readFileString(file));
        yield* fs.writeFileString(
          file,
          JSON.stringify({
            ...saved,
            me: { login: joined.me!.login, id: joined.me!.id, role: "founder" },
          }),
        );
        relay.requests.length = 0;
        const refreshed = yield* waitFor(
          status,
          (view) =>
            view.me?.role.name === joined.me!.role.name &&
            relay.requests.some((r) => r.url === "/relay/v1/facts" && r.status === 200),
        ).pipe(Effect.provide(hubLayer(base)));
        expect(refreshed.machineId).toBe(joined.machineId);
        expect(refreshed.label).toBe(joined.label);
        expect(JSON.parse(yield* fs.readFileString(file)).me).toEqual(joined.me);
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("keeps the canonical re-join when a 1301 sibling names the same relay", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const base = yield* makeBaseDir;
        const fs = yield* FileSystem.FileSystem;
        const dir = base + "/userdata/banneret/relays";
        const sibling = Enrolment.relayHash(relay.origin + "/") + ".json";
        const stale = JSON.stringify({
          state: "configured",
          relayOrigin: relay.origin,
          label: "Old machine",
          machineId: "old-machine",
          pin: {
            trust: {
              memberId: "old-account",
              capabilitiesPublicKey: keyFromSeed(new Uint8Array(32).fill(25)).publicKey,
            },
            stamp: { revision: 1, etag: '"c-1"' },
          },
          displayName: "Example Company",
          kind: "laptop",
          me: { id: "old-account", login: "old-login", role: "founder" },
        });
        yield* fs.makeDirectory(dir, { recursive: true });
        yield* fs.writeFileString(dir + "/" + sibling, stale);
        const joined = yield* join(fake, relay).pipe(Effect.provide(hubLayer(base)));
        const logs: Array<Logger.Options<unknown>> = [];
        relay.requests.length = 0;
        yield* Effect.gen(function* () {
          const service = yield* Enrolment.BanneretEnrolment;
          yield* waitFor(
            status,
            (view) =>
              view.health === "healthy" &&
              relay.requests.some(
                (r) =>
                  r.url === "/relay/v1/facts" &&
                  r.headers["x-banneret-device"] === joined.machineId,
              ),
          );
          expect(yield* service.list).toEqual([
            expect.objectContaining({
              machineId: joined.machineId,
              label: joined.label,
              me: joined.me,
            }),
          ]);
          expect(yield* service.unreadableWorkspaces).toEqual([]);
        }).pipe(
          Effect.provide(
            hubLayer(base).pipe(
              Layer.provideMerge(
                Logger.layer([Logger.make((entry) => logs.push(entry))], {
                  mergeWithExisting: false,
                }),
              ),
            ),
          ),
        );
        expect(yield* fs.readFileString(dir + "/" + sibling)).toBe(stale);
        const warning = logs
          .map((entry) => Logger.formatLogFmt.log(entry))
          .find((line) => line.includes("duplicate saved company join"));
        expect(warning).toContain(sibling);
        expect(warning).toContain(Enrolment.relayHash(relay.origin) + ".json");
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("retains a configured pause through a temporary credential read failure at startup", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const base = yield* makeBaseDir;
        const joined = yield* Effect.gen(function* () {
          const joined = yield* join(fake, relay);
          const service = yield* Enrolment.BanneretEnrolment;
          const instance = (yield* service.relay(relay.origin))!;
          yield* instance.signedChat("PUT", "pause/personal", { paused: true });
          return joined;
        }).pipe(Effect.provide(hubLayer(base)));
        let unavailable = true;
        const storeLayer = Layer.effect(
          ServerSecretStore.ServerSecretStore,
          Effect.gen(function* () {
            const store = yield* ServerSecretStore.ServerSecretStore;
            return {
              ...store,
              get: (name: string) =>
                Effect.suspend(() =>
                  unavailable
                    ? Effect.fail(
                        new ServerSecretStore.SecretStoreReadError({
                          resource: name,
                          cause: "temporary",
                        }),
                      )
                    : store.get(name),
                ),
            };
          }),
        ).pipe(Layer.provide(ServerSecretStore.layer));
        yield* Effect.gen(function* () {
          const service = yield* Enrolment.BanneretEnrolment;
          expect(yield* status).toMatchObject({ state: "configured", machineId: joined.machineId });
          const pause = yield* makePauseStore;
          const instance = (yield* service.relay(relay.origin))!;
          expect(yield* pause.read(instance)).toMatchObject({
            waiting: `Waiting for ${joined.displayName} to report its pause state.`,
          });
          const admit = pause.whenRunning(Effect.succeed(true), Effect.succeed(false));
          expect(yield* admit).toBe(false);
          unavailable = false;
          expect(yield* pause.read(instance)).toMatchObject({ state: { agentsPaused: true } });
          expect(yield* admit).toBe(false);
        }).pipe(Effect.provide(hubLayer(base, {}, undefined, storeLayer)));
      }),
    ),
  );

  it.live.each([
    { credential: "token", secretName: Enrolment.tokenSecret, reason: "token_lost" },
    { credential: "key", secretName: Enrolment.keySecret, reason: "key_lost" },
  ])(
    "keeps automatic work held across restarts when the configured $credential is missing",
    ({ secretName, reason }) =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          const base = yield* makeBaseDir;
          const filename = yield* Effect.gen(function* () {
            yield* join(fake, relay);
            const service = yield* Enrolment.BanneretEnrolment;
            const instance = (yield* service.relay(relay.origin))!;
            yield* instance.signedChat("PUT", "pause/personal", { paused: true });
            const config = yield* ServerConfig.ServerConfig;
            const path = yield* Path.Path;
            return path.join(config.secretsDir, secretName(relay.origin) + ".bin");
          }).pipe(Effect.provide(hubLayer(base)));
          const fs = yield* FileSystem.FileSystem;
          yield* fs.remove(filename);

          const checkHold = Effect.gen(function* () {
            const pause = yield* makePauseStore;
            expect(yield* status).toEqual({ ...noneOf({ reason }), safeguards: nothingOn });
            expect(yield* pause.whenRunning(Effect.succeed(true), Effect.succeed(false))).toBe(
              false,
            );
            expect(yield* pause.recovery).toBe(
              "A saved company join could not be read. Repair the join in Workspaces to resume automatic work.",
            );
          });
          yield* checkHold.pipe(Effect.provide(hubLayer(base)));
          yield* checkHold.pipe(Effect.provide(hubLayer(base)));
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.live(
    "holds admission through repair, restart and approval until the pause read verifies",
    () =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          const base = yield* makeBaseDir;
          const fs = yield* FileSystem.FileSystem;
          const dir = base + "/userdata/banneret/relays";
          const hash = Enrolment.relayHash(relay.origin);
          const file = dir + "/" + hash + ".json";
          yield* fs.makeDirectory(dir, { recursive: true });
          yield* fs.writeFileString(file, "{broken");
          const checkHold = Effect.gen(function* () {
            const service = yield* Enrolment.BanneretEnrolment;
            const pause = yield* makePauseStore;
            expect(yield* service.unreadableWorkspaces).toEqual(["ent-" + hash]);
            expect(yield* pause.whenRunning(Effect.succeed(true), Effect.succeed(false))).toBe(
              false,
            );
          });
          const requested = yield* Effect.gen(function* () {
            yield* checkHold;
            expect(yield* fs.readFileString(file)).toBe("{broken");
            const requested = yield* start(relay.origin);
            yield* checkHold;
            const backup = (yield* fs.readDirectory(dir)).find((name) =>
              name.startsWith(hash + ".json.unreadable-"),
            );
            expect(yield* fs.readFileString(dir + "/" + backup)).toBe("{broken");
            return requested;
          }).pipe(Effect.provide(hubLayer(base)));
          yield* Effect.gen(function* () {
            const service = yield* Enrolment.BanneretEnrolment;
            expect(yield* status).toMatchObject({
              state: "requested",
              pairingId: requested.pairingId,
            });
            yield* checkHold;
            relay.rewrite = (request, body) =>
              request.url === "/relay/v1/chat/pause" ? "{}" : body;
            fake.approve(requested.confirmCode!, MEMBER_A);
            yield* waitFor(
              status,
              (view) => view.state === "approved" && view.health === "invalid_reply",
            );
            yield* checkHold;
            relay.rewrite = undefined;
            yield* waitForState("configured");
            expect(yield* service.unreadableWorkspaces).toEqual([]);
            const pause = yield* makePauseStore;
            expect(yield* pause.whenRunning(Effect.succeed(true), Effect.succeed(false))).toBe(
              true,
            );
          }).pipe(Effect.provide(hubLayer(base)));
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.live("cancelling a repair keeps the hold until the saved join is explicitly removed", () =>
    withFake((_fake, relay) =>
      Effect.gen(function* () {
        const base = yield* makeBaseDir;
        const fs = yield* FileSystem.FileSystem;
        const dir = base + "/userdata/banneret/relays";
        const hash = Enrolment.relayHash(relay.origin);
        yield* fs.makeDirectory(dir, { recursive: true });
        yield* fs.writeFileString(dir + "/" + hash + ".json", "{broken");
        yield* Effect.gen(function* () {
          const service = yield* Enrolment.BanneretEnrolment;
          yield* start(relay.origin);
          yield* service.cancel(relay.origin);
          expect(yield* service.unreadableWorkspaces).toEqual(["ent-" + hash]);
          yield* service.leave(relay.origin, "forget");
          expect(yield* service.unreadableWorkspaces).toEqual([]);
        }).pipe(Effect.provide(hubLayer(base)));
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("resumes polling after a restart mid-request", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const baseDir = yield* makeBaseDir;
        const requested = yield* start(relay.origin).pipe(Effect.provide(hubLayer(baseDir)));
        fake.approve(requested.confirmCode!, MEMBER_A);
        const configured = yield* waitForState("configured").pipe(
          Effect.provide(hubLayer(baseDir)),
        );
        expect(configured.me?.login).toBe("member-a");
      }),
    ),
  );

  it.live("leave revoke tells the relay, tombstones the workspace, then goes quiet", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        const joined = yield* join(fake, relay);
        const forget = yield* Effect.exit(enrolment.leave(focus.origin, "forget"));
        expect(JSON.stringify(forget)).toContain("only while the relay cannot be reached");
        expect(yield* enrolment.leave(focus.origin, "revoke")).toEqual(noneOf({ reason: "left" }));
        expect(
          relay.requests.some(
            (request) =>
              request.method === "DELETE" &&
              request.url === `/relay/v1/machines/${joined.machineId}`,
          ),
        ).toBe(true);
        expect((yield* Workspaces.list()).workspaces).toEqual([
          expect.objectContaining({ id: joined.workspaceId, deleted: true }),
        ]);
        yield* noSecretsLeft;
        expect(yield* requestsDuring(relay)).toEqual([]);
      }).pipe(onFreshHub()),
    ),
  );

  it.live("leaves the machine and preserves a workspace shared with another joined machine", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        const joined = yield* join(fake, relay);
        const before = yield* Workspaces.list();
        expect(before.workspaces.map((entry) => entry.id)).toContain(joined.workspaceId);
        expect(yield* enrolment.leave(relay.origin, "revoke", true)).toEqual(
          noneOf({ reason: "left" }),
        );
        expect(yield* Workspaces.list()).toEqual(before);
        yield* noSecretsLeft;
      }).pipe(onFreshHub()),
    ),
  );

  it.live("a relay that no longer knows the machine is not reported as leaving", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        const joined = yield* join(fake, relay);
        // A wiped relay store: every signed call meets an unknown token.
        relay.intercept = (request) =>
          request.headers["x-banneret-device"] !== undefined
            ? {
                status: 401,
                body: JSON.stringify({
                  error: { code: "unauthenticated", message: "Unknown token.", retryable: false },
                }),
              }
            : undefined;
        const view = yield* waitFor(status, (current) => current.health === "unknown_machine");
        expect(view.state).toBe("configured");
        expect(yield* enrolment.leave(focus.origin, "revoke")).toEqual(
          noneOf({
            reason: "unknown_machine",
            message: `${joined.displayName} no longer knows this machine (the relay may have been reset). Join again.`,
          }),
        );
        relay.intercept = undefined;
        yield* noSecretsLeft;
      }).pipe(onFreshHub()),
    ),
  );

  it.live("leave forget works while the relay is unreachable, then goes quiet", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        yield* join(fake, relay);
        yield* Effect.promise(() => relay.close());
        yield* waitFor(status, (view) => view.health === "unreachable");
        expect(yield* enrolment.leave(focus.origin, "forget")).toEqual(
          noneOf({ reason: "forgotten" }),
        );
        yield* Effect.promise(() => relay.reopen());
        expect(yield* requestsDuring(relay)).toEqual([]);
      }).pipe(onFreshHub()),
    ),
  );

  it.live("lists the person's machines and revokes another one", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        // Unpinned: a relay from before signing; pinned joins keep credentials.
        relay.unsigned = true;
        const laptop = yield* makeBaseDir;
        const desktop = yield* makeBaseDir;
        yield* join(fake, relay, MEMBER_A, "Desktop").pipe(
          Effect.provide(hubLayer(desktop, {}, "env-desktop")),
        );
        yield* Effect.gen(function* () {
          const enrolment = yield* Enrolment.BanneretEnrolment;
          const joined = yield* join(fake, relay, MEMBER_A, "Laptop");
          const page = yield* enrolment.machines(focus.origin, undefined);
          expect(page.items.map((machine) => [machine.label, machine.thisMachine])).toEqual(
            expect.arrayContaining([
              ["Laptop", true],
              ["Desktop", false],
            ]),
          );
          const other = page.items.find((machine) => machine.label === "Desktop")!;
          const self = yield* Effect.exit(enrolment.revokeMachine(focus.origin, joined.machineId!));
          expect(JSON.stringify(self)).toContain("Use Leave");
          yield* enrolment.revokeMachine(focus.origin, other.id);
        }).pipe(Effect.provide(hubLayer(laptop)));
        const revoked = yield* waitForState("revoked").pipe(
          Effect.provide(hubLayer(desktop, {}, "env-desktop")),
        );
        expect(revoked.reason).toBe("removed");
      }),
    ),
  );

  it.live("an environment that never enrolled makes no relay call", () =>
    withFake((_fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        relay.requests.length = 0;
        expect(yield* enrolment.status(focus.origin)).toEqual(noneOf());
        yield* Workspaces.put({
          workspaces: [
            {
              id: "solo",
              name: "Client work",
              kind: "solo",
              projectKeys: [],
              updatedAt: "2026-11-26T10:00:00.000Z",
            },
          ],
        });
        yield* Workspaces.list();
        expect(yield* requestsDuring(relay)).toEqual([]);
        expect(yield* enrolment.status(focus.origin)).toEqual(noneOf());
        expect(yield* enrolment.list).toEqual([]);
      }).pipe(onFreshHub()),
    ),
  );

  it.live("accepts 300 concurrent signed calls", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        yield* join(fake, relay);
        const call = (count: number) =>
          Effect.all(
            Array.from({ length: count }, () => enrolment.machines(focus.origin, undefined)),
            { concurrency: "unbounded" },
          );
        // Windows refuses more than about 230 connections opened at once, so some are open first.
        yield* call(150);
        const pages = yield* call(300);
        expect(pages).toHaveLength(300);
      }).pipe(onFreshHub({ counterSaveMs: 5000 })),
    ),
  );

  it.live("retries once with a fresh counter on counter_reused", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        yield* join(fake, relay);
        let refused = 0;
        relay.intercept = (request) => {
          if (!request.url.startsWith("/relay/v1/machines") || refused > 0) return undefined;
          refused += 1;
          return {
            status: 401,
            body: JSON.stringify({
              error: { code: "counter_reused", message: "Seen.", retryable: false },
            }),
          };
        };
        const before = relay.requests.length;
        yield* enrolment.machines(focus.origin, undefined);
        const counters = relay.requests
          .slice(before)
          .filter((request) => request.url.startsWith("/relay/v1/machines"))
          .map((request) => request.headers["x-banneret-counter"]);
        expect(counters).toHaveLength(2);
        expect(BigInt(counters[1] as string)).toBeGreaterThan(BigInt(counters[0] as string));
      }).pipe(onFreshHub()),
    ),
  );

  it.live("keeps the first community heartbeat hidden unless the owner chooses to share", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          yield* join(fake, relay);
          yield* waitFor(status, () => relay.requests.some((r) => r.url === "/relay/v1/facts"));
          expect(
            JSON.parse(relay.requests.find((r) => r.url === "/relay/v1/facts")!.body).machine,
          ).toMatchObject({ share: "hidden", shareUsage: false });
        }).pipe(onFreshHub()),
      { teamPreset: "community" },
    ),
  );
  it.live("persists sharing on this enrolment and applies founder meeting edits", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        const office = (yield* (yield* Enrolment.BanneretEnrolment).relay(focus.origin))!;
        for (const share of ["agents_only", "agents_and_name", "hidden"] as const) {
          yield* office.officeEdit({ kind: "sharing", share, shareUsage: true });
          expect(JSON.parse(yield* stateFileText).sharing).toEqual({ share, shareUsage: true });
          yield* waitFor(status, () =>
            relay.requests.some(
              (r) =>
                r.url === "/relay/v1/facts" &&
                JSON.parse(r.body).machine.share === share &&
                // A hidden machine never shares usage.
                (JSON.parse(r.body).machine.shareUsage ?? true) === (share !== "hidden"),
            ),
          );
        }
        yield* office.officeEdit({
          kind: "presence",
          presence: "away",
          status: { text: "Back tomorrow" },
        });
        yield* office.officeEdit({ kind: "presence", status: null });
        expect(
          relay.requests
            .filter((r) => r.url === "/relay/v1/team/me")
            .map((r) => JSON.parse(r.body)),
        ).toEqual([{ presence: "away", status: { text: "Back tomorrow" } }, { status: null }]);
        expect((yield* office.officeHeard(["s_missing"])).sessions).toEqual([]);
        yield* office.officeEdit({
          kind: "meeting",
          board: "platform",
          meetingUrl: "https://example.org/room",
        });
        expect(
          Exit.isFailure(
            yield* Effect.exit(
              office.officeEdit({ kind: "meeting", board: null, meetingUrl: "http://example.org" }),
            ),
          ),
        ).toBe(true);
        for (const meetingUrl of ["https://example.org/meet", null]) {
          yield* office.officeEdit({ kind: "meeting", board: null, meetingUrl });
          expect(
            relay.requests.some(
              (r) =>
                r.url === "/relay/v1/team/office" && JSON.parse(r.body).meetingUrl === meetingUrl,
            ),
          ).toBe(true);
        }
      }).pipe(onFreshHub()),
    ),
  );
  it.live("refuses staff meeting edits before contacting the relay", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay, { login: "staff-example", role: "staff" });
        const office = (yield* (yield* Enrolment.BanneretEnrolment).relay(focus.origin))!;
        expect(
          Exit.isFailure(
            yield* Effect.exit(
              office.officeEdit({ kind: "meeting", board: "platform", meetingUrl: null }),
            ),
          ),
        ).toBe(true);
        expect(relay.requests.some((r) => r.url.startsWith("/relay/v1/team/rooms"))).toBe(false);
      }).pipe(onFreshHub()),
    ),
  );
  it.live("matches local git remotes against the relay's repository list", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        yield* join(fake, relay);
        fake.seedRepositories(3);
        const matched = yield* enrolment.matchProjects(focus.origin, [
          "git@github.com:Example-Org/repo-2.git",
          "https://github.com/example-org/repo-9",
          "https://github.com/other-org/repo-1",
          "/home/someone/src/repo-1",
        ]);
        expect(matched.matched).toEqual(["git@github.com:Example-Org/repo-2.git"]);
        const sent = relay.requests.map((request) => `${request.url} ${request.body}`).join("\n");
        expect(sent).not.toContain("repo-2.git");
        expect(sent).not.toContain("/home/someone");
      }).pipe(onFreshHub()),
    ),
  );

  it.live("refuses a relay that redirects, and a sign-in page on another origin", () =>
    withFake((_fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        relay.intercept = (request) =>
          request.url === "/relay/v1/capabilities"
            ? { status: 302, headers: { location: "https://elsewhere.example/" } }
            : undefined;
        const redirected = yield* Effect.exit(enrolment.probe(relay.origin));
        expect(JSON.stringify(redirected)).toContain("redirects");
        expect(relay.requests.filter((request) => request.url === "/")).toEqual([]);

        relay.intercept = undefined;
        relay.rewrite = (request, body) =>
          request.url === "/relay/v1/enroll/start"
            ? JSON.stringify({ ...JSON.parse(body), browserUrl: "https://phish.example/enroll" })
            : body;
        const foreign = yield* Effect.exit(start(relay.origin));
        expect(JSON.stringify(foreign)).toContain("another address");
        expect(yield* status).toEqual(noneOf());
        yield* noSecretsLeft;
      }).pipe(onFreshHub()),
    ),
  );

  it.live("reports a wrong clock and makes no signed call when a saved counter is far ahead", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const baseDir = yield* makeBaseDir;
        const joined = yield* join(fake, relay).pipe(Effect.provide(hubLayer(baseDir)));
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const file = `${config.stateDir}/banneret/relays/${Enrolment.relayHash(relay.origin)}.json`;
          const saved = JSON.parse(yield* fs.readFileString(file));
          saved.counterMark = String(BigInt(Date.parse(joined.lastOkAt!) + 10 * 60_000) * 1000n);
          yield* fs.writeFileString(file, JSON.stringify(saved));
        }).pipe(
          Effect.provide(
            ServerConfig.layerTest(process.cwd(), baseDir).pipe(
              Layer.provideMerge(NodeServices.layer),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          relay.requests.length = 0;
          const view = yield* waitFor(status, (current) => current.health === "clock_wrong");
          expect(view.state).toBe("configured");
          expect(yield* requestsDuring(relay)).toEqual([]);
        }).pipe(Effect.provide(hubLayer(baseDir)));
      }),
    ),
  );

  it.live.each([
    ["an unsigned answer", 200, "{}", "invalid_capabilities", "cancel"],
    ["a relay that is down", 503, "", "unreachable", "forget"],
    [
      "a 401 that is not token_revoked",
      401,
      JSON.stringify({ error: { code: "unknown_device", message: "No.", retryable: false } }),
      "refused",
      "forget",
    ],
    [
      "a 403",
      403,
      JSON.stringify({ error: { code: "forbidden", message: "No.", retryable: false } }),
      "forbidden",
      "cancel",
    ],
  ] as const)("approved with %s shows its health and can be left", ([, code, body, health, exit]) =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        // Only signed setup calls: the anonymous probe inside start still reaches the fake.
        relay.intercept = (request) =>
          request.url.startsWith("/relay/v1/capabilities") &&
          request.headers["x-banneret-device"] !== undefined
            ? { status: code, body }
            : undefined;
        const view = yield* start(relay.origin);
        fake.approve(view.confirmCode!, MEMBER_A);
        const stuck = yield* waitFor(
          status,
          (current) => current.state === "approved" && current.health === health,
        );
        expect(stuck.machineId).toBeDefined();
        const left =
          exit === "cancel"
            ? yield* enrolment.cancel(focus.origin)
            : yield* enrolment.leave(focus.origin, "forget");
        expect(left).toEqual(noneOf({ reason: "forgotten" }));
        yield* noSecretsLeft;
        relay.intercept = undefined;
        expect(yield* requestsDuring(relay)).toEqual([]);
      }).pipe(onFreshHub()),
    ),
  );

  it.live("approved stays out of signed RPCs and finishes once the relay answers", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const enrolment = yield* Enrolment.BanneretEnrolment;
        let release = false;
        relay.intercept = (request) =>
          !release &&
          request.url.startsWith("/relay/v1/capabilities") &&
          request.headers["x-banneret-device"] !== undefined
            ? { status: 503 }
            : undefined;
        const view = yield* start(relay.origin);
        fake.approve(view.confirmCode!, MEMBER_A);
        yield* waitForState("approved");
        const machinesCall = yield* Effect.exit(enrolment.machines(focus.origin, undefined));
        expect(JSON.stringify(machinesCall)).toContain("has not joined");
        release = true;
        yield* waitForState("configured");
      }).pipe(onFreshHub()),
    ),
  );

  it.live.each([
    ["0", (polls: number) => expect(polls).toBeLessThanOrEqual(30)],
    ["99999999999", (polls: number) => expect(polls).toBeGreaterThanOrEqual(2)],
  ] as const)("clamps Retry-After %s to the poll floor and the backoff cap", ([after, check]) =>
    withFake((_fake, relay) =>
      Effect.gen(function* () {
        relay.intercept = (request) =>
          request.url === "/relay/v1/enroll/poll"
            ? {
                status: 503,
                headers: { "retry-after": after },
                body: JSON.stringify({
                  error: { code: "unavailable", message: "Busy.", retryable: true },
                }),
              }
            : undefined;
        yield* start(relay.origin);
        const seen = yield* requestsDuring(relay, 600);
        // pollFloorMs 20 allows 30 polls in 600 ms; maxBackoffMs 100 forces at least a few.
        check(seen.filter((request) => request.url === "/relay/v1/enroll/poll").length);
        expect((yield* status).state).toBe("requested");
      }).pipe(onFreshHub()),
    ),
  );

  it.live("a wrong clock ends a join with the relay's words, though it is retryable", () =>
    withFake((_fake, relay) =>
      Effect.gen(function* () {
        const message = "The sending time is more than 2 minutes from the relay's clock.";
        relay.intercept = (request) =>
          request.url === "/relay/v1/enroll/poll"
            ? {
                status: 401,
                body: JSON.stringify({ error: { code: "clock_skew", message, retryable: true } }),
              }
            : undefined;
        yield* start(relay.origin);
        expect(yield* waitForState("none")).toMatchObject({
          reason: "refused",
          message: expect.stringContaining(message),
        });
      }).pipe(onFreshHub()),
    ),
  );

  it.live.each([
    ["in the query", (url: string, code: string) => `${url}&code=${code}`],
    ["in lower case", (url: string, code: string) => `${url}&c=${code.toLowerCase()}`],
    [
      "percent-encoded",
      (url: string, code: string) => `${url}&c=%${code.charCodeAt(0).toString(16)}${code.slice(1)}`,
    ],
  ] as const)("refuses a sign-in link that carries the code %s", ([, carry]) =>
    withFake((_fake, relay) =>
      Effect.gen(function* () {
        relay.rewrite = (request, body) => {
          if (request.url !== "/relay/v1/enroll/start") return body;
          const reply = JSON.parse(body);
          return JSON.stringify({
            ...reply,
            browserUrl: carry(reply.browserUrl, reply.confirmCode),
          });
        };
        const refused = yield* Effect.exit(start(relay.origin));
        expect(JSON.stringify(refused)).toContain("put the code in its sign-in link");
        expect(yield* status).toEqual(noneOf());
        yield* noSecretsLeft;
      }).pipe(onFreshHub()),
    ),
  );

  it.live("a failed join again after a 401 keeps the working key, token and state", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const baseDir = yield* makeBaseDir;
        let crashAt: string | undefined;
        const beforeWrite = (step: string) =>
          Effect.suspend(() =>
            step === crashAt ? Effect.die(new Error(`crash at ${step}`)) : Effect.void,
          );
        const hub = hubLayer(baseDir, { beforeWrite });
        const refuseSigned = (request: Recorded) =>
          (request.url.startsWith("/relay/v1/capabilities") || request.url === "/relay/v1/facts") &&
          request.headers["x-banneret-device"] !== undefined
            ? {
                status: 401,
                body: JSON.stringify({
                  error: { code: "unknown_device", message: "No.", retryable: false },
                }),
              }
            : undefined;
        const allSecrets = Effect.gen(function* () {
          const secrets = yield* ServerSecretStore.ServerSecretStore;
          return {
            ...(yield* secretsOnDisk),
            next: Option.getOrUndefined(yield* secrets.get(Enrolment.nextKeySecret(focus.origin))),
          };
        });

        const working = yield* Effect.gen(function* () {
          yield* join(fake, relay);
          relay.intercept = refuseSigned;
          yield* waitFor(status, (view) => view.health === "refused");
          return yield* allSecrets;
        }).pipe(Effect.provide(hub));
        expect(working.next).toBeUndefined();

        // Each provide below is a restart, and health is run-time: wait for the 401 again.
        const refusedAgain = waitFor(status, (view) => view.health === "refused");
        const unchanged = Effect.gen(function* () {
          const view = yield* status;
          expect(view.state).toBe("configured");
          expect(yield* allSecrets).toEqual(working);
        });

        // enroll/start fails.
        relay.intercept = (request) =>
          request.url === "/relay/v1/enroll/start" ? { status: 503 } : refuseSigned(request);
        yield* Effect.gen(function* () {
          yield* refusedAgain;
          const failed = yield* Effect.exit(start(relay.origin));
          expect(JSON.stringify(failed)).toContain("unavailable");
          yield* unchanged;
        }).pipe(Effect.provide(hub));

        // The relay's sign-in page is on another origin.
        relay.intercept = refuseSigned;
        relay.rewrite = (request, body) =>
          request.url === "/relay/v1/enroll/start"
            ? JSON.stringify({ ...JSON.parse(body), browserUrl: "https://phish.example/enroll" })
            : body;
        yield* Effect.gen(function* () {
          yield* refusedAgain;
          const failed = yield* Effect.exit(start(relay.origin));
          expect(JSON.stringify(failed)).toContain("another address");
          yield* unchanged;
        }).pipe(Effect.provide(hub));
        relay.rewrite = undefined;

        // A crash at any write before `requested` is saved, then a restart: nothing changed.
        for (const step of [`set:${Enrolment.nextKeySecret(focus.origin)}`, "state:requested"]) {
          crashAt = step;
          const crashed = yield* Effect.gen(function* () {
            yield* refusedAgain;
            return yield* Effect.exit(start(relay.origin));
          }).pipe(Effect.provide(hub));
          expect(crashOf(crashed)).toContain(`crash at ${step}`);
          crashAt = undefined;
          yield* unchanged.pipe(Effect.provide(hub));
        }

        // A crash at any write after `requested` is saved: the restart keeps the new pairing, with
        // the new key in place and the old token gone, and the join completes.
        for (const step of [
          `set:${Enrolment.keySecret(focus.origin)}`,
          `remove:${Enrolment.nextKeySecret(focus.origin)}`,
          `remove:${Enrolment.tokenSecret(focus.origin)}`,
        ]) {
          relay.intercept = refuseSigned;
          const { before, crashed } = yield* Effect.gen(function* () {
            yield* refusedAgain;
            const before = yield* allSecrets;
            crashAt = step;
            return { before, crashed: yield* Effect.exit(start(relay.origin)) };
          }).pipe(Effect.provide(hub));
          expect(crashOf(crashed)).toContain(`crash at ${step}`);
          crashAt = undefined;
          relay.intercept = undefined;
          yield* Effect.gen(function* () {
            const resumed = yield* status;
            expect(resumed.state).toBe("requested");
            const secrets = yield* allSecrets;
            expect(secrets.next).toBeUndefined();
            expect(secrets.token).toBeUndefined();
            expect(Buffer.from(secrets.key!).equals(Buffer.from(before.key!))).toBe(false);
            fake.approve(resumed.confirmCode!, MEMBER_A);
            yield* waitForState("configured");
            yield* waitFor(status, (view) => view.health === "healthy");
          }).pipe(Effect.provide(hub));
        }
      }),
    ),
  );

  describe("token re-issue", () => {
    const tokenOf = (body: string) => (JSON.parse(body) as { token?: string }).token;

    it.live("re-polls for a fresh token after a crash between receiving and saving it", () =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          const baseDir = yield* makeBaseDir;
          let reached: () => void = () => undefined;
          const crashed = new Promise<void>((resolve) => {
            reached = resolve;
          });
          // The token is written; the `approved` state write never lands.
          const beforeWrite = (step: string) =>
            Effect.suspend(() => {
              if (step !== "state:approved") return Effect.void;
              reached();
              return Effect.die(new Error(`crash at ${step}`));
            });
          const lostToken = yield* Effect.gen(function* () {
            const requested = yield* start(relay.origin);
            fake.approve(requested.confirmCode!, MEMBER_A);
            yield* Effect.promise(() => crashed);
            return (yield* secretsOnDisk).token;
          }).pipe(Effect.provide(hubLayer(baseDir, { beforeWrite })));
          expect(lostToken).toBeDefined();

          // Restart: still `requested`, the unsaved token is dropped, and the next poll brings a fresh one.
          relay.requests.length = 0;
          yield* Effect.gen(function* () {
            yield* waitForState("configured");
            const { token } = yield* secretsOnDisk;
            expect(token).toBeDefined();
            expect(token).not.toBe(lostToken);
            const polls = relay.requests.filter(
              (request) => request.url === "/relay/v1/enroll/poll",
            );
            expect(polls.length).toBeGreaterThan(0);
            expect(JSON.parse(yield* stateFileText).pairingId).toBeUndefined();
          }).pipe(Effect.provide(hubLayer(baseDir)));
        }),
      ),
    );

    it.live("recovers when the poll reply that carried the token is lost", () =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          const dropped: string[] = [];
          relay.drop = (request, body) => {
            if (request.url !== "/relay/v1/enroll/poll" || dropped.length > 0) return false;
            const token = tokenOf(body);
            if (token === undefined) return false;
            dropped.push(token);
            return true;
          };
          const requested = yield* start(relay.origin);
          fake.approve(requested.confirmCode!, MEMBER_A);
          yield* waitForState("configured");
          yield* waitFor(status, (view) => view.health === "healthy");
          expect(dropped).toHaveLength(1);
          const { token } = yield* secretsOnDisk;
          expect(token).toBeDefined();
          expect(token).not.toBe(dropped[0]);
        }).pipe(onFreshHub()),
      ),
    );

    it.live("polls again when an older token is refused as unauthenticated", () =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          // Hold the Hub in `approved`: every signed call answers 503.
          relay.intercept = (request) =>
            request.headers["x-banneret-device"] !== undefined ? { status: 503 } : undefined;
          const requested = yield* start(relay.origin);
          fake.approve(requested.confirmCode!, MEMBER_A);
          yield* waitForState("approved");
          const held = yield* secretsOnDisk;
          const id = yield* pairingId;

          // Someone else polls the pairing with this machine's key: the Hub's token is now an older one.
          const reply = yield* Effect.promise(() =>
            new RelayClient(fake.url).send(
              keyFromSeed(held.key!),
              "POST",
              "/relay/v1/enroll/poll",
              {
                body: { pairingId: id },
              },
            ),
          );
          const replacing = (reply.body as { token?: string }).token;
          expect(replacing).toBeDefined();
          expect(replacing).not.toBe(held.token);

          relay.requests.length = 0;
          relay.intercept = undefined;
          yield* waitForState("configured");
          const refusedAt = relay.requests.findIndex(
            (request) => request.url === "/relay/v1/capabilities" && request.status === 401,
          );
          expect(refusedAt).toBeGreaterThanOrEqual(0);
          const pollAt = relay.requests.findIndex(
            (request, index) => index > refusedAt && request.url === "/relay/v1/enroll/poll",
          );
          expect(pollAt).toBeGreaterThan(refusedAt);
          const { token } = yield* secretsOnDisk;
          expect([held.token, replacing]).not.toContain(token);
        }).pipe(onFreshHub()),
      ),
    );
  });

  it.live("leaves a state from the table after a crash at any write", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        // Long intervals keep the write sequence fixed: no health checks or counter saves between.
        const quiet = { healthIntervalMs: 60_000, counterSaveMs: 60_000 };
        const joinAndLeave = Effect.gen(function* () {
          const started = yield* Effect.exit(start(relay.origin));
          if (Exit.isSuccess(started)) fake.approve(started.value.confirmCode!, MEMBER_A);
          yield* Effect.exit(waitForState("configured", 2000));
          const enrolment = yield* Enrolment.BanneretEnrolment;
          yield* Effect.exit(enrolment.leave(focus.origin, "revoke"));
        });

        const steps: string[] = [];
        yield* joinAndLeave.pipe(
          onFreshHub({ ...quiet, beforeWrite: (step) => Effect.sync(() => steps.push(step)) }),
        );
        const hash = Enrolment.relayHash(relay.origin);
        expect(steps).toEqual([
          "state:none",
          `set:banneret-relay-key-${hash}`,
          "state:requested",
          `set:banneret-relay-token-${hash}`,
          "state:approved",
          "state:approved",
          "workspace",
          "state:configured",
          "state:none",
          `remove:banneret-relay-key-${hash}`,
          `remove:banneret-relay-token-${hash}`,
          "workspace",
        ]);

        for (let failAt = 1; failAt <= steps.length; failAt += 1) {
          const baseDir = yield* makeBaseDir;
          const environmentId = `env-kill-${failAt}`;
          let writes = 0;
          const beforeWrite = (step: string) =>
            Effect.suspend(() => {
              writes += 1;
              return writes >= failAt ? Effect.die(new Error(`crash at ${step}`)) : Effect.void;
            });
          yield* joinAndLeave.pipe(
            Effect.provide(hubLayer(baseDir, { ...quiet, beforeWrite }, environmentId)),
          );

          // Restart without the fault: it settles in a final state whose secrets agree with it.
          yield* Effect.gen(function* () {
            const settled = yield* waitFor(
              Effect.all({ view: status, secrets: secretsOnDisk }),
              ({ view, secrets }) =>
                view.state === "configured"
                  ? secrets.key !== undefined && secrets.token !== undefined
                  : (view.state === "none" || view.state === "revoked") &&
                    secrets.key === undefined &&
                    secrets.token === undefined,
              3000,
            );
            expect(["none", "configured", "revoked"]).toContain(settled.view.state);
          }).pipe(Effect.provide(hubLayer(baseDir, {}, environmentId)));
        }
      }),
    ),
  );

  describe("two relays on one environment", () => {
    /** Enrols with `relay` and waits for its `configured`. */
    const joinRelay = (fake: FakeRelay, relay: Forwarder, label = "Member laptop") =>
      Effect.gen(function* () {
        const view = yield* start(relay.origin, label);
        fake.approve(view.confirmCode!, MEMBER_A);
        return yield* waitFor(statusOf(relay.origin), (current) => current.state === "configured");
      });

    it.live(
      "joins both, each with its own state, secrets and workspace; Leave on one keeps the other",
      () =>
        withFake((fakeA, relayA) =>
          withFake((fakeB, relayB) =>
            Effect.gen(function* () {
              const baseDir = yield* makeBaseDir;
              const [a, b] = yield* Effect.gen(function* () {
                const enrolment = yield* Enrolment.BanneretEnrolment;
                const a = yield* joinRelay(fakeA, relayA);
                // The first relay is joined, and a second one still starts at its own address.
                const b = yield* joinRelay(fakeB, relayB);
                expect(a.workspaceId).not.toBe(b.workspaceId);
                expect(
                  (yield* enrolment.list).map((view) => [view.relayOrigin, view.state]),
                ).toEqual(
                  [
                    [relayA.origin, "configured"],
                    [relayB.origin, "configured"],
                  ].toSorted(([x], [y]) => x!.localeCompare(y!)),
                );
                // The same relay again is refused: one enrolment per relay.
                const again = yield* Effect.exit(start(relayA.origin));
                expect(JSON.stringify(again)).toContain("already joining or has joined");

                const secretsA = yield* secretsOf(relayA.origin);
                const secretsB = yield* secretsOf(relayB.origin);
                expect(secretsA.token).toBeDefined();
                expect(secretsB.token).toBeDefined();
                expect(secretsA.token).not.toBe(secretsB.token);
                expect(Buffer.from(secretsA.key!).equals(Buffer.from(secretsB.key!))).toBe(false);
                const ids = (yield* Workspaces.list()).workspaces.map((workspace) => workspace.id);
                expect(ids.toSorted()).toEqual([a.workspaceId, b.workspaceId].toSorted());

                // Per-relay calls reach only their relay.
                relayA.requests.length = 0;
                relayB.requests.length = 0;
                const machinesB = yield* enrolment.machines(relayB.origin, undefined);
                expect(machinesB.items.find((machine) => machine.thisMachine)?.id).toBe(
                  b.machineId,
                );
                expect(
                  relayB.requests.some((request) => request.url.startsWith("/relay/v1/machines")),
                ).toBe(true);
                expect(
                  relayA.requests.some((request) => request.url.startsWith("/relay/v1/machines")),
                ).toBe(false);

                expect(yield* enrolment.leave(relayA.origin, "revoke")).toEqual(
                  noneOf({ reason: "left" }, relayA.origin),
                );
                expect(yield* secretsOf(relayA.origin)).toEqual({
                  key: undefined,
                  token: undefined,
                });
                expect((yield* secretsOf(relayB.origin)).token).toBe(secretsB.token);
                expect((yield* statusOf(relayB.origin)).state).toBe("configured");
                const workspaces = (yield* Workspaces.list()).workspaces;
                expect(
                  workspaces.find((workspace) => workspace.id === a.workspaceId)?.deleted,
                ).toBe(true);
                expect(
                  workspaces.find((workspace) => workspace.id === b.workspaceId)?.deleted,
                ).toBeUndefined();
                // The relay left hears nothing more; the other keeps its heartbeat.
                const quietA = yield* requestsDuring(relayA);
                expect(quietA).toEqual([]);
                expect(relayB.requests.some((request) => request.url === "/relay/v1/facts")).toBe(
                  true,
                );
                return [a, b] as const;
              }).pipe(Effect.provide(hubLayer(baseDir)));

              // A restart loads both relays from their own files.
              yield* Effect.gen(function* () {
                expect((yield* statusOf(relayA.origin)).state).toBe("none");
                const resumed = yield* waitFor(
                  statusOf(relayB.origin),
                  (view) => view.health === "healthy",
                );
                expect(resumed.machineId).toBe(b.machineId);
                expect(a.machineId).not.toBe(b.machineId);
              }).pipe(Effect.provide(hubLayer(baseDir)));
            }),
          ),
        ),
    );

    it.live("a crash at any write of one relay leaves the other relay untouched", () =>
      withFake((fakeA, relayA) =>
        withFake((fakeB, relayB) =>
          Effect.gen(function* () {
            const quiet = { healthIntervalMs: 60_000, counterSaveMs: 60_000 };
            const hashB = Enrolment.relayHash(relayB.origin);
            const joinAndLeaveB = Effect.gen(function* () {
              const started = yield* Effect.exit(start(relayB.origin));
              if (Exit.isSuccess(started)) fakeB.approve(started.value.confirmCode!, MEMBER_A);
              yield* Effect.exit(
                waitFor(statusOf(relayB.origin), (view) => view.state === "configured", 2000),
              );
              const enrolment = yield* Enrolment.BanneretEnrolment;
              yield* Effect.exit(enrolment.leave(relayB.origin, "revoke"));
            });

            // Relay B's writes: everything with its hash, and the workspace writes while armed.
            const countsFor = (step: string) =>
              step.includes(hashB) || step === "workspace" || step.startsWith("state:");
            for (let failAt = 1; failAt <= 12; failAt += 1) {
              const baseDir = yield* makeBaseDir;
              const environmentId = `env-two-${failAt}`;
              let armed = false;
              let writes = 0;
              const beforeWrite = (step: string) =>
                Effect.suspend(() => {
                  if (!armed || !countsFor(step)) return Effect.void;
                  writes += 1;
                  return writes >= failAt ? Effect.die(new Error(`crash at ${step}`)) : Effect.void;
                });
              const before = yield* Effect.gen(function* () {
                const joined = yield* joinRelay(fakeA, relayA);
                const files = {
                  state: yield* stateFileOf(relayA.origin),
                  secrets: yield* secretsOf(relayA.origin),
                };
                armed = true;
                yield* joinAndLeaveB;
                return { joined, files };
              }).pipe(Effect.provide(hubLayer(baseDir, { ...quiet, beforeWrite }, environmentId)));

              yield* Effect.gen(function* () {
                // Relay B settles in a state of the table, with secrets that agree with it.
                const settled = yield* waitFor(
                  Effect.all({ view: statusOf(relayB.origin), secrets: secretsOf(relayB.origin) }),
                  ({ view, secrets }) =>
                    view.state === "configured"
                      ? secrets.key !== undefined && secrets.token !== undefined
                      : (view.state === "none" || view.state === "revoked") &&
                        secrets.key === undefined &&
                        secrets.token === undefined,
                  3000,
                );
                expect(["none", "configured", "revoked"]).toContain(settled.view.state);
                // Relay A's files are the ones it had before B started, and it is still joined.
                expect(yield* secretsOf(relayA.origin)).toEqual(before.files.secrets);
                const stateA = JSON.parse(yield* stateFileOf(relayA.origin));
                const savedA = JSON.parse(before.files.state);
                expect({ ...stateA, lastOkAt: undefined, counterMark: undefined }).toEqual({
                  ...savedA,
                  lastOkAt: undefined,
                  counterMark: undefined,
                });
                const viewA = yield* statusOf(relayA.origin);
                expect(viewA.state).toBe("configured");
                expect(viewA.machineId).toBe(before.joined.machineId);
              }).pipe(Effect.provide(hubLayer(baseDir, quiet, environmentId)));
            }
          }),
        ),
      ),
    );
  });
});

describe("signed capabilities rollout", () => {
  const relayError = (status: number, code: string, retryable = false) => ({
    status,
    body: JSON.stringify({ error: { code, message: "No.", retryable } }),
  });
  const patternsFixture = {
    chat: {
      secretScan: {
        publishPatterns: true,
        patterns: [{ id: "fixture", pattern: "fixture-[0-9]{4}", ignoreCase: false }],
      },
    },
  };
  const fixture = ["fixture", "0000"].join("-");

  it.live("joins an unsigned relay unpinned, and that saved join loads and refreshes", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        relay.unsigned = true;
        const base = yield* makeBaseDir;
        const fs = yield* FileSystem.FileSystem;
        const joined = yield* join(fake, relay).pipe(Effect.provide(hubLayer(base)));
        const file =
          base + "/userdata/banneret/relays/" + Enrolment.relayHash(relay.origin) + ".json";
        // The same shape as a join saved before relays signed: no pin, no stamp.
        const saved = JSON.parse(yield* fs.readFileString(file));
        expect(saved).not.toHaveProperty("pin");
        expect(saved).not.toHaveProperty("capabilitiesTrust");
        const locks = { today: { enabled: false } };
        fake.setFeatureLocks(locks);
        yield* Effect.gen(function* () {
          const service = yield* Enrolment.BanneretEnrolment;
          expect(yield* service.unreadableWorkspaces).toEqual([]);
          const device = (yield* service.relay(relay.origin))!;
          const reply = yield* device.signedGet(CAPABILITIES_PATH);
          expect(reply.status).toBe(200);
          expect(reply.capabilitiesStamp).toBeUndefined();
          expect(yield* status).toMatchObject({
            state: "configured",
            health: "healthy",
            machineId: joined.machineId,
            featurePolicy: locks,
          });
        }).pipe(Effect.provide(hubLayer(base, { healthIntervalMs: 60_000 })));
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("a keyed approval pins only with its first verified answer", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        relay.intercept = (request) =>
          request.url === CAPABILITIES_PATH && request.headers.authorization
            ? relayError(503, "unavailable", true)
            : undefined;
        const requested = yield* start(relay.origin);
        fake.approve(requested.confirmCode!, MEMBER_A);
        yield* waitFor(
          status,
          (view) => view.state === "approved" && view.health === "unreachable",
        );
        const approved = JSON.parse(yield* stateFileText);
        expect(approved.capabilitiesTrust.memberId).toEqual(expect.any(String));
        expect(approved).not.toHaveProperty("pin");
        relay.intercept = undefined;
        const configured = yield* waitForState("configured");
        const saved = JSON.parse(yield* stateFileText);
        expect(saved.pin.trust).toEqual(approved.capabilitiesTrust);
        expect(saved.pin.trust.memberId).toBe(configured.me!.id);
        expect(saved.pin.stamp.revision).toBeGreaterThan(0);
        expect(saved).not.toHaveProperty("capabilitiesTrust");
      }).pipe(onFreshHub()),
    ),
  );

  it.live("an unsigned token_revoked never deletes a pinned join's credentials", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const joined = yield* join(fake, relay);
        const before = yield* secretsOnDisk;
        relay.intercept = (request) =>
          request.url === "/relay/v1/facts" ? relayError(401, "token_revoked") : undefined;
        const refused = yield* waitFor(status, (view) => view.health === "refused");
        expect(refused).toMatchObject({ state: "configured", machineId: joined.machineId });
        expect(yield* secretsOnDisk).toEqual(before);
        expect(JSON.parse(yield* stateFileText)).toHaveProperty("pin");
        relay.intercept = undefined;
        yield* waitFor(status, (view) => view.health === "healthy");
      }).pipe(onFreshHub()),
    ),
  );

  it.live("join again replaces a pinned join that stopped verifying and holds its locks", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const locks = { today: { enabled: false } };
        fake.setFeatureLocks(locks);
        const joined = yield* join(fake, relay);
        const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
        relay.intercept = (request) =>
          request.url === CAPABILITIES_PATH ? { status: 200, body: "{}" } : undefined;
        expect(yield* device.signedGet(CAPABILITIES_PATH).pipe(Effect.flip)).toMatchObject({
          code: "invalid_capabilities",
        });
        relay.intercept = undefined;
        const first = yield* start(relay.origin);
        expect(first).toMatchObject({ state: "requested", featurePolicy: locks });
        // A cancelled replacement keeps the hold and the last verified locks.
        const service = yield* Enrolment.BanneretEnrolment;
        expect(yield* service.cancel(relay.origin)).toMatchObject({
          state: "none",
          featurePolicy: locks,
        });
        expect(yield* service.unreadableWorkspaces).toEqual([
          `ent-${Enrolment.relayHash(relay.origin)}`,
        ]);
        const requested = yield* start(relay.origin);
        expect(requested).toMatchObject({ state: "requested", featurePolicy: locks });
        fake.approve(requested.confirmCode!, MEMBER_A);
        const replaced = yield* waitForState("configured");
        expect(replaced.machineId).not.toBe(joined.machineId);
        expect(replaced.featurePolicy).toEqual(locks);
        expect(JSON.parse(yield* stateFileText)).not.toHaveProperty("held");
        expect(yield* service.unreadableWorkspaces).toEqual([]);
      }).pipe(onFreshHub({ healthIntervalMs: 60_000 })),
    ),
  );

  const pinOf = Effect.map(stateFileText, (text) => JSON.parse(text).pin.trust);

  it.live("follows a rotation record to the next signing key, on 200 and 304", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const base = yield* makeBaseDir;
        const rotated = yield* Effect.gen(function* () {
          yield* join(fake, relay);
          const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
          const first = yield* pinOf;
          fake.rotateCapabilitiesKey();
          const full = yield* device.signedGet(CAPABILITIES_PATH);
          const second = yield* pinOf;
          expect(second.memberId).toBe(first.memberId);
          expect(second.capabilitiesPublicKey).not.toBe(first.capabilitiesPublicKey);
          fake.rotateCapabilitiesKey();
          expect(
            yield* device.signedGet(CAPABILITIES_PATH, { ifNoneMatch: full.etag! }),
          ).toHaveProperty("status", 304);
          const third = yield* pinOf;
          expect(third.capabilitiesPublicKey).not.toBe(second.capabilitiesPublicKey);
          expect((yield* status).health).toBe("healthy");
          return third;
        }).pipe(Effect.provide(hubLayer(base, { healthIntervalMs: 60_000 })));
        yield* Effect.gen(function* () {
          const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
          expect((yield* device.signedGet(CAPABILITIES_PATH)).status).toBe(200);
          expect(yield* pinOf).toEqual(rotated);
        }).pipe(Effect.provide(hubLayer(base, { healthIntervalMs: 60_000 })));
      }),
    ),
  );

  it.live("pins the next key when the relay rotates before the first answer", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        relay.intercept = (request) =>
          request.url === CAPABILITIES_PATH && request.headers.authorization
            ? relayError(503, "unavailable", true)
            : undefined;
        const requested = yield* start(relay.origin);
        fake.approve(requested.confirmCode!, MEMBER_A);
        yield* waitFor(
          status,
          (view) => view.state === "approved" && view.health === "unreachable",
        );
        const offered = JSON.parse(yield* stateFileText).capabilitiesTrust;
        fake.rotateCapabilitiesKey();
        relay.intercept = undefined;
        yield* waitForState("configured");
        expect((yield* pinOf).capabilitiesPublicKey).not.toBe(offered.capabilitiesPublicKey);
      }).pipe(onFreshHub()),
    ),
  );

  const unverifiable = (request: Recorded): Interception | undefined =>
    request.url === CAPABILITIES_PATH ? { status: 200, body: "{}" } : undefined;

  it.live("fail closed turns company features off until an answer verifies", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const locks = { today: { enabled: false } };
        fake.setFeatureLocks(locks);
        const base = yield* makeBaseDir;
        const hub = hubLayer(base, { failClosed: true, healthIntervalMs: 60_000 });
        yield* Effect.gen(function* () {
          yield* join(fake, relay);
          const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
          // An outage is not a failed verification.
          relay.intercept = (request) =>
            request.url === CAPABILITIES_PATH ? relayError(503, "unavailable", true) : undefined;
          yield* device.signedGet(CAPABILITIES_PATH).pipe(Effect.flip);
          expect((yield* status).featurePolicy).toEqual(locks);
          relay.intercept = unverifiable;
          expect(yield* device.signedGet(CAPABILITIES_PATH).pipe(Effect.flip)).toMatchObject({
            code: "invalid_capabilities",
          });
          expect(yield* status).toMatchObject({
            health: "invalid_capabilities",
            featurePolicy: null,
          });
        }).pipe(Effect.provide(hub));
        yield* Effect.gen(function* () {
          // The restart keeps them off, before and after the first read.
          expect(yield* status).toMatchObject({
            health: "invalid_capabilities",
            featurePolicy: null,
          });
          const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
          yield* device.signedGet(CAPABILITIES_PATH).pipe(Effect.flip);
          expect((yield* status).featurePolicy).toBeNull();
          relay.intercept = undefined;
          yield* device.signedGet(CAPABILITIES_PATH);
          expect(yield* status).toMatchObject({ health: "healthy", featurePolicy: locks });
          expect(JSON.parse(yield* stateFileText)).not.toHaveProperty("unverified");
        }).pipe(Effect.provide(hubLayer(base, { failClosed: true, healthIntervalMs: 60_000 })));
      }),
    ),
  );

  it.live("fail closed keeps features off through Join again, even with no locks", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const joined = yield* join(fake, relay);
        expect(joined.featurePolicy).toBeUndefined();
        const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
        relay.intercept = unverifiable;
        yield* device.signedGet(CAPABILITIES_PATH).pipe(Effect.flip);
        expect((yield* status).featurePolicy).toBeNull();
        relay.intercept = undefined;
        const requested = yield* start(relay.origin);
        expect(requested).toMatchObject({ state: "requested", featurePolicy: null });
        fake.approve(requested.confirmCode!, MEMBER_A);
        expect((yield* waitForState("configured")).featurePolicy).toBeUndefined();
      }).pipe(onFreshHub({ failClosed: true, healthIntervalMs: 60_000 })),
    ),
  );

  /** A pinned join with locks and the pool rule whose answers stopped verifying, then Join again. */
  const replacePinned = (fake: FakeRelay, relay: Forwarder, locks?: object) =>
    Effect.gen(function* () {
      if (locks) fake.setFeatureLocks(locks);
      relay.rewriteSignedCapabilities = (body) =>
        JSON.stringify({ ...JSON.parse(body), pool: { sandboxes: { required: "on" } } });
      const joined = yield* join(fake, relay);
      relay.rewriteSignedCapabilities = undefined;
      const service = yield* Enrolment.BanneretEnrolment;
      const device = (yield* service.relay(relay.origin))!;
      expect(yield* device.sandboxesRequired!).toBe(true);
      relay.intercept = (request) =>
        request.url === CAPABILITIES_PATH ? { status: 200, body: "{}" } : undefined;
      yield* device.signedGet(CAPABILITIES_PATH).pipe(Effect.flip);
      relay.intercept = undefined;
      const requested = yield* start(relay.origin);
      return { joined, device, requested };
    });

  it.live("a keyless approval never replaces a pinned join and keeps its hold", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const locks = { today: { enabled: false } };
        const { device, requested } = yield* replacePinned(fake, relay, locks);
        relay.unsigned = true;
        fake.approve(requested.confirmCode!, MEMBER_A);
        const waiting = yield* waitFor(
          status,
          (view) => view.state === "approved" && view.health === "invalid_capabilities",
        );
        expect(waiting.featurePolicy).toEqual(locks);
        const saved = JSON.parse(yield* stateFileText);
        expect(saved.held).toEqual({
          featurePolicy: locks,
          safeguards: nothingOn,
          sandboxesRequired: true,
          signingRequired: true,
        });
        expect(saved).not.toHaveProperty("capabilitiesTrust");
        expect(yield* device.sandboxesRequired!).toBe(true);
        // Setup waits: no capabilities read with the new token, so nothing can enrol it unpinned.
        const seen = yield* requestsDuring(relay);
        expect(seen.filter((r) => r.url === CAPABILITIES_PATH)).toEqual([]);
        expect(yield* status).toMatchObject({ state: "approved" });
      }).pipe(onFreshHub()),
    ),
  );

  it.live("a reissue that drops the key under a pinned replacement stays in setup", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        // No locks: the pinned join alone must still hold.
        const { requested } = yield* replacePinned(fake, relay);
        relay.intercept = (request) =>
          request.url === CAPABILITIES_PATH && request.headers.authorization
            ? relayError(401, "unauthenticated")
            : undefined;
        fake.approve(requested.confirmCode!, MEMBER_A);
        yield* waitFor(stateFileText, (text) => text.includes('"capabilitiesTrust"'));
        relay.unsigned = true;
        yield* waitFor(
          status,
          (view) => view.state === "approved" && view.health === "invalid_capabilities",
        );
        relay.intercept = undefined;
        const saved = JSON.parse(yield* stateFileText);
        expect(saved).not.toHaveProperty("capabilitiesTrust");
        expect(saved.held).toEqual({
          safeguards: nothingOn,
          sandboxesRequired: true,
          signingRequired: true,
        });
        yield* requestsDuring(relay);
        expect(yield* status).toMatchObject({ state: "approved", health: "invalid_capabilities" });
      }).pipe(onFreshHub()),
    ),
  );

  it.live("an unsigned token_revoked during a pinned replacement keeps the hold", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const locks = { today: { enabled: false } };
        const { device, requested } = yield* replacePinned(fake, relay, locks);
        relay.intercept = (request) =>
          request.url === CAPABILITIES_PATH && request.headers.authorization
            ? relayError(401, "token_revoked")
            : undefined;
        fake.approve(requested.confirmCode!, MEMBER_A);
        const refused = yield* waitFor(
          status,
          (view) => view.state === "approved" && view.health === "refused",
        );
        expect(refused.featurePolicy).toEqual(locks);
        const secrets = yield* secretsOnDisk;
        expect(secrets.key).toBeDefined();
        expect(secrets.token).toBeDefined();
        expect(JSON.parse(yield* stateFileText).held).toEqual({
          featurePolicy: locks,
          safeguards: nothingOn,
          sandboxesRequired: true,
          signingRequired: true,
        });
        expect(yield* device.sandboxesRequired!).toBe(true);
        // The refusal backs off (here capped at 1 s) instead of retrying at once.
        const retries = yield* requestsDuring(relay, 500);
        expect(retries.filter((r) => r.url === CAPABILITIES_PATH).length).toBeLessThanOrEqual(1);
        relay.intercept = undefined;
        const configured = yield* waitForState("configured");
        expect(configured.featurePolicy).toEqual(locks);
        expect(JSON.parse(yield* stateFileText)).toHaveProperty("pin");
      }).pipe(onFreshHub({ maxBackoffMs: 1000 })),
    ),
  );

  it.live.each([
    ["pinned", "token_revoked"],
    ["unsigned", "unknown_device"],
  ] as const)("a refused %s device sends no data until a verified answer", ([pin, code]) =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        relay.unsigned = pin === "unsigned";
        yield* join(fake, relay);
        const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
        relay.intercept = (request) =>
          request.headers.authorization ? relayError(401, code) : undefined;
        yield* waitFor(status, (view) => view.health === "refused");
        expect(
          yield* device.signedChat("POST", "channels", { name: "x" }).pipe(Effect.flip),
        ).toMatchObject({ code: "suspended" });
        // Several health intervals (FAST: 150 ms) and backoffs (at most 100 ms).
        const seen = yield* requestsDuring(relay, 800);
        expect(seen.length).toBeGreaterThan(1);
        for (const request of seen) {
          expect({ method: request.method, url: request.url, body: request.body }).toEqual({
            method: "GET",
            url: CAPABILITIES_PATH,
            body: "",
          });
        }
        // An answer that does not verify, or (unsigned) fails the schema, keeps the device quiet.
        relay.intercept = (request) =>
          request.url === CAPABILITIES_PATH && request.headers.authorization
            ? { status: 200, body: '{"me":5}' }
            : request.headers.authorization
              ? relayError(401, code)
              : undefined;
        const unverified = yield* requestsDuring(relay, 400);
        expect(unverified.every((r) => r.url === CAPABILITIES_PATH)).toBe(true);
        expect(yield* status).toMatchObject({ state: "configured", health: "refused" });
        relay.intercept = undefined;
        if (pin === "unsigned") {
          // A schema-valid answer proves nothing without a signature: only joining again lifts it.
          const unsigned = yield* requestsDuring(relay, 600);
          expect(unsigned.every((r) => r.url === CAPABILITIES_PATH)).toBe(true);
          expect(yield* status).toMatchObject({ state: "configured", health: "refused" });
          return;
        }
        yield* waitFor(status, (view) => view.health === "healthy");
        yield* waitFor(
          Effect.sync(() => relay.requests.some((r) => r.url === "/relay/v1/facts")),
          (sent) => sent,
        );
      }).pipe(onFreshHub()),
    ),
  );

  it.live("a capabilities read that began before a refusal cannot lift it", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
        const old = yield* device.signedGet(CAPABILITIES_PATH);
        const caps = old.body as { me: { id: string } };
        const parked = Promise.withResolvers<Recorded>();
        const release = Promise.withResolvers<Interception>();
        let park = true;
        let refuse = false;
        relay.intercept = (request) => {
          if (refuse && request.headers.authorization) return relayError(401, "token_revoked");
          if (request.url === CAPABILITIES_PATH && park) {
            park = false;
            parked.resolve(request);
            return release.promise;
          }
        };
        const read = yield* device.signedGet(CAPABILITIES_PATH).pipe(Effect.forkScoped);
        const request = yield* Effect.promise(() => parked.promise);
        refuse = true;
        yield* waitFor(status, (view) => view.health === "refused");
        // Past the facts hold, so only the read's own start decides.
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- the hold is real time; no event marks its end.
        yield* Effect.sleep(400);
        // The read began before the refusal and now returns a verified answer.
        release.resolve(
          signedCapability(fake, request, JSON.stringify(caps), {
            memberId: caps.me.id,
            etag: old.etag!,
            revision: old.capabilitiesStamp!.revision,
          }),
        );
        yield* Fiber.join(read);
        expect(yield* status).toMatchObject({ state: "configured", health: "refused" });
        expect(
          yield* device.signedChat("POST", "channels", { name: "x" }).pipe(Effect.flip),
        ).toMatchObject({ code: "suspended" });
      }).pipe(Effect.scoped, onFreshHub()),
    ),
  );

  it.live("concurrent confirms share one heartbeat and each waits from its own start", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
        const held = Promise.withResolvers<Interception>();
        relay.intercept = (request) =>
          request.url === "/relay/v1/facts" ? held.promise : undefined;
        relay.requests.length = 0;
        const began = yield* Clock.currentTimeMillis;
        yield* Effect.all(
          [
            device.confirmCapabilitiesVersion!,
            device.confirmCapabilitiesVersion!,
            device.confirmCapabilitiesVersion!,
          ],
          { concurrency: "unbounded" },
        );
        const waited = (yield* Clock.currentTimeMillis) - began;
        expect(relay.requests.filter((r) => r.url === "/relay/v1/facts")).toHaveLength(1);
        // Serial waits would take three times as long.
        expect(waited).toBeLessThan(CONFIRM_TEST_MS * 2.5);
        held.resolve({ status: 200, body: "{}" });
      }).pipe(onFreshHub({ healthIntervalMs: 60_000, confirmMs: CONFIRM_TEST_MS })),
    ),
  );

  it.live("a refusal survives a restart: no data before a verified answer lifts it", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const base = yield* makeBaseDir;
        const refuseSigned = (request: Recorded) =>
          request.headers.authorization ? relayError(401, "token_revoked") : undefined;
        yield* Effect.gen(function* () {
          yield* join(fake, relay);
          relay.intercept = refuseSigned;
          yield* waitFor(status, (view) => view.health === "refused");
          yield* waitFor(stateFileText, (text) => JSON.parse(text).refused === true);
        }).pipe(Effect.provide(hubLayer(base)));
        relay.requests.length = 0;
        yield* Effect.gen(function* () {
          expect(yield* status).toMatchObject({ state: "configured", health: "refused" });
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- proving silence needs a window; no event marks "no request was sent".
          yield* Effect.sleep(400);
          // Everything since the restart, start-up included.
          for (const request of relay.requests)
            expect({ method: request.method, url: request.url, body: request.body }).toEqual({
              method: "GET",
              url: CAPABILITIES_PATH,
              body: "",
            });
          relay.intercept = undefined;
          yield* waitFor(status, (view) => view.health === "healthy");
          expect(JSON.parse(yield* stateFileText)).not.toHaveProperty("refused");
        }).pipe(Effect.provide(hubLayer(base)));
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("a relay that answers capabilities but refuses facts backs off instead of flapping", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        const refusedAt: number[] = [];
        relay.intercept = (request) => {
          if (request.url !== "/relay/v1/facts") return undefined;
          // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- a live relay; only the ratio of gaps is asserted.
          refusedAt.push(performance.now());
          return relayError(401, "token_revoked");
        };
        yield* waitFor(status, (view) => view.health === "refused");
        // FAST: a 150 ms interval. Flapping refused facts at a steady pace; the hold doubles each time.
        yield* waitFor(
          Effect.sync(() => refusedAt.length),
          (count) => count >= 4,
          10_000,
        );
        // Each hold is a floor however slow the runner is; flapping kept every gap near one interval.
        const gaps = refusedAt.slice(1, 4).map((at, index) => at - refusedAt[index]!);
        const interval = FAST.healthIntervalMs!;
        gaps.forEach((gap, index) =>
          expect(gap).toBeGreaterThanOrEqual(interval * 2 ** index - 10),
        );
        relay.intercept = undefined;
        yield* waitFor(status, (view) => view.health === "healthy", 10_000);
      }).pipe(onFreshHub()),
    ),
  );

  it.live("confirms a relay-side capabilities change with one heartbeat now", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* join(fake, relay);
        const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
        relay.intercept = (request) =>
          request.url === "/relay/v1/facts"
            ? { status: 200, body: JSON.stringify({ capabilitiesVersion: "c-next" }) }
            : undefined;
        relay.requests.length = 0;
        expect(yield* device.confirmCapabilitiesVersion!).toBe("c-next");
        const facts = () => relay.requests.filter((r) => r.url === "/relay/v1/facts").length;
        expect(facts()).toBeGreaterThan(0);
        const sent = facts();
        // Rate-limited: a second confirm right away reads the version without another heartbeat.
        expect(yield* device.confirmCapabilitiesVersion!).toBe("c-next");
        expect(facts()).toBe(sent);
      }).pipe(onFreshHub({ healthIntervalMs: 60_000 })),
    ),
  );

  it.live.each(["clock wait", "counter retry"] as const)(
    "a call parked at the %s is not sent once the device is refused",
    (parkAt) =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          const base = yield* makeBaseDir;
          yield* join(fake, relay).pipe(Effect.provide(hubLayer(base)));
          if (parkAt === "clock wait") {
            // A saved mark just ahead: after the restart, every signed call first waits for it.
            const fs = yield* FileSystem.FileSystem;
            const file = `${base}/userdata/banneret/relays/${Enrolment.relayHash(relay.origin)}.json`;
            const saved = JSON.parse(yield* fs.readFileString(file));
            saved.counterMark = String(BigInt((yield* Clock.currentTimeMillis) + 2000) * 1000n);
            yield* fs.writeFileString(file, JSON.stringify(saved));
          }
          const parked = Promise.withResolvers<void>();
          const release = Promise.withResolvers<{ status: number; body: string }>();
          let refuse = false;
          relay.intercept = (request) => {
            if (request.url === "/relay/v1/facts" && refuse)
              return relayError(401, "token_revoked");
            if (request.url === "/relay/v1/machines" && parkAt === "counter retry") {
              parked.resolve();
              return release.promise;
            }
          };
          yield* Effect.gen(function* () {
            const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
            const clock = yield* Clock.Clock;
            let sleeps = 0;
            // Only this call sees a clock far behind the mark; its first sleep is the clock wait.
            const behind: Clock.Clock = Object.assign(Object.create(clock), {
              currentTimeMillis: Effect.map(clock.currentTimeMillis, (now) => now - 10_000),
              sleep: (duration: Duration.Duration) =>
                sleeps++ > 0
                  ? clock.sleep(duration)
                  : Effect.sync(() => parked.resolve()).pipe(
                      Effect.andThen(Effect.promise(() => release.promise)),
                      Effect.asVoid,
                    ),
            });
            const before = relay.requests.length;
            const call = yield* device
              .signedGet("/relay/v1/machines")
              .pipe(
                parkAt === "clock wait" ? Effect.provideService(Clock.Clock, behind) : (e) => e,
                Effect.flip,
                Effect.forkScoped,
              );
            yield* Effect.promise(() => parked.promise);
            refuse = true;
            yield* waitFor(status, (view) => view.health === "refused");
            release.resolve(relayError(401, "counter_reused"));
            expect(yield* Fiber.join(call)).toMatchObject({ code: "suspended" });
            const sent = relay.requests.slice(before).filter((r) => r.url === "/relay/v1/machines");
            expect(sent).toHaveLength(parkAt === "clock wait" ? 0 : 1);
          }).pipe(Effect.provide(hubLayer(base)), Effect.scoped);
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.live("shows the connection as forbidden when the relay refuses the secret patterns", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          relay.intercept = (request) =>
            request.url === "/relay/v1/chat/secret-patterns"
              ? relayError(403, "forbidden")
              : undefined;
          yield* join(fake, relay);
          yield* waitFor(status, (view) => view.health === "forbidden");
          // The heartbeat needs the list to check what it sends.
          expect(relay.requests.some((request) => request.url === "/relay/v1/facts")).toBe(false);
          relay.intercept = undefined;
          yield* waitFor(status, (view) => view.health === "healthy");
        }).pipe(onFreshHub()),
      patternsFixture,
    ),
  );

  it.live("refuses a first pattern document that does not match the signed digest", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          relay.rewrite = (request, body) =>
            request.url === "/relay/v1/chat/secret-patterns"
              ? JSON.stringify({ ...JSON.parse(body), patterns: [] })
              : body;
          yield* join(fake, relay);
          const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
          expect(yield* device.secretScanner.pipe(Effect.flip)).toMatchObject({
            code: SECRET_PATTERNS_UNAVAILABLE,
          });
          relay.rewrite = undefined;
          expect((yield* device.secretScanner).has(fixture)).toBe(true);
        }).pipe(onFreshHub({ healthIntervalMs: 60_000 })),
      patternsFixture,
    ),
  );

  it.live("keeps the installed patterns when a new digest's document does not match", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          yield* join(fake, relay);
          const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
          expect((yield* device.secretScanner).has(fixture)).toBe(true);
          relay.rewriteSignedCapabilities = (body) => {
            const caps = JSON.parse(body);
            return JSON.stringify({
              ...caps,
              chat: { ...caps.chat, secretPatternDigest: "sha256:" + "0".repeat(64) },
            });
          };
          fake.bumpCapabilities();
          yield* device.signedGet(CAPABILITIES_PATH);
          expect((yield* device.secretScanner).has(fixture)).toBe(true);
          expect(
            relay.requests.filter((r) => r.url === "/relay/v1/chat/secret-patterns").length,
          ).toBeGreaterThan(1);
        }).pipe(onFreshHub({ healthIntervalMs: 60_000 })),
      patternsFixture,
    ),
  );
});

describe("join again after the relay revoked this machine", () => {
  const relayError = (status: number, code: string) => ({
    status,
    body: JSON.stringify({ error: { code, message: "No.", retryable: false } }),
  });
  /** How a relay answers a route it never registered, such as chat with chat and pause both off. */
  const noSuchCall = relayError(404, "not_found");
  const founder: PersonInput = MEMBER_A;
  const staff: PersonInput = { login: "member-b", role: "staff" };
  const bearer = (request: Recorded) => String(request.headers.authorization ?? "");
  const hasNoPauseState = { chat: false, pauseResource: false } as const;

  /** A pinned or unpinned join whose token the relay then refuses, up to Join again. */
  const revokedThenJoinAgain = (
    fake: FakeRelay,
    relay: Forwarder,
    person: PersonInput,
    answer: (request: Recorded) => Interception | Promise<Interception> | undefined,
    code = "token_revoked",
  ) =>
    Effect.gen(function* () {
      yield* join(fake, relay, person);
      const revoked = `Bearer ${(yield* secretsOnDisk).token}`;
      // Only signed-in calls: Join again first reads the public document, which carries no token.
      relay.intercept = (request) => {
        if (bearer(request) === "") return undefined;
        return bearer(request) === revoked ? relayError(401, code) : answer(request);
      };
      yield* waitFor(status, (view) => view.health === "refused");
      return yield* start(relay.origin);
    });

  const companyTools = Effect.suspend(() =>
    Effect.gen(function* () {
      const enrolment = yield* Enrolment.BanneretEnrolment;
      const pause = yield* makePauseStore;
      return {
        held: yield* enrolment.unreadableWorkspaces,
        boardTool: yield* Features.toolsFeatureEnabled("banneret_board", focus.origin),
        automaticWork: yield* pause.whenRunning(Effect.succeed(true), Effect.succeed(false)),
      };
    }).pipe(Effect.provide(Features.layer)),
  );
  const usable = { held: [], boardTool: true, automaticWork: true };
  const heldBack = () => ({
    held: [`ent-${Enrolment.relayHash(focus.origin)}`],
    boardTool: false,
    automaticWork: false,
  });

  it.live.each(
    [
      { relayOffers: "no chat and no pause", options: hasNoPauseState, reads: [] },
      // The fake offers no chat unless asked.
      { relayOffers: "pause only", options: {}, reads: ["/relay/v1/chat/pause"] },
      {
        relayOffers: "chat only",
        options: { chat: true, pauseResource: false },
        reads: ["/relay/v1/chat/me/settings"],
      },
      { relayOffers: "chat and pause", options: { chat: true }, reads: ["/relay/v1/chat/pause"] },
    ].flatMap((offer) => [
      { ...offer, person: founder },
      { ...offer, person: staff },
    ]),
  )(
    "sets up $person.role again on a relay with $relayOffers, across restarts",
    ({ options, person, reads }) =>
      withFake(
        (fake, relay) =>
          Effect.gen(function* () {
            const base = yield* makeBaseDir;
            const hub = () => hubLayer(base, { healthIntervalMs: 60_000 });
            const probes: string[] = [];
            let capabilitiesDown = true;
            const noState = options === hasNoPauseState;
            const answer = (request: Recorded) => {
              if (request.url.startsWith("/relay/v1/chat/")) {
                probes.push(request.url);
                if (noState) return noSuchCall;
              }
              return capabilitiesDown && request.url === CAPABILITIES_PATH
                ? relayError(503, "unavailable")
                : undefined;
            };
            // Joined first, then revoked, then Join again, left waiting for approval.
            const requested = yield* revokedThenJoinAgain(fake, relay, person, answer).pipe(
              Effect.provide(hubLayer(base, { healthIntervalMs: 20 })),
            );
            yield* Effect.gen(function* () {
              expect(yield* status).toMatchObject({ state: "requested" });
              expect(yield* companyTools).toEqual(heldBack());
              fake.approve(requested.confirmCode!, person);
              yield* waitForState("approved");
              expect(yield* companyTools).toEqual(heldBack());
            }).pipe(Effect.provide(hub()));
            // Restarted at `approved`.
            yield* Effect.gen(function* () {
              expect(yield* status).toMatchObject({ state: "approved" });
              expect(yield* companyTools).toEqual(heldBack());
              probes.length = 0;
              capabilitiesDown = false;
              const view = yield* waitFor(
                status,
                (next) => next.state === "configured" && next.health === "healthy",
              );
              expect(view).toMatchObject({ me: { role: { id: person.role } } });
              expect(probes).toEqual(reads);
              expect(yield* companyTools).toEqual(usable);
            }).pipe(Effect.provide(hub()));
            // Restarted after recovery.
            yield* Effect.gen(function* () {
              yield* waitFor(status, (view) => view.health === "healthy");
              expect(yield* companyTools).toEqual(usable);
            }).pipe(Effect.provide(hub()));
          }),
        options,
      ),
  );

  it.live("never takes a 404, a public document, a denial or an outage as verification", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          let answered: Interception | undefined = noSuchCall;
          const requested = yield* revokedThenJoinAgain(fake, relay, founder, (request) =>
            request.url === CAPABILITIES_PATH ? answered : undefined,
          );
          fake.approve(requested.confirmCode!, founder);
          for (const [interception, health] of [
            [noSuchCall, "invalid_reply"],
            [
              { status: 200, body: JSON.stringify({ displayName: "Public" }) },
              "invalid_capabilities",
            ],
            [relayError(403, "forbidden"), "forbidden"],
            [relayError(401, "token_revoked"), "refused"],
            [
              {
                status: 503,
                body: '{"error":{"code":"unavailable","message":"No.","retryable":true}}',
              },
              "unreachable",
            ],
          ] as const) {
            answered = interception;
            yield* waitFor(status, (view) => view.health === health);
            expect(yield* status).toMatchObject({ state: "approved" });
            expect(yield* companyTools).toEqual(heldBack());
          }
          answered = undefined;
          yield* waitForState("configured");
          expect(yield* companyTools).toEqual(usable);
        }).pipe(onFreshHub({ healthIntervalMs: 20 })),
      hasNoPauseState,
    ),
  );

  it.live("offers recovery when a relay with chat cannot report its pause state", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          const service = yield* Enrolment.BanneretEnrolment;
          const requested = yield* revokedThenJoinAgain(fake, relay, founder, (request) =>
            request.url === "/relay/v1/chat/me/settings" ? noSuchCall : undefined,
          );
          fake.approve(requested.confirmCode!, founder);
          yield* waitFor(
            status,
            (view) => view.state === "approved" && view.health === "invalid_reply",
          );
          expect(yield* companyTools).toEqual(heldBack());
          // Cancel keeps the safeguards; only removing the join drops them.
          yield* service.cancel(relay.origin);
          expect(yield* companyTools).toEqual(heldBack());
          const again = yield* start(relay.origin);
          fake.approve(again.confirmCode!, founder);
          yield* waitFor(
            status,
            (view) => view.state === "approved" && view.health === "invalid_reply",
          );
          yield* service.leave(relay.origin, "forget");
          expect(yield* service.unreadableWorkspaces).toEqual([]);
          const fresh = yield* start(relay.origin);
          fake.approve(fresh.confirmCode!, founder);
          yield* waitForState("configured");
        }).pipe(onFreshHub({ healthIntervalMs: 20 })),
      { chat: true, pauseResource: false },
    ),
  );

  it.live.each([
    { join: "pinned", named: "another machine", machineId: "m_other" },
    { join: "unpinned", named: "another machine", machineId: "m_other" },
    { join: "unpinned", named: "no machine", machineId: undefined },
  ])("keeps the hold when the $join answer names $named", ({ join: kind, machineId }) =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          const pinned = kind === "pinned";
          relay.unsigned = !pinned;
          let wrong = false;
          const name = (body: string) => {
            const parsed = JSON.parse(body);
            if (wrong) parsed.me.machineId = machineId;
            else if (!pinned) parsed.me.machineId = enrolled;
            return JSON.stringify(parsed);
          };
          let enrolled: string | undefined;
          if (pinned) relay.rewriteSignedCapabilities = name;
          else
            relay.rewrite = (request, body) => {
              if (request.url === "/relay/v1/enroll/poll") {
                enrolled = JSON.parse(body).machineId ?? enrolled;
              }
              return request.url === CAPABILITIES_PATH && request.headers.authorization
                ? name(body)
                : body;
            };
          const requested = yield* revokedThenJoinAgain(
            fake,
            relay,
            founder,
            () => undefined,
            // An unpinned `token_revoked` ends the join instead, which holds nothing back.
            pinned ? "token_revoked" : "bad_signature",
          );
          wrong = true;
          fake.approve(requested.confirmCode!, founder);
          yield* waitFor(
            status,
            (view) => view.state === "approved" && view.health === "invalid_capabilities",
          );
          expect(yield* companyTools).toEqual(heldBack());
          wrong = false;
          yield* waitForState("configured");
          expect(yield* companyTools).toEqual(usable);
        }).pipe(onFreshHub({ healthIntervalMs: 20 })),
      hasNoPauseState,
    ),
  );

  it.live("drops a setup answer that arrives after the person cancelled", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          const service = yield* Enrolment.BanneretEnrolment;
          const reached = Promise.withResolvers<void>();
          const release = Promise.withResolvers<void>();
          let gate = false;
          const requested = yield* revokedThenJoinAgain(fake, relay, founder, (request) => {
            if (!gate || !request.url.startsWith("/relay/v1/machines?")) return undefined;
            gate = false;
            reached.resolve();
            return release.promise.then(() => undefined as never);
          });
          gate = true;
          fake.approve(requested.confirmCode!, founder);
          yield* Effect.promise(() => reached.promise);
          yield* service.cancel(relay.origin);
          release.resolve();
          yield* requestsDuring(relay);
          expect(yield* status).toMatchObject({ state: "none", reason: "forgotten" });
          expect(yield* companyTools).toEqual(heldBack());
          const again = yield* start(relay.origin);
          fake.approve(again.confirmCode!, founder);
          yield* waitForState("configured");
          expect(yield* companyTools).toEqual(usable);
        }).pipe(onFreshHub({ healthIntervalMs: 20 })),
      hasNoPauseState,
    ),
  );

  it.live("joins again after an unpinned revocation, which holds nothing back", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          relay.unsigned = true;
          yield* join(fake, relay, staff);
          const revoked = `Bearer ${(yield* secretsOnDisk).token}`;
          relay.intercept = (request) =>
            bearer(request) === revoked ? relayError(401, "token_revoked") : undefined;
          yield* waitForState("revoked");
          yield* join(fake, relay, staff);
          expect(yield* companyTools).toEqual(usable);
        }).pipe(onFreshHub({ healthIntervalMs: 20 })),
      hasNoPauseState,
    ),
  );
});
