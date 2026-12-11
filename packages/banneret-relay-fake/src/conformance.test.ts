import projectBoard from "../../../docs/banneret/relay-v1/examples/snapshot-project-board.json" with { type: "json" };
import transfer from "../../../docs/banneret/relay-v1/fixtures/lease-fold/takeover-transfer.json" with { type: "json" };
// @effect-diagnostics nodeBuiltinImport:off - the suite makes random ids with node:crypto.
import * as NodeCrypto from "node:crypto";

import type {
  BanneretBoardLease,
  BanneretBoardTask,
  NamedRolePermission,
  PersonaCommand,
  PersonaResult,
  RelayOwners,
  RelaySource,
  PoolConfig,
  PoolHostFacts,
  PoolFounderView,
  PoolSandbox,
  PoolNextResponse,
  PoolView,
} from "@t3tools/contracts";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type TestContext,
} from "vite-plus/test";

import relayDefaults from "../../../docs/banneret/template-pack/relay-defaults.json" with { type: "json" };
import { RelayClient, rfc3339, SseReader, type Reply } from "./client.ts";
import { type FakeRelay, type FakeRelayOptions, startFakeRelay } from "./fake.ts";
import {
  generateMachineKey,
  keyFromSeed,
  publicKeyFromBase64,
  sign,
  verify,
  type MachineKey,
} from "./signing.ts";
import { listExamples, loadSpec, readExample } from "./spec.ts";

/**
 * The /relay/v1 conformance suite. It speaks HTTP only, so it runs against any relay:
 * - by default, a fake relay started here on an ephemeral port;
 * - with BANNERET_RELAY_URL=<origin>, that relay, which must expose the /conformance/v1 control surface and run
 *   without the network identity check (see docs/banneret/relay-v1/FAKE.md).
 */
const external = process.env.BANNERET_RELAY_URL;
const spec = loadSpec();

const parseTeamFeatures = (value: string) =>
  value
    .split(",")
    .map((feature) => feature.trim())
    .filter(Boolean) as NonNullable<FakeRelayOptions["teamFeatures"]>;

/** The code host the fake's board lives on, as a review ask names it. */
const CODE_HOST = { tracker: "github", host: "github.com" };

const poolExample = readExample("pool-config.json") as PoolConfig;
const {
  wait_limit: _wait,
  extension: _extension,
  ...baselineSandboxPolicy
} = poolExample.sandboxes;

let fake: FakeRelay | undefined;
let client: RelayClient;

it("parses external Team features in configured order, ignoring whitespace and empty entries", () => {
  expect(parseTeamFeatures(" meeting_links , , presence ")).toEqual(["meeting_links", "presence"]);
  expect(parseTeamFeatures(" , ")).toEqual([]);
});

beforeAll(async () => {
  if (external) {
    client = new RelayClient(external);
    return;
  }
  fake = await startFakeRelay({
    autoApprove: false,
    retryAfterMs: 0,
    chat: {
      channels: { maxMembers: 500 },
      agentAsks: { enabled: true },
      handoffs: { enabled: true, stallAfter: "1s" },
      reviews: { enabled: true },
      boards: [{ board: "platform", channel: "task-talk" }],
    },
    skills: [
      {
        name: "publish",
        description: "Publish a release.",
        text: "---\nname: publish\ndescription: Publish a release.\n---\nVerify the release.",
        locked: true,
      },
    ],
    pool: {
      ...poolExample,
      enabled: true,
      queue_policy: false,
      sandboxes: { ...baselineSandboxPolicy, extend: "1h" },
    },
  });
  client = new RelayClient(fake.url);
});

afterAll(async () => {
  await fake?.close();
});

/** Runs one case against its own fake, for switches and clocks the shared relay does not have. */
async function onOwnFake(
  options: NonNullable<Parameters<typeof startFakeRelay>[0]>,
  run: (relay: FakeRelay) => Promise<void>,
) {
  const own = await startFakeRelay({ autoApprove: false, retryAfterMs: 0, ...options });
  const shared = client;
  client = new RelayClient(own.url);
  try {
    await run(own);
  } finally {
    client = shared;
    await own.close();
  }
}

const vectorSeed = Uint8Array.from({ length: 32 }, (_, index) => index);
const randomText = (bytes: number) => NodeCrypto.randomBytes(bytes).toString("hex");
const newLogin = () => `c-${randomText(5)}`;

const machineFacts = (environmentId: string, label = "Conformance server") => ({
  environmentId,
  label,
  kind: "server",
  hostname: "conformance-host",
  os: "Ubuntu 24.04",
  hubVersion: "0.4.2",
  policyFingerprint: null,
  sandbox: { enabled: false, image: null },
});

const expectSchema = (schema: string, body: unknown) => {
  expect(spec.check(schema, body), `${schema}: ${JSON.stringify(body)}`).toBeNull();
};

const expectError = (reply: Reply, status: number, code: string) => {
  expect(reply.status, JSON.stringify(reply.body)).toBe(status);
  expectSchema("Error", reply.body);
  expect((reply.body as { error: { code: string } }).error.code).toBe(code);
};

interface Started {
  readonly key: MachineKey;
  readonly environmentId: string;
  readonly pairingId: string;
  readonly confirmCode: string;
  readonly expiresAt: string;
}

const startPairing = async (
  environmentId = `env_${NodeCrypto.randomUUID()}`,
  poolHostId?: string,
  os?: string,
  sandboxImage?: string,
): Promise<Started> => {
  const key = generateMachineKey();
  const reply = await client.send(key, "POST", "/relay/v1/enroll/start", {
    body: {
      publicKey: key.publicKey,
      machine: {
        ...machineFacts(environmentId),
        ...(poolHostId ? { poolHostId } : {}),
        ...(os ? { os } : {}),
        ...(sandboxImage ? { sandbox: { enabled: true, image: sandboxImage } } : {}),
      },
    },
  });
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  expectSchema("EnrolStartResponse", reply.body);
  const body = reply.body as { pairingId: string; confirmCode: string; expiresAt: string };
  return { key, environmentId, ...body };
};

const poll = async (started: Started) => {
  const reply = await client.send(started.key, "POST", "/relay/v1/enroll/poll", {
    body: { pairingId: started.pairingId },
  });
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  expectSchema("EnrolPollResponse", reply.body);
  return reply.body as {
    state: string;
    expiresAt: string;
    machineId?: string;
    token?: string;
    memberId?: string;
    capabilitiesPublicKey?: string;
    reason?: string;
  };
};

const confirm = (started: Started, person: Record<string, unknown>, code = started.confirmCode) =>
  client.control(`/pairings/${started.pairingId}/confirm`, { code, person });

interface Enrolled {
  readonly key: MachineKey;
  readonly environmentId: string;
  readonly machineId: string;
  readonly token: string;
  readonly login: string;
  readonly memberId?: string;
  readonly capabilitiesPublicKey?: string;
}

const enrol = async (
  options: {
    login?: string;
    role?: string;
    admission?: "member" | "outside";
    repoKeys?: readonly string[];
    environmentId?: string;
    poolHostId?: string;
    os?: string;
    sandboxImage?: string;
  } = {},
): Promise<Enrolled> => {
  const login = options.login ?? newLogin();
  const started = await startPairing(
    options.environmentId,
    options.poolHostId,
    options.os,
    options.sandboxImage,
  );
  await confirm(started, {
    login,
    role: options.role ?? (options.admission === "outside" ? "outside" : "founder"),
    admission: options.admission,
    repoKeys: options.repoKeys,
  });
  const approved = await poll(started);
  expect(approved.state).toBe("approved");
  if (approved.token === undefined || approved.machineId === undefined) {
    throw new Error("approved without a token");
  }
  return {
    key: started.key,
    environmentId: started.environmentId,
    machineId: approved.machineId,
    token: approved.token,
    login,
    ...(approved.memberId && { memberId: approved.memberId }),
    ...(approved.capabilitiesPublicKey && {
      capabilitiesPublicKey: approved.capabilitiesPublicKey,
    }),
  };
};

const call = (machine: Enrolled, method: string, target: string, body?: unknown) =>
  client.send(machine.key, method, target, {
    token: machine.token,
    device: machine.machineId,
    ...(body === undefined ? {} : { body }),
  });

/** Far more pages of 100 than any list a case reads. */
const MAX_PAGES = 200;

/**
 * Every row of a paged list. A shared relay soon has more than one page, and the contract sets no
 * order, so a row may be on any of them. A relay that never ends the list fails the case.
 */
const allRows = async <T>(machine: Enrolled, path: string, schema: string, key = "items") => {
  const rows: T[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const reply = await call(
      machine,
      "GET",
      path + "?limit=100" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
    );
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expectSchema(schema, reply.body);
    const page = reply.body as Record<string, unknown> & { nextCursor: string | null };
    rows.push(...(page[key] as T[]));
    cursor = page.nextCursor;
    if (cursor !== null) {
      expect(seen.has(cursor), `${path} repeated the cursor ${cursor}`).toBe(false);
      seen.add(cursor);
      expect(seen.size, `${path} has more than ${MAX_PAGES} pages`).toBeLessThan(MAX_PAGES);
    }
  } while (cursor !== null);
  return rows;
};

/** Every conversation the caller can list. */
const allConversations = (machine: Enrolled) =>
  allRows<{ id: string; kind: string; name?: string }>(
    machine,
    "/relay/v1/chat/conversations",
    "ChatConversations",
  );

/** The head's `boards` index, read and validated; undefined when the head names none. */
const readBoardsIndex = async (machine: Enrolled, files: Readonly<Record<string, string>>) => {
  const ref = files.boards;
  if (ref === undefined) return undefined;
  const reply = await call(machine, "GET", `/relay/v1/snapshot/files/${ref.slice(7)}`);
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  expectSchema("SnapshotBoards", reply.body);
  return reply.body as {
    boards: Array<{ id: string; title: string; mode: string; counts: Record<string, number> }>;
  };
};

/** The head ref of the first board in the index: a `board/seed` without `boards` lands there. */
const firstBoardRef = async (machine: Enrolled, files: Readonly<Record<string, string>>) => {
  const first = (await readBoardsIndex(machine, files))?.boards[0];
  return first === undefined ? undefined : files[`board.${first.id}`];
};

interface ListedMachine {
  readonly ownerId: string;
  readonly id: string;
  readonly connected: boolean;
  readonly lastHeardAt?: string | null;
  readonly revocable?: boolean;
  readonly revokedAt?: string;
}

/** Every machine the caller sees, through every page. */
const listMachines = (machine: Enrolled) =>
  allRows<ListedMachine>(machine, "/relay/v1/machines", "MachinesPage");

const factsFor = (machine: Enrolled, name = "facts-request.json") => {
  const body = readExample(name) as { machine: { environmentId: string } };
  body.machine.environmentId = machine.environmentId;
  return body;
};

const openEvents = (machine: Enrolled, lastEventId?: string) =>
  client.events(machine.key, machine.token, machine.machineId, lastEventId);

const EVENT_SCHEMAS: Record<string, string> = {
  "team.changed": "TeamChangedEvent",
  "team.rooms_changed": "TeamRoomsChangedEvent",
  "chat.changed": "ChatChangedEvent",
  "chat.delivery": "ChatDeliveryEvent",
  "chat.pause.changed": "ChatPauseChangedEvent",
  "needs.changed": "NeedsChangedEvent",
  mention: "MentionEvent",
  "bundle.changed": "BundleChangedEvent",
  "staff.removed": "StaffRemovedEvent",
  "capabilities.changed": "CapabilitiesChangedEvent",
  reset: "ResetEvent",
};

const nextEvent = async (reader: SseReader) => {
  const event = await reader.next();
  if (!event) throw new Error("the event stream closed");
  if (event.event.startsWith("chat.") || event.event.startsWith("team."))
    expect(event.id).toBeUndefined();
  else expect(event.id).toBeDefined();
  expectSchema(EVENT_SCHEMAS[event.event] ?? "unknown event", event.data);
  return event;
};

it.skipIf(external)(
  "sends pause invalidations to the affected machines and keeps settings changes separate",
  async () => {
    const first = await enrol();
    const second = await enrol({ login: first.login });
    const teammate = await enrol({ role: "staff" });
    const path = "/relay/v1/chat/";
    const read = (device: Enrolled) => call(device, "GET", path + "pause");
    const personal = (device: Enrolled, paused: boolean) =>
      call(device, "PUT", path + "pause/personal", { paused });
    const company = (device: Enrolled, paused: boolean) =>
      call(device, "PUT", path + "pause/company", { paused });
    const a = await openEvents(first);
    const b = await openEvents(second);
    const other = await openEvents(teammate);
    const invalidation = async (reader: SseReader) => {
      for (;;) {
        const event = await nextEvent(reader);
        if (event.event === "chat.pause.changed") {
          expect(event.data).toEqual({});
          return;
        }
      }
    };

    try {
      expect((await call(second, "GET", "/relay/v1/capabilities")).body).toHaveProperty(
        "pauseResource",
        true,
      );
      const originalSettings = await call(second, "GET", path + "me/settings");
      expectSchema("ChatSettings", originalSettings.body);
      expect(originalSettings.body).toEqual(readExample("chat-settings.json"));
      expect((await read(second)).body).toMatchObject({
        agentsPaused: false,
        companyPaused: false,
      });
      const preferences = (device: Enrolled, agentsReadMyDms: boolean) =>
        call(device, "PATCH", path + "me/settings", {
          agentWakeDefault: "owner",
          agentsReadMyDms,
        });
      expect((await preferences(second, true)).status).toBe(200);
      const [paused, revoked] = await Promise.all([
        personal(first, true),
        preferences(second, false),
      ]);
      expect(paused.status).toBe(200);
      expect(revoked.status).toBe(200);
      await Promise.all([invalidation(a), invalidation(b)]);
      expect((await read(second)).body).toMatchObject({ agentsPaused: true, companyPaused: false });
      expect((await read(teammate)).body).toMatchObject({
        agentsPaused: false,
        companyPaused: false,
      });
      expect((await call(second, "GET", path + "me/settings")).body).toMatchObject({
        agentWakeDefault: "owner",
        agentsReadMyDms: false,
        agentsPaused: true,
      });
      expect((await personal(second, false)).body).toEqual({ paused: false });
      expect((await call(second, "GET", path + "me/settings")).body).toMatchObject({
        agentWakeDefault: "owner",
        agentsReadMyDms: false,
        agentsPaused: false,
      });
      await Promise.all([invalidation(a), invalidation(b)]);
      expectError(await company(teammate, true), 403, "role_permission_missing");
      expect((await company(first, true)).status).toBe(200);
      await Promise.all([invalidation(a), invalidation(b), invalidation(other)]);
      expect((await personal(first, true)).status).toBe(200);
      await Promise.all([invalidation(a), invalidation(b)]);
      expect((await preferences(second, true)).status).toBe(200);
      expect((await read(second)).body).toMatchObject({ agentsPaused: true, companyPaused: true });
      expect((await read(teammate)).body).toMatchObject({
        agentsPaused: false,
        companyPaused: true,
      });
      expect((await company(first, false)).status).toBe(200);
      await Promise.all([invalidation(a), invalidation(b), invalidation(other)]);
      expect((await read(teammate)).body).toMatchObject({
        agentsPaused: false,
        companyPaused: false,
      });
    } finally {
      await company(first, false);
      await Promise.all([a.cancel(), b.cancel(), other.cancel()]);
    }
  },
);

it.skipIf(external)(
  "keeps DM access revoked when a second machine saves a stale wake preference",
  async () => {
    const first = await enrol();
    const second = await enrol({ login: first.login });
    const settings = "/relay/v1/chat/me/settings";
    expect((await call(first, "PATCH", settings, { agentsReadMyDms: true })).status).toBe(200);
    const stale = await call(second, "GET", settings);
    expect(stale.body).toMatchObject({ agentsReadMyDms: true, agentWakeDefault: "everyone" });
    expect((await call(first, "PATCH", settings, { agentsReadMyDms: false })).status).toBe(200);

    const saved = await call(second, "PATCH", settings, { agentWakeDefault: "nobody" });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      agentsReadMyDms: false,
      agentWakeDefault: "nobody",
      agentAsks: (stale.body as { agentAsks: unknown }).agentAsks,
    });
    expect((await call(first, "GET", settings)).body).toEqual(saved.body);
  },
);

it.skipIf(external)("advertises and serves pause while chat delivery is off", () =>
  onOwnFake({ chat: false }, async () => {
    const device = await enrol();
    const routes = "/relay/v1/chat/";
    const signed = await call(device, "GET", "/relay/v1/capabilities");
    expect(signed.body).toHaveProperty("pauseResource", true);
    expect(signed.body).not.toHaveProperty("chat");
    expect((await call(device, "PUT", routes + "pause/personal", { paused: true })).body).toEqual({
      paused: true,
    });
    expect((await call(device, "GET", routes + "pause")).body).toEqual({
      agentsPaused: true,
      companyPaused: false,
    });
    expectError(await call(device, "GET", routes + "deliveries"), 404, "not_found");
  }),
);

it.skipIf(!!external)(
  "scopes tracker project boards, counts, cards, and retained files",
  async () => {
    await onOwnFake({}, async () => {
      const owner = await enrol();
      const repo = "example-org/example-app";
      const repoKey = `sha256:${NodeCrypto.createHash("sha256").update(`github.com/${repo}`).digest("hex")}`;
      const viewer = await enrol({ repoKeys: [repoKey] });
      const target = { repository: "example-org/private-app", repositoryId: "repo_private" };
      const boards = [
        {
          id: "delivery",
          title: "Delivery",
          mode: "status",
          viewers: [owner.login, viewer.login],
          project: { ...projectBoard.project, conversionTarget: target },
        },
        {
          id: "private",
          title: "Private project",
          mode: "dev",
          viewers: [owner.login],
          project: { ...projectBoard.project, id: "project_private" },
        },
      ];
      const draftItem = { ...projectBoard.cards[0]!.projectItem, id: "d".repeat(128) };
      const tasks = [
        {
          id: "open",
          board: "delivery",
          repository: repo,
          projectItem: { id: "item_open", status: "ready" },
        },
        {
          id: "restricted",
          board: "delivery",
          repository: target.repository,
          projectItem: { id: "item_restricted", status: "working" },
        },
        { id: "draft", board: "delivery", projectItem: draftItem },
        {
          id: "private-item",
          board: "private",
          repository: repo,
          projectItem: { id: "item_private", status: "done" },
        },
      ];
      await expect(
        client.control("/board/seed", {
          boards,
          tasks: [{ ...tasks[2], repository: target.repository }],
        }),
      ).rejects.toThrow("A project draft has only a project reference.");
      await client.control("/board/seed", { boards, tasks });
      const advertised = await call(viewer, "GET", "/relay/v1/capabilities");
      expect(advertised.body).toMatchObject({
        sections: expect.arrayContaining([
          expect.objectContaining({
            kind: "board",
            flags: expect.arrayContaining(["status_columns"]),
          }),
        ]),
      });
      const head = async (machine: Enrolled) => {
        const result = await call(machine, "GET", "/relay/v1/snapshot/head");
        expect(result.status).toBe(200);
        return (result.body as { files: Record<string, string> }).files;
      };
      const read = (machine: Enrolled, ref: string) =>
        call(machine, "GET", `/relay/v1/snapshot/files/${ref.slice(7)}`);
      const owners = await head(owner);
      const visible = await head(viewer);
      expect(visible["board.private"]).toBeUndefined();
      expect((await readBoardsIndex(viewer, visible))?.boards).toEqual([
        expect.objectContaining({ id: "delivery", counts: { ready: 2, working: 0, done: 0 } }),
      ]);
      const visibleRef = visible["board.delivery"]!;
      const file = await read(viewer, visibleRef);
      expectSchema("SnapshotBoard", file.body);
      expect(file.body).toMatchObject({
        columns: projectBoard.columns,
        cards: [
          { task: { id: "open" } },
          { task: { id: "draft" }, kind: "draft", projectItem: draftItem },
        ],
      });
      const [draft] = (
        file.body as { cards: Array<{ task: { id: string; ref: unknown } }> }
      ).cards.filter(({ task }) => task.id === "draft");
      expect(draft?.task.ref).toEqual({
        tracker: "github",
        host: "github.com",
        scope: projectBoard.project.id,
        key: draftItem.id,
        url: `urn:banneret:project:project_delivery:${draftItem.id}`,
      });
      expect((file.body as { project: object }).project).not.toHaveProperty("conversionTarget");
      expect((await read(owner, owners["board.delivery"]!)).body).toMatchObject({
        project: { conversionTarget: target },
      });
      expectError(await read(viewer, owners["board.private"]!), 404, "not_found");
      expectError(await read(viewer, owners["board.delivery"]!), 404, "not_found");
      expectError(await call(viewer, "GET", "/relay/v1/tasks/restricted"), 404, "not_found");
      expectError(await call(viewer, "GET", "/relay/v1/tasks/private-item"), 404, "not_found");

      const [activity] = (
        readExample("facts-request.json") as {
          activity: Array<Record<string, unknown>>;
        }
      ).activity;
      const facts = factsFor(owner);
      expect(
        (
          await call(owner, "POST", "/relay/v1/facts", {
            ...facts,
            machine: { ...facts.machine, share: "agents_only" },
            activity: [
              { ...activity, sessionId: "public_session", taskId: "open" },
              { ...activity, sessionId: "restricted_session", taskId: "restricted" },
              { ...activity, sessionId: "private_session", taskId: "private-item" },
              { ...activity, sessionId: "unknown_session", taskId: "missing-task" },
              { ...activity, sessionId: "hallway_session", taskId: undefined },
            ],
          })
        ).status,
      ).toBe(200);
      const readRoom = async (machine: Enrolled) => {
        const files = await head(machine);
        return (await read(machine, files["team.room.delivery"]!)).body;
      };
      expect(await readRoom(owner)).toMatchObject({
        sessions: expect.arrayContaining([expect.objectContaining({ taskId: "restricted" })]),
      });
      expect(await readRoom(viewer)).toMatchObject({
        sessions: [expect.objectContaining({ id: "public_session", taskId: "open" })],
      });
      const hallway = await read(viewer, (await head(viewer))["team.hallway"]!);
      expect(hallway.body).toMatchObject({ sessions: [{ id: "hallway_session" }] });
      const heartbeats = await call(
        viewer,
        "GET",
        "/relay/v1/team/heartbeats?sessions=public_session,restricted_session,private_session,unknown_session,hallway_session",
      );
      expectSchema("TeamHeartbeats", heartbeats.body);
      expect(heartbeats.body).toMatchObject({
        sessions: [{ id: "public_session" }, { id: "hallway_session" }],
      });
      const team = await read(viewer, (await head(viewer)).team!);
      expect(team.body).toMatchObject({
        rooms: [
          expect.objectContaining({
            board: "delivery",
            counts: {
              working: 1,
              waiting: 0,
              idle: 0,
              notHeardFrom: 0,
              stopped: 0,
            },
          }),
        ],
      });

      const reader = await openEvents(viewer);
      try {
        const reply = await call(owner, "PUT", "/relay/v1/team/me", {
          presence: "focusing",
          seatBoard: "private",
        });
        expect(reply.body).toMatchObject({ seatBoard: "private" });
        const event = await nextEvent(reader);
        expect(event.event).toBe("team.changed");
        expect(event.data).toEqual({
          person: { id: (reply.body as { id: string }).id, presence: "focusing" },
        });
        const directory = await read(viewer, (await head(viewer))["team.people"]!);
        expect(JSON.stringify(directory.body)).not.toContain('"seatBoard":"private"');
      } finally {
        await reader.cancel();
      }

      await client.control("/board/seed", {
        boards: [{ ...boards[0], viewers: [owner.login] }, boards[1]],
        tasks,
      });
      expectError(await read(viewer, visibleRef), 404, "not_found");
      expect((await readBoardsIndex(viewer, await head(viewer)))?.boards).toEqual([]);
    });
  },
);

it.skipIf(!!external)("scopes project repositories and draft conversion by tracker host", () =>
  onOwnFake({}, async () => {
    const repository = "example-org/example-app";
    const repoKey = `sha256:${NodeCrypto.createHash("sha256").update(`github.com/${repository}`).digest("hex")}`;
    const viewer = await enrol({ repoKeys: [repoKey] });
    const projectOnly = await enrol({ repoKeys: [] });
    const boards = ["github.com", "github.example"].map((host, index) => ({
      id: index === 0 ? "public-host" : "private-host",
      mode: "status",
      project: {
        ...projectBoard.project,
        host,
        conversionTarget: { repository, repositoryId: "target" },
      },
      viewers: [viewer.login, projectOnly.login],
    }));
    const tasks = boards.flatMap(({ id }) => [
      {
        id: `${id}-issue`,
        board: id,
        repository,
        projectItem: { id: `${id}-issue`, status: "ready" },
        prs: [{ state: "merged", checks: "passing" }],
      },
      {
        id: `${id}-draft`,
        board: id,
        projectItem: { ...projectBoard.cards[0]!.projectItem, id: `${id}-draft` },
      },
    ]);
    await client.control("/board/seed", { boards, tasks });
    await expect(
      client.control("/board/seed", {
        boards,
        tasks: [{ ...tasks[1], prs: [{ state: "merged", checks: "passing" }] }],
      }),
    ).rejects.toThrow("A project draft cannot link pull requests.");

    await expect(client.control("/checked/seed", { taskId: "public-host-draft" })).rejects.toThrow(
      "A project draft cannot link pull requests.",
    );

    for (const machine of [viewer, projectOnly]) {
      const head = await call(machine, "GET", "/relay/v1/snapshot/head");
      expect(head.status).toBe(200);
      const { files } = head.body as { files: Record<string, string> };
      for (const { id } of boards) {
        const file = await call(
          machine,
          "GET",
          `/relay/v1/snapshot/files/${files[`board.${id}`]!.slice(7)}`,
        );
        expectSchema("SnapshotBoard", file.body);
        const { cards, project } = file.body as { cards: unknown[]; project: object };
        const hasRepository = machine === viewer && id === "public-host";
        expect(cards).toEqual([
          ...(hasRepository
            ? [expect.objectContaining({ task: expect.objectContaining({ id: `${id}-issue` }) })]
            : []),
          expect.objectContaining({
            kind: "draft",
            prs: [],
            task: expect.objectContaining({ id: `${id}-draft` }),
          }),
        ]);
        if (hasRepository)
          expect(project).toHaveProperty("conversionTarget.repository", repository);
        else expect(project).not.toHaveProperty("conversionTarget");
      }
    }
    const today = await call(projectOnly, "GET", "/relay/v1/today");
    expect(today.status).toBe(200);
    expect(today.body).toMatchObject({ shipped: { state: "ok", items: [] } });
  }),
);

describe("capabilities", () => {
  it("decodes the enrolled response served before capability ownership", () => {
    const legacy = readExample("capabilities.json");
    expect(legacy).toHaveProperty("me");
    expect(legacy).not.toHaveProperty("owners");
    expect(legacy).not.toHaveProperty("sources");
    expectSchema("Capabilities", legacy);
  });

  it.skipIf(external).each(["off", "external"] as const)(
    "keeps common task tools for a plugin and hides chat tools with chat owned by %s",
    async (owner) => {
      const example = readExample("capabilities-external.json") as {
        owners: RelayOwners;
        sources: RelaySource[];
      };
      const source = { ...example.sources[0]!, provides: ["tasks", "chat"] as const };
      const owners: RelayOwners = {
        ...example.owners,
        chat: owner === "off" ? { owner } : { owner, source: source.id },
      };
      const relay = await startFakeRelay({ chat: true, owners, sources: [source] });
      try {
        const local = new RelayClient(relay.url);
        const key = generateMachineKey();
        const start = await local.send(key, "POST", "/relay/v1/enroll/start", {
          body: { publicKey: key.publicKey, machine: machineFacts("env_" + randomText(12)) },
        });
        const { pairingId } = start.body as { pairingId: string };
        const poll = await local.send(key, "POST", "/relay/v1/enroll/poll", {
          body: { pairingId },
        });
        const { token, machineId } = poll.body as { token: string; machineId: string };
        const read = (path: string) =>
          local.send(key, "GET", "/relay/v1/" + path, { token, device: machineId });
        const reply = await read("capabilities");
        expectSchema("Capabilities", reply.body);
        expect(reply.body).toMatchObject({ owners, sources: [source] });
        expect(reply.body).not.toHaveProperty("chat");
        const names = (reply.body as { mcpTools: { name: string }[] }).mcpTools.map(
          (tool) => tool.name,
        );
        expect(names).toContain("banneret_needs");
        expect(names).toContain("banneret_team");
        expect(
          names
            .filter((name) => /^banneret_(board|task|lease_|chat_|agent_|handoff_)/.test(name))
            .sort(),
        ).toEqual([
          "banneret_lease_check",
          "banneret_lease_release",
          "banneret_lease_take",
          "banneret_task",
        ]);
        expectError(await read("chat/conversations"), 404, "not_found");
      } finally {
        await relay.close();
      }
    },
  );

  it("names an owner for all nine capabilities and serves the workflow document to an enrolled caller only", async () => {
    const machine = await enrol();
    const reply = await call(machine, "GET", "/relay/v1/capabilities");
    expectSchema("Capabilities", reply.body);
    const body = reply.body as {
      owners: Record<string, { owner: string }>;
      workflow: { release: { reasons: { id: string }[] } };
    };
    expect(Object.keys(body.owners).toSorted()).toEqual(
      [
        "tasks",
        "skills",
        "memory",
        "chat",
        "search",
        "health",
        "changes",
        "identity",
        "repoAccess",
      ].toSorted(),
    );
    expect(body.workflow.release.reasons.map((reason) => reason.id)).toContain("handing_over");
    const anonymous = await client.send(generateMachineKey(), "GET", "/relay/v1/capabilities", {
      unsigned: true,
    });
    expect(anonymous.body).not.toHaveProperty("workflow");
  });

  it.skipIf(external)(
    "serves the company's own release reasons and an unchecked source",
    async () => {
      const example = readExample("capabilities-external.json") as {
        owners: RelayOwners;
        sources: RelaySource[];
      };
      const { check: _check, ...source } = example.sources[0]!;
      const workflow = {
        release: {
          reasons: [
            { id: "waiting_on_vendor", label: "Waiting on a vendor", freeToContinueDefault: true },
          ],
        },
      };
      const relay = await startFakeRelay({ owners: example.owners, sources: [source], workflow });
      try {
        const local = new RelayClient(relay.url);
        const key = generateMachineKey();
        const start = await local.send(key, "POST", "/relay/v1/enroll/start", {
          body: { publicKey: key.publicKey, machine: machineFacts("env_" + randomText(12)) },
        });
        const { pairingId } = start.body as { pairingId: string };
        const poll = await local.send(key, "POST", "/relay/v1/enroll/poll", {
          body: { pairingId },
        });
        const { token, machineId } = poll.body as { token: string; machineId: string };
        const reply = await local.send(key, "GET", "/relay/v1/capabilities", {
          token,
          device: machineId,
        });
        expectSchema("Capabilities", reply.body);
        expect(reply.body).toMatchObject({
          workflow,
          sources: [{ check: { state: "unchecked" } }],
        });
      } finally {
        await relay.close();
      }
    },
  );

  it.skipIf(external)(
    "publishes owners changed in config under a new capabilitiesVersion",
    async () => {
      const relay = await startFakeRelay({});
      try {
        const local = new RelayClient(relay.url);
        const key = generateMachineKey();
        const start = await local.send(key, "POST", "/relay/v1/enroll/start", {
          body: { publicKey: key.publicKey, machine: machineFacts("env_" + randomText(12)) },
        });
        const { pairingId } = start.body as { pairingId: string };
        const poll = await local.send(key, "POST", "/relay/v1/enroll/poll", {
          body: { pairingId },
        });
        const { token, machineId } = poll.body as { token: string; machineId: string };
        const read = () =>
          local.send(key, "GET", "/relay/v1/capabilities", { token, device: machineId });
        const before = await read();
        const source = {
          id: "forge",
          title: "Forge",
          url: "https://mcp.example.test/forge",
          prefix: "forge_",
          provides: ["changes", "identity", "repoAccess"] as const,
          auth: { kind: "oauth" as const },
          check: {
            state: "shape_missing" as const,
            checkedAt: "2026-12-01T10:00:00Z",
            shape: {
              changes: { required: "complete" as const, optional: [] },
              identity: { required: ["identity_second_factor"], optional: [] },
              repoAccess: { required: "complete" as const, optional: ["repoaccess_grant"] },
            },
          },
        };
        const owned = { owner: "external" as const, source: "forge" };
        const owners = (before.body as { owners: RelayOwners }).owners;
        const version = relay.setOwnership({
          owners: { ...owners, changes: owned, identity: owned, repoAccess: owned },
          sources: [source],
        });
        const after = await read();
        expectSchema("Capabilities", after.body);
        expect(after.headers.get("etag")).toBe(`"${version}"`);
        expect(after.headers.get("etag")).not.toBe(before.headers.get("etag"));
        expect(after.body).toMatchObject({
          owners: { changes: owned, identity: owned, repoAccess: owned },
          sources: [source],
        });
        // Chat and health routes are fixed at start, so their owners are too.
        expect(() =>
          relay.setOwnership({ owners: { ...owners, chat: { owner: "banneret" } } }),
        ).toThrow("chat keeps the owner it started with");
        expect(() =>
          relay.setOwnership({
            owners: { ...owners, changes: { owner: "external", source: "x" } },
          }),
        ).toThrow("x must declare");
      } finally {
        await relay.close();
      }
    },
  );

  it.skipIf(external)(
    "publishes, changes and clears feature locks for enrolled machines",
    async () =>
      onOwnFake({ workflow: { featureLocks: { orchestrators: { enabled: true } } } }, async () => {
        const device = await enrol();
        const path = "/relay/v1/capabilities";
        const before = await call(device, "GET", path);
        expectSchema("Capabilities", readExample("capabilities-feature-locks.json"));
        expect(before.body).toMatchObject({
          featureSwitchLocks: true,
          workflow: { featureLocks: { orchestrators: { enabled: true } } },
        });
        const anonymous = await client.send(generateMachineKey(), "GET", path, { unsigned: true });
        expect(anonymous.body).not.toHaveProperty("featureSwitchLocks");
        expect(anonymous.body).not.toHaveProperty("workflow");
        const stream = await openEvents(device);
        try {
          await expect(
            client.control("/capabilities/feature-locks", {
              featureLocks: { today: { enabled: "false" } },
            }),
          ).rejects.toThrow("Invalid feature lock configuration");
          const updated = await client.control("/capabilities/feature-locks", {
            featureLocks: { today: { enabled: false } },
          });
          expect(await nextEvent(stream)).toMatchObject({
            event: "capabilities.changed",
            data: updated,
          });
          const after = await client.send(device.key, "GET", path, {
            token: device.token,
            device: device.machineId,
            headers: { "If-None-Match": before.headers.get("etag")! },
          });
          expect(after.status).toBe(200);
          expect(after.headers.get("etag")).toBe(`"${updated.capabilitiesVersion}"`);
          expect(after.body).toMatchObject({
            workflow: { featureLocks: { today: { enabled: false } } },
          });
          expectError(await call(device, "GET", "/relay/v1/today"), 403, "feature_unavailable");
          expect((await call(device, "GET", "/relay/v1/chat/pause")).status).toBe(200);
          const facts = await call(device, "POST", "/relay/v1/facts", factsFor(device));
          expect(facts.body).toMatchObject(updated);
          await client.control("/capabilities/feature-locks", { featureLocks: {} });
          const unlocked = await call(device, "GET", path);
          expect(unlocked.body).toMatchObject({
            featureSwitchLocks: true,
            workflow: { featureLocks: {} },
          });
          expect((await call(device, "GET", "/relay/v1/today")).status).toBe(200);
        } finally {
          await stream.cancel();
        }
      }),
  );

  it.skipIf(external)("publishes and changes the company's tool rules with the locks", async () =>
    onOwnFake(
      {
        workflow: {
          featureLocks: {},
          toolPolicy: { relay: { value: "ask", locked: true } },
        },
      },
      async () => {
        const device = await enrol();
        const path = "/relay/v1/capabilities";
        expect((await call(device, "GET", path)).body).toMatchObject({
          featureSwitchLocks: true,
          workflow: { featureLocks: {}, toolPolicy: { relay: { value: "ask", locked: true } } },
        });
        await expect(
          client.control("/capabilities/feature-locks", {
            featureLocks: {},
            toolPolicy: { banneret_chat_post: { value: "yes", locked: false } },
          }),
        ).rejects.toThrow("Invalid feature lock configuration");
        await client.control("/capabilities/feature-locks", {
          featureLocks: {},
          toolPolicy: { banneret_chat_post: { value: "auto", locked: false } },
        });
        expect((await call(device, "GET", path)).body).toMatchObject({
          workflow: { toolPolicy: { banneret_chat_post: { value: "auto", locked: false } } },
        });
        await client.control("/capabilities/feature-locks", { featureLocks: {} });
        expect((await call(device, "GET", path)).body).not.toHaveProperty("workflow.toolPolicy");
      },
    ),
  );

  it.skipIf(external)("publishes and changes the company's Memory rules with the locks", async () =>
    onOwnFake(
      {
        workflow: {
          featureLocks: {},
          memoryPolicy: { ordinary: { allowed: ["chat"] } },
        },
      },
      async () => {
        const device = await enrol();
        const path = "/relay/v1/capabilities";
        expect((await call(device, "GET", path)).body).toMatchObject({
          workflow: { memoryPolicy: { ordinary: { allowed: ["chat"] } } },
        });
        await expect(
          client.control("/capabilities/feature-locks", {
            featureLocks: {},
            memoryPolicy: { ordinary: { allowed: ["everything"] } },
          }),
        ).rejects.toThrow("Invalid feature lock configuration");
        await client.control("/capabilities/feature-locks", {
          featureLocks: {},
          memoryPolicy: {
            projectOrchestrator: { default: ["chat", "project"], allowed: ["chat", "project"] },
          },
        });
        expect((await call(device, "GET", path)).body).toMatchObject({
          workflow: {
            memoryPolicy: {
              projectOrchestrator: { default: ["chat", "project"], allowed: ["chat", "project"] },
            },
          },
        });
        await client.control("/capabilities/feature-locks", { featureLocks: {} });
        expect((await call(device, "GET", path)).body).not.toHaveProperty("workflow.memoryPolicy");
      },
    ),
  );

  it.skipIf(external)(
    "signs the enrolled capability policy and its conditional response",
    async () =>
      onOwnFake({}, async (relay) => {
        const path = "/relay/v1/capabilities";
        const founder = await enrol({ login: "signed-founder", role: "founder" });
        const device = await enrol({ login: "signed-member", role: "staff" });
        const { memberId, capabilitiesPublicKey } = device;
        if (!memberId || !capabilitiesPublicKey)
          throw new Error("Missing approved capabilities pin");
        const publicKey = publicKeyFromBase64(capabilitiesPublicKey)!;

        const read = async (ifNoneMatch = "") => {
          const counter = client.nextCounter();
          const sentAt = client.now();
          const requestSignature = sign(device.key, {
            method: "GET",
            target: path,
            device: device.machineId,
            counter,
            sentAt,
            body: new Uint8Array(),
          });
          const response = await client.raw(device.key, "GET", path, {
            counter,
            sentAt,
            token: device.token,
            device: device.machineId,
            headers: ifNoneMatch ? { "If-None-Match": ifNoneMatch } : {},
          });
          const bytes = Buffer.from(await response.arrayBuffer());
          const etag = response.headers.get("etag")!;
          const revision = response.headers.get("x-banneret-capabilities-revision")!;
          const expires = response.headers.get("x-banneret-capabilities-expires")!;
          const signature = Buffer.from(
            response.headers.get("x-banneret-capabilities-signature")!,
            "base64",
          );
          const verifies = ({
            body = bytes,
            proof = requestSignature,
            now = Date.parse(client.now()),
            minimumRevision = 0,
          } = {}) => {
            const prefix = [
              "relay/v1/capabilities/response",
              client.origin,
              device.machineId,
              memberId,
              proof,
              ifNoneMatch,
              response.status,
              etag,
              revision,
              expires,
              "",
            ].join("\n");
            return (
              Number(revision) >= minimumRevision &&
              Number(expires) * 1000 > now &&
              NodeCrypto.verify(
                null,
                Buffer.concat([Buffer.from(prefix), body]),
                publicKey,
                signature,
              )
            );
          };
          expect(response.headers.get("cache-control")).toBe("no-store");
          return {
            status: response.status,
            bytes,
            etag,
            expires,
            revision,
            requestSignature,
            verifies,
          };
        };

        const unlocked = await read();
        expect(unlocked.verifies()).toBe(true);
        relay.setFeatureLocks({ today: { enabled: false } });
        const before = await read(unlocked.etag);
        expect(before.status).toBe(200);
        expect(before.verifies()).toBe(true);
        expect(Number(before.revision)).toBeGreaterThan(Number(unlocked.revision));
        expect(JSON.parse(before.bytes.toString("utf8"))).toMatchObject({
          me: { id: memberId },
          workflow: { featureLocks: { today: { enabled: false } } },
        });
        expect(before.verifies({ body: Buffer.concat([before.bytes, Buffer.from(" ")]) })).toBe(
          false,
        );
        expect(before.verifies({ now: Number(before.expires) * 1000 })).toBe(false);

        const unchanged = await read(before.etag);
        expect(unchanged.status).toBe(304);
        expect(unchanged.bytes).toHaveLength(0);
        expect(unchanged.verifies()).toBe(true);

        expect(
          (await call(founder, "PUT", `/relay/v1/staff/${memberId}/role`, { roleId: "founder" }))
            .status,
        ).toBe(204);
        const promoted = await read(before.etag);
        expect(promoted.verifies()).toBe(true);
        expect(Number(promoted.revision)).toBeGreaterThan(Number(before.revision));
        expect(JSON.parse(promoted.bytes.toString("utf8"))).toMatchObject({
          me: { role: { id: "founder" }, permissions: expect.arrayContaining(["relay.admin"]) },
          workflow: { featureLocks: { today: { enabled: false } } },
        });
        relay.setFeatureLocks({});
        const after = await read(promoted.etag);
        expect(after.status).toBe(200);
        expect(after.verifies()).toBe(true);
        expect(Number(after.revision)).toBeGreaterThan(Number(promoted.revision));
        expect(JSON.parse(after.bytes.toString("utf8"))).toMatchObject({
          me: { role: { id: "founder" }, permissions: expect.arrayContaining(["relay.admin"]) },
          workflow: { featureLocks: {} },
        });
        expect(before.verifies({ proof: after.requestSignature })).toBe(false);
        expect(before.verifies({ minimumRevision: Number(after.revision) })).toBe(false);
      }),
  );

  it("answers anyone with the public document only", async () => {
    const reply = await client.send(generateMachineKey(), "GET", "/relay/v1/capabilities", {
      unsigned: true,
    });
    expect(reply.status).toBe(200);
    expectSchema("Capabilities", reply.body);
    expect(Object.keys(reply.body as object).toSorted()).toEqual(
      ["displayName", "enrolment", "iconUrl"].toSorted(),
    );
    expect(reply.headers.get("etag")).toMatch(/^"[^"]+"$/);
  });

  it("sends the ETag as capabilitiesVersion in double quotes", async () => {
    const machine = await enrol();
    const facts = await call(machine, "POST", "/relay/v1/facts", factsFor(machine));
    expect(facts.status, JSON.stringify(facts.body)).toBe(200);
    const version = (facts.body as { capabilitiesVersion: string }).capabilitiesVersion;
    expect(version.startsWith('"')).toBe(false);
    const reply = await call(machine, "GET", "/relay/v1/capabilities");
    expect(reply.status).toBe(200);
    expect(reply.headers.get("etag")).toBe(`"${version}"`);
  });

  it("adds me, sections, tools and adapters for an enrolled caller", async () => {
    const machine = await enrol();
    const reply = await call(machine, "GET", "/relay/v1/capabilities");
    expect(reply.status).toBe(200);
    expectSchema("Capabilities", reply.body);
    const body = reply.body as {
      me: { login: string; machineId?: string };
      sections: { kind: string; flags: string[] }[];
      mcpTools: { name: string; requires?: string }[];
    };
    expect(body.me.login).toBe(machine.login);
    expect(body.me.machineId).toBe(machine.machineId);
    const chat = body.sections.find((section) => section.kind === "chat");
    for (const [name, flag] of [
      ["banneret_agent_ask", "agent_asks"],
      ["banneret_agent_answer", "agent_asks"],
      ["banneret_handoff_offer", "handoffs"],
    ] as const) {
      expect(
        body.mcpTools.filter((tool) => tool.name === name).map((tool) => tool.requires),
      ).toEqual(chat?.flags.includes(flag) ? ["agents.ask"] : []);
    }
    if ("skills" in body) {
      expect(body.skills).toEqual({ registry: true });
      const catalog = await call(machine, "GET", "/relay/v1/skills");
      expect(catalog.status).toBe(200);
      expectSchema("SkillsCatalog", catalog.body);
    } else expect(external).toBeTruthy();
  });
});

// quarantine: #205 the memory-copy routes are staged in the fake first.
it.skipIf(external)("refuses a memory copy write past the person's note or byte cap", () =>
  onOwnFake({ memory: { relayCopy: true }, memoryCopyCap: { notes: 2, bytes: 600 } }, async () => {
    const person = await enrol();
    const other = await enrol();
    const ids = ["AAAAAAAAAAAAAAAAAAAAAA", "BAAAAAAAAAAAAAAAAAAAAA", "CAAAAAAAAAAAAAAAAAAAAA"];
    const path = (index: number, revision: string) =>
      `/relay/v1/memory/notes/${ids[index]}?revision=${revision}`;
    const envelope = {
      version: 1,
      salt: "AAAAAAAAAAAAAAAAAAAAAA",
      nonce: "AAAAAAAAAAAAAAAA",
      ciphertext: "AAAAAAAAAAAAAAAAAAAAAA",
    };
    const large = { ...envelope, ciphertext: "A".repeat(600) };
    const expectFull = (reply: Awaited<ReturnType<typeof call>>) => {
      expectError(reply, 409, "capacity");
      expect(reply.body).toMatchObject({ error: { retryable: false } });
    };
    const first = await call(person, "PUT", path(0, "absent"), envelope);
    const second = await call(person, "PUT", path(1, "absent"), envelope);
    const { revision } = first.body as { revision: string };

    // One note too many, then one byte too many. A replacement of the same size still fits.
    expectFull(await call(person, "PUT", path(2, "absent"), envelope));
    expectFull(await call(person, "PUT", path(0, revision), large));
    expect((await call(person, "PUT", path(0, revision), envelope)).status).toBe(200);
    // The cap is each person's own.
    expect((await call(other, "PUT", path(2, "absent"), envelope)).status).toBe(201);

    // A delete is never refused, and makes room.
    const removed = (second.body as { revision: string }).revision;
    expect((await call(person, "DELETE", path(1, removed))).status).toBe(204);
    expect((await call(person, "PUT", path(2, "absent"), envelope)).status).toBe(201);
  }),
);

// quarantine: #205 the memory-copy routes are staged in the fake first.
it.skipIf(external)(
  "keeps encrypted memory copies private and applies revision checks atomically",
  () =>
    onOwnFake({ memory: { personalRepo: false, relayCopy: true } }, async () => {
      const person = await enrol();
      const second = await enrol({ login: person.login });
      const other = await enrol();
      const collection = "/relay/v1/memory/notes";
      const id = "AAAAAAAAAAAAAAAAAAAAAA";
      const path = `${collection}/${id}`;
      const envelope = {
        version: 1,
        salt: "AAAAAAAAAAAAAAAAAAAAAA",
        nonce: "AAAAAAAAAAAAAAAA",
        ciphertext: "AAAAAAAAAAAAAAAAAAAAAA",
      };
      const anonymous = await client.send(person.key, "GET", "/relay/v1/capabilities", {
        unsigned: true,
      });
      expect(anonymous.body).not.toHaveProperty("memory");
      const capabilities = await call(person, "GET", "/relay/v1/capabilities");
      expectSchema("Capabilities", capabilities.body);
      expect(capabilities.body).toHaveProperty("memory", {
        personalRepo: false,
        relayCopy: true,
        envelopeVersions: [1],
      });
      expectError(await client.send(person.key, "GET", path), 401, "unauthenticated");
      expectError(await call(person, "PUT", path, envelope), 428, "revision_required");
      for (const invalid of [
        { ...envelope, text: "private" },
        { ...envelope, version: 2 },
      ]) {
        expectError(
          await call(person, "PUT", path + "?revision=absent", invalid),
          400,
          "malformed",
        );
      }

      expectError(
        await client.send(person.key, "PUT", path + "?revision=absent", {
          token: person.token,
          device: person.machineId,
          body: envelope,
          signOverride: { target: path + "?revision=" + id },
        }),
        401,
        "signature_invalid",
      );
      const created = await call(person, "PUT", path + "?revision=absent", envelope);
      expect(created.status).toBe(201);
      expectSchema("MemoryCopyNote", created.body);
      const { revision } = created.body as { revision: string };
      expect(created.body).toEqual({ id, revision, envelope });
      expect((await call(second, "GET", path)).body).toEqual(created.body);
      expect((await call(second, "GET", collection)).body).toEqual({
        items: [{ id, revision }],
        nextCursor: null,
      });
      const nextId = "BAAAAAAAAAAAAAAAAAAAAA";
      const another = await call(
        person,
        "PUT",
        collection + "/" + nextId + "?revision=absent",
        envelope,
      );
      expect(another.status).toBe(201);
      const firstPage = await call(second, "GET", collection + "?limit=1");
      expectSchema("MemoryCopyPage", firstPage.body);
      expect(firstPage.body).toEqual({ items: [{ id, revision }], nextCursor: id });
      expect((await call(second, "GET", collection + "?cursor=" + id)).body).toMatchObject({
        items: [{ id: nextId }],
        nextCursor: null,
      });
      expectError(await call(other, "GET", path), 404, "not_found");
      expectError(
        await call(other, "DELETE", path + "?revision=" + revision),
        412,
        "revision_mismatch",
      );
      expect((await call(other, "GET", collection)).body).toEqual({ items: [], nextCursor: null });
      expect((await call(other, "PUT", path + "?revision=absent", envelope)).status).toBe(201);

      const nextPath = path + "?revision=" + revision;
      const writes = [
        { device: person, envelope: { ...envelope, ciphertext: "BBBBBBBBBBBBBBBBBBBBBA" } },
        { device: second, envelope: { ...envelope, ciphertext: "CCCCCCCCCCCCCCCCCCCCCA" } },
      ];
      const competing = await Promise.all(
        writes.map((write) => call(write.device, "PUT", nextPath, write.envelope)),
      );
      const winner = competing.findIndex((reply) => reply.status === 200);
      expect(winner).toBeGreaterThanOrEqual(0);
      expectError(competing[1 - winner]!, 412, "revision_mismatch");
      const updated = competing[winner]!;
      const currentRevision = (updated.body as { revision: string }).revision;
      expect(currentRevision).not.toBe(revision);
      expect(updated.body).toEqual({
        id,
        revision: currentRevision,
        envelope: writes[winner]!.envelope,
      });
      expect((await call(other, "GET", path)).body).toMatchObject({ envelope });
      expect((await call(person, "GET", path)).body).toEqual(updated.body);
      expectError(await call(person, "DELETE", nextPath), 412, "revision_mismatch");
      expect((await call(second, "DELETE", path + "?revision=" + currentRevision)).status).toBe(
        204,
      );
      expectError(await call(person, "GET", path), 404, "not_found");
      const recreated = await call(person, "PUT", path + "?revision=absent", envelope);
      expect(recreated.status).toBe(201);
      expectError(
        await call(second, "DELETE", path + "?revision=" + currentRevision),
        412,
        "revision_mismatch",
      );
      expect((await call(other, "GET", path)).status).toBe(200);
    }),
);

// quarantine: #205 the memory-copy routes are staged in the fake first.
it.skipIf(external)("leaves memory copies disabled by default", async () => {
  const person = await enrol();
  expect((await call(person, "GET", "/relay/v1/capabilities")).body).not.toHaveProperty("memory");
  expectError(await call(person, "GET", "/relay/v1/memory/notes"), 404, "not_found");
  expectError(
    await call(person, "GET", "/relay/v1/memory/notes/AAAAAAAAAAAAAAAAAAAAAA"),
    404,
    "not_found",
  );
});

// quarantine: the orchestrator designation routes are staged in the fake first; the platform relay follows.
it.skipIf(external)(
  "records one holder per role for a person and replaces it only on a matching revision",
  async () => {
    const person = await enrol();
    const second = await enrol({ login: person.login });
    const other = await enrol();
    const path = "/relay/v1/orchestrators/main";
    expect((await call(person, "GET", "/relay/v1/orchestrators")).body).toEqual({ items: [] });
    expectError(await call(person, "PUT", path, { threadId: "t1" }), 428, "revision_required");
    expectError(
      await call(person, "PUT", path + "?revision=absent", { threadId: "t1", extra: 1 }),
      400,
      "malformed",
    );
    expectError(
      await call(person, "PUT", "/relay/v1/orchestrators/other?revision=absent", {
        threadId: "t1",
      }),
      404,
      "not_found",
    );
    const created = await call(person, "PUT", path + "?revision=absent", { threadId: "t1" });
    expect(created.status).toBe(201);
    expectSchema("OrchestratorDesignation", created.body);
    const first = created.body as { revision: string; environmentId: string };
    expectError(
      await call(person, "PUT", path + "?revision=absent", { threadId: "t2" }),
      412,
      "revision_mismatch",
    );
    expect((await call(second, "GET", "/relay/v1/orchestrators")).body).toEqual({
      items: [created.body],
    });
    expect((await call(other, "GET", "/relay/v1/orchestrators")).body).toEqual({ items: [] });
    const moved = await call(second, "PUT", path + "?revision=" + first.revision, {
      threadId: "t9",
    });
    expect(moved.status).toBe(200);
    expectSchema("OrchestratorDesignation", moved.body);
    expect(moved.body).toMatchObject({
      machineId: second.machineId,
      threadId: "t9",
      previous: { environmentId: first.environmentId, threadId: "t1" },
    });
    const { revision } = moved.body as { revision: string };
    // The person's answer to "settle the one it replaces" is kept with the holder it replaced.
    const settling = await call(person, "PUT", path + "?revision=" + revision, {
      threadId: "t10",
      settle: true,
    });
    expectSchema("OrchestratorDesignation", settling.body);
    expect(settling.body).toMatchObject({ previous: { threadId: "t9", settle: true } });
    const settled = settling.body as { revision: string };
    expectError(
      await call(person, "DELETE", path + "?revision=" + first.revision),
      412,
      "revision_mismatch",
    );
    expect((await call(person, "DELETE", path + "?revision=" + settled.revision)).status).toBe(204);
    expectError(
      await call(person, "DELETE", path + "?revision=" + settled.revision),
      404,
      "not_found",
    );
    expect((await call(person, "GET", "/relay/v1/orchestrators")).body).toEqual({ items: [] });
  },
);

describe("capabilities with a failing token", () => {
  it("refuses a token sent without a signature instead of falling back", async () => {
    const machine = await enrol();
    const reply = await client.send(machine.key, "GET", "/relay/v1/capabilities", {
      token: machine.token,
      device: machine.machineId,
      unsigned: true,
    });
    expectError(reply, 401, "bad_signature");
  });

  it("refuses an unknown token", async () => {
    const machine = await enrol();
    const reply = await client.send(machine.key, "GET", "/relay/v1/capabilities", {
      token: `rdt_${randomText(24)}`,
      device: machine.machineId,
    });
    expectError(reply, 401, "unauthenticated");
  });
});

describe("enrolment", () => {
  /** A pairing approved for a new founder, not yet polled. */
  const approvedPairing = async () => {
    const started = await startPairing();
    await confirm(started, { login: newLogin(), role: "founder" });
    return started;
  };

  const capabilitiesWith = (started: Started, machineId: string, token: string) =>
    client.send(started.key, "GET", "/relay/v1/capabilities", { token, device: machineId });

  it("goes pending, then approved with a machine id and a token", async () => {
    const started = await startPairing();
    expect(started.confirmCode).toMatch(/^[A-Z2-7]{8}$/);
    expect((await poll(started)).state).toBe("pending");
    await confirm(started, { login: newLogin(), role: "founder" });
    const approved = await poll(started);
    expect(approved.state).toBe("approved");
    expect(approved.machineId).toBeDefined();
    expect(approved.token).toBeDefined();
  });

  it("returns a fresh token on each poll after approval until one is used", async () => {
    const started = await approvedPairing();
    const first = await poll(started);
    const second = await poll(started);
    expect(second.state).toBe("approved");
    expect(second.machineId).toBe(first.machineId);
    expect(first.token).toBeDefined();
    expect(second.token).toBeDefined();
    expect(second.token).not.toBe(first.token);
  });

  it("accepts only the latest re-issued token", async () => {
    const started = await approvedPairing();
    const first = await poll(started);
    const second = await poll(started);
    const machineId = second.machineId!;
    expectError(await capabilitiesWith(started, machineId, first.token!), 401, "unauthenticated");
    expect((await capabilitiesWith(started, machineId, second.token!)).status).toBe(200);
  });

  it("stops returning a token after the first authenticated call", async () => {
    const started = await approvedPairing();
    const approved = await poll(started);
    expect((await capabilitiesWith(started, approved.machineId!, approved.token!)).status).toBe(
      200,
    );
    const after = await poll(started);
    expect(after.state).toBe("approved");
    expect(after.machineId).toBe(approved.machineId);
    expect(after.token).toBeUndefined();
    // The used token keeps working.
    expect((await capabilitiesWith(started, approved.machineId!, approved.token!)).status).toBe(
      200,
    );
  });

  it("refuses an older token as unauthenticated once a newer one was used", async () => {
    const started = await approvedPairing();
    const older = await poll(started);
    const latest = await poll(started);
    const machineId = latest.machineId!;
    expect((await capabilitiesWith(started, machineId, latest.token!)).status).toBe(200);
    expectError(await capabilitiesWith(started, machineId, older.token!), 401, "unauthenticated");
    expect((await poll(started)).token).toBeUndefined();
  });

  it("holds a person new to the relay in awaiting_approval for 7 days until a founder approves", async () => {
    const started = await startPairing();
    await confirm(started, { login: newLogin(), awaitFounder: true });
    const waiting = await poll(started);
    expect(waiting.state).toBe("awaiting_approval");
    expect(waiting.token).toBeUndefined();
    const extended = Date.parse(waiting.expiresAt) - Date.parse(started.expiresAt);
    expect(extended).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
    await client.control(`/pairings/${started.pairingId}/approve`);
    expect((await poll(started)).state).toBe("approved");
  });

  // Only the fake's refuse control is known to take these.
  const fakeOnlyRefusals = [
    "network_identity_mismatch",
    "environment_enrolled",
    "outside_grant_lost",
    "outside_entry_removed",
    "outside_2fa_off",
    "outside_identity_mismatch",
  ];

  it.each(["declined", "not_staff", ...(external ? [] : fakeOnlyRefusals)])(
    "reports a %s refusal as a poll state",
    async (reason) => {
      const started = await startPairing();
      const login = newLogin();
      await client.control(`/pairings/${started.pairingId}/refuse`, { reason, login });
      const refused = await poll(started);
      expect(refused).toMatchObject({ state: "refused", reason, account: { login } });
      expect(refused.token).toBeUndefined();
    },
  );

  it("reports an expired code as a poll state", async () => {
    const started = await startPairing();
    await client.control(`/pairings/${started.pairingId}/expire`);
    expect(await poll(started)).toMatchObject({ state: "expired", reason: "code_expired" });
  });

  it("reports an expired approval as a poll state", async () => {
    const started = await startPairing();
    await confirm(started, { login: newLogin(), awaitFounder: true });
    await client.control(`/pairings/${started.pairingId}/expire`);
    expect(await poll(started)).toMatchObject({ state: "expired", reason: "approval_expired" });
  });

  it("expires a pairing on the 5th wrong code, with expiresAt the time of that attempt", async () => {
    const started = await startPairing();
    const person = { login: newLogin(), role: "founder" };
    const wrong = started.confirmCode === "AAAAAAAA" ? "BBBBBBBB" : "AAAAAAAA";
    const states: unknown[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      states.push((await confirm(started, person, wrong)).state);
    }
    expect(states).toEqual(["pending", "pending", "pending", "pending", "expired"]);
    await confirm(started, person);
    const expired = await poll(started);
    expect(expired).toMatchObject({ state: "expired", reason: "too_many_attempts" });
    // Measured on the relay's own clock: the start was 10 minutes before the code's expiry, and the 5th
    // attempt came within seconds of it, so expiresAt sits just after the start, not at the code's expiry.
    const startedAt = Date.parse(started.expiresAt) - 10 * 60 * 1000;
    const expiresAt = Date.parse(expired.expiresAt);
    expect(expiresAt).toBeGreaterThanOrEqual(startedAt - 1000);
    expect(expiresAt).toBeLessThan(startedAt + 60 * 1000);
  });

  it("refuses an environment that another person already enrolled", async () => {
    const first = await enrol();
    const started = await startPairing(first.environmentId);
    await confirm(started, { login: newLogin(), role: "founder" });
    expect(await poll(started)).toMatchObject({
      state: "refused",
      reason: "environment_enrolled",
    });
    expect((await call(first, "GET", "/relay/v1/today")).status).toBe(200);
  });

  it("replaces the old machine when its owner enrols the environment again", async () => {
    const first = await enrol();
    const second = await enrol({ login: first.login, environmentId: first.environmentId });
    expect(second.machineId).not.toBe(first.machineId);
    expectError(await call(first, "GET", "/relay/v1/machines"), 401, "token_revoked");
    expect((await call(second, "GET", "/relay/v1/machines")).status).toBe(200);
  });

  it("refuses a poll for an unknown pairing", async () => {
    const key = generateMachineKey();
    const reply = await client.send(key, "POST", "/relay/v1/enroll/poll", {
      body: { pairingId: `pr_${randomText(6)}` },
    });
    expectError(reply, 404, "not_found");
  });

  it("refuses an enrolment call with a non-zero counter as bad_signature", async () => {
    const key = generateMachineKey();
    const reply = await client.send(key, "POST", "/relay/v1/enroll/start", {
      body: { publicKey: key.publicKey, machine: machineFacts(`env_${NodeCrypto.randomUUID()}`) },
      counter: "1",
    });
    expectError(reply, 401, "bad_signature");
  });

  it("refuses a poll signed with a key other than the pairing's", async () => {
    const started = await startPairing();
    const reply = await client.send(generateMachineKey(), "POST", "/relay/v1/enroll/poll", {
      body: { pairingId: started.pairingId },
    });
    expectError(reply, 401, "signature_invalid");
  });

  it.each(listExamples("invalid/").filter((file) => file.startsWith("enroll-start")))(
    "refuses invalid start example %s with malformed",
    async (file) => {
      // Signed with the examples' own key, so only the body is at fault.
      const reply = await client.send(keyFromSeed(vectorSeed), "POST", "/relay/v1/enroll/start", {
        body: readExample(`invalid/${file}`),
      });
      expectError(reply, 400, "malformed");
    },
  );
});

describe("request signing", () => {
  it("refuses a signature over different bytes", async () => {
    const machine = await enrol();
    const reply = await client.send(machine.key, "GET", "/relay/v1/needs?limit=5", {
      token: machine.token,
      device: machine.machineId,
      signOverride: { target: "/relay/v1/needs?limit=6" },
    });
    expectError(reply, 401, "signature_invalid");
  });

  it("refuses a sending time more than 2 minutes off and accepts one inside the window", async () => {
    const machine = await enrol();
    const options = { token: machine.token, device: machine.machineId };
    const now = Date.parse(client.now());
    const late = await client.send(machine.key, "GET", "/relay/v1/today", {
      ...options,
      sentAt: rfc3339(now - 3 * 60 * 1000),
    });
    expectError(late, 401, "clock_skew");
    const early = await client.send(machine.key, "GET", "/relay/v1/today", {
      ...options,
      sentAt: rfc3339(now + 3 * 60 * 1000),
    });
    expectError(early, 401, "clock_skew");
    const inside = await client.send(machine.key, "GET", "/relay/v1/today", {
      ...options,
      sentAt: rfc3339(now - 60 * 1000),
    });
    expect(inside.status).toBe(200);
  });

  it("keeps the 256 highest counters: refuses a repeat or one below them, accepts the rest", async () => {
    const machine = await enrol();
    const options = { token: machine.token, device: machine.machineId };
    const counter = BigInt(client.nextCounter());
    const send = (value: bigint) =>
      client.send(machine.key, "GET", "/relay/v1/today", { ...options, counter: value.toString() });
    expect((await send(counter)).status).toBe(200);
    expectError(await send(counter), 401, "counter_reused");
    // Fewer than 256 seen: anything that is not a repeat is accepted, even below the lowest.
    expect((await send(counter - 1n)).status).toBe(200);
    expectError(await send(counter - 1n), 401, "counter_reused");
    expect((await send(counter + 10n)).status).toBe(200);
    // Out of order: concurrent requests may arrive like this.
    expect((await send(counter + 5n)).status).toBe(200);
    expectError(await send(counter + 5n), 401, "counter_reused");
    // 252 more make 256 accepted: counter - 1, counter, counter + 5, counter + 10 .. counter + 262.
    const statuses = new Set<number>();
    for (let step = 11n; step <= 262n; step += 1n)
      statuses.add((await send(counter + step)).status);
    expect([...statuses]).toEqual([200]);
    // Full: the 256th highest is counter - 1, so anything below it is refused.
    expectError(await send(counter - 2n), 401, "counter_reused");
    // A gap above the lowest is accepted, and pushes the lowest (counter - 1) out of the window.
    expect((await send(counter + 1n)).status).toBe(200);
    expectError(await send(counter - 1n), 401, "counter_reused");
    expect((await send(counter + 2n)).status).toBe(200);
    // Now the lowest is counter + 1, so counter is below the window.
    expectError(await send(counter), 401, "counter_reused");
    expect((await send(counter + 3n)).status).toBe(200);
  });

  it("accepts the int64 maximum counter and refuses one above it as bad_signature", async () => {
    const machine = await enrol();
    const options = { token: machine.token, device: machine.machineId };
    const over = await client.send(machine.key, "GET", "/relay/v1/today", {
      ...options,
      counter: "9223372036854775808",
    });
    expectError(over, 401, "bad_signature");
    const twenty = await client.send(machine.key, "GET", "/relay/v1/today", {
      ...options,
      counter: "10000000000000000000",
    });
    expectError(twenty, 401, "bad_signature");
    const max = await client.send(machine.key, "GET", "/relay/v1/today", {
      ...options,
      counter: "9223372036854775807",
    });
    expect(max.status, JSON.stringify(max.body)).toBe(200);
  });

  it.each([
    ["a malformed sending time", { sentAt: "2026-11-26 10:00:00" }],
    ["a malformed signature", { headers: { "X-Banneret-Signature": "not-a-signature" } }],
    ["a missing signature", { headers: { "X-Banneret-Signature": "" } }],
    ["a malformed counter", { counter: "01" }],
  ])("refuses %s as bad_signature", async (_name, override) => {
    const machine = await enrol();
    const reply = await client.send(machine.key, "GET", "/relay/v1/today", {
      token: machine.token,
      device: machine.machineId,
      ...override,
    });
    expectError(reply, 401, "bad_signature");
  });

  it("refuses a call without a device token", async () => {
    const machine = await enrol();
    const reply = await client.send(machine.key, "GET", "/relay/v1/machines", {
      device: machine.machineId,
      counter: client.nextCounter(),
    });
    expectError(reply, 401, "unauthenticated");
  });

  it("refuses a device header that names another machine", async () => {
    const machine = await enrol();
    const other = await enrol();
    const reply = await client.send(machine.key, "GET", "/relay/v1/machines", {
      token: machine.token,
      device: other.machineId,
    });
    expectError(reply, 401, "unauthenticated");
  });
});

describe("facts", () => {
  const facts = factsFor;

  it("accepts a heartbeat and shows it in the machines list", async () => {
    const machine = await enrol();
    const reply = await call(machine, "POST", "/relay/v1/facts", facts(machine));
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expectSchema("FactsResponse", reply.body);
    const own = (await listMachines(machine)).find((item) => item.id === machine.machineId);
    expect(own).toMatchObject({ label: "Ada server", connected: true });
    expect(own?.lastHeardAt).not.toBeNull();
  });

  it("forbids an environmentId other than the token's machine", async () => {
    const machine = await enrol();
    const other = await enrol({ login: machine.login });
    const body = facts(machine);
    body.machine.environmentId = other.environmentId;
    expectError(await call(machine, "POST", "/relay/v1/facts", body), 403, "forbidden");
  });

  it("accepts a body of exactly 1 MiB and refuses one byte more with too_large", async () => {
    const machine = await enrol();
    const json = JSON.stringify(facts(machine));
    const sized = (bytes: number) =>
      Buffer.from(json + " ".repeat(bytes - Buffer.byteLength(json, "utf8")), "utf8");
    const send = (rawBody: Buffer) =>
      client.send(machine.key, "POST", "/relay/v1/facts", {
        token: machine.token,
        device: machine.machineId,
        rawBody,
      });
    const limit = await send(sized(1024 * 1024));
    expect(limit.status, JSON.stringify(limit.body)).toBe(200);
    expectError(await send(sized(1024 * 1024 + 1)), 413, "too_large");
  });

  it.each(listExamples("invalid/").filter((file) => file.startsWith("facts-")))(
    "refuses invalid example %s with malformed",
    async (file) => {
      const machine = await enrol();
      expectError(
        await call(machine, "POST", "/relay/v1/facts", facts(machine, `invalid/${file}`)),
        400,
        "malformed",
      );
    },
  );
});

describe("paging", () => {
  it("pages needs-you items with cursor and limit", async () => {
    const machine = await enrol();
    await client.control("/needs", { machineId: machine.machineId, count: 5 });
    const pages: number[] = [];
    const ids: string[] = [];
    let target: string | null = "/relay/v1/needs?limit=2";
    while (target !== null) {
      const reply: Reply = await call(machine, "GET", target);
      expect(reply.status).toBe(200);
      expectSchema("NeedsPage", reply.body);
      const body = reply.body as { items: Array<{ id: string }>; nextCursor: string | null };
      pages.push(body.items.length);
      ids.push(...body.items.map((item) => item.id));
      target =
        body.nextCursor === null
          ? null
          : `/relay/v1/needs?limit=2&cursor=${encodeURIComponent(body.nextCursor)}`;
    }
    expect(pages).toEqual([2, 2, 1]);
    expect(new Set(ids).size).toBe(5);
  });

  it("rejects visit recording and invalid since timestamps", async () => {
    const machine = await enrol();
    for (const query of ["visit=1", "since=yesterday"]) {
      expectError(await call(machine, "GET", `/relay/v1/today?${query}`), 400, "malformed");
    }
  });

  describe("usage in facts", () => {
    const usageFacts = (machine: Enrolled, usage: unknown) => ({
      machine: machineFacts(machine.environmentId),
      activity: [],
      usage,
    });

    it("accepts valid usage and stores it", async () => {
      const machine = await enrol();
      const example = readExample("facts-request.json") as { usage: unknown[] };
      const body = usageFacts(machine, example.usage);
      const reply = await call(machine, "POST", "/relay/v1/facts", body);
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expectSchema("FactsResponse", reply.body);
      const stored = (await client.control("/usage", { machineId: machine.machineId })) as {
        usage: unknown[];
      };
      expect(stored.usage).toEqual(example.usage);
    });

    it("accepts facts without usage", async () => {
      const machine = await enrol();
      const reply = await call(machine, "POST", "/relay/v1/facts", {
        machine: machineFacts(machine.environmentId),
        activity: [],
      });
      expect(reply.status).toBe(200);
    });

    it.each(["facts-usage-extra-field.json", "facts-usage-percent-over-100.json"])(
      "refuses the invalid example %s",
      async (file) => {
        const machine = await enrol();
        const body = readExample(`invalid/${file}`) as { machine: Record<string, unknown> };
        const reply = await call(machine, "POST", "/relay/v1/facts", {
          ...body,
          machine: machineFacts(machine.environmentId),
        });
        expectError(reply, 400, "malformed");
      },
    );
  });

  it("continues Today's needs-you block in GET /needs", async () => {
    const machine = await enrol();
    await client.control("/needs", { machineId: machine.machineId, count: 25 });
    const today = await call(machine, "GET", "/relay/v1/today");
    expectSchema("Today", today.body);
    const block = (
      today.body as { needsYou: { items: Array<{ id: string }>; nextCursor: string | null } }
    ).needsYou;
    expect(block.items).toHaveLength(20);
    expect(block.nextCursor).not.toBeNull();
    const rest = await call(
      machine,
      "GET",
      `/relay/v1/needs?cursor=${encodeURIComponent(block.nextCursor ?? "")}`,
    );
    expectSchema("NeedsPage", rest.body);
    const restIds = (rest.body as { items: Array<{ id: string }> }).items.map((item) => item.id);
    expect(restIds).toHaveLength(5);
    expect(restIds.some((id) => block.items.some((item) => item.id === id))).toBe(false);
  });

  it("pages the machines list without repeats", async () => {
    const owner = await enrol();
    const others = [await enrol(), await enrol()];
    const seen: string[] = [];
    let target: string | null = "/relay/v1/machines?limit=1";
    while (target !== null) {
      const reply: Reply = await call(owner, "GET", target);
      expectSchema("MachinesPage", reply.body);
      const body = reply.body as { items: Array<{ id: string }>; nextCursor: string | null };
      expect(body.items.length).toBeLessThanOrEqual(1);
      seen.push(...body.items.map((item) => item.id));
      target =
        body.nextCursor === null
          ? null
          : `/relay/v1/machines?limit=1&cursor=${encodeURIComponent(body.nextCursor)}`;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(
      expect.arrayContaining([owner.machineId, ...others.map((other) => other.machineId)]),
    );
  });

  it("ranks an agent_message above a recommendation", async () => {
    const machine = await enrol();
    for (const kind of ["recommendation", "agent_message"]) {
      await client.control("/needs", { machineId: machine.machineId, count: 1, kind });
    }
    const needs = await call(machine, "GET", "/relay/v1/needs");
    expectSchema("NeedsPage", needs.body);
    const items = (needs.body as { items: Array<{ kind: string }> }).items;
    expect(items.map((item) => item.kind)).toEqual(["agent_message", "recommendation"]);
  });

  it("orders needs-you by class, then oldest first, in GET /needs and Today", async () => {
    const machine = await enrol();
    for (const kind of [
      "thread_approval",
      "recommendation",
      "mention",
      "pull_request",
      "thread_question",
    ]) {
      await client.control("/needs", { machineId: machine.machineId, count: 1, kind });
    }
    const expected = [
      "thread_approval",
      "thread_question",
      "pull_request",
      "mention",
      "recommendation",
    ];
    const needs = await call(machine, "GET", "/relay/v1/needs");
    expectSchema("NeedsPage", needs.body);
    const items = (needs.body as { items: Array<{ kind: string; createdAt: string }> }).items;
    expect(items.map((item) => item.kind)).toEqual(expected);
    // Within class 1 the older item comes first.
    expect(Date.parse(items[0]?.createdAt ?? "")).toBeLessThanOrEqual(
      Date.parse(items[1]?.createdAt ?? ""),
    );
    const today = await call(machine, "GET", "/relay/v1/today");
    expectSchema("Today", today.body);
    const block = (today.body as { needsYou: { items: Array<{ kind: string }> } }).needsYou;
    expect(block.items.map((item) => item.kind)).toEqual(expected);
  });

  it.each(["limit=0", "limit=101", "limit=two", "cursor=not-a-cursor"])(
    "refuses %s",
    async (query) => {
      const machine = await enrol();
      expectError(await call(machine, "GET", `/relay/v1/needs?${query}`), 400, "malformed");
    },
  );
});

describe("repositories", () => {
  it("lists the company repositories to a signed caller", async () => {
    const machine = await enrol();
    await client.control("/repositories", { count: 2 });
    const reply = await call(machine, "GET", "/relay/v1/repositories?limit=100");
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expectSchema("RepositoriesPage", reply.body);
    const items = (reply.body as { items: Array<{ projectKey: string; name: string }> }).items;
    expect(items.length).toBeGreaterThanOrEqual(2);
  });

  it("refuses an unsigned call with bad_signature", async () => {
    const machine = await enrol();
    const reply = await client.send(machine.key, "GET", "/relay/v1/repositories", {
      token: machine.token,
      device: machine.machineId,
      unsigned: true,
    });
    expectError(reply, 401, "bad_signature");
  });

  it("refuses a call without a device token", async () => {
    const machine = await enrol();
    const reply = await client.send(machine.key, "GET", "/relay/v1/repositories", {
      device: machine.machineId,
      counter: client.nextCounter(),
    });
    expectError(reply, 401, "unauthenticated");
  });

  it("pages with cursor and limit without repeats", async () => {
    const machine = await enrol();
    await client.control("/repositories", { count: 5 });
    const seen: string[] = [];
    let target: string | null = "/relay/v1/repositories?limit=2";
    let pages = 0;
    while (target !== null) {
      const reply: Reply = await call(machine, "GET", target);
      expect(reply.status).toBe(200);
      expectSchema("RepositoriesPage", reply.body);
      const body = reply.body as {
        items: Array<{ projectKey: string }>;
        nextCursor: string | null;
      };
      expect(body.items.length).toBeLessThanOrEqual(2);
      seen.push(...body.items.map((item) => item.projectKey));
      pages += 1;
      target =
        body.nextCursor === null
          ? null
          : `/relay/v1/repositories?limit=2&cursor=${encodeURIComponent(body.nextCursor)}`;
    }
    expect(pages).toBeGreaterThanOrEqual(3);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("validates the example and refuses the invalid ones", () => {
    expectSchema("RepositoriesPage", readExample("repositories.json"));
    const invalid = listExamples("invalid/").filter((file) => file.startsWith("repositories-"));
    expect(invalid.length).toBeGreaterThan(0);
    for (const file of invalid) {
      expect(spec.check("RepositoriesPage", readExample(`invalid/${file}`))).not.toBeNull();
    }
  });
});

describe("events", () => {
  it("delivers needs.changed and mention to the person's stream", async () => {
    const machine = await enrol();
    const reader = await openEvents(machine);
    await client.control("/needs", { machineId: machine.machineId, count: 1, kind: "mention" });
    const mention = await nextEvent(reader);
    expect(mention.event).toBe("mention");
    const changed = await nextEvent(reader);
    expect(changed.event).toBe("needs.changed");
    expect(changed.data).toMatchObject({ count: 1 });
    await reader.cancel();
  });

  it("replays from Last-Event-ID", async () => {
    const machine = await enrol();
    const reader = await openEvents(machine);
    await client.control("/needs", { machineId: machine.machineId, count: 1 });
    const first = await nextEvent(reader);
    await reader.cancel();
    await client.control("/needs", { machineId: machine.machineId, count: 1 });
    const resumed = await openEvents(machine, first.id);
    const replayed = await nextEvent(resumed);
    expect(replayed.event).toBe("needs.changed");
    expect(replayed.data).toMatchObject({ count: 2 });
    await resumed.cancel();
  });

  it("is live only without Last-Event-ID", async () => {
    const machine = await enrol();
    await client.control("/needs", { machineId: machine.machineId, count: 1 });
    const reader = await openEvents(machine);
    await client.control("/needs", { machineId: machine.machineId, count: 1 });
    const first = await nextEvent(reader);
    expect(first.event).toBe("needs.changed");
    expect(first.data).toMatchObject({ count: 2 });
    await reader.cancel();
  });

  it("sends one reset for an unknown Last-Event-ID, then continues live", async () => {
    const machine = await enrol();
    const reader = await openEvents(machine, "unknown-event-id");
    expect((await nextEvent(reader)).event).toBe("reset");
    await client.control("/needs", { machineId: machine.machineId, count: 1 });
    const next = await nextEvent(reader);
    expect(next.event).toBe("needs.changed");
    expect(next.data).toMatchObject({ count: 1 });
    await reader.cancel();
  });

  it("sends reset when the resume point is more than 1000 events back", async () => {
    const machine = await enrol();
    const reader = await openEvents(machine);
    await client.control("/needs", { machineId: machine.machineId, count: 1 });
    const first = await nextEvent(reader);
    await reader.cancel();
    // 1001 mention events for this person, then needs.changed.
    await client.control("/needs", { machineId: machine.machineId, count: 1001, kind: "mention" });
    const resumed = await openEvents(machine, first.id);
    expect((await nextEvent(resumed)).event).toBe("reset");
    await client.control("/needs", { machineId: machine.machineId, count: 1 });
    const next = await nextEvent(resumed);
    expect(next.event).toBe("needs.changed");
    expect(next.data).toMatchObject({ count: 1003 });
    await resumed.cancel();
  });
});

describe("revocation", () => {
  it("refuses a revoked machine everywhere, capabilities included, and closes its stream", async () => {
    const machine = await enrol();
    const reader = await openEvents(machine);
    const revoke = await call(machine, "DELETE", `/relay/v1/machines/${machine.machineId}`);
    expect(revoke.status).toBe(204);
    // The spec allows up to a minute; the fake refuses at once.
    expect(await reader.next()).toBeNull();
    expectError(await call(machine, "GET", "/relay/v1/machines"), 401, "token_revoked");
    expectError(await call(machine, "GET", "/relay/v1/capabilities"), 401, "token_revoked");
  });

  it("lets a founder revoke another's machine, answers 204 again, and forbids limited staff", async () => {
    const target = await enrol({ role: "staff" });
    const staff = await enrol({ role: "staff" });
    expectError(
      await call(staff, "DELETE", `/relay/v1/machines/${target.machineId}`),
      404,
      "not_found",
    );
    const founder = await enrol({ role: "founder" });
    expect((await call(founder, "DELETE", `/relay/v1/machines/${target.machineId}`)).status).toBe(
      204,
    );
    expect((await call(founder, "DELETE", `/relay/v1/machines/${target.machineId}`)).status).toBe(
      204,
    );
  });

  it("answers not_found for an unknown machine", async () => {
    const founder = await enrol();
    expectError(
      await call(founder, "DELETE", `/relay/v1/machines/m_${randomText(6)}`),
      404,
      "not_found",
    );
  });

  it.each(["bad.id", "x".repeat(65)])(
    "answers not_found, never 400, for malformed id %s",
    async (id) => {
      const founder = await enrol();
      expectError(await call(founder, "DELETE", `/relay/v1/machines/${id}`), 404, "not_found");
    },
  );
});

describe("machine visibility", () => {
  it("shows named machines to colleagues, and a revoked one only to its owner and founders", async () => {
    const owner = await enrol({ role: "staff" });
    const ownerOther = await enrol({ login: owner.login, role: "staff" });
    const founderMachine = await enrol({ role: "founder" });
    const staff = await enrol({ role: "staff" });

    expect((await listMachines(staff)).map((m) => m.id)).not.toContain(owner.machineId);
    const facts = factsFor(owner);
    await call(owner, "POST", "/relay/v1/facts", {
      ...facts,
      machine: { ...facts.machine, share: "agents_and_name" },
    });
    expect((await listMachines(staff)).find((m) => m.id === owner.machineId)).toBeUndefined();
    expectError(
      await call(staff, "DELETE", `/relay/v1/machines/${owner.machineId}`),
      404,
      "not_found",
    );
    expect((await call(owner, "DELETE", `/relay/v1/machines/${owner.machineId}`)).status).toBe(204);
    expectError(
      await call(staff, "DELETE", `/relay/v1/machines/${owner.machineId}`),
      404,
      "not_found",
    );

    const ids = (view: ListedMachine[]) => view.map((item) => item.id);
    expect(ids(await listMachines(staff))).not.toContain(owner.machineId);
    for (const viewer of [ownerOther, founderMachine]) {
      const view = await listMachines(viewer);
      const revoked = view.find((item) => item.id === owner.machineId);
      expect(revoked).toMatchObject({ connected: false, revocable: false });
      expect(revoked?.revokedAt).toMatch(/Z$/);
      // Revoked machines follow every live one.
      const index = view.findIndex((item) => item.id === owner.machineId);
      expect(view.slice(index).every((item) => item.revokedAt !== undefined)).toBe(true);
    }
  });
});

describe("snapshot", () => {
  const SNAPSHOT_SCHEMAS: Record<string, string> = {
    needs: "SnapshotNeeds",
    health: "HealthBlock",
    work: "SnapshotWork",
    machines: "SnapshotMachines",
    repositories: "SnapshotRepositories",
  };
  const sha256 = (bytes: Buffer) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  const bare = (ref: string) => ref.slice("sha256:".length);

  interface RawReply {
    readonly status: number;
    readonly headers: Headers;
    readonly bytes: Buffer;
  }
  // The exact response bytes: a file's name is the hash of them.
  const callBytes = async (
    machine: Enrolled,
    target: string,
    headers?: Record<string, string>,
  ): Promise<RawReply> => {
    const response = await client.raw(machine.key, "GET", target, {
      token: machine.token,
      device: machine.machineId,
      ...(headers === undefined ? {} : { headers }),
    });
    return {
      status: response.status,
      headers: response.headers,
      bytes: Buffer.from(await response.arrayBuffer()),
    };
  };
  const json = (reply: RawReply): unknown => JSON.parse(reply.bytes.toString("utf8"));

  interface Head {
    readonly generatedAt: string;
    readonly files: Record<string, string>;
  }
  const readHead = async (machine: Enrolled, headers?: Record<string, string>) => {
    const reply = await callBytes(machine, "/relay/v1/snapshot/head", headers);
    expect(reply.status, reply.bytes.toString("utf8")).toBe(200);
    const head = json(reply) as Head;
    expectSchema("SnapshotHead", head);
    return { reply, head };
  };
  const readFile = (machine: Enrolled, hash: string) =>
    callBytes(machine, `/relay/v1/snapshot/files/${hash}`);
  const expectNotFound = (reply: RawReply) => {
    expectError(
      { status: reply.status, headers: reply.headers, body: json(reply) },
      404,
      "not_found",
    );
  };
  // The rebuild control forces the new head; the poll only absorbs a relay that applies it asynchronously.
  const POLL = { timeout: 20_000, interval: 100 };
  const needsRefAfterSeed = async (machine: Enrolled, previous: string) => {
    await client.control("/needs", { machineId: machine.machineId, count: 1 });
    // A relay with a rebuild interval honours this in test mode, so the head moves without waiting.
    await client.rebuildSnapshot(machine.login);
    await expect
      .poll(async () => (await readHead(machine)).head.files.needs ?? previous, POLL)
      .not.toBe(previous);
    return (await readHead(machine)).head.files.needs ?? previous;
  };

  it("advertises the snapshot to an enrolled caller, and not to anyone else", async () => {
    const machine = await enrol();
    const reply = await call(machine, "GET", "/relay/v1/capabilities");
    expect(reply.status).toBe(200);
    expectSchema("Capabilities", reply.body);
    const body = reply.body as {
      snapshot?: { version: number; head: string };
    };
    expect(body.snapshot?.version).toBeGreaterThanOrEqual(1);
    expect(body.snapshot?.head).toBe("/relay/v1/snapshot/head");
    const anonymous = await client.send(generateMachineKey(), "GET", "/relay/v1/capabilities", {
      unsigned: true,
    });
    expect((anonymous.body as { snapshot?: unknown }).snapshot).toBeUndefined();
  });

  it("lists files in the head, and each file fetches with a matching sha256", async () => {
    const machine = await enrol();
    await client.control("/repositories", { count: 2 });
    await client.control("/needs", { machineId: machine.machineId, count: 2 });
    await client.rebuildSnapshot(machine.login);
    const { reply, head } = await readHead(machine);
    expect(reply.headers.get("etag")).toBe(`"sha256:${sha256(reply.bytes)}"`);
    expect(reply.headers.get("cache-control")).toBe("private, no-cache");
    for (const kind of ["needs", "work", "machines"]) {
      expect(head.files[kind], kind).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
    const fetched: Record<string, unknown> = {};
    for (const [kind, ref] of Object.entries(head.files)) {
      const schema = SNAPSHOT_SCHEMAS[kind];
      if (schema === undefined) continue;
      const file = await readFile(machine, bare(ref));
      expect(file.status, `${kind}: ${file.bytes.toString("utf8")}`).toBe(200);
      expect(sha256(file.bytes), kind).toBe(bare(ref));
      expect(file.headers.get("etag")).toBe(`"${ref}"`);
      expect(file.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      fetched[kind] = json(file);
      expectSchema(schema, fetched[kind]);
    }
    // The same facts as the live calls, to the same caller.
    const live = await call(machine, "GET", "/relay/v1/today");
    expect(fetched.needs).toEqual((live.body as { needsYou: unknown }).needsYou);
    expect(Object.keys(fetched.work as object).toSorted()).toEqual(["stuck", "working"]);
    const listed = (await listMachines(machine)).map((m) => m.id);
    const shared = (fetched.machines as { items: Array<{ id: string }> }).items.map((m) => m.id);
    expect(listed).toEqual(expect.arrayContaining(shared));
    expect(shared).not.toContain(machine.machineId);
    if (head.files.repositories !== undefined) {
      const repositories = fetched.repositories as { items: unknown[]; truncated: boolean };
      expect(repositories.items.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("answers 304 to If-None-Match with the current ETag, and 200 to any other", async () => {
    const machine = await enrol();
    const { reply } = await readHead(machine);
    const etag = reply.headers.get("etag") ?? "";
    expect(etag).toMatch(/^"sha256:[0-9a-f]{64}"$/);
    const same = await callBytes(machine, "/relay/v1/snapshot/head", { "If-None-Match": etag });
    expect(same.status).toBe(304);
    expect(same.bytes.length).toBe(0);
    expect(same.headers.get("etag")).toBe(etag);
    expect(same.headers.get("cache-control")).toBe("private, no-cache");
    const listed = await callBytes(machine, "/relay/v1/snapshot/head", {
      "If-None-Match": `"sha256:${"0".repeat(64)}", ${etag}`,
    });
    expect(listed.status).toBe(304);
    const other = await callBytes(machine, "/relay/v1/snapshot/head", {
      "If-None-Match": `"sha256:${"0".repeat(64)}"`,
    });
    expect(other.status).toBe(200);
    expect(sha256(other.bytes)).toBe(etag.slice('"sha256:'.length, -1));
  });

  it("refuses an unauthenticated read of the head and of a file", async () => {
    const machine = await enrol();
    const head = await client.send(machine.key, "GET", "/relay/v1/snapshot/head", {
      device: machine.machineId,
      counter: client.nextCounter(),
    });
    expectError(head, 401, "unauthenticated");
    const file = await client.send(
      machine.key,
      "GET",
      `/relay/v1/snapshot/files/${"0".repeat(64)}`,
      {
        device: machine.machineId,
        counter: client.nextCounter(),
      },
    );
    expectError(file, 401, "unauthenticated");
  });

  it("answers 404 to another caller's hash, even when the bytes would be identical", async () => {
    const owner = await enrol();
    const other = await enrol();
    const stranger = await enrol();
    await client.control("/needs", { machineId: owner.machineId, count: 1 });
    await client.rebuildSnapshot(owner.login);
    const { head } = await readHead(owner);
    const ownersNeeds = bare(head.files.needs ?? "");
    const ownersWork = bare(head.files.work ?? "");
    expect((await readFile(owner, ownersNeeds)).status).toBe(200);
    // `other` has a head of its own, which does not name the owner's needs file.
    await readHead(other);
    expectNotFound(await readFile(other, ownersNeeds));
    // `stranger` never read a head. The owner's work file may hold the very bytes `stranger` would get, and
    // it is still refused: sharing storage never grants access.
    expectNotFound(await readFile(stranger, ownersNeeds));
    expectNotFound(await readFile(stranger, ownersWork));
  });

  it.each([
    ["an unknown hash", "0".repeat(64)],
    ["an uppercase hash", "ABCDEF0123456789".repeat(4)],
    ["a 63 character hash", "a".repeat(63)],
    ["a 65 character hash", "a".repeat(65)],
    ["a hash that is not hex", "z".repeat(64)],
    ["a hash with the sha256: prefix", `sha256:${"a".repeat(64)}`],
    ["a short word", "head"],
  ])("answers 404 not_found, never 400, to %s", async (_label, hash) => {
    const machine = await enrol();
    await readHead(machine);
    expectNotFound(await readFile(machine, hash));
  });

  it("answers 404 to the uppercase form of a real hash", async () => {
    const machine = await enrol();
    const { head } = await readHead(machine);
    const hash = bare(head.files.needs ?? "");
    expect((await readFile(machine, hash)).status).toBe(200);
    expectNotFound(await readFile(machine, hash.toUpperCase()));
  });

  // Retention is the last 16 heads, or any head replaced less than 10 minutes ago. A person with 16 heads or
  // fewer therefore never loses a file, so crossing the bound takes 19 heads (the first read and 18 changes).
  it("keeps older heads' files for 10 minutes after replacement, then only the last 16 heads", async () => {
    const machine = await enrol();
    const refs = [(await readHead(machine)).head.files.needs ?? ""];
    for (let index = 0; index < 18; index += 1) {
      refs.push(await needsRefAfterSeed(machine, refs.at(-1) ?? ""));
    }
    expect(new Set(refs).size).toBe(refs.length);
    // Just replaced: every file is still readable, including those of heads beyond the last 16.
    for (const ref of refs) expect((await readFile(machine, bare(ref))).status, ref).toBe(200);
    await client.control("/snapshot/age", { login: machine.login, minutes: 9 });
    for (const ref of refs) expect((await readFile(machine, bare(ref))).status, ref).toBe(200);
    await client.control("/snapshot/age", { login: machine.login, minutes: 2 });
    // 19 heads with a different needs file each: the last 16 are refs 3 to 18, and the current head never expires.
    for (const ref of refs.slice(0, 3)) expectNotFound(await readFile(machine, bare(ref)));
    for (const ref of refs.slice(3)) {
      expect((await readFile(machine, bare(ref))).status, ref).toBe(200);
    }
  });

  it("carries the head's ETag in the facts response as snapshotEtag", async () => {
    const machine = await enrol();
    await readHead(machine);
    await expect
      .poll(async () => {
        const facts = await call(machine, "POST", "/relay/v1/facts", factsFor(machine));
        expect(facts.status, JSON.stringify(facts.body)).toBe(200);
        expectSchema("FactsResponse", facts.body);
        const etag = (facts.body as { snapshotEtag?: string }).snapshotEtag;
        const head = await callBytes(machine, "/relay/v1/snapshot/head");
        return etag !== undefined && head.headers.get("etag") === `"${etag}"`;
      }, POLL)
      .toBe(true);
  });
});

describe("board and leases", () => {
  interface Card {
    readonly task: { readonly id: string };
    readonly column: string;
    readonly status: string;
    readonly lease?: {
      readonly holder: { readonly login: string };
      readonly state: string;
      readonly lastSignalAt: string;
    };
    readonly assignees: ReadonlyArray<{ readonly id: string; readonly login: string }>;
  }
  interface Board {
    readonly columns: ReadonlyArray<{ readonly id: string; readonly title: string }>;
    readonly cards: ReadonlyArray<Card>;
  }
  const POLL = { timeout: 20_000, interval: 100 };
  const readBoard = async (machine: Enrolled): Promise<Board | undefined> => {
    const head = await call(machine, "GET", "/relay/v1/snapshot/head");
    expect(head.status, JSON.stringify(head.body)).toBe(200);
    const ref = await firstBoardRef(
      machine,
      (head.body as { files: Record<string, string> }).files,
    );
    if (ref === undefined) return undefined;
    const file = await call(machine, "GET", `/relay/v1/snapshot/files/${ref.slice(7)}`);
    expect(file.status, JSON.stringify(file.body)).toBe(200);
    expectSchema("SnapshotBoard", file.body);
    return file.body as Board;
  };
  const cardFor = async (machine: Enrolled, taskId: string) => {
    await client.rebuildSnapshot(machine.login);
    const board = await readBoard(machine);
    return board?.cards.find((card) => card.task.id === taskId);
  };
  const seed = async (tasks: ReadonlyArray<Record<string, unknown>>) => {
    await client.control("/board/seed", { tasks });
  };
  const id = () => `t_${randomText(5)}`;

  it("advertises the board section beside the snapshot and the base sections", async () => {
    const machine = await enrol();
    const reply = await call(machine, "GET", "/relay/v1/capabilities");
    expectSchema("Capabilities", reply.body);
    const body = reply.body as {
      snapshot?: { version: number; head: string };
      sections: Array<{ kind: string; flags: string[] }>;
      me: { login: string };
    };
    const board = body.sections.find((section) => section.kind === "board") as
      | { kind: string; version: number; flags: string[] }
      | undefined;
    expect(board?.flags).toContain("leases");
    expect(board?.flags).toContain("boards");
    expect(board?.version).toBe(2);
    expect(body.snapshot?.head).toBe("/relay/v1/snapshot/head");
    expect(body.me.login).toBe(machine.login);
    for (const kind of ["today", "needs", "machines"]) {
      expect(body.sections.some((section) => section.kind === kind)).toBe(true);
    }
    const head = await call(machine, "GET", "/relay/v1/snapshot/head");
    const files = (head.body as { files: Record<string, string> }).files;
    for (const key of ["needs", "work", "machines"]) expect(files[key]).toBeDefined();
  });

  it("puts a seeded board in the head, with the five columns, and validates it", async () => {
    const machine = await enrol();
    const free = id();
    const taken = id();
    await seed([
      { id: free, title: "Free task" },
      { id: taken, title: "Taken task", column: "taken", holder: "bo-example", restsOn: [free] },
    ]);
    const board = await readBoardAfterRebuild(machine);
    expect(board.columns.map((column) => column.id)).toEqual([
      "free",
      "taken",
      "validating",
      "stuck",
      "shipped",
    ]);
    const freeCard = board.cards.find((card) => card.task.id === free);
    expect(freeCard?.column).toBe("free");
    expect(freeCard?.lease).toBeUndefined();
    // README, "Free and Taken": no Free card has a lease or an assignee.
    for (const card of board.cards.filter((each) => each.column === "free")) {
      expect(card.lease).toBeUndefined();
      expect(card.assignees).toEqual([]);
    }
    const takenCard = board.cards.find((card) => card.task.id === taken);
    expect(takenCard?.column).toBe("taken");
    expect(takenCard?.lease?.state).toBe("active");
    expect(takenCard?.lease?.holder.login).toBe("bo-example");
  });

  it("publishes each board in its own file, with an index whose counts match its cards", async () => {
    const machine = await enrol();
    const [a, b, c] = [id(), id(), id()];
    await client.control("/board/seed", {
      boards: [
        { id: "platform", title: "Platform" },
        { id: "ops", title: "Ops" },
      ],
      tasks: [
        { id: a, title: "Platform task" },
        { id: b, title: "Ops task", board: "ops" },
        { id: c, title: "Ops taken", board: "ops", column: "taken", holder: "bo-example" },
      ],
    });
    await client.rebuildSnapshot(machine.login);
    const head = await call(machine, "GET", "/relay/v1/snapshot/head");
    const files = (head.body as { files: Record<string, string> }).files;
    expect(files.board).toBeUndefined();
    const index = await readBoardsIndex(machine, files);
    expect(index?.boards.map((board) => [board.id, board.title])).toEqual([
      ["platform", "Platform"],
      ["ops", "Ops"],
    ]);
    const boardKeys = Object.keys(files).filter((key) => key.startsWith("board."));
    expect(boardKeys.toSorted()).toEqual(["board.ops", "board.platform"]);
    const seen = new Map<string, string>();
    for (const entry of index?.boards ?? []) {
      expect(entry.mode).toBe("dev");
      const file = await call(
        machine,
        "GET",
        `/relay/v1/snapshot/files/${(files[`board.${entry.id}`] ?? "").slice(7)}`,
      );
      expectSchema("SnapshotBoard", file.body);
      const cards = (file.body as Board).cards;
      const tally: Record<string, number> = {};
      for (const card of cards) {
        tally[card.column] = (tally[card.column] ?? 0) + 1;
        // README, "Several boards": a task id is relay-wide; this seed puts each task on one board.
        expect(seen.has(card.task.id), `${card.task.id} on two boards`).toBe(false);
        seen.set(card.task.id, entry.id);
      }
      const counted = Object.fromEntries(Object.entries(entry.counts).filter(([, n]) => n > 0));
      expect(counted).toEqual(tally);
    }
    expect(seen.get(a)).toBe("platform");
    expect(seen.get(b)).toBe("ops");
    expect(seen.get(c)).toBe("ops");
  });

  it("lists every linked pull request in prs, with per-PR checks, and no card-level pr or checks", async () => {
    const machine = await enrol();
    const many = id();
    const none = id();
    await seed([
      {
        id: many,
        title: "Two pull requests",
        prs: [
          { number: 7, state: "closed" },
          { number: 9, state: "open", checks: "failing" },
        ],
      },
      { id: none, title: "No pull request" },
    ]);
    await client.rebuildSnapshot(machine.login);
    const head = await call(machine, "GET", "/relay/v1/snapshot/head");
    const ref =
      (await firstBoardRef(machine, (head.body as { files: Record<string, string> }).files)) ?? "";
    const file = await call(machine, "GET", `/relay/v1/snapshot/files/${ref.slice(7)}`);
    expectSchema("SnapshotBoard", file.body);
    const cards = (
      file.body as { cards: Array<Record<string, unknown> & { task: { id: string } }> }
    ).cards;
    const card = cards.find((candidate) => candidate.task.id === many);
    expect(card).not.toHaveProperty("pr");
    expect(card).not.toHaveProperty("checks");
    expect(card?.prs).toMatchObject([
      { number: 7, url: expect.stringContaining("/7"), state: "closed" },
      {
        number: 9,
        url: expect.stringContaining("/9"),
        state: "open",
        checks: { state: "failing" },
      },
    ]);
    expect(cards.find((candidate) => candidate.task.id === none)?.prs).toEqual([]);
    const read = await call(machine, "GET", `/relay/v1/tasks/${many}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expectSchema("TaskRead", read.body);
    expect(read.body).not.toHaveProperty("pr");
    expect(read.body).not.toHaveProperty("checks");
    expect((read.body as { prs: unknown[] }).prs).toHaveLength(2);
  });

  it("dates every task: openedAt always, closedAt null while open", async () => {
    const machine = await enrol();
    const open = id();
    const closed = id();
    await seed([
      { id: open, title: "Open task", openedAt: "2026-11-20T09:00:00Z" },
      {
        id: closed,
        title: "Closed task",
        status: "built",
        openedAt: "2026-11-21T09:00:00Z",
        closedAt: "2026-11-22T09:00:00Z",
      },
    ]);
    const board = await readBoardAfterRebuild(machine);
    const taskOf = (taskId: string) =>
      (board.cards.find((card) => card.task.id === taskId)?.task ?? {}) as {
        openedAt?: string;
        closedAt?: string | null;
      };
    expect(Date.parse(taskOf(open).openedAt ?? "")).toBe(Date.parse("2026-11-20T09:00:00Z"));
    expect(taskOf(open).closedAt).toBeNull();
    expect(Date.parse(taskOf(closed).openedAt ?? "")).toBe(Date.parse("2026-11-21T09:00:00Z"));
    expect(Date.parse(taskOf(closed).closedAt ?? "")).toBe(Date.parse("2026-11-22T09:00:00Z"));
    const read = await call(machine, "GET", `/relay/v1/tasks/${closed}`);
    expectSchema("TaskRead", read.body);
    expect(Date.parse((read.body as { task: { closedAt: string } }).task.closedAt)).toBe(
      Date.parse("2026-11-22T09:00:00Z"),
    );
  });

  it("gives each shipped item its own pr and the task's ref, so no board join is needed", async () => {
    const shippedTask = id();
    const openTask = id();
    await seed([
      {
        id: shippedTask,
        title: "Shipped task",
        status: "built",
        prs: [{ number: 41, state: "merged", checks: "passing" }],
      },
      { id: openTask, title: "Still open", prs: [{ number: 42, state: "open" }] },
    ]);
    const machine = await enrol();
    const reply = await call(machine, "GET", "/relay/v1/today");
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expectSchema("Today", reply.body);
    const shipped = (
      reply.body as {
        shipped: {
          state: string;
          items: Array<{
            task: { id: string };
            pr: { number: number; url: string; repo: string };
            ref?: { tracker: string; scope: string; key: string; url: string };
          }>;
        };
      }
    ).shipped;
    const filtered = await call(machine, "GET", "/relay/v1/today?since=2099-01-01T00%3A00%3A00Z");
    expect(filtered.body).toMatchObject({ shipped: { items: [] } });
    expect(reply.body).not.toHaveProperty("lastVisitAt");
    const unfiltered = await call(machine, "GET", "/relay/v1/today");
    expect(unfiltered.body).toMatchObject({ shipped });
    expect(shipped.state).toBe("ok");
    const item = shipped.items.find((candidate) => candidate.task.id === shippedTask);
    expect(item?.pr.number).toBe(41);
    expect(item?.pr.url).toContain("/41");
    expect(item?.pr.repo).toMatch(/^[^/\s]+\/[^/\s]+$/);
    expect(item?.ref?.tracker).toBeTruthy();
    expect(item?.ref?.url).toBeTruthy();
    expect(shipped.items.some((candidate) => candidate.task.id === openTask)).toBe(false);
  });

  const readBoardAfterRebuild = async (machine: Enrolled) => {
    await client.rebuildSnapshot(machine.login);
    const board = await readBoard(machine);
    expect(board).toBeDefined();
    return board as Board;
  };

  it("ages a lease to stale at 7 h and expired at 25 h, in Stuck and never Free", async () => {
    const machine = await enrol();
    const task = id();
    await seed([{ id: task, title: "Held task", column: "taken", holder: "bo-example" }]);
    await client.control("/lease/age", { taskId: task, hours: 7 });
    await expect.poll(async () => (await cardFor(machine, task))?.lease?.state, POLL).toBe("stale");
    expect((await cardFor(machine, task))?.column).toBe("stuck");
    await client.control("/lease/age", { taskId: task, hours: 18 });
    await expect
      .poll(async () => (await cardFor(machine, task))?.lease?.state, POLL)
      .toBe("expired");
    const expired = await cardFor(machine, task);
    expect(expired?.column).toBe("stuck");
    expect(expired?.column).not.toBe("free");
    expect(expired?.lease?.holder.login).toBe("bo-example");
  });

  it("returns the lease to active when a fact carries the taskId", async () => {
    const machine = await enrol();
    const task = id();
    await seed([{ id: task, title: "Held task", column: "taken", holder: machine.login }]);
    await client.control("/lease/age", { taskId: task, hours: 25 });
    await expect
      .poll(async () => (await cardFor(machine, task))?.lease?.state, POLL)
      .toBe("expired");
    const body = factsFor(machine) as unknown as { activity: Array<Record<string, unknown>> };
    const first = body.activity[0];
    if (first === undefined) throw new Error("facts example has no activity");
    first.taskId = task;
    const sent = await call(machine, "POST", "/relay/v1/facts", body);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    await expect
      .poll(async () => (await cardFor(machine, task))?.lease?.state, POLL)
      .toBe("active");
    expect((await cardFor(machine, task))?.column).toBe("taken");
  });

  it("refreshes a lease from a fact that matches the task's branch and projectKey", async () => {
    const machine = await enrol();
    const task = id();
    const body = factsFor(machine) as unknown as {
      activity: Array<{ branch?: string; projectKey: string; taskId?: string }>;
    };
    const first = body.activity[0];
    if (first === undefined) throw new Error("facts example has no activity");
    delete first.taskId;
    await seed([
      {
        id: task,
        title: "Held task",
        column: "taken",
        holder: machine.login,
        branch: first.branch,
        projectKey: first.projectKey,
      },
    ]);
    await client.control("/lease/age", { taskId: task, hours: 8 });
    await expect.poll(async () => (await cardFor(machine, task))?.lease?.state, POLL).toBe("stale");
    const sent = await call(machine, "POST", "/relay/v1/facts", body);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    await expect
      .poll(async () => (await cardFor(machine, task))?.lease?.state, POLL)
      .toBe("active");
  });

  it("ignores a fact from a machine whose owner is not the lease holder", async () => {
    const holder = await enrol();
    const coworker = await enrol();
    const task = id();
    await seed([{ id: task, title: "Held task", column: "taken", holder: holder.login }]);
    await client.control("/lease/age", { taskId: task, hours: 8 });
    await expect
      .poll(async () => (await cardFor(coworker, task))?.lease?.state, POLL)
      .toBe("stale");
    const before = (await cardFor(coworker, task))?.lease;
    const body = factsFor(coworker) as unknown as { activity: Array<Record<string, unknown>> };
    const first = body.activity[0];
    if (first === undefined) throw new Error("facts example has no activity");
    first.taskId = task;
    const sent = await call(coworker, "POST", "/relay/v1/facts", body);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    await client.rebuildSnapshot(coworker.login);
    const after = await cardFor(coworker, task);
    expect(after?.lease?.state).toBe("stale");
    expect(after?.lease?.lastSignalAt).toBe(before?.lastSignalAt);
  });

  it("ignores a fact from a stopped session", async () => {
    const machine = await enrol();
    const task = id();
    await seed([{ id: task, title: "Held task", column: "taken", holder: machine.login }]);
    await client.control("/lease/age", { taskId: task, hours: 8 });
    await expect.poll(async () => (await cardFor(machine, task))?.lease?.state, POLL).toBe("stale");
    const before = (await cardFor(machine, task))?.lease;
    const body = factsFor(machine) as unknown as { activity: Array<Record<string, unknown>> };
    const first = body.activity[0];
    if (first === undefined) throw new Error("facts example has no activity");
    first.taskId = task;
    first.state = "stopped";
    first.stopReason = "killed";
    first.processRunning = false;
    delete first.waiting;
    const sent = await call(machine, "POST", "/relay/v1/facts", body);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    await client.rebuildSnapshot(machine.login);
    const after = await cardFor(machine, task);
    expect(after?.lease?.state).toBe("stale");
    expect(after?.lease?.lastSignalAt).toBe(before?.lastSignalAt);
  });
});

describe("feed, graveyard, tasks and checked", () => {
  interface FeedFile {
    readonly entries: ReadonlyArray<{ readonly id: string; readonly summary: string }>;
    readonly nextCursor: string | null;
  }
  interface GraveyardFile {
    readonly entries: ReadonlyArray<{
      readonly task: { readonly id: string };
      readonly cause: string;
    }>;
    readonly nextCursor: string | null;
  }
  interface TaskReply {
    readonly status: string;
    readonly preview?: { readonly state: string; readonly url?: string };
    readonly checked?: {
      readonly by: { readonly id: string; readonly login: string };
      readonly valid: boolean;
      readonly ignoredReason?: string;
    };
    readonly task: { readonly id: string };
  }
  const id = () => `t_${randomText(5)}`;

  const readHeadFile = async (machine: Enrolled, kind: "feed" | "graveyard", schema: string) => {
    await client.rebuildSnapshot(machine.login);
    const head = await call(machine, "GET", "/relay/v1/snapshot/head");
    expect(head.status, JSON.stringify(head.body)).toBe(200);
    const ref = (head.body as { files: Record<string, string> }).files[kind];
    expect(ref, `the head names ${kind}`).toBeDefined();
    const file = await call(machine, "GET", `/relay/v1/snapshot/files/${(ref ?? "").slice(7)}`);
    expect(file.status, JSON.stringify(file.body)).toBe(200);
    expectSchema(schema, file.body);
    return file.body;
  };
  const readTask = async (machine: Enrolled, taskId: string) => {
    const reply = await call(machine, "GET", `/relay/v1/tasks/${taskId}`);
    return reply;
  };
  const seedTasks = (tasks: ReadonlyArray<Record<string, unknown>>) =>
    client.control("/board/seed", { tasks });

  it.skipIf(!!external)("retains private history scope when a project card disappears", () =>
    onOwnFake({}, async () => {
      const owner = await enrol();
      const member = await enrol({ role: "staff" });
      const board = {
        id: "private",
        mode: "status",
        project: projectBoard.project,
        viewers: [owner.login],
      };
      const task = {
        id: "private-item",
        title: "Private project work",
        repository: "example-org/example-app",
        projectItem: { id: "item_private", status: "ready" },
      };
      await client.control("/board/seed", { boards: [board], tasks: [task] });
      await client.control("/feed/seed", { taskId: task.id, count: 2 });
      await client.control("/graveyard/seed", {
        taskId: task.id,
        cause: "Private reason",
        count: 2,
      });
      await client.control("/board/seed", { boards: [board], tasks: [] });

      for (const [kind, schema] of [
        ["feed", "FeedPage"],
        ["graveyard", "GraveyardPage"],
      ] as const) {
        const page = await call(member, "GET", `/relay/v1/${kind}?limit=1`);
        expect(page.status).toBe(200);
        expect(page.body).toEqual({ entries: [], nextCursor: null });
        expect(await readHeadFile(member, kind, schema)).toEqual(page.body);
        const visible = await readHeadFile(owner, kind, schema);
        expect(visible).toMatchObject({
          entries: [
            { task: { id: task.id, title: task.title } },
            { task: { id: task.id, title: task.title } },
          ],
        });
      }
    }),
  );

  it("advertises the feed and task sections and the checked flag", async () => {
    const machine = await enrol();
    const reply = await call(machine, "GET", "/relay/v1/capabilities");
    expectSchema("Capabilities", reply.body);
    const sections = (reply.body as { sections: Array<{ kind: string; flags: string[] }> })
      .sections;
    expect(sections.find((section) => section.kind === "feed")?.flags).toContain("graveyard");
    expect(sections.some((section) => section.kind === "task")).toBe(true);
    expect(sections.find((section) => section.kind === "board")?.flags).toContain("checked");
  });

  it("puts the feed in the head, newest first, and validates it", async () => {
    const machine = await enrol();
    await client.control("/feed/seed", { count: 3 });
    const feed = (await readHeadFile(machine, "feed", "FeedPage")) as FeedFile;
    expect(feed.entries).toHaveLength(3);
    expect(feed.nextCursor).toBeNull();
    const times = feed.entries.map((entry) => (entry as unknown as { at: string }).at);
    expect(times).toEqual(times.toSorted().toReversed());
  });

  it("holds the latest 100 feed entries in the head and pages the rest", async () => {
    const machine = await enrol();
    await client.control("/feed/seed", { count: 120 });
    const feed = (await readHeadFile(machine, "feed", "FeedPage")) as FeedFile;
    expect(feed.entries).toHaveLength(100);
    expect(feed.nextCursor).not.toBeNull();
    const next = await call(
      machine,
      "GET",
      `/relay/v1/feed?cursor=${encodeURIComponent(feed.nextCursor ?? "")}`,
    );
    expect(next.status, JSON.stringify(next.body)).toBe(200);
    expectSchema("FeedPage", next.body);
    const second = next.body as FeedFile;
    expect(second.entries).toHaveLength(20);
    expect(second.nextCursor).toBeNull();
    const seen = new Set([...feed.entries, ...second.entries].map((entry) => entry.id));
    expect(seen.size).toBe(120);
    const small = await call(machine, "GET", "/relay/v1/feed?limit=7");
    expectSchema("FeedPage", small.body);
    expect((small.body as FeedFile).entries).toHaveLength(7);
    expect((small.body as FeedFile).nextCursor).not.toBeNull();
    const bad = await call(machine, "GET", "/relay/v1/feed?cursor=nonsense");
    expectError(bad, 400, "malformed");
    const unsigned = await client.send(machine.key, "GET", "/relay/v1/feed", { unsigned: true });
    expect(unsigned.status).toBe(401);
  });

  it("shows the cause of a graveyard entry, in the head and in the paging call", async () => {
    const machine = await enrol();
    const cause = `superseded by #${randomText(2)}`;
    await client.control("/graveyard/seed", { cause, count: 120 });
    const graveyard = (await readHeadFile(machine, "graveyard", "GraveyardPage")) as GraveyardFile;
    expect(graveyard.entries).toHaveLength(100);
    expect(graveyard.entries.every((entry) => entry.cause === cause)).toBe(true);
    expect(graveyard.nextCursor).not.toBeNull();
    const next = await call(
      machine,
      "GET",
      `/relay/v1/graveyard?cursor=${encodeURIComponent(graveyard.nextCursor ?? "")}`,
    );
    expect(next.status, JSON.stringify(next.body)).toBe(200);
    expectSchema("GraveyardPage", next.body);
    const second = next.body as GraveyardFile;
    expect(second.entries).toHaveLength(20);
    expect(second.entries[0]?.cause).toBe(cause);
    expect(second.nextCursor).toBeNull();
  });

  it("reads one task with the board card fields, and answers 404 for an unknown or malformed id", async () => {
    const machine = await enrol();
    const known = id();
    await seedTasks([
      {
        id: known,
        title: "Known task",
        preview: { state: "ready", url: "https://preview.example.com/known" },
      },
    ]);
    const reply = await readTask(machine, known);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expectSchema("TaskRead", reply.body);
    const task = reply.body as TaskReply;
    expect(task.task.id).toBe(known);
    expect(task.status).toBe("planned");
    expect(task.preview?.state).toBe("ready");
    expect(task.checked).toBeUndefined();
    expectError(await readTask(machine, id()), 404, "not_found");
    expectError(await readTask(machine, "not%20an%20id"), 404, "not_found");
    expectError(await readTask(machine, "x".repeat(65)), 404, "not_found");
    const unsigned = await client.send(machine.key, "GET", `/relay/v1/tasks/${known}`, {
      unsigned: true,
    });
    expect(unsigned.status).toBe(401);
  });

  it("directs approval-only PRs to the reviewer and author separately", async () => {
    const reviewer = await enrol();
    const author = await enrol();
    const task = id();
    const pr = {
      number: 123,
      author: author.login,
      canApprove: [author.login, reviewer.login, "unknown"],
      approvals: {
        required: 1,
        have: 0,
        codeOwners: { required: true, owners: ["org/team"] },
        lastPushApproval: false,
        lastPushSatisfied: true,
        stale: true,
      },
      approvalOnly: true,
    };
    const seed = (approvalOnly: boolean) =>
      seedTasks([{ id: task, prs: [{ ...pr, approvalOnly }] }]);
    const events = await openEvents(reviewer);
    await seed(true);
    expect(await nextEvent(events)).toMatchObject({ event: "needs.changed", data: { count: 1 } });
    const reply = await readTask(reviewer, task);
    expectSchema("TaskRead", reply.body);
    expect(reply.body).toMatchObject({
      prs: [
        { approvals: pr.approvals, youCanApprove: true, canApprove: [{ login: reviewer.login }] },
      ],
    });
    expect((await readTask(author, task)).body).toMatchObject({ prs: [{ youCanApprove: false }] });
    const kinds = async (who: Enrolled) =>
      ((await call(who, "GET", "/relay/v1/needs")).body as { items: { kind: string }[] }).items.map(
        (item) => item.kind,
      );
    expect(await kinds(reviewer)).toContain("pr_approval");
    expect(await kinds(author)).toContain("waiting_for_approver");
    await seed(false);
    expect(await nextEvent(events)).toMatchObject({ event: "needs.changed", data: { count: 0 } });
    await events.cancel();
    expect(await kinds(reviewer)).not.toContain("pr_approval");
    expect(await kinds(author)).not.toContain("waiting_for_approver");
  });

  describe("checked", () => {
    const personIdOf = async (machine: Enrolled): Promise<string> => {
      const reply = await call(machine, "GET", "/relay/v1/capabilities");
      return (reply.body as { me: { id: string } }).me.id;
    };
    const checkedFor = async (by: Enrolled) => {
      const machine = await enrol();
      const task = id();
      await seedTasks([{ id: task, title: "Built task" }]);
      await client.control("/checked/seed", {
        taskId: task,
        by: await personIdOf(by),
      });
      const reply = await readTask(machine, task);
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expectSchema("TaskRead", reply.body);
      await client.rebuildSnapshot(machine.login);
      const head = await call(machine, "GET", "/relay/v1/snapshot/head");
      const ref =
        (await firstBoardRef(machine, (head.body as { files: Record<string, string> }).files)) ??
        "";
      const board = await call(machine, "GET", `/relay/v1/snapshot/files/${ref.slice(7)}`);
      expectSchema("SnapshotBoard", board.body);
      const card = (
        board.body as { cards: Array<{ task: { id: string }; status: string }> }
      ).cards.find((candidate) => candidate.task.id === task);
      return { task: reply.body as TaskReply, boardStatus: card?.status };
    };

    it("is valid when a sign-off role holder adds the company label", async () => {
      const checker = await enrol({ role: "founder" });
      const { task, boardStatus } = await checkedFor(checker);
      expect(task.checked?.valid).toBe(true);
      expect(task.checked?.by.login).toBe(checker.login);
      expect(task.checked?.by.id).toBe(await personIdOf(checker));
      expect(task.checked?.ignoredReason).toBeUndefined();
      expect(task.status).toBe("checked");
      expect(boardStatus).toBe("checked");
    });

    it("is invalid, with the reason, when the checker lacks the sign-off role", async () => {
      const checker = await enrol({ role: "staff" });
      const { task, boardStatus } = await checkedFor(checker);
      expect(task.checked?.valid).toBe(false);
      expect(task.checked?.ignoredReason).toMatch(/sign-off role/);
      expect(task.status).not.toBe("checked");
      expect(boardStatus).not.toBe("checked");
    });
  });
});

describe("lease protocol", () => {
  interface LastRelease {
    readonly by: { readonly login: string };
    readonly reason: string;
    readonly freeToContinue: boolean;
    readonly reasonText?: string;
    readonly note?: string;
  }
  interface Card {
    readonly task: BanneretBoardTask;
    readonly column: string;
    readonly status: string;
    readonly lease?: BanneretBoardLease;
    readonly lastRelease?: LastRelease;
    readonly assignees: ReadonlyArray<{ readonly id: string; readonly login: string }>;
  }
  interface FeedEntry {
    readonly type: string;
    readonly task?: { readonly id: string };
    readonly author?: { readonly login: string };
    readonly reason?: string;
    readonly freeToContinue?: boolean;
    readonly note?: string;
    readonly summary?: string;
  }
  const id = () => `t_${randomText(5)}`;
  const headFile = async (machine: Enrolled, kind: "board" | "feed", schema: string) => {
    await client.rebuildSnapshot(machine.login);
    const head = await call(machine, "GET", "/relay/v1/snapshot/head");
    expect(head.status, JSON.stringify(head.body)).toBe(200);
    const files = (head.body as { files: Record<string, string> }).files;
    const ref = (kind === "board" ? await firstBoardRef(machine, files) : files[kind]) ?? "";
    const file = await call(machine, "GET", `/relay/v1/snapshot/files/${ref.slice(7)}`);
    expect(file.status, JSON.stringify(file.body)).toBe(200);
    expectSchema(schema, file.body);
    return file.body;
  };
  const cardFor = async (machine: Enrolled, taskId: string) =>
    ((await headFile(machine, "board", "SnapshotBoard")) as { cards: Card[] }).cards.find(
      (card) => card.task.id === taskId,
    );
  const releasesOf = async (machine: Enrolled, taskId: string) =>
    ((await headFile(machine, "feed", "FeedPage")) as { entries: FeedEntry[] }).entries.filter(
      (entry) => entry.type === "released" && entry.task?.id === taskId,
    );

  it.skipIf(external)(
    "agrees with the transfer fixture for two readers and records each event once",
    () =>
      onOwnFake(
        {
          board: {
            staleSeconds: 21600,
            expirySeconds: 86400,
            leaseTakeover: transfer.input.leaseTakeover,
          },
        },
        async () => {
          const first = await enrol();
          const second = await enrol();
          const task = id();
          const capabilities = await call(first, "GET", "/relay/v1/capabilities");
          expectSchema("Capabilities", capabilities.body);
          const board = (capabilities.body as { sections: { kind: string }[] }).sections.find(
            (section) => section.kind === "board",
          );
          expect(board).toMatchObject({
            flags: expect.arrayContaining(["lease_takeover"]),
            params: { leaseTakeover: transfer.input.leaseTakeover },
          });
          const { comments, labels, assignees } = transfer.input;
          await client.control("/board/seed", {
            tasks: [{ id: task, title: "A transferred task", comments, labels, assignees }],
          });
          for (const reader of [first, second]) {
            const card = await cardFor(reader, task);
            expect(card?.lease?.holder.login).toBe(transfer.expected.lease.holder);
            expect(card?.assignees.map(({ login }) => login)).toEqual(assignees);
            const feed = (await headFile(reader, "feed", "FeedPage")) as { entries: FeedEntry[] };
            expect(
              feed.entries.filter((event) => event.task?.id === task).map((event) => event.type),
            ).toEqual(["takeover_completed", "takeover_notice"]);
          }
        },
      ),
  );

  it.skipIf(external)("attests a notice only with both the tracker rights and relay grant", () =>
    onOwnFake(
      {
        board: {
          staleSeconds: 21600,
          expirySeconds: 86400,
          leaseTakeover: transfer.input.leaseTakeover,
        },
      },
      async () => {
        const requester = await enrol({ login: newLogin() });
        const noGrant = await enrol({ role: "staff" });
        const noTrackerRights = await enrol();
        const task = id();
        const unrelated = id();
        const holder = "holder";
        const requestId = "936e9e9a-b03b-439a-8fb0-2b341efd9dbb";
        const comments = [
          transfer.input.comments[0],
          ...[noGrant, noTrackerRights, requester].map(({ login }, index) => ({
            id: String(1001 + index),
            author: login,
            body: `takeover: ${login}/person\nTakeover request: ${requestId}`,
          })),
        ];
        await client.control("/board/seed", {
          tasks: [
            {
              id: task,
              title: "Quiet task",
              assignees: [holder],
              labels: ["claimed"],
              trackerWriters: [requester.login, noGrant.login],
              comments,
            },
            {
              id: unrelated,
              title: "Another quiet task",
              assignees: [holder],
              labels: ["claimed"],
              trackerWriters: [requester.login],
              comments,
            },
          ],
        });
        const card = (await cardFor(requester, task))!;
        expect(card.lease?.holder.login).toBe(holder);
        expect(card.lease?.takeover).toBeUndefined();
        const { tracker, host, scope, key } = card.task.ref;
        const ref = { tracker, host, scope, key };
        const target = "/relay/v1/leases/takeover";
        for (const denied of [noGrant, noTrackerRights]) {
          expect((await call(denied, "POST", target, { ref, requestId })).status).toBe(403);
          expect((await call(denied, "POST", target, { ref })).body).toEqual([]);
        }
        const accepted = await call(requester, "POST", target, { ref, requestId });
        expect(accepted.status).toBe(200);
        expectSchema("LeaseTakeoverHistory", accepted.body);
        expect(accepted.body).toEqual([
          expect.objectContaining({ commentId: "1003", policy: transfer.input.leaseTakeover }),
        ]);
        expect((await call(requester, "POST", target, { ref, requestId })).body).toEqual(
          accepted.body,
        );
        expect((await call(noGrant, "POST", target, { ref })).body).toEqual(accepted.body);
        expect((await call(noGrant, "POST", target, { ref, requestId })).status).toBe(403);
        expect((await cardFor(noGrant, task))?.lease?.takeover?.by).toBe(requester.login);

        const otherCard = (await cardFor(requester, unrelated))!;
        expect(otherCard.lease?.holder.login).toBe(holder);
        expect(otherCard.lease?.takeover).toBeUndefined();
        const { key: otherKey } = otherCard.task.ref;
        const otherHistory = await call(requester, "POST", target, {
          ref: { ...ref, key: otherKey },
        });
        expect(otherHistory.status).toBe(200);
        expect(otherHistory.body).toEqual([]);
      },
    ),
  );

  it.skipIf(external)("keeps a person-laptop machine name with takeover disabled", async () => {
    const machine = await enrol();
    const facts = factsFor(machine);
    await call(machine, "POST", "/relay/v1/facts", {
      ...facts,
      machine: { ...facts.machine, label: "person-laptop", share: "agents_and_name" },
    });
    const task = id();
    await client.control("/board/seed", {
      tasks: [
        {
          id: task,
          title: "Claim on person-laptop",
          assignees: [machine.login],
          labels: ["claimed"],
          comments: [{ author: machine.login, body: `claim: ${machine.login}/person-laptop` }],
        },
      ],
    });
    expect((await cardFor(machine, task))?.lease?.claim).toBe(`${machine.login}/person-laptop`);
  });

  it("holds a task from its claim comment, assignee and claimed label", async () => {
    const machine = await enrol();
    const holder = newLogin();
    const task = id();
    await client.control("/board/seed", {
      tasks: [
        {
          id: task,
          title: "Claimed task",
          comments: [{ author: holder, body: `claim: ${holder}/hub` }],
          assignees: [holder],
          labels: ["claimed"],
        },
      ],
    });
    const card = await cardFor(machine, task);
    expect(card?.lease?.holder.login).toBe(holder);
    expect(card?.lease?.state).toBe("active");
    expect(card?.column).toBe("taken");
    expect(card?.lastRelease).toBeUndefined();
  });

  it("frees a released task with lastRelease and one released feed entry", async () => {
    const machine = await enrol();
    const holder = newLogin();
    const task = id();
    await client.control("/board/seed", {
      tasks: [
        {
          id: task,
          title: "Handed over task",
          comments: [{ author: holder, body: `claim: ${holder}/hub` }],
          assignees: [holder],
          labels: ["claimed"],
        },
      ],
    });
    await client.control("/board/tracker", {
      taskId: task,
      comments: [
        {
          author: holder,
          body: "release: out_of_usage · free to continue\n**Next:** wire the button.",
        },
      ],
      assignees: [],
      labels: [],
    });
    const card = await cardFor(machine, task);
    expect(card?.lease).toBeUndefined();
    expect(card?.column).toBe("free");
    expect(card?.lastRelease).toMatchObject({
      by: { login: holder },
      reason: "out_of_usage",
      freeToContinue: true,
      note: "**Next:** wire the button.",
    });
    const read = await call(machine, "GET", `/relay/v1/tasks/${task}`);
    expectSchema("TaskRead", read.body);
    expect((read.body as { lastRelease?: LastRelease }).lastRelease?.note).toBe(
      "**Next:** wire the button.",
    );
    const entries = await releasesOf(machine, task);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      author: { login: holder },
      reason: "out_of_usage",
      freeToContinue: true,
    });
    // The list's label, exactly as the workflow document gives it.
    expect(entries[0]?.summary).toContain("Out of usage");
  });

  it("gives a same-second race to the lower comment id and marks the conflict", async () => {
    const machine = await enrol();
    const first = newLogin();
    const second = newLogin();
    const task = id();
    await client.control("/board/seed", {
      tasks: [
        {
          id: task,
          title: "Raced task",
          comments: [
            // Seeded in one call, both get the same time.
            { id: "1002", author: first, body: `claim: ${first}/hub` },
            { id: "998", author: second, body: `claim: ${second}/hub` },
          ],
          assignees: [first, second],
          labels: ["claimed"],
        },
      ],
    });
    const card = await cardFor(machine, task);
    expect(card?.lease).toMatchObject({ holder: { login: second }, state: "conflict" });
    expect(card?.status).toBe("needs_you");
    await client.control("/board/tracker", {
      taskId: task,
      comments: [{ author: first, body: `release: lost_claim · @${second}` }],
      assignees: [second],
    });
    const after = await cardFor(machine, task);
    expect(after?.lease).toMatchObject({ holder: { login: second }, state: "active" });
    expect(await releasesOf(machine, task)).toHaveLength(0);
  });

  it("marks a take that never landed as incomplete after the settle window", async () => {
    const machine = await enrol();
    const holder = newLogin();
    const stuck = id();
    await client.control("/board/seed", {
      tasks: [
        { id: stuck, title: "Stuck", comments: [{ author: holder, body: `claim: ${holder}/hub` }] },
      ],
    });
    expect((await cardFor(machine, stuck))?.lease?.state).toBe("active");
    // Three minutes on: past the 60 s settle window, still unassigned.
    await client.control("/lease/age", { taskId: stuck, hours: 0.05 });
    const card = await cardFor(machine, stuck);
    expect(card?.lease).toMatchObject({ holder: { login: holder }, state: "incomplete" });
    expect(card?.column).toBe("stuck");
  });

  it("shows a plain assignee as Taken with no lease, and names the assignees", async () => {
    const machine = await enrol();
    const task = id();
    const nobody = id();
    const assignee = newLogin();
    await client.control("/board/seed", {
      tasks: [
        { id: task, title: "Assigned elsewhere", assignees: [assignee] },
        { id: nobody, title: "Nobody assigned", assignees: [] },
      ],
    });
    const card = await cardFor(machine, task);
    expect(card?.lease).toBeUndefined();
    expect(card?.column).toBe("taken");
    expect(card?.assignees.map((person) => person.login)).toEqual([assignee]);
    expect(card?.assignees[0]?.id).toEqual(expect.any(String));
    // README, "Free and Taken": Free = no assignee and no lease.
    const free = await cardFor(machine, nobody);
    expect(free?.column).toBe("free");
    expect(free?.lease).toBeUndefined();
    expect(free?.assignees).toEqual([]);
  });

  it.skipIf(external !== undefined)(
    "counts another person's release with leases.releaseOthers",
    async () => {
      const admin = await enrol();
      const roleId = "lease_release_" + randomText(6);
      const saved = await call(admin, "PUT", "/relay/v1/roles/" + roleId, {
        name: "Lease release",
        forOutside: false,
        permissions: { "leases.releaseOthers": true },
      });
      expect(saved.status).toBe(200);
      const releaser = await enrol({ role: roleId });
      const holder = newLogin();
      const task = id();
      await client.control("/board/seed", {
        tasks: [
          {
            id: task,
            title: "Delegated release",
            comments: [{ author: holder, body: `claim: ${holder}/hub` }],
            assignees: [holder],
            labels: ["claimed"],
          },
        ],
      });
      expect((await cardFor(admin, task))?.lease?.holder.login).toBe(holder);
      await client.control("/board/tracker", {
        taskId: task,
        comments: [{ author: releaser.login, body: "release: done" }],
        assignees: [],
        labels: [],
      });
      expect(await cardFor(admin, task)).toMatchObject({
        lastRelease: { by: { login: releaser.login }, reason: "done" },
      });
    },
  );

  it("ignores another person's release and counts a founder's", async () => {
    const machine = await enrol();
    const founder = await enrol({ role: "founder" });
    const holder = newLogin();
    const stranger = newLogin();
    const task = id();
    await client.control("/board/seed", {
      tasks: [
        {
          id: task,
          title: "Founder release",
          comments: [
            { author: holder, body: `claim: ${holder}/hub` },
            { author: stranger, body: "release: done" },
          ],
          assignees: [holder],
          labels: ["claimed"],
        },
      ],
    });
    expect((await cardFor(machine, task))?.lease?.holder.login).toBe(holder);
    await client.control("/board/tracker", {
      taskId: task,
      comments: [{ author: founder.login, body: "release: deprioritised" }],
      assignees: [],
      labels: [],
    });
    const card = await cardFor(machine, task);
    expect(card?.lease).toBeUndefined();
    expect(card?.lastRelease).toMatchObject({
      by: { login: founder.login },
      reason: "deprioritised",
      freeToContinue: false,
    });
  });
});

describe("map and the stage plan", () => {
  interface MapItem {
    readonly id: string;
    readonly stageId: string;
    readonly status: string;
    readonly statusWhy: string;
    readonly task?: {
      readonly id: string;
      readonly title: string;
      readonly ref: { tracker: string; scope: string; key: string; url: string };
      readonly openedAt: string;
      readonly closedAt: string | null;
    };
    readonly restsOn: ReadonlyArray<string>;
    readonly blockedBy: ReadonlyArray<string>;
  }
  interface MapFile {
    readonly state: string;
    readonly notMeasured: ReadonlyArray<{ readonly reason: string; readonly detail?: string }>;
    readonly stages: ReadonlyArray<{ readonly id: string; readonly order: number }>;
    readonly items: ReadonlyArray<MapItem>;
    readonly counters: {
      readonly byStatus: Record<string, number>;
      readonly byStage: Record<string, Record<string, number>>;
    };
  }
  interface BoardFile {
    readonly cards: ReadonlyArray<{
      readonly task: {
        readonly id: string;
        readonly ref: { tracker: string; host?: string; scope: string; key: string };
      };
    }>;
  }
  const id = () => `t_${randomText(5)}`;
  const base = { version: 1, generatedAt: "2026-11-26T09:00:00Z" };

  const headFiles = async (machine: Enrolled) => {
    await client.rebuildSnapshot(machine.login);
    const head = await call(machine, "GET", "/relay/v1/snapshot/head");
    expect(head.status, JSON.stringify(head.body)).toBe(200);
    return (head.body as { files: Record<string, string> }).files;
  };
  const readFile = async (machine: Enrolled, ref: string, schema: string) => {
    const file = await call(machine, "GET", `/relay/v1/snapshot/files/${ref.slice(7)}`);
    expect(file.status, JSON.stringify(file.body)).toBe(200);
    expectSchema(schema, file.body);
    return file.body;
  };
  const readMap = async (machine: Enrolled) => {
    const ref = (await headFiles(machine)).map;
    expect(ref, "the head names map").toBeDefined();
    return (await readFile(machine, ref ?? "", "SnapshotMap")) as MapFile;
  };
  const mapSection = async (machine: Enrolled) => {
    const reply = await call(machine, "GET", "/relay/v1/capabilities");
    expectSchema("Capabilities", reply.body);
    return (reply.body as { sections: Array<{ kind: string; flags: string[] }> }).sections.find(
      (section) => section.kind === "map",
    );
  };
  // Seeds the board, then reads each card's own ref back, so the plan joins on what the relay reports.
  const seedBoard = async (machine: Enrolled, tasks: ReadonlyArray<Record<string, unknown>>) => {
    await client.control("/board/seed", { tasks });
    const files = await headFiles(machine);
    const board = (await readFile(
      machine,
      (await firstBoardRef(machine, files)) ?? "",
      "SnapshotBoard",
    )) as BoardFile;
    return (taskId: string) => {
      const card = board.cards.find((candidate) => candidate.task.id === taskId);
      expect(card, `board holds ${taskId}`).toBeDefined();
      const ref = card?.task.ref ?? { tracker: "", scope: "", key: "" };
      return {
        tracker: ref.tracker,
        ...(ref.host === undefined ? {} : { host: ref.host }),
        scope: ref.scope,
        key: ref.key,
      };
    };
  };

  afterAll(async () => {
    await client.control("/map/seed", { plan: null });
  });

  it.skipIf(external)(
    "publishes ordered build maps and computes blocking across them",
    async () => {
      const machine = await enrol();
      const task = id();
      const taskFor = await seedBoard(machine, [
        { id: task, title: "Sign-in screen", status: "needs_you" },
      ]);
      const example = readExample("snapshot-maps.json") as {
        maps: Array<{ id: string; title: string; location: unknown }>;
      };
      const [accounts, reports] = example.maps;
      const stage = { id: "s1", title: "Access", order: 10 };
      const signIn = { id: "sign-in", stageId: "s1", title: "Sign-in screen", task: taskFor(task) };
      const permissions = {
        id: "report-access",
        stageId: "s1",
        title: "Report permissions",
        restsOn: ["accounts:sign-in"],
      };
      const plan = (items: unknown[]) => ({ ...base, stages: [stage], items });
      const readPlans = async () => {
        const files = await headFiles(machine);
        expect(files.map).toBeUndefined();
        return {
          index: await readFile(machine, files.maps!, "SnapshotMaps"),
          maps: await Promise.all(
            example.maps.map(
              async ({ id }) =>
                (await readFile(machine, files[`map.${id}`]!, "SnapshotMap")) as MapFile,
            ),
          ),
        };
      };
      await client.control("/map/seed", {
        maps: [
          { ...accounts, plan: plan([signIn]) },
          { ...reports, plan: plan([permissions, { ...signIn, id: "shared" }]) },
        ],
      });
      expect((await mapSection(machine))?.flags).toContain("multi_map");
      const result = await readPlans();
      expect(result.index).toEqual(example);
      expect(result.maps[0]?.items[0]).toMatchObject({ status: "needs_you", task: { id: task } });
      expect(result.maps[1]?.items[0]).toMatchObject({
        status: "blocked",
        blockedBy: ["accounts:sign-in"],
      });
      expect(result.maps[1]?.items[1]).toMatchObject({ status: "needs_you", task: { id: task } });

      await client.control("/map/seed", {
        maps: [
          { ...accounts, plan: plan([signIn]) },
          { ...reports, plan: plan([{ ...permissions, restsOn: ["accounts:missing"] }]) },
        ],
      });
      const missing = (await readPlans()).maps;
      expect(missing.map(({ state }) => state)).toEqual(["ok", "not_measured"]);
      expect(missing[1]?.notMeasured[0]).toMatchObject({
        reason: "malformed",
        detail: expect.stringContaining("accounts:missing"),
      });

      await client.control("/map/seed", {
        maps: [
          { ...accounts, plan: plan([{ ...signIn, restsOn: ["reports:report-access"] }]) },
          { ...reports, plan: plan([permissions]) },
        ],
      });
      expect((await readPlans()).maps.map(({ notMeasured }) => notMeasured[0]?.reason)).toEqual([
        "malformed",
        "malformed",
      ]);
    },
  );

  it.skipIf(external)(
    "publishes map metadata and files only for repositories in scope",
    async () => {
      const owner = await enrol();
      const accountsRepo = "example-org/accounts";
      const reportsRepo = "example-org/reports";
      const projectKey = (repo: string) =>
        "sha256:" +
        NodeCrypto.createHash("sha256")
          .update("github.com/" + repo)
          .digest("hex");
      const viewer = await enrol({ role: "staff", repoKeys: [projectKey(accountsRepo)] });
      const accountsTask = id();
      const reportsTask = id();
      const taskFor = await seedBoard(owner, [
        { id: accountsTask, projectKey: projectKey(accountsRepo) },
        { id: reportsTask, projectKey: projectKey(reportsRepo) },
      ]);
      const accounts = {
        id: "accounts",
        title: "Accounts",
        location: { source: "knowledge", repo: accountsRepo, path: "docs/plan.json" },
      };
      const reports = {
        id: "reports",
        title: "Private reports",
        location: { source: "knowledge", repo: reportsRepo, path: "docs/private.json" },
      };
      const stage = { id: "s1", title: "Build", order: 10 };
      await client.control("/map/seed", {
        maps: [
          {
            ...accounts,
            plan: {
              ...base,
              stages: [stage],
              items: [
                {
                  id: "sign-in",
                  stageId: stage.id,
                  title: "Sign in",
                  task: taskFor(accountsTask),
                  restsOn: ["reports:shared"],
                },
              ],
            },
          },
          {
            ...reports,
            plan: {
              ...base,
              stages: [stage],
              items: [
                {
                  id: "dashboard",
                  stageId: stage.id,
                  title: "Dashboard",
                  task: taskFor(reportsTask),
                },
                {
                  id: "shared",
                  stageId: stage.id,
                  title: "Shared prerequisite",
                  task: taskFor(accountsTask),
                },
              ],
            },
          },
        ],
      });

      const ownerFiles = await headFiles(owner);
      expect(await readFile(owner, ownerFiles.maps!, "SnapshotMaps")).toEqual({
        maps: [accounts, reports],
      });
      const files = await headFiles(viewer);
      expect(await readFile(viewer, files.maps!, "SnapshotMaps")).toEqual({ maps: [accounts] });
      expect(Object.keys(files).filter((key) => key.startsWith("map."))).toEqual(["map.accounts"]);
      expect(await readFile(viewer, files["map.accounts"]!, "SnapshotMap")).toMatchObject({
        state: "ok",
        items: [{ id: "sign-in", restsOn: [], blockedBy: [] }],
      });
      expectError(
        await call(
          viewer,
          "GET",
          `/relay/v1/snapshot/files/${ownerFiles["map.reports"]!.slice(7)}`,
        ),
        404,
        "not_found",
      );
    },
  );

  it.skipIf(external)("publishes an empty multi-map index for setup", async () => {
    const machine = await enrol();
    await client.control("/map/seed", { maps: [] });
    expect((await mapSection(machine))?.flags).toContain("multi_map");
    const files = await headFiles(machine);
    expect(Object.keys(files).some((key) => key.startsWith("map."))).toBe(false);
    expect(await readFile(machine, files.maps!, "SnapshotMaps")).toEqual({ maps: [] });
  });

  it("does not advertise the map, or name a file, while no plan is configured", async () => {
    const machine = await enrol();
    await client.control("/map/seed", { plan: null });
    expect(await mapSection(machine)).toBeUndefined();
    expect((await headFiles(machine)).map).toBeUndefined();
  });

  it("builds the map from the plan, in stage order, and validates it", async () => {
    const machine = await enrol();
    const done = id();
    const blocked = id();
    const built = id();
    const taskFor = await seedBoard(machine, [
      { id: done, title: "Done task", status: "checked" },
      { id: blocked, title: "Blocked task", status: "needs_you" },
      { id: built, title: "Built task", status: "built" },
    ]);
    await client.control("/map/seed", {
      ...base,
      stages: [
        { id: "late", title: "Later", order: 20 },
        { id: "early", title: "First", order: 10 },
      ],
      items: [
        { id: "i-late", stageId: "late", title: "Late item", restsOn: ["i-blocked"] },
        { id: "i-done", stageId: "early", title: "Done item", task: taskFor(done) },
        { id: "i-blocked", stageId: "early", title: "Blocked item", task: taskFor(blocked) },
        {
          id: "i-built",
          stageId: "late",
          title: "Built item",
          task: taskFor(built),
          restsOn: ["i-done"],
        },
      ],
    });
    const section = await mapSection(machine);
    expect(section?.flags).toContain("rests_on");
    const map = await readMap(machine);
    expect(map.state).toBe("ok");
    expect(map.notMeasured).toEqual([]);
    expect(map.stages.map((stage) => stage.id)).toEqual(["early", "late"]);
    expect(map.stages.map((stage) => stage.order)).toEqual([10, 20]);
    // Grouped by stage in stage order.
    expect(map.items.map((item) => item.stageId)).toEqual(["early", "early", "late", "late"]);
    const item = (itemId: string) => map.items.find((candidate) => candidate.id === itemId);
    expect(item("i-done")?.status).toBe("checked");
    expect(item("i-done")?.task?.id).toBe(done);
    expect(item("i-blocked")?.status).toBe("needs_you");
    expect(item("i-built")?.status).toBe("built");
    expect(item("i-built")?.restsOn).toEqual(["i-done"]);
  });

  it("makes an item that rests on a blocking one blocked, not needs_you, and names the blocker", async () => {
    const machine = await enrol();
    const blocker = id();
    const dead = id();
    const taskFor = await seedBoard(machine, [
      { id: blocker, title: "Profile blocks", status: "sent_back" },
      { id: dead, title: "Old idea", status: "ruled_dead" },
    ]);
    await client.control("/map/seed", {
      ...base,
      stages: [{ id: "s", title: "Stage", order: 1 }],
      items: [
        { id: "blocker", stageId: "s", title: "Profile blocks", task: taskFor(blocker) },
        { id: "dead", stageId: "s", title: "Old idea", task: taskFor(dead) },
        { id: "child", stageId: "s", title: "Child", restsOn: ["blocker"] },
        { id: "grandchild", stageId: "s", title: "Grandchild", restsOn: ["child"] },
        { id: "orphan", stageId: "s", title: "Orphan", restsOn: ["dead"] },
        { id: "free", stageId: "s", title: "Free" },
      ],
    });
    const map = await readMap(machine);
    const item = (itemId: string) => map.items.find((candidate) => candidate.id === itemId);
    expect(item("blocker")?.status).toBe("sent_back");
    expect(item("blocker")?.blockedBy).toEqual([]);
    expect(item("child")?.status).toBe("blocked");
    expect(item("child")?.blockedBy).toEqual(["blocker"]);
    expect(item("child")?.statusWhy).toContain("Profile blocks");
    // A blocked item blocks its own dependants in turn, and they name it, not the root cause.
    expect(item("grandchild")?.status).toBe("blocked");
    expect(item("grandchild")?.blockedBy).toEqual(["child"]);
    expect(item("grandchild")?.statusWhy).toContain("Child");
    expect(item("orphan")?.status).toBe("blocked");
    expect(item("orphan")?.blockedBy).toEqual(["dead"]);
    expect(item("orphan")?.statusWhy).toContain("Old idea");
    expect(item("free")?.status).toBe("planned");
    expect(item("free")?.blockedBy).toEqual([]);
    expect(item("free")?.task).toBeUndefined();
    expect(map.items.some((candidate) => candidate.status === "needs_you")).toBe(false);
  });

  it("lists only direct blockers in blockedBy, in restsOn order, across a seeded chain", async () => {
    const machine = await enrol();
    await client.control("/map/seed", {
      plan: {
        ...base,
        stages: [{ id: "s", title: "Stage", order: 1 }],
        items: [
          { id: "root", stageId: "s", title: "Root" },
          { id: "dead", stageId: "s", title: "Dead" },
          { id: "fine", stageId: "s", title: "Fine" },
          { id: "mid", stageId: "s", title: "Mid", restsOn: ["fine", "root"] },
          { id: "leaf", stageId: "s", title: "Leaf", restsOn: ["dead", "fine", "mid"] },
          { id: "done", stageId: "s", title: "Done", restsOn: ["mid"] },
          { id: "seeded", stageId: "s", title: "Seeded blocked" },
        ],
      },
      statuses: {
        root: "needs_you",
        dead: "ruled_dead",
        fine: "built",
        done: "checked",
        seeded: "blocked",
      },
    });
    const map = await readMap(machine);
    const item = (itemId: string) => map.items.find((candidate) => candidate.id === itemId);
    expect(item("root")?.status).toBe("needs_you");
    expect(item("mid")?.status).toBe("blocked");
    expect(item("mid")?.blockedBy).toEqual(["root"]);
    expect(item("mid")?.statusWhy).toContain("Root");
    expect(item("leaf")?.status).toBe("blocked");
    // Its direct blockers in restsOn order; never the root cause behind "mid".
    expect(item("leaf")?.blockedBy).toEqual(["dead", "mid"]);
    expect(item("leaf")?.statusWhy).toContain("Dead");
    // A higher own status is kept, and its blockers are still listed.
    expect(item("done")?.status).toBe("checked");
    expect(item("done")?.blockedBy).toEqual(["mid"]);
    // `blocked` never appears without a blocker.
    expect(item("seeded")?.status).toBe("planned");
    for (const entry of map.items) {
      if (entry.status === "blocked") expect(entry.blockedBy.length).toBeGreaterThan(0);
    }
    expect(map.counters.byStatus.blocked).toBe(2);
  });

  it("starts a card that is blocked on the board from its unblocked status on the map", async () => {
    const machine = await enrol();
    const waiting = id();
    const merged = id();
    const taskFor = await seedBoard(machine, [
      { id: waiting, title: "Waiting on the board", status: "blocked" },
      { id: merged, title: "Merged but blocked", status: "blocked", prs: [{ state: "merged" }] },
    ]);
    await client.control("/map/seed", {
      ...base,
      stages: [{ id: "s", title: "Stage", order: 1 }],
      items: [
        { id: "waiting", stageId: "s", title: "Waiting", task: taskFor(waiting) },
        { id: "merged", stageId: "s", title: "Merged", task: taskFor(merged) },
      ],
    });
    const map = await readMap(machine);
    expect(map.items.find((item) => item.id === "waiting")?.status).toBe("planned");
    expect(map.items.find((item) => item.id === "merged")?.status).toBe("built");
    expect(map.items.every((item) => item.blockedBy.length === 0)).toBe(true);
  });

  it("carries task from the plan ref even when the board has no card for it", async () => {
    const machine = await enrol();
    await seedBoard(machine, []);
    const ref = {
      tracker: "github",
      host: "github.com",
      scope: "example-org/example-app",
      key: "9001",
    };
    await client.control("/map/seed", {
      ...base,
      stages: [{ id: "s", title: "Stage", order: 1 }],
      items: [
        { id: "closed", stageId: "s", title: "Closed issue", task: ref },
        { id: "plain", stageId: "s", title: "No task" },
      ],
    });
    const map = await readMap(machine);
    const closed = map.items.find((item) => item.id === "closed");
    expect(closed?.task?.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(closed?.task?.title).toBeTruthy();
    expect(closed?.task?.ref).toMatchObject(ref);
    expect(closed?.task?.ref.url).toContain("/9001");
    expect(Number.isFinite(Date.parse(closed?.task?.openedAt ?? ""))).toBe(true);
    expect(closed?.task?.closedAt === null || typeof closed?.task?.closedAt === "string").toBe(
      true,
    );
    expect(map.items.find((item) => item.id === "plain")?.task).toBeUndefined();
    // The same ref gives the same id on the next read.
    expect((await readMap(machine)).items.find((item) => item.id === "closed")?.task?.id).toBe(
      closed?.task?.id,
    );
  });

  it("keeps a higher status on a dependant, and counts every item once", async () => {
    const machine = await enrol();
    const dead = id();
    const done = id();
    const taskFor = await seedBoard(machine, [
      { id: dead, title: "Dead", status: "ruled_dead" },
      { id: done, title: "Done", status: "checked" },
    ]);
    await client.control("/map/seed", {
      plan: {
        ...base,
        stages: [
          { id: "a", title: "A", order: 1 },
          { id: "b", title: "B", order: 2 },
          { id: "c", title: "C, nothing in it", order: 3 },
        ],
        items: [
          { id: "dead", stageId: "a", title: "Dead", task: taskFor(dead) },
          { id: "done", stageId: "a", title: "Done", task: taskFor(done), restsOn: ["dead"] },
          { id: "blocked", stageId: "b", title: "Blocked", restsOn: ["dead"] },
          { id: "plain", stageId: "b", title: "Plain" },
          { id: "set", stageId: "b", title: "Set by seed" },
        ],
      },
      statuses: { set: "built" },
    });
    const map = await readMap(machine);
    // checked outranks the propagation rule.
    expect(map.items.find((item) => item.id === "done")?.status).toBe("checked");
    expect(map.items.find((item) => item.id === "set")?.status).toBe("built");
    expect(map.counters.byStatus).toEqual({
      ruled_dead: 1,
      checked: 1,
      blocked: 1,
      planned: 1,
      built: 1,
    });
    expect(map.counters.byStage).toEqual({
      a: { ruled_dead: 1, checked: 1 },
      b: { blocked: 1, planned: 1, built: 1 },
      c: {},
    });
  });

  it("is not measured, with a reason, for a plan with a cycle", async () => {
    const machine = await enrol();
    await client.control("/map/seed", {
      ...base,
      stages: [{ id: "s", title: "Stage", order: 1 }],
      items: [
        { id: "a", stageId: "s", title: "A", restsOn: ["b"] },
        { id: "b", stageId: "s", title: "B", restsOn: ["a"] },
      ],
    });
    // The section stays advertised: the plan is configured, it just cannot be used.
    expect(await mapSection(machine)).toBeDefined();
    const map = await readMap(machine);
    expect(map.state).toBe("not_measured");
    expect(map.notMeasured[0]?.reason).toBe("malformed");
    expect(map.notMeasured[0]?.detail).toMatch(/cycle/i);
    expect(map.items).toEqual([]);
    expect(map.stages).toEqual([]);
  });

  it.each([
    ["an item whose rests-on names nothing", { restsOn: ["ghost"] }, /ghost/],
    ["an item in a stage that does not exist", { stageId: "nowhere" }, /nowhere/],
  ])("is not measured, with a reason, for %s", async (_name, patch, detail) => {
    const machine = await enrol();
    await client.control("/map/seed", {
      ...base,
      stages: [{ id: "s", title: "Stage", order: 1 }],
      items: [{ id: "a", stageId: "s", title: "A", ...patch }],
    });
    const map = await readMap(machine);
    expect(map.state).toBe("not_measured");
    expect(map.notMeasured[0]?.reason).toBe("malformed");
    expect(map.notMeasured[0]?.detail).toMatch(detail);
  });

  it("is not measured when the plan file cannot be read, and recovers with a valid one", async () => {
    const machine = await enrol();
    await client.control("/map/seed", { plan: { unreadable: true } });
    const broken = await readMap(machine);
    expect(broken.state).toBe("not_measured");
    expect(broken.notMeasured[0]?.reason).toBe("unreachable");
    await client.control("/map/seed", {
      ...base,
      stages: [{ id: "s", title: "Stage", order: 1 }],
      items: [{ id: "a", stageId: "s", title: "A" }],
    });
    const fixed = await readMap(machine);
    expect(fixed.state).toBe("ok");
    expect(fixed.items.map((item) => item.id)).toEqual(["a"]);
  });

  it("stops advertising the map when the plan is removed", async () => {
    const machine = await enrol();
    await client.control("/map/seed", {
      ...base,
      stages: [{ id: "s", title: "Stage", order: 1 }],
      items: [],
    });
    expect(await mapSection(machine)).toBeDefined();
    await client.control("/map/seed", { plan: null });
    expect(await mapSection(machine)).toBeUndefined();
    expect((await headFiles(machine)).map).toBeUndefined();
  });
});

describe("team", () => {
  interface TeamSession {
    id: string;
    personId: string;
    state: string;
    since: string;
    machineId?: string;
    parentId?: string;
    waiting?: string;
  }
  const filesFor = async (machine: Enrolled) => {
    await client.rebuildSnapshot(machine.login);
    const head = await call(machine, "GET", "/relay/v1/snapshot/head");
    return (head.body as { files: Record<string, string> }).files;
  };
  const readFile = async (machine: Enrolled, ref: string, schema: string) => {
    const file = await call(machine, "GET", "/relay/v1/snapshot/files/" + ref.slice(7));
    expectSchema(schema, file.body);
    return file.body;
  };
  interface DirectoryPage {
    people: { id: string; login: string; role: string; presence?: string }[];
    nextCursor: string | null;
  }
  const peoplePage = async (machine: Enrolled, query: string) => {
    const reply = await call(machine, "GET", "/relay/v1/team/people?" + query);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expectSchema("SnapshotTeamPeople", reply.body);
    return reply.body as DirectoryPage;
  };
  // The whole directory. The snapshot file holds the first page and `/team/people` continues it. A shared
  // relay soon has more people than one page holds.
  const readTeam = async (machine: Enrolled) => {
    const files = await filesFor(machine);
    await readFile(machine, files.team!, "SnapshotTeam");
    let page = (await readFile(
      machine,
      files["team.people"]!,
      "SnapshotTeamPeople",
    )) as DirectoryPage;
    const people = [...page.people];
    while (page.nextCursor !== null) {
      page = await peoplePage(machine, "cursor=" + encodeURIComponent(page.nextCursor));
      people.push(...page.people);
    }
    return { people };
  };
  const sessionsOf = async (machine: Enrolled, reader = machine) => {
    const person = (await readTeam(reader)).people.find((p) => p.login === machine.login)!;
    const files = await filesFor(reader);
    const sessions: TeamSession[] = [];
    for (const [key, ref] of Object.entries(files)) {
      if (key === "team.hallway" || key.startsWith("team.room.")) {
        const room = (await readFile(reader, ref, "SnapshotTeamRoom")) as {
          sessions: TeamSession[];
        };
        sessions.push(...room.sessions.filter((s) => s.personId === person.id));
      }
    }
    return sessions;
  };
  const sendFacts = async (machine: Enrolled, activity: ReadonlyArray<Record<string, unknown>>) => {
    const body = { ...factsFor(machine), activity };
    const sent = await call(machine, "POST", "/relay/v1/facts", body);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  };
  const unassignedActivity = () =>
    (
      readExample("facts-request.json") as { activity: Array<Record<string, unknown>> }
    ).activity.map(({ taskId: _taskId, ...fact }) => fact);

  it("advertises the team section and names the team file in the head", async () => {
    const machine = await enrol();
    const reply = await call(machine, "GET", "/relay/v1/capabilities");
    expectSchema("Capabilities", reply.body);
    const sections = (reply.body as { sections: Array<{ kind: string }> }).sections;
    expect(sections.some((section) => section.kind === "team")).toBe(true);
    const team = await readTeam(machine);
    const me = team.people.find((person) => person.login === machine.login);
    expect(me?.role).toEqual({ id: "founder", name: "Founder" });
    expect(me).not.toHaveProperty("presence");
  });

  it("publishes a self-set status live and in the next directory", async () => {
    const machine = await enrol();
    const reader = await openEvents(machine);
    try {
      const edit = { presence: "focusing", status: { text: "Reviewing" } };
      const reply = await call(machine, "PUT", "/relay/v1/team/me", edit);
      expect(reply.status).toBe(200);
      expect(await nextEvent(reader)).toMatchObject({
        event: "team.changed",
        data: { person: reply.body },
      });
      expect((await readTeam(machine)).people.find((p) => p.login === machine.login)).toMatchObject(
        edit,
      );
    } finally {
      await reader.cancel();
    }
  });

  it("hides sessions when the heartbeat omits sharing", async () => {
    const machine = await enrol();
    const facts = factsFor(machine);
    await sendFacts(machine, unassignedActivity());
    expect(await sessionsOf(machine)).not.toHaveLength(0);
    const { share: _share, ...hidden } = facts.machine as typeof facts.machine & { share: string };
    expect(
      (await call(machine, "POST", "/relay/v1/facts", { ...facts, machine: hidden })).status,
    ).toBe(200);
    expect(await sessionsOf(machine)).toEqual([]);
  });

  it("counts a waiting helper under its lead and filters names and usage on each heartbeat", async () => {
    const owner = await enrol();
    const viewer = await enrol({ role: "staff" });
    const id = "task_" + randomText(5);
    await client.control("/board/seed", {
      tasks: [{ id, title: "Room task", holder: owner.login }],
    });
    const [lead, helper, stop] = unassignedActivity();
    const sessions = [
      { ...lead, sessionId: "lead_" + id, taskId: id },
      { ...helper, sessionId: "helper_" + id, parentSessionId: "lead_" + id, taskId: id },
      { ...stop, sessionId: "stop_" + id, taskId: id },
    ];
    const facts = factsFor(owner);
    for (const named of [true, false]) {
      await call(owner, "POST", "/relay/v1/facts", {
        ...facts,
        machine: {
          ...facts.machine,
          share: named ? "agents_and_name" : "agents_only",
          shareUsage: named,
        },
        activity: sessions,
      });
      const directory = await readTeam(viewer);
      const person = directory.people.find((p) => p.login === owner.login)!;
      const files = await filesFor(viewer);
      const team = await readFile(viewer, files.team!, "SnapshotTeam");
      expect(team).toMatchObject({
        agents: expect.arrayContaining([
          expect.objectContaining({
            personId: person.id,
            counts: { waiting: 1, working: 0, idle: 0, notHeardFrom: 0, stopped: 1 },
            rooms: [{ board: "platform", waiting: 1 }],
          }),
        ]),
      });
      const own = (
        await allRows<{ id: string; machineId?: string; stopReason?: string }>(
          viewer,
          "/relay/v1/team/rooms/platform/sessions",
          "SnapshotTeamRoom",
          "sessions",
        )
      ).filter((s) => s.id.endsWith(id));
      expect(own).toHaveLength(3);
      expect(own.map((s) => s.machineId)).toEqual(
        Array(3).fill(named ? owner.machineId : undefined),
      );
      expect(own.find((s) => s.id === "stop_" + id)?.stopReason).toBe(
        named ? "usage_limit" : undefined,
      );
    }
  });

  it.skipIf(external).each(["company", "community"] as const)(
    "serves the %s scale fixture through Team v2",
    async (preset) => {
      const relay = await startFakeRelay({ officeFixture: preset, autoApprove: false });
      const original = client;
      client = new RelayClient(relay.url);
      try {
        const reader = await enrol({ login: "ada-example" });
        const files = await filesFor(reader);
        const summary = (await readFile(reader, files.team!, "SnapshotTeam")) as {
          agents: { personId: string }[];
          agentsNextCursor: string | null;
          rooms: { desks: number; counts: { working: number } }[];
          people: { total: number };
        };
        expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(65536);
        expect(summary.rooms).toHaveLength(50);
        expect(summary.people.total).toBe(preset === "company" ? 500 : 2000);
        expect((await readTeam(reader)).people).toHaveLength(summary.people.total);
        if (preset === "company") {
          expect(
            summary.rooms.every((room) => room.desks === 10 && room.counts.working === 30),
          ).toBe(true);
          expect(summary.agentsNextCursor).toEqual(expect.any(String));
          const page = await call(
            reader,
            "GET",
            "/relay/v1/team/agents?cursor=" + encodeURIComponent(summary.agentsNextCursor!),
          );
          expectSchema("TeamAgentsPage", page.body);
          expect((page.body as { agents: { personId: string }[] }).agents[0]?.personId).not.toBe(
            summary.agents.at(-1)?.personId,
          );
        } else {
          const last = await call(reader, "GET", "/relay/v1/team/people?q=builder-1999");
          expect(last.body).toMatchObject({ people: [{ login: "builder-1999" }] });
        }
      } finally {
        client = original;
        await relay.close();
      }
    },
  );
  // An external relay was started with its own list: name it in BANNERET_RELAY_TEAM_FEATURES (none by default).
  const externalTeamFeatures = parseTeamFeatures(process.env.BANNERET_RELAY_TEAM_FEATURES ?? "");
  const externalPersonControls =
    externalTeamFeatures.includes("wake") && externalTeamFeatures.includes("usage");
  /** Runs against a fake with these Team features, or against the external relay as it was started. */
  const withTeamFeatures = async (
    features: NonNullable<Parameters<typeof startFakeRelay>[0]>["teamFeatures"],
    run: () => Promise<void>,
  ) => {
    const relay = external
      ? undefined
      : await startFakeRelay({
          ...(features && { teamFeatures: features }),
          chat: true,
          autoApprove: false,
        });
    const original = client;
    if (relay) client = new RelayClient(relay.url);
    try {
      await run();
    } finally {
      client = original;
      await relay?.close();
    }
  };
  /** A person with a main orchestrator registered in chat, whose machine reports one usage window. */
  const personWithOrchestrator = async (shareUsage: boolean) => {
    const machine = await enrol({ role: "staff" });
    const threadId = "thread-" + randomText(6);
    const handleId = "h_" + randomText(8);
    const registered = await call(machine, "PUT", "/relay/v1/chat/handles/" + handleId, {
      threadRef: threadId,
      name: "chief",
      provider: "claude",
      machineId: machine.machineId,
      wake: "everyone",
    });
    expectSchema("ChatHandle", registered.body);
    const designated = await call(machine, "PUT", "/relay/v1/orchestrators/main?revision=absent", {
      threadId,
    });
    expect(designated.status).toBe(201);
    const facts = factsFor(machine) as unknown as {
      machine: { share: string; shareUsage: boolean };
      usage: unknown[];
    };
    facts.machine.share = "agents_only";
    facts.machine.shareUsage = shareUsage;
    facts.usage = [{ provider: "claude", window: "weekly", usedPercent: 17, resetsAt: null }];
    expect((await call(machine, "POST", "/relay/v1/facts", facts)).status).toBe(200);
    const id = (registered.body as { owner: { id: string } }).owner.id;
    return { machine, handleId, threadId, id };
  };

  it.skipIf(external && !externalPersonControls)(
    "serves a person's usage and offers Wake only to a caller whose message would wake them",
    () =>
      withTeamFeatures(["wake", "usage"], async () => {
        const ada = await personWithOrchestrator(true);
        const staff = await enrol({ role: "staff" });
        const contractor = await enrol({ role: "contractor" });
        const read = async (as: Enrolled) => {
          const reply = await call(as, "GET", "/relay/v1/team/people/" + ada.id);
          expect(reply.status, JSON.stringify(reply.body)).toBe(200);
          expectSchema("TeamPersonAgents", reply.body);
          return reply.body;
        };
        const usage = [{ provider: "claude", window: "weekly", usedPercent: 17, resetsAt: null }];
        expect(await read(staff)).toEqual({ id: ada.id, wake: { handleId: ada.handleId }, usage });
        // A contractor may wake others but holds no `usage.seeShared`.
        expect(await read(contractor)).toEqual({ id: ada.id, wake: { handleId: ada.handleId } });

        const closed = await call(ada.machine, "PUT", "/relay/v1/chat/handles/" + ada.handleId, {
          threadRef: ada.threadId,
          provider: "claude",
          machineId: ada.machine.machineId,
          wake: "owner",
        });
        expect(closed.status).toBe(200);
        expect(await read(staff)).not.toHaveProperty("wake");
      }),
  );

  it.skipIf(external && !externalPersonControls)(
    "keeps the usage of a person who does not share it",
    () =>
      withTeamFeatures(["wake", "usage"], async () => {
        const ada = await personWithOrchestrator(false);
        const staff = await enrol({ role: "staff" });
        const reply = await call(staff, "GET", "/relay/v1/team/people/" + ada.id);
        expect(reply.body).toEqual({ id: ada.id, wake: { handleId: ada.handleId } });
      }),
  );

  it.skipIf(external)("has no person read until the company turns Wake or usage on", () =>
    withTeamFeatures(undefined, async () => {
      const ada = await personWithOrchestrator(true);
      const staff = await enrol({ role: "staff" });
      expectError(await call(staff, "GET", "/relay/v1/team/people/" + ada.id), 404, "not_found");
    }),
  );
  it.each(external ? [[externalTeamFeatures]] : ([[[]], [["presence", "meeting_links"]]] as const))(
    "advertises only the Team features the company turned on: %j",
    async (features) => {
      const relay = external
        ? undefined
        : await startFakeRelay({ teamFeatures: features, autoApprove: false });
      const original = client;
      if (relay) client = new RelayClient(relay.url);
      try {
        const reader = await enrol({ login: "ada-example" });
        const reply = await call(reader, "GET", "/relay/v1/capabilities");
        expectSchema("Capabilities", reply.body);
        const team = (
          reply.body as {
            sections: { id: string; kind: string; version: number; flags: string[] }[];
          }
        ).sections.find((section) => section.kind === "team");
        expect(team).toMatchObject({ version: 2, flags: features });
      } finally {
        client = original;
        await relay?.close();
      }
    },
  );
  it("fits 500 agent owners into a paged summary and finds directory entries past the first page", async () => {
    const isolated = external
      ? undefined
      : await startFakeRelay({ autoApprove: false, retryAfterMs: 0 });
    const original = client;
    if (isolated) client = new RelayClient(isolated.url);
    try {
      const reader = await enrol();
      const prefix = newLogin();
      const activity = unassignedActivity()[0]!;
      const taskId = "t_" + randomText(4);
      await client.control("/board/seed", { tasks: [{ id: taskId, title: "Platform task" }] });
      for (let index = 0; index < 500; index++) {
        const owner = await enrol({ login: prefix + "-" + String(index).padStart(3, "0") });
        await sendFacts(owner, [{ ...activity, sessionId: "s_" + index, taskId }]);
      }
      const files = await filesFor(reader);
      const summary = (await readFile(reader, files.team!, "SnapshotTeam")) as {
        agents: { personId: string }[];
        agentsNextCursor: string | null;
        rooms: { counts: { working: number } }[];
      };
      expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(65536);
      expect(summary.rooms[0]?.counts.working).toBeGreaterThanOrEqual(500);
      expect(summary.agentsNextCursor).toEqual(expect.any(String));
      const ids = new Set(summary.agents.map((row) => row.personId));
      let cursor = summary.agentsNextCursor;
      while (cursor) {
        const page = await call(
          reader,
          "GET",
          "/relay/v1/team/agents?cursor=" + encodeURIComponent(cursor),
        );
        expectSchema("TeamAgentsPage", page.body);
        const next = page.body as { agents: { personId: string }[]; nextCursor: string | null };
        for (const row of next.agents) {
          expect(ids.has(row.personId)).toBe(false);
          ids.add(row.personId);
        }
        cursor = next.nextCursor;
      }
      const target = "/relay/v1/team/people?q=" + prefix;
      const first = await call(reader, "GET", target);
      expectSchema("SnapshotTeamPeople", first.body);
      const page = first.body as { people: { id: string }[]; nextCursor: string };
      expect(page.people).toHaveLength(100);
      expect(typeof page.nextCursor).toBe("string");
      expect(
        (await call(reader, "GET", target + "&cursor=" + encodeURIComponent(page.nextCursor))).body,
      ).toMatchObject({
        people: expect.arrayContaining([expect.objectContaining({ login: prefix + "-100" })]),
      });
      const last = await call(reader, "GET", target + "-499");
      expect(last.body).toMatchObject({ people: [{ login: prefix + "-499" }], nextCursor: null });
      if (isolated) expect(ids.size).toBe(500);
    } finally {
      client = original;
      await isolated?.close();
    }
  });

  it("restricts meeting writes and serves scoped agent heartbeats", async () => {
    const founder = await enrol();
    const staff = await enrol({ role: "staff" });
    for (const path of ["office", "rooms/platform"]) {
      const target = "/relay/v1/team/" + path;
      expect((await call(staff, "PUT", target, { meetingUrl: null })).status).toBe(403);
      expect(
        (await call(founder, "PUT", target, { meetingUrl: "http://example.org" })).status,
      ).toBe(400);
      expect(
        (await call(founder, "PUT", target, { meetingUrl: "https://meet.example.org" })).status,
      ).toBe(204);
      expect((await call(founder, "PUT", target, { meetingUrl: null })).status).toBe(204);
    }
    const id = "s_" + randomText(5);
    await sendFacts(founder, [{ ...unassignedActivity()[0], sessionId: id }]);
    const heard = await call(staff, "GET", "/relay/v1/team/heartbeats?sessions=" + id);
    expectSchema("TeamHeartbeats", heard.body);
    expect(heard.body).toMatchObject({ sessions: [{ id }] });
    expect(
      (
        await call(
          staff,
          "GET",
          "/relay/v1/team/heartbeats?sessions=" + Array(51).fill(id).join(","),
        )
      ).status,
    ).toBe(400);
  });
  it("continues the directory page by page until nextCursor is null", async () => {
    const prefix = "pg-" + randomText(5);
    const logins = ["a", "b", "c"].map((end) => prefix + "-" + end);
    let reader: Enrolled | undefined;
    for (const login of logins) reader = await enrol({ login });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: DirectoryPage = await peoplePage(
        reader!,
        "q=" + prefix + "&limit=1" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
      );
      expect(page.people).toHaveLength(1);
      seen.push(page.people[0]!.login);
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual(logins);
  });

  it("includes a directory member before their first sign-in", async () => {
    const reader = await enrol();
    const person = (await readTeam(reader)).people.find((entry) => entry.login === "cy-example");
    expect(person).toMatchObject({ role: { id: "staff", name: "Staff" } });
    expect(person).not.toHaveProperty("presence");
    expect((await listMachines(reader)).map((machine) => machine.ownerId)).not.toContain(
      person?.id,
    );
  });

  it("lists every live session with its parent, retains stopped sessions, and carries no titles or branches", async () => {
    const machine = await enrol();
    const other = await enrol({ role: "staff" });
    await sendFacts(machine, unassignedActivity());
    const sessions = await sessionsOf(machine, other);
    expect(sessions?.map((session) => [session.id, session.state])).toEqual([
      ["s_q8Lm2Vx", "working"],
      ["s_h3Pw7Nc", "waiting"],
      ["s_c4Rt1Ya", "stopped"],
    ]);
    const helper = sessions?.find((session) => session.id === "s_h3Pw7Nc");
    expect(helper?.parentId).toBe("s_q8Lm2Vx");
    expect(helper?.waiting).toBe("permission");
    expect(helper?.machineId).toBeUndefined();

    const raw = JSON.stringify(await readTeam(other));
    expect(raw).not.toContain("work/42-guild-invites");
    expect(raw).not.toContain("th_01JDX3K9");
  });

  it("reads a finished turn as idle, not waiting", async () => {
    const machine = await enrol();
    await sendFacts(machine, [
      {
        sessionId: "s_idle01",
        threadId: "th_idle01",
        projectKey: `sha256:${"a".repeat(64)}`,
        provider: "codex",
        state: "waiting",
        waiting: "input",
        processRunning: false,
        startedAt: "2026-11-26T09:00:00Z",
        lastSeenAt: "2026-11-26T09:05:00Z",
      },
    ]);
    const sessions = await sessionsOf(machine);
    expect(sessions).toHaveLength(1);
    expect(sessions?.[0]?.state).toBe("idle");
    expect(sessions?.[0]?.waiting).toBeUndefined();
  });

  it("lists only working and waiting agents in Today's working block, each with when it entered its state", async () => {
    const template = unassignedActivity()[0]!;
    const byLogin = new Map<string, string>();
    const send = async (state: string, extra: Record<string, unknown> = {}) => {
      const machine = await enrol();
      byLogin.set(machine.login, state);
      // Heard just now: a relay lists the newest activity first and caps the block, and the shared relay
      // already holds many sessions.
      await sendFacts(machine, [
        {
          ...template,
          sessionId: "s_" + randomText(8),
          state,
          processRunning: true,
          lastSeenAt: client.now(),
          ...extra,
        },
      ]);
      return machine;
    };
    // One session per machine, so the case also holds for a relay that groups rows per session.
    const reader = await send("working");
    await send("waiting", { waiting: "question" });
    await send("idle");
    await send("stopped", { processRunning: false, stopReason: "usage_limit" });
    const quiet = await send("working");
    await client.control("/machines/age", { machineId: quiet.machineId, seconds: 120 });
    const reply = await call(reader, "GET", "/relay/v1/today");
    expectSchema("Today", reply.body);
    const items = (
      reply.body as {
        working: { items: Array<{ person: { login: string }; state: string; since?: string }> };
      }
    ).working.items.filter((item) => byLogin.has(item.person.login));
    // Idle, stopped and not-heard-from agents are left out.
    expect(items.map((item) => item.state).toSorted()).toEqual(["waiting", "working"]);
    for (const item of items) expect(item.since, item.person.login).toBeDefined();
  });

  it("keeps since while the state holds, and moves it when the state changes", async () => {
    const machine = await enrol();
    const working = unassignedActivity().slice(0, 1);
    await sendFacts(machine, working);
    // A minute back, still heard from: the state's start moves back with it.
    await client.control("/machines/age", { machineId: machine.machineId, seconds: 60 });
    const first = (await sessionsOf(machine))?.[0]?.since;
    await sendFacts(machine, working);
    expect((await sessionsOf(machine))?.[0]?.since).toBe(first);
    await sendFacts(machine, [
      { ...working[0], state: "waiting", waiting: "question", processRunning: true },
    ]);
    const moved = (await sessionsOf(machine))?.[0];
    expect(moved?.state).toBe("waiting");
    expect(moved?.since).not.toBe(first);
  });

  it("marks sessions not heard from after 90 seconds, and drops them after 24 hours", async () => {
    const machine = await enrol();
    await sendFacts(machine, unassignedActivity());
    await client.control("/machines/age", { machineId: machine.machineId, seconds: 120 });
    const unheard = await sessionsOf(machine);
    expect(unheard.map((s) => s.state).sort()).toEqual([
      "not_heard_from",
      "not_heard_from",
      "stopped",
    ]);
    expect(unheard?.every((session) => session.waiting === undefined)).toBe(true);
    const listed = (await listMachines(machine)).find((entry) => entry.id === machine.machineId);
    expect(unheard?.[0]?.since).toBe(listed?.lastHeardAt);
    await client.control("/machines/age", { machineId: machine.machineId, seconds: 24 * 3600 });
    expect(await sessionsOf(machine)).toEqual([]);
  });
});

describe("event retention", () => {
  // The 24-hour bound cannot be waited out; only the fake can shorten it.
  it.skipIf(external !== undefined)(
    "sends reset when the resume point is over 24 hours old",
    async () => {
      let eventTime = 0;
      const short = await startFakeRelay({
        autoApprove: false,
        retryAfterMs: 0,
        eventClock: () => eventTime,
      });
      const original = client;
      try {
        client = new RelayClient(short.url);
        const machine = await enrol();
        const reader = await openEvents(machine);
        await client.control("/needs", { machineId: machine.machineId, count: 1 });
        const first = await nextEvent(reader);
        await reader.cancel();
        await client.control("/needs", { machineId: machine.machineId, count: 1 });
        // Exactly 24 hours later the replay still works; a millisecond more and it resets.
        eventTime = 24 * 60 * 60 * 1000;
        const replay = await openEvents(machine, first.id);
        expect((await nextEvent(replay)).event).toBe("needs.changed");
        await replay.cancel();
        eventTime += 1;
        const late = await openEvents(machine, first.id);
        expect((await nextEvent(late)).event).toBe("reset");
        await late.cancel();
      } finally {
        client = original;
        await short.close();
      }
    },
  );
});

describe("empty store", () => {
  // A relay under test cannot be restarted from here; this proves the fake's own cold start.
  it.skipIf(external !== undefined)("starts empty and serves every read", async () => {
    const fresh = await startFakeRelay({ autoApprove: false, retryAfterMs: 0 });
    try {
      const freshClient = new RelayClient(fresh.url);
      const anonymous = await freshClient.send(
        generateMachineKey(),
        "GET",
        "/relay/v1/capabilities",
        {
          unsigned: true,
        },
      );
      expect(anonymous.status).toBe(200);
      const key = generateMachineKey();
      const start = await freshClient.send(key, "POST", "/relay/v1/enroll/start", {
        body: { publicKey: key.publicKey, machine: machineFacts(`env_${randomText(4)}`) },
      });
      const { pairingId, confirmCode } = start.body as { pairingId: string; confirmCode: string };
      fresh.approve(confirmCode, { login: "first-person", role: "founder" });
      const approved = (
        await freshClient.send(key, "POST", "/relay/v1/enroll/poll", { body: { pairingId } })
      ).body as { machineId: string; token: string };
      const options = { token: approved.token, device: approved.machineId };
      const machinesReply = await freshClient.send(key, "GET", "/relay/v1/machines", options);
      expectSchema("MachinesPage", machinesReply.body);
      expect((machinesReply.body as { items: unknown[] }).items).toHaveLength(1);
      const needsReply = await freshClient.send(key, "GET", "/relay/v1/needs", options);
      expect(needsReply.body).toEqual({ items: [], nextCursor: null });
      const todayReply = await freshClient.send(key, "GET", "/relay/v1/today", options);
      expectSchema("Today", todayReply.body);
      expect(todayReply.body).toMatchObject({
        needsYou: { items: [], nextCursor: null },
      });
    } finally {
      await fresh.close();
    }
  });
});

describe("network identity check", () => {
  // Optional in the spec and off by default; only the fake can be switched on from here.
  it.skipIf(external !== undefined)(
    "refuses a mismatch at confirmation and on later calls",
    async () => {
      const header = "X-Test-Network-Identity";
      const checked = await startFakeRelay({ autoApprove: false, networkIdentityHeader: header });
      try {
        const checkedClient = new RelayClient(checked.url);
        const startAs = async (identity: string) => {
          const key = generateMachineKey();
          const reply = await checkedClient.send(key, "POST", "/relay/v1/enroll/start", {
            body: { publicKey: key.publicKey, machine: machineFacts(`env_${randomText(4)}`) },
            headers: { [header]: identity },
          });
          return { key, ...(reply.body as { pairingId: string; confirmCode: string }) };
        };
        const pollAs = async (started: { key: MachineKey; pairingId: string }) =>
          (
            await checkedClient.send(started.key, "POST", "/relay/v1/enroll/poll", {
              body: { pairingId: started.pairingId },
            })
          ).body as { state: string; reason?: string; machineId: string; token: string };

        const mismatched = await startAs("node-b");
        checked.approve(mismatched.confirmCode, {
          login: "ada-example",
          networkIdentity: "node-a",
        });
        expect(await pollAs(mismatched)).toMatchObject({
          state: "refused",
          reason: "network_identity_mismatch",
        });

        const matched = await startAs("node-a");
        checked.approve(matched.confirmCode, { login: "ada-example", networkIdentity: "node-a" });
        const approved = await pollAs(matched);
        expect(approved.state).toBe("approved");
        const options = { token: approved.token, device: approved.machineId };
        const good = await checkedClient.send(matched.key, "GET", "/relay/v1/today", {
          ...options,
          headers: { [header]: "node-a" },
        });
        expect(good.status).toBe(200);
        const bad = await checkedClient.send(matched.key, "GET", "/relay/v1/today", {
          ...options,
          headers: { [header]: "node-b" },
        });
        expectError(bad, 403, "network_identity_mismatch");
      } finally {
        await checked.close();
      }
    },
  );
});

describe("opt-in health", () => {
  it("omits unconfigured health from Today, sections and head", async () => {
    const viewer = await enrol();
    const read = async (path: string) => (await call(viewer, "GET", "/relay/v1/" + path)).body;
    expect(await read("today")).not.toHaveProperty("health");
    expect(await read("snapshot/head")).not.toHaveProperty("files.health");
    const capabilities = (await read("capabilities")) as { sections: Array<{ kind: string }> };
    expect(capabilities.sections.find((s) => s.kind === "health")).toBeUndefined();
    expect(capabilities.sections.find((s) => s.kind === "board")).toMatchObject({
      params: { staleSeconds: 21600, expirySeconds: 86400 },
    });
  });

  it.skipIf(external !== undefined)(
    "uses named flags for health details and critical needs",
    async () => {
      const secret = randomText(32);
      await onOwnFake(
        {
          healthSources: [
            { id: "alerts", kind: "webhook", secret },
            { id: "missing", kind: "http_check" },
          ],
        },
        async () => {
          const admin = await enrol();
          const roleId = "health_reader";
          const save = (permissions: Record<string, true>) =>
            call(admin, "PUT", "/relay/v1/roles/" + roleId, {
              name: "Health reader",
              forOutside: false,
              permissions: { "hub.health": true, ...permissions },
            });
          expect((await save({})).status).toBe(200);
          const reader = await enrol({ role: roleId });
          const timestamp = String(Math.floor(Date.parse(client.now()) / 1000));
          const alarm = {
            id: "queue",
            sourceId: "alerts",
            title: "Queue is full",
            severity: "critical",
            firedAt: client.now(),
          };
          const body = JSON.stringify(alarm);
          const signature = NodeCrypto.createHmac("sha256", secret)
            .update(timestamp + "." + body)
            .digest("hex");
          const hook = await client.send(admin.key, "POST", "/relay/v1/hooks/alerts", {
            unsigned: true,
            rawBody: Buffer.from(body),
            headers: { "X-Alarm-Signature": signature, "X-Alarm-Timestamp": timestamp },
          });
          expect(hook.status).toBe(204);
          const today = async () => (await call(reader, "GET", "/relay/v1/today")).body;
          expect(await today()).toMatchObject({
            health: { alarms: [alarm], items: [] },
            needsYou: { items: [] },
          });
          expect((await save({ "alarms.critical": true, "health.details": true })).status).toBe(
            200,
          );
          expect(await today()).toMatchObject({
            health: { items: [expect.objectContaining({ id: "missing", state: "not_measured" })] },
            needsYou: { items: [expect.objectContaining({ kind: "health", title: alarm.title })] },
          });
        },
      );
    },
  );

  it("authenticates and deduplicates deliveries, then resolves a critical need", async () => {
    const configuredOrigin = process.env.BANNERET_RELAY_HEALTH_URL;
    const secret = configuredOrigin ? process.env.BANNERET_RELAY_HOOK_SECRET : randomText(32);
    if (!secret) throw new Error("Set BANNERET_RELAY_HOOK_SECRET for the configured relay.");
    const config = {
      healthSources: [{ id: "alerts", kind: "webhook", secret }],
      board: { staleSeconds: 30, expirySeconds: 90 },
      dashboards: [{ id: "metrics", title: "Metrics", url: "https://metrics.example.org" }],
    };
    const relay = configuredOrigin ? undefined : await startFakeRelay(config);
    const local = new RelayClient(configuredOrigin ?? relay!.url);
    try {
      const key = generateMachineKey();
      const start = await local.send(key, "POST", "/relay/v1/enroll/start", {
        body: { publicKey: key.publicKey, machine: machineFacts("env_" + randomText(12)) },
      });
      const pairingId = (start.body as { pairingId: string }).pairingId;
      const approved = await local.send(key, "POST", "/relay/v1/enroll/poll", {
        body: { pairingId },
      });
      const { token, machineId } = approved.body as { token: string; machineId: string };
      const read = async (path: string) =>
        (await local.send(key, "GET", "/relay/v1/" + path, { token, device: machineId })).body;
      const timestamp = String(Math.floor(Date.parse(local.now()) / 1000));
      const post = async (body: string, time = timestamp, signingSecret = secret) => {
        const signature = NodeCrypto.createHmac("sha256", signingSecret)
          .update(time + "." + body)
          .digest("hex");
        return (
          await local.send(key, "POST", "/relay/v1/hooks/alerts", {
            unsigned: true,
            rawBody: Buffer.from(body),
            headers: { "X-Alarm-Signature": signature, "X-Alarm-Timestamp": time },
          })
        ).status;
      };
      const alarm = {
        id: "queue",
        sourceId: "alerts",
        title: "Queue is full",
        severity: "critical",
        firedAt: local.now(),
      };
      const body = JSON.stringify(alarm);
      expect(await read("capabilities")).toMatchObject({
        dashboards: config.dashboards,
        sections: expect.arrayContaining([
          expect.objectContaining({ kind: "health" }),
          expect.objectContaining({ kind: "board", params: config.board }),
        ]),
      });
      const taskId = "clock_" + randomText(8);
      await local.control("/board/seed", {
        tasks: [{ id: taskId, title: "Lease clocks", column: "taken", holder: "ada-example" }],
      });
      await local.control("/lease/age", { taskId, hours: 1 / 60 });
      const task = (await read("tasks/" + taskId)) as {
        lease?: { state: string };
        card?: { lease?: { state: string } };
      };
      expect(task.card?.lease?.state ?? task.lease?.state).toBe("stale");
      expect(await post(body, timestamp, "wrong")).toBe(401);
      expect(await post(body, String(Number(timestamp) - 301))).toBe(401);
      expect(await post("a".repeat(1024 * 1024 + 1))).toBe(413);
      expect(await post(body)).toBe(204);
      expect(await post(body)).toBe(401);
      expect(await read("today")).toMatchObject({
        health: { alarms: [alarm] },
        needsYou: { items: [expect.objectContaining({ kind: "health", title: alarm.title })] },
      });
      expect(await read("snapshot/head")).toHaveProperty("files.health");
      expect(await post(JSON.stringify({ ...alarm, resolvedAt: alarm.firedAt }))).toBe(204);
      expect(await read("today")).toMatchObject({
        health: { alarms: [] },
        needsYou: { items: [] },
      });
      expect(await read("needs")).toMatchObject({ items: [] });
      for (let i = 0; i < 54; i++) await post(body);
      expect(await post(body)).toBe(429);
    } finally {
      await relay?.close();
    }
  });

  it.skipIf(external !== undefined || process.env.BANNERET_RELAY_HEALTH_URL !== undefined)(
    "serves health source labels and the Stuck cutoff from the shipped relay configuration",
    async () => {
      const secret = randomText(32);
      const relay = await startFakeRelay({
        healthSources: [
          { id: "alerts", kind: "webhook", secret, label: "Build alerts" },
          {
            id: "uptime",
            kind: "http_check",
            label: "Uptime probe",
            measurement: { label: "uptime", state: "good", observedAt: null },
          },
        ],
        stuckFoldSeconds: relayDefaults.stuckFoldSeconds,
      });
      const local = new RelayClient(relay.url);
      try {
        const key = generateMachineKey();
        const start = await local.send(key, "POST", "/relay/v1/enroll/start", {
          body: { publicKey: key.publicKey, machine: machineFacts("env_" + randomText(12)) },
        });
        const approved = await local.send(key, "POST", "/relay/v1/enroll/poll", {
          body: { pairingId: (start.body as { pairingId: string }).pairingId },
        });
        const { token, machineId } = approved.body as { token: string; machineId: string };
        const read = async (path: string) =>
          (await local.send(key, "GET", "/relay/v1/" + path, { token, device: machineId })).body;
        const body = JSON.stringify({
          id: "queue",
          sourceId: "alerts",
          title: "Queue is full",
          severity: "warning",
          firedAt: local.now(),
        });
        const time = String(Math.floor(Date.parse(local.now()) / 1000));
        const signature = NodeCrypto.createHmac("sha256", secret)
          .update(time + "." + body)
          .digest("hex");
        const posted = await local.send(key, "POST", "/relay/v1/hooks/alerts", {
          unsigned: true,
          rawBody: Buffer.from(body),
          headers: { "X-Alarm-Signature": signature, "X-Alarm-Timestamp": time },
        });
        expect(posted.status).toBe(204);
        const today = await read("today");
        expectSchema("Today", today);
        expect(today).toMatchObject({
          stuck: { foldAfterSeconds: 604800 },
          health: {
            alarms: [expect.objectContaining({ sourceId: "alerts", sourceLabel: "Build alerts" })],
            items: [expect.objectContaining({ source: "uptime", label: "Uptime probe" })],
          },
        });
        // The webhook body is the closed Alarm: a sender cannot set the label.
        const forged = JSON.stringify({ ...JSON.parse(body), id: "forged", sourceLabel: "Mine" });
        const forgedSignature = NodeCrypto.createHmac("sha256", secret)
          .update(time + "." + forged)
          .digest("hex");
        const refused = await local.send(key, "POST", "/relay/v1/hooks/alerts", {
          unsigned: true,
          rawBody: Buffer.from(forged),
          headers: { "X-Alarm-Signature": forgedSignature, "X-Alarm-Timestamp": time },
        });
        expect(refused.status).toBe(400);
      } finally {
        await relay.close();
      }
      const plain = await startFakeRelay({});
      try {
        const local = new RelayClient(plain.url);
        const key = generateMachineKey();
        const start = await local.send(key, "POST", "/relay/v1/enroll/start", {
          body: { publicKey: key.publicKey, machine: machineFacts("env_" + randomText(12)) },
        });
        const approved = await local.send(key, "POST", "/relay/v1/enroll/poll", {
          body: { pairingId: (start.body as { pairingId: string }).pairingId },
        });
        const { token, machineId } = approved.body as { token: string; machineId: string };
        const today = (
          await local.send(key, "GET", "/relay/v1/today", { token, device: machineId })
        ).body as { stuck: Record<string, unknown> };
        expect(today.stuck).not.toHaveProperty("foldAfterSeconds");
      } finally {
        await plain.close();
      }
    },
  );

  it("caps active alarms per source and overall, by severity and then recency", async () => {
    const configuredOrigin = process.env.BANNERET_RELAY_HEALTH_URL;
    const secret = configuredOrigin ? process.env.BANNERET_RELAY_HOOK_SECRET : randomText(32);
    if (!secret) throw new Error("Set BANNERET_RELAY_HOOK_SECRET for the configured relay.");
    const sources = Array.from({ length: 6 }, (_, i) => ({
      id: `cap_${i}`,
      kind: "webhook",
      secret,
    }));
    const relay = configuredOrigin ? undefined : await startFakeRelay({ healthSources: sources });
    const local = new RelayClient(configuredOrigin ?? relay!.url);
    try {
      const key = generateMachineKey();
      const start = await local.send(key, "POST", "/relay/v1/enroll/start", {
        body: { publicKey: key.publicKey, machine: machineFacts("env_" + randomText(12)) },
      });
      const approved = await local.send(key, "POST", "/relay/v1/enroll/poll", {
        body: { pairingId: (start.body as { pairingId: string }).pairingId },
      });
      const { token, machineId } = approved.body as { token: string; machineId: string };
      const read = async (path: string) =>
        (await local.send(key, "GET", "/relay/v1/" + path, { token, device: machineId })).body;
      const timestamp = String(Math.floor(Date.parse(local.now()) / 1000));
      for (const [index, source] of sources.entries()) {
        // The last source adds one older critical and one newer info alarm.
        const count = index === 5 ? 2 : 21;
        for (let i = 0; i < count; i++) {
          const severity = i === 0 && index >= 4 ? "critical" : index === 5 ? "info" : "warning";
          const body = JSON.stringify({
            id: `a_${index}_${i}`,
            sourceId: source.id,
            severity,
            title: "Test alarm",
            firedAt: rfc3339(Date.UTC(2026, 0, 1, 0, index, i)),
          });
          const signature = NodeCrypto.createHmac("sha256", secret)
            .update(timestamp + "." + body)
            .digest("hex");
          const reply = await local.send(key, "POST", "/relay/v1/hooks/" + source.id, {
            unsigned: true,
            rawBody: Buffer.from(body),
            headers: { "X-Alarm-Signature": signature, "X-Alarm-Timestamp": timestamp },
          });
          expect(reply.status).toBe(204);
        }
      }
      const { files } = (await read("snapshot/head")) as { files: { health: string } };
      const health = (await read("snapshot/files/" + files.health.slice(7))) as {
        alarms: { id: string }[];
      };
      expectSchema("HealthBlock", health);
      const ids = health.alarms.map((alarm) => alarm.id);
      expect(ids).toHaveLength(100);
      expect(ids).toContain("a_5_0");
      expect(ids).not.toContain("a_5_1");
      expect(ids).not.toContain("a_0_1");
      expect(ids).toContain("a_4_0");
      expect(ids).not.toContain("a_4_1");
      for (let index = 0; index < 4; index++) expect(ids).not.toContain(`a_${index}_0`);
      expect(await read("today")).toMatchObject({ health: { alarms: health.alarms } });
    } finally {
      await relay?.close();
    }
  });
});

describe("chat access and role administration", () => {
  const base = "/relay/v1";
  const me = async (machine: Enrolled) =>
    (await call(machine, "GET", base + "/capabilities")).body as {
      me: {
        id: string;
        role: { id: string };
        permissions: string[];
        namedPermissions?: string[];
      };
      sections: { kind: string }[];
    };
  type Catalog = {
    id: string;
    type: "flag" | "choice" | "boards";
    outsideAllowed: boolean;
    values?: { value: string }[];
  }[];
  const rolesAndCatalog = async () => {
    const reply = await call(await enrol(), "GET", base + "/roles");
    expectSchema("Roles", reply.body);
    return reply.body as {
      items: { id: string; permissions: Record<string, unknown> }[];
      catalog: Catalog;
    };
  };
  it("serves the permission catalog", async () => {
    expect((await rolesAndCatalog()).catalog).toBeDefined();
  });
  it("describes each key in a served catalog as roles accept it", async () => {
    const { items, catalog } = await rolesAndCatalog();
    expect(catalog).toBeDefined();
    const ids = catalog.map((key) => key.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining(items.flatMap((role) => Object.keys(role.permissions))),
    );
    for (const key of catalog) {
      const samples =
        key.type === "choice"
          ? key.values!.map((choice) => choice.value)
          : key.type === "boards"
            ? ["all", ["platform"]]
            : [true];
      for (const sample of samples) {
        const write = (forOutside: boolean) => ({
          name: "Catalog check",
          forOutside,
          permissions: { [key.id]: sample },
        });
        expectSchema("RoleWrite", write(false));
        expect(spec.check("RoleWrite", write(true)) === null, key.id + " on an outside role").toBe(
          key.outsideAllowed,
        );
      }
    }
  });
  it.skipIf(external !== undefined)(
    "offers named flags and applies grants and removals to current sessions",
    async () => {
      const flags = [
        "enrolment.approve",
        "leases.releaseOthers",
        "leases.takeover",
        "requests.approve",
        "pool.manage",
        "alarms.critical",
        "health.details",
        "usage.seeShared",
        "chat.deleteOthers",
        "board.signOff",
        "staff.tools",
      ] satisfies NamedRolePermission[];
      const admin = await enrol();
      const worker = await enrol({ role: "staff" });
      const { catalog, items } = await rolesAndCatalog();
      for (const id of flags) {
        expect(catalog.find((entry) => entry.id === id)).toMatchObject({
          type: "flag",
          outsideAllowed: false,
        });
      }
      for (const item of items) {
        if (["founder", "staff", "contractor", "outside"].includes(item.id))
          expect(flags.filter((key) => item.permissions[key] === true)).toEqual(
            item.id === "founder"
              ? flags
              : item.id === "staff"
                ? ["usage.seeShared", "staff.tools"]
                : [],
          );
      }
      const id = "delegate_" + randomText(6);
      const rolePath = base + "/roles/" + id;
      const save = (permissions: Record<string, true>, forOutside = false) =>
        call(admin, "PUT", rolePath, { name: "Delegated", forOutside, permissions });
      const permissions = Object.fromEntries(flags.map((key) => [key, true as const]));
      expectError(await save(permissions, true), 400, "malformed");
      expect((await save({})).status).toBe(200);
      const workerId = (await me(worker)).me.id;
      const assign = (roleId: string) =>
        call(admin, "PUT", base + "/staff/" + workerId + "/role", { roleId });
      expect((await assign(id)).status).toBe(204);

      const poolView = () => call(worker, "GET", base + "/pool/founder");
      const sections = async () => (await me(worker)).sections.map((entry) => entry.kind);
      expect((await me(worker)).me.namedPermissions?.toSorted()).toEqual(flags.toSorted());
      expectError(await poolView(), 403, "forbidden");
      expect(await sections()).not.toContain("pool_manage");
      expect((await save({ "pool.manage": true })).status).toBe(200);
      expect((await me(worker)).me.permissions).toEqual(["pool.manage"]);
      expect(await sections()).toContain("pool_manage");
      expect(await sections()).not.toContain("pool");
      expectSchema("PoolFounderView", (await poolView()).body);
      expectError(await call(worker, "GET", base + "/pool"), 404, "not_found");

      expect((await save(permissions)).status).toBe(200);
      expect((await me(worker)).me.permissions.toSorted()).toEqual(flags.toSorted());
      expectSchema("PoolFounderView", (await poolView()).body);
      expectError(await call(worker, "GET", base + "/roles"), 403, "role_permission_missing");

      const taskId = "signoff_" + randomText(6);
      await client.control("/board/seed", { tasks: [{ id: taskId, title: "Built task" }] });
      const signOff = () => client.control("/checked/seed", { taskId, by: workerId });
      expect(await signOff()).toEqual({ valid: true });
      expect((await save({})).status).toBe(200);
      expect((await me(worker)).me.permissions).toEqual([]);
      expectError(await poolView(), 403, "forbidden");
      expect(await sections()).not.toContain("pool_manage");
      expect(await signOff()).toEqual({ valid: false });
      expect((await assign("staff")).status).toBe(204);
      expect((await call(admin, "DELETE", rolePath)).status).toBe(204);
    },
  );

  it.skipIf(external !== undefined)(
    "lets a role with chat.deleteOthers delete only in channels its holder can read",
    async () => {
      const owner = await enrol();
      const moderator = await enrol({ role: "staff" });
      const roleId = "moderator_" + randomText(6);
      const save = (permissions: Record<string, true>) =>
        call(owner, "PUT", base + "/roles/" + roleId, {
          name: "Moderator",
          forOutside: false,
          permissions,
        });
      const channel = async (invite: boolean) => {
        const created = await call(owner, "POST", base + "/chat/conversations", {
          kind: "channel",
          name: "moderation-" + randomText(6),
          template: "private",
        });
        expectSchema("ChatConversation", created.body);
        const conversationId = (created.body as { id: string }).id;
        if (invite) {
          const member = (await me(moderator)).me.id;
          expect(
            (
              await call(
                owner,
                "PUT",
                base + "/chat/conversations/" + conversationId + "/members/" + member,
              )
            ).status,
          ).toBe(200);
        }
        const posted = await call(owner, "POST", base + "/chat/messages", {
          conversationId,
          key: randomText(8),
          text: "A message",
        });
        expectSchema("ChatMessage", posted.body);
        return base + "/chat/messages/" + (posted.body as { id: string }).id;
      };
      const readable = await channel(true);
      const hidden = await channel(false);
      const personId = (await me(moderator)).me.id;
      const dm = await call(owner, "POST", base + "/chat/conversations", {
        kind: "dm",
        members: [personId],
      });
      expectSchema("ChatConversation", dm.body);
      const privateMessage = await call(owner, "POST", base + "/chat/messages", {
        conversationId: (dm.body as { id: string }).id,
        key: randomText(8),
        text: "A private message",
      });
      expectSchema("ChatMessage", privateMessage.body);
      const privatePath = base + "/chat/messages/" + (privateMessage.body as { id: string }).id;
      expect((await save({ "channels.manageAll": true })).status).toBe(200);
      expect(
        (await call(owner, "PUT", base + "/staff/" + personId + "/role", { roleId })).status,
      ).toBe(204);
      expectError(await call(moderator, "DELETE", readable), 403, "forbidden");
      expect((await save({ "chat.deleteOthers": true })).status).toBe(200);
      expectError(await call(moderator, "DELETE", hidden), 404, "not_found");
      expectError(await call(moderator, "DELETE", privatePath), 403, "forbidden");
      const ownDeletion = await call(owner, "DELETE", privatePath);
      expect(ownDeletion.status).toBe(200);
      expect(ownDeletion.body).toMatchObject({ deleted: true });
      expectError(await call(moderator, "PATCH", readable, { text: "Edited" }), 403, "forbidden");
      const deleted = await call(moderator, "DELETE", readable);
      expect(deleted.status).toBe(200);
      expect(deleted.body).toMatchObject({ deleted: true });
    },
  );

  it("offers the ask tool to the holder of a role saved with agents.ask", async (context) => {
    const admin = await enrol(),
      worker = await enrol({ role: "staff" });
    const offered = async () => {
      const capabilities = (await call(worker, "GET", base + "/capabilities")).body as {
        me: { permissions: string[] };
        mcpTools: { name: string; requires?: string }[];
      };
      const tool = capabilities.mcpTools.find((t) => t.name === "banneret_agent_ask");
      return tool && (!tool.requires || capabilities.me.permissions.includes(tool.requires));
    };
    if ((await offered()) === undefined) return context.skip();
    const id = "asks_" + randomText(6).toLowerCase();
    const save = (permissions: object) =>
      call(admin, "PUT", base + "/roles/" + id, {
        name: "Asks",
        forOutside: false,
        permissions,
      });
    expect((await save({})).status).toBe(200);
    const workerId = (await me(worker)).me.id;
    await call(admin, "PUT", base + "/staff/" + workerId + "/role", { roleId: id });
    expect(await offered()).toBe(false);
    expect((await save({ "agents.ask": true })).status).toBe(200);
    expect(await offered()).toBe(true);
    await call(admin, "PUT", base + "/staff/" + workerId + "/role", { roleId: "staff" });
    expect((await call(admin, "DELETE", base + "/roles/" + id)).status).toBe(204);
  });
  it("applies role edits to existing sessions and serves private metadata until a manager joins", async () => {
    const founder = await enrol(),
      worker = await enrol({ role: "staff" }),
      other = await enrol();
    const workerId = (await me(worker)).me.id,
      adminId = (await me(other)).me.id;
    const id = "policy_" + randomText(6).toLowerCase();
    const path = base + "/roles/" + id;
    const input = {
      name: "Review staff",
      forOutside: false,
      permissions: { "scope.boards": [], "scope.people": "shared_channels" },
    };
    expectError(await call(worker, "GET", base + "/roles"), 403, "role_permission_missing");
    expectSchema("RoleDetail", (await call(founder, "PUT", path, input)).body);
    expect(
      (await call(founder, "PUT", base + "/staff/" + workerId + "/role", { roleId: id })).status,
    ).toBe(204);
    expect((await me(worker)).me.role.id).toBe(id);
    expectError(await call(founder, "DELETE", path), 409, "role_in_use");
    const head = (await call(worker, "GET", base + "/snapshot/head")).body as {
      files: Record<string, string>;
    };
    expect(head.files).not.toHaveProperty("team");
    expect(Object.keys(head.files).some((k) => k.startsWith("board."))).toBe(false);
    expect(
      (await call(founder, "PUT", path, { ...input, permissions: { "hub.team": true } })).status,
    ).toBe(200);
    expect((await me(worker)).me.permissions).toContain("hub.team");
    const created = await call(founder, "POST", base + "/chat/conversations", {
      kind: "channel",
      name: "private-" + randomText(6),
      template: "private",
    });
    expectSchema("ChatConversation", created.body);
    const channel = (created.body as { id: string }).id,
      route = base + "/chat/conversations/" + channel;
    expectError(await call(other, "GET", route + "/messages"), 404, "not_found");
    expect(await allRows(other, base + "/chat/directory", "ChatConversations")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: channel,
          me: expect.objectContaining({ can: expect.objectContaining({ read: false }) }),
        }),
      ]),
    );
    expect((await call(other, "PUT", route + "/members/" + adminId)).body).toMatchObject({
      addedBy: { id: adminId },
    });
    expect((await call(other, "GET", route + "/messages")).body).toMatchObject({
      items: [expect.objectContaining({ kind: "system" })],
    });
    expect(
      (await call(founder, "PUT", base + "/staff/" + workerId + "/role", { roleId: "staff" }))
        .status,
    ).toBe(204);
    expect((await call(founder, "DELETE", path)).status).toBe(204);
  });
  it("keeps, clears and serves a role's safeguards", async () => {
    const admin = await enrol();
    const path = base + "/roles/careful";
    const role = { name: "Careful", forOutside: false, permissions: {} };
    const safeguards = { approvals: { tools: { pull_request_merge: "ask" } } };
    const saved = async (write: Record<string, unknown>) => {
      const reply = await call(admin, "PUT", path, write);
      expectSchema("RoleDetail", reply.body);
      return (reply.body as { safeguards?: unknown }).safeguards;
    };
    expect(await saved({ ...role, safeguards })).toEqual(safeguards);
    expect(await saved(role)).toEqual(safeguards);
    expectError(
      await call(admin, "PUT", path, { ...role, safeguards: null }),
      400,
      "invalid_safeguards",
    );
    expectError(
      await call(admin, "PUT", path, {
        ...role,
        safeguards: { approvals: { tools: { "Not A Key": "ask" } } },
      }),
      400,
      "invalid_safeguards",
    );
    expect(await saved({ ...role, safeguards: {} })).toBeUndefined();
    expect((await me(admin)) as unknown).toMatchObject({
      workflow: { safeguards: { approvals: { expiryMinutes: 10, tools: {} } } },
    });
  });
  it("admits an outside requester, delivers their mention to the inbox and keeps it out of the wake queue", async () => {
    const creator = await enrol(),
      guest = await enrol({ admission: "outside" });
    const guestId = (await me(guest)).me.id,
      chat = base + "/chat/";
    expectError(
      await call(creator, "PUT", base + "/staff/" + guestId + "/role", { roleId: "staff" }),
      409,
      "role_not_for_outside",
    );
    const created = await call(creator, "POST", chat + "conversations", {
      kind: "channel",
      name: "community-" + randomText(6),
      template: "community",
    });
    const channel = (created.body as { id: string }).id,
      path = chat + "conversations/" + channel;
    const requested = await call(guest, "POST", path + "/requests", {
      note: "I maintain this repo.",
    });
    expectSchema("ChatJoinRequest", requested.body);
    const request = chat + "requests/" + (requested.body as { id: string }).id;
    expect((await call(creator, "GET", base + "/needs")).body).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ kind: "chat_join_requests", conversationId: channel, count: 1 }),
      ]),
    });
    expect((await call(creator, "POST", request + "/approve")).body).toMatchObject({
      state: "approved",
    });
    expectError(await call(creator, "POST", request + "/decline"), 409, "chat_request_closed");
    const handle = "h_" + randomText(6);
    await call(creator, "PUT", chat + "me/settings", {
      agentWakeDefault: "owner",
      agentAsks: {
        default: "approve",
        auto: [],
        maxTokens: 200000,
        maxSeconds: 900,
        autoDecision: "relay",
      },
      agentsPaused: false,
      agentsReadMyDms: false,
    });
    expect(
      (
        await call(creator, "PUT", chat + "handles/" + handle, {
          threadRef: "thread1",
          provider: "codex",
          name: "reviewer",
          machineId: creator.machineId,
        })
      ).body,
    ).toMatchObject({ wake: "owner" });
    expect((await call(creator, "PUT", chat + "me/agents/wake", { wake: "everyone" })).status).toBe(
      204,
    );
    expect(
      (
        await call(guest, "POST", chat + "messages", {
          conversationId: channel,
          text: "@" + creator.login + "/reviewer release notes",
          key: randomText(6),
        })
      ).status,
    ).toBe(200);
    expect((await call(creator, "GET", chat + "deliveries")).body).toMatchObject({ items: [] });
    expectError(await call(guest, "POST", chat + "inbox", { asHandle: handle }), 403, "forbidden");
    const inbox = () => call(creator, "POST", chat + "inbox", { asHandle: handle });
    expect((await inbox()).body).toMatchObject({
      items: [expect.objectContaining({ state: "consumed", wakes: false })],
    });
    expect((await inbox()).body).toMatchObject({ items: [] });
    await client.control("/outside/check", { login: guest.login, reason: "outside_check_pending" });
    expect((await call(guest, "GET", base + "/capabilities")).body).toMatchObject({
      error: { code: "unavailable", retryable: true, details: { reason: "outside_check_pending" } },
    });
    await client.control("/outside/check", { login: guest.login, reason: null });
    expect((await call(guest, "GET", path + "/members")).status).toBe(200);
    await client.control("/outside/check", { login: guest.login, reason: "outside_grant_lost" });
    expect((await call(guest, "GET", base + "/capabilities")).body).toMatchObject({
      error: { code: "token_revoked", details: { reason: "outside_grant_lost" } },
    });
  });
});

describe("chat contract", () => {
  const settingsPath = "/relay/v1/chat/me/settings";
  const policyFlag = "agent_ask_policy_patch";

  it.skipIf(external !== undefined)(
    "applies stale ask settings edits from two machines to only the fields and rules they touch",
    async () => {
      const first = await enrol();
      const second = await enrol({ login: first.login });
      const source = await enrol();
      const identity = async (machine: Enrolled) =>
        (await call(machine, "GET", "/relay/v1/capabilities")).body as {
          me: { id: string; login: string };
          sections: { kind: string; flags: string[] }[];
        };
      const firstCaps = await identity(first);
      expect(firstCaps.sections.find((section) => section.kind === "chat")?.flags).toContain(
        policyFlag,
      );
      expect(second.machineId).not.toBe(first.machineId);
      expect((await identity(second)).me.id).toBe(firstCaps.me.id);
      const { id, login } = (await identity(source)).me;
      const from = { person: { id, login } };
      const rule = { from, kinds: ["question", "handoff"] };
      const patch = async (machine: Enrolled, body: unknown) => {
        const reply = await call(machine, "PATCH", settingsPath, body);
        expect(reply.status, JSON.stringify(reply.body)).toBe(200);
        expectSchema("ChatSettings", reply.body);
        return reply.body;
      };
      const edit = (machine: Enrolled, agentAskPolicyEdit: object) =>
        patch(machine, { agentAskPolicyEdit });
      const read = async (machine: Enrolled) =>
        (await call(machine, "GET", settingsPath)).body as {
          agentAsks: { auto: (typeof rule)[]; maxTokens: number; maxSeconds: number };
        };

      await edit(first, { kind: "rule", add: true, rule });
      const staleLimits = await read(second);
      expect(staleLimits.agentAsks.auto).toEqual([rule]);
      await edit(first, { kind: "rule", add: false, rule });
      expect(
        await edit(second, { kind: "limits", maxTokens: staleLimits.agentAsks.maxTokens - 1 }),
      ).toMatchObject({ agentAsks: { auto: [], maxTokens: staleLimits.agentAsks.maxTokens - 1 } });

      const staleRules = await read(second);
      await edit(first, { kind: "limits", maxSeconds: staleRules.agentAsks.maxSeconds - 1 });
      await edit(second, { kind: "rule", add: true, rule });
      await edit(second, { kind: "rule", add: true, rule });
      expect(await read(first)).toMatchObject({
        agentAsks: { auto: [rule], maxSeconds: staleRules.agentAsks.maxSeconds - 1 },
      });

      await edit(first, {
        kind: "rule",
        add: false,
        rule: { from: { person: { id, login: "old-label" } }, kinds: ["handoff"] },
      });
      expect(await read(second)).toMatchObject({
        agentAsks: { auto: [{ from, kinds: ["question"] }] },
      });
      await edit(first, { kind: "rule", add: false, rule });
      await edit(first, { kind: "autoDecision", value: "owner_machine" });
      expect(await read(second)).toMatchObject({ agentAsks: { autoDecision: "owner_machine" } });
      const saved = await patch(second, {
        agentsReadMyDms: true,
        agentAskPolicyEdit: { kind: "autoDecision", value: "relay" },
      });
      expect(saved).toMatchObject({
        agentsReadMyDms: true,
        agentAsks: { auto: [], autoDecision: "relay" },
      });
      expect(saved).not.toHaveProperty("agentAsks.usageWindowBelowPercent");
      expectError(
        await call(second, "PATCH", settingsPath, {
          agentsReadMyDms: false,
          agentAsks: staleRules.agentAsks,
        }),
        400,
        "malformed",
      );
      const outside = await enrol({ admission: "outside" });
      const { id: outsideId, login: outsideLogin } = (await identity(outside)).me;
      expectError(
        await call(second, "PATCH", settingsPath, {
          agentsReadMyDms: false,
          agentAskPolicyEdit: {
            kind: "rule",
            add: true,
            rule: { from: { person: { id: outsideId, login: outsideLogin } }, kinds: ["question"] },
          },
        }),
        403,
        "auto_accept_scope",
      );
      expect(await read(first)).toEqual(saved);
    },
  );

  it.skipIf(external !== undefined).each([
    { pause: false, policy: false },
    { pause: true, policy: false },
    { pause: false, policy: true },
    { pause: true, policy: true },
  ])("gates settings and pause with pause=$pause and policy=$policy", async ({ pause, policy }) => {
    await onOwnFake({ pauseResource: pause, chat: { agentAskPolicyPatch: policy } }, async () => {
      const machine = await enrol();
      const caps = (await call(machine, "GET", "/relay/v1/capabilities")).body as {
        pauseResource?: true;
        sections: { kind: string; flags: string[] }[];
      };
      expect(caps.pauseResource).toBe(pause ? true : undefined);
      expect(
        caps.sections.find((section) => section.kind === "chat")?.flags.includes(policyFlag),
      ).toBe(policy);
      const read = () => call(machine, "GET", settingsPath);
      const patch = (body: object) => call(machine, "PATCH", settingsPath, body);
      const before = await read();
      expect(before.status).toBe(200);
      const preference = await patch({ agentWakeDefault: "owner" });
      if (pause || policy) {
        expect(preference.status).toBe(200);
        expect(preference.body).toMatchObject({ agentWakeDefault: "owner" });
      } else {
        expectError(preference, 404, "not_found");
        expect((await read()).body).toEqual(before.body);
      }

      const beforePolicy = await read();
      const agentAskPolicyEdit = { kind: "limits", maxTokens: 25 };
      const policyOnly = await patch({ agentAskPolicyEdit });
      const mixed = await patch({
        agentAskPolicyEdit,
        agentWakeDefault: "nobody",
        agentsReadMyDms: true,
      });
      if (policy) {
        expect(policyOnly.status).toBe(200);
        expect(policyOnly.body).toMatchObject({ agentAsks: { maxTokens: 25 } });
        expect(mixed.status).toBe(200);
        expect((await read()).body).toMatchObject({
          agentWakeDefault: "nobody",
          agentsReadMyDms: true,
          agentAsks: { maxTokens: 25 },
        });
      } else {
        expectError(policyOnly, 404, "not_found");
        expectError(mixed, 404, "not_found");
        expect((await read()).body).toEqual(beforePolicy.body);
      }

      const pausePath = "/relay/v1/chat/pause";
      const pauseRead = await call(machine, "GET", pausePath);
      const personal = await call(machine, "PUT", pausePath + "/personal", { paused: true });
      const company = await call(machine, "PUT", pausePath + "/company", { paused: true });
      if (pause) {
        expect(pauseRead.status).toBe(200);
        expect(personal.status).toBe(200);
        expect(company.status).toBe(200);
        expect((await call(machine, "GET", pausePath)).body).toMatchObject({
          agentsPaused: true,
          companyPaused: true,
        });
      } else {
        expectError(pauseRead, 404, "not_found");
        expectError(personal, 404, "not_found");
        expectError(company, 404, "not_found");
        expect((await read()).body).toMatchObject({ agentsPaused: false });
      }
    });
  });

  it.skipIf(external !== undefined).each([true, false])(
    "applies opposing same-kind edits in commit order (add first: %s)",
    async (addFirst) => {
      const adding = await enrol();
      const removing = await enrol({ login: adding.login });
      const source = await enrol();
      const caps = (await call(source, "GET", "/relay/v1/capabilities")).body as {
        me: { id: string; login: string };
      };
      const from = { person: { id: caps.me.id, login: caps.me.login } };
      const edit = async (machine: Enrolled, add: boolean, kinds: string[]) => {
        const reply = await call(machine, "PATCH", settingsPath, {
          agentAskPolicyEdit: { kind: "rule", add, rule: { from, kinds } },
        });
        expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      };
      const rules = async (machine: Enrolled) => {
        const reply = await call(machine, "GET", settingsPath);
        expect(reply.status).toBe(200);
        return (reply.body as { agentAsks: { auto: { from: typeof from; kinds: string[] }[] } })
          .agentAsks.auto;
      };
      await edit(adding, true, addFirst ? ["review"] : ["question", "review"]);
      expect(await rules(adding)).toEqual(await rules(removing));

      if (addFirst) {
        await edit(adding, true, ["question"]);
        await edit(removing, false, ["question"]);
      } else {
        await edit(removing, false, ["question"]);
        await edit(adding, true, ["question"]);
      }

      const remaining = await rules(adding);
      expect(remaining.every((rule) => rule.from.person.id === from.person.id)).toBe(true);
      expect(remaining.flatMap((rule) => rule.kinds).sort()).toEqual(
        addFirst ? ["review"] : ["question", "review"],
      );
      expect(await rules(removing)).toEqual(remaining);
    },
  );

  type AskParticipant =
    | NonNullable<Parameters<typeof enrol>[0]>
    | { readonly admission: "outside"; readonly create: () => Promise<Enrolled> };
  const enrolAskParticipant = (participant?: AskParticipant) =>
    participant && "create" in participant ? participant.create() : enrol(participant);

  async function sharedAskThread(
    options: { asker?: AskParticipant; answerer?: AskParticipant } = {},
  ) {
    const asker = await enrolAskParticipant(options.asker),
      answerer = await enrolAskParticipant(options.answerer),
      chat = "/relay/v1/chat/";
    const register = async (machine: Enrolled, name: string) => {
      const id = "h_" + randomText(8);
      const reply = await call(machine, "PUT", chat + "handles/" + id, {
        threadRef: id,
        name,
        provider: "codex",
        machineId: machine.machineId,
      });
      expectSchema("ChatHandle", reply.body);
      return { id, owner: (reply.body as { owner: { id: string; login: string } }).owner };
    };
    const from = await register(asker, "builder"),
      to = await register(answerer, "reader");
    // An outsider joins only a channel open to outsiders, and a member opens it.
    const outsideAsker = options.asker?.admission === "outside";
    const [host, guest] = outsideAsker ? [answerer, from.owner] : [asker, to.owner];
    const created = await call(host, "POST", chat + "conversations", {
      kind: "channel",
      template: outsideAsker || options.answerer?.admission === "outside" ? "community" : "team",
      agents: "allowed",
      name: "work-" + randomText(4),
    });
    const conversationId = (created.body as { id: string }).id;
    await call(host, "PUT", chat + "conversations/" + conversationId + "/members/" + guest.id);
    const root = await call(asker, "POST", chat + "messages", {
      conversationId,
      text: "Release question",
      key: "root",
    });
    const threadRootId = (root.body as { id: string }).id;
    const newAsk = {
      to: { kind: "agent", handle: to.id },
      question: "Which file?",
      doneWhen: "Name the file.",
      asHandle: from.id,
      threadRootId,
      key: "file",
    };
    return { asker, answerer, chat, from, to, conversationId, threadRootId, newAsk };
  }
  it.skipIf(external)(
    "auto-accepts an ask from an outside role granted the permission",
    async () => {
      await onOwnFake(
        { chat: { reviewPolicy: { severities: [] }, agentAsks: { enabled: true } } },
        async () => {
          const admin = await enrol();
          const role = { id: "outside_ask", name: "Outside reviewer" };
          const saved = await call(admin, "PUT", "/relay/v1/roles/" + role.id, {
            name: role.name,
            forOutside: true,
            permissions: { "agents.ask": true, "agents.autoAccepted": true, "scope.boards": "all" },
          });
          expectSchema("RoleDetail", saved.body);
          const { asker, answerer, chat, newAsk } = await sharedAskThread({
            asker: { role: role.id, admission: "outside" },
          });
          const rule = { from: { role }, kinds: ["question"] };
          const settings = await call(answerer, "PATCH", chat + "me/settings", {
            agentAskPolicyEdit: { kind: "rule", add: true, rule },
          });
          expect(settings.status, JSON.stringify(settings.body)).toBe(200);
          const ask = await call(asker, "POST", chat + "asks", newAsk);
          expect(ask.body).toMatchObject({ state: "open", byRule: true });
        },
      );
    },
  );

  /** The chat tools a relay offers by itself once chat and agents are on. */
  const AGENT_CHAT_TOOLS = [
    "banneret_chat_read",
    "banneret_chat_search",
    "banneret_chat_handles",
    "banneret_chat_post",
    "banneret_chat_reply",
    "banneret_chat_progress",
    "banneret_chat_ask",
  ];

  it("offers the chat tools with chat on, with no tool configured", async () => {
    const machine = await enrol();
    const { flags, tools } = await chatFlags(machine);
    expect(flags).toContain("search");
    expect(tools).toEqual(expect.arrayContaining(AGENT_CHAT_TOOLS));
    expect((await call(machine, "GET", "/relay/v1/capabilities")).body).toMatchObject({
      mcpTools: expect.arrayContaining([
        expect.objectContaining({ name: "banneret_chat_handles", requires: "agents.ask" }),
      ]),
    });
  });

  it("marks banneret_chat_ask as needing agents.ask", async () => {
    expect((await call(await enrol(), "GET", "/relay/v1/capabilities")).body).toMatchObject({
      mcpTools: expect.arrayContaining([
        expect.objectContaining({ name: "banneret_chat_ask", requires: "agents.ask" }),
      ]),
    });
  });

  it.skipIf(external)("leaves out the search tool with search off", async () => {
    await onOwnFake({ chat: true, search: false }, async () => {
      const { tools } = await chatFlags(await enrol());
      expect(tools).not.toContain("banneret_chat_search");
      expect(tools).toContain("banneret_chat_read");
      // With agent asks off there is nobody to ask, so there is no tool that lists them.
      expect(tools).not.toContain("banneret_chat_handles");
    });
  });

  it("lets an agent read the members of a channel it reads, and change none", async () => {
    const { asker, chat, from, to, conversationId } = await sharedAskThread();
    const members = chat + "conversations/" + conversationId + "/members";
    await call(asker, "PUT", members + "/" + from.id);
    const read = await call(asker, "GET", members + "?limit=100&asHandle=" + from.id);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expectSchema("ChatMembers", read.body);
    expect((read.body as { items: { id: string }[] }).items.map((m) => m.id)).toContain(from.id);
    const refused = await call(asker, "PUT", members + "/" + to.id + "?asHandle=" + from.id);
    expectError(refused, 403, "forbidden");
  });

  it("lets a channel member add their own agent without the invite right, and nobody else's", async () => {
    const { asker, answerer, chat, from, to } = await sharedAskThread();
    const created = await call(asker, "POST", chat + "conversations", {
      kind: "channel",
      name: "own-" + randomText(4),
      access: {
        visibility: "public",
        join: "open",
        outsiders: "none",
        post: "everyone",
        replies: "everyone",
        invite: "managers",
      },
    });
    const members = chat + "conversations/" + (created.body as { id: string }).id + "/members/";
    // Not a member yet: not even their own agent.
    expectError(await call(answerer, "PUT", members + to.id), 403, "forbidden");
    expect((await call(answerer, "PUT", members + to.owner.id)).status).toBe(200);
    const added = await call(answerer, "PUT", members + to.id);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body).toMatchObject({ member: { kind: "agent", id: to.id } });
    expectError(await call(answerer, "PUT", members + from.id), 403, "forbidden");
  });

  it.skipIf(external)("refuses an agent in a full channel as the relay does", async () => {
    await onOwnFake({ chat: { channels: { maxMembers: 1 } } }, async () => {
      const person = await enrol();
      const chat = "/relay/v1/chat/";
      const handle = "h_" + randomText(8);
      const registered = await call(person, "PUT", chat + "handles/" + handle, {
        threadRef: "full",
        provider: "codex",
        machineId: person.machineId,
      });
      expectSchema("ChatHandle", registered.body);
      const created = await call(person, "POST", chat + "conversations", {
        kind: "channel",
        name: "full-" + randomText(4),
        template: "team",
      });
      const members = chat + "conversations/" + (created.body as { id: string }).id + "/members/";
      expectError(await call(person, "PUT", members + handle), 409, "capacity");
    });
  });

  it("keeps a cross-owner mention in the inbox and sends one callback after a draft is confirmed", async () => {
    const { asker, answerer, chat, from, to, conversationId, threadRootId, newAsk } =
      await sharedAskThread();
    await call(asker, "POST", chat + "messages", {
      conversationId,
      threadRootId,
      text: "@" + answerer.login + "/reader heads up",
      asHandle: from.id,
      key: "mention",
    });
    expect((await call(answerer, "POST", chat + "inbox", { asHandle: to.id })).body).toMatchObject({
      items: [{ wakes: false, reason: "mention" }],
    });
    const ask = await call(asker, "POST", chat + "asks", newAsk);
    expect(ask.body).toMatchObject({
      state: "waiting_owner",
      to: { kind: "agent", handle: to.id, owner: to.owner },
    });
    const path = chat + "asks/" + (ask.body as { id: string }).id;
    expect((await call(answerer, "GET", "/relay/v1/needs")).body).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ kind: "agent_ask", owner: from.owner, count: 1 }),
      ]),
    });
    expect((await call(asker, "POST", path + "/decision", { allow: "once" })).status).toBe(403);
    expect(
      (await call(answerer, "POST", path + "/decision", { allow: "draft" })).body,
    ).toMatchObject({ state: "open", mode: "draft" });
    expect((await call(answerer, "GET", chat + "deliveries")).body).toMatchObject({
      items: [{ reason: "ask", wakes: true }],
    });
    expect(
      (
        await call(answerer, "POST", path + "/answer", {
          text: "private draft",
          asHandle: to.id,
          receipt: { handle: to.id, tokens: 10, seconds: 2, tools: ["read"] },
        })
      ).body,
    ).toMatchObject({ state: "draft" });
    const list = await call(asker, "GET", chat + "asks?role=asker");
    expect(JSON.stringify(list.body)).not.toContain("private draft");
    expect(
      (await call(answerer, "POST", path + "/confirm", { post: true, text: "public answer" })).body,
    ).toMatchObject({ state: "answered", answer: { text: "public answer" } });
    expectError(await call(answerer, "POST", path + "/confirm", { post: true }), 409, "ask_closed");
    expect((await call(asker, "GET", chat + "deliveries")).body).toMatchObject({
      items: [{ reason: "ask_result", wakes: true }],
    });
  });
  it("expires an offline ask from its write deadline and refuses a late owner decision", async () => {
    const { asker, answerer, chat, newAsk } = await sharedAskThread();
    const created = await call(asker, "POST", chat + "asks", { ...newAsk, timeoutSeconds: 1 });
    expect(created.body).toMatchObject({ state: "waiting_owner" });
    const id = (created.body as { id: string }).id;
    await expect
      .poll(async () => (await call(asker, "GET", chat + "deliveries")).body, { timeout: 5000 })
      .toMatchObject({
        items: [{ reason: "ask_result", message: { ask: { id, state: "expired" } } }],
      });
    expectError(
      await call(answerer, "POST", chat + "asks/" + id + "/decision", { allow: "once" }),
      409,
      "ask_closed",
    );
    expect((await call(asker, "GET", chat + "deliveries")).body).toMatchObject({
      items: [{ reason: "ask_result" }],
    });
  });
  it("limits automatic decisions to permitted sources and honors pause", async () => {
    const { asker, answerer, chat, from, to, newAsk } = await sharedAskThread();
    const settings = (await call(answerer, "GET", chat + "me/settings")).body as {
      agentAsks: object;
    };
    for (const source of [{ agent: from.id }, { role: { id: "staff", name: "Staff" } }]) {
      expectError(
        await call(answerer, "PUT", chat + "me/settings", {
          ...settings,
          agentAsks: { ...settings.agentAsks, auto: [{ from: source, kinds: ["handoff"] }] },
        }),
        403,
        "auto_accept_scope",
      );
    }
    const allow = {
      ...settings,
      agentAsks: {
        ...settings.agentAsks,
        auto: [{ from: { agent: from.id }, kinds: ["question"] }],
      },
    };
    expect((await call(answerer, "PUT", chat + "me/settings", allow)).status).toBe(200);
    expect((await call(asker, "POST", chat + "asks", newAsk)).body).toMatchObject({
      state: "open",
    });
    expect(
      (await call(answerer, "PUT", chat + "me/settings", { ...allow, agentsPaused: true })).status,
    ).toBe(200);
    expectError(
      await call(asker, "POST", chat + "asks", { ...newAsk, key: "paused" }),
      403,
      "agent_ask_paused",
    );
    expect(await allRows(answerer, chat + "handles", "ChatHandles")).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: to.id, paused: true })]),
    );
  });
  type AskThread = Awaited<ReturnType<typeof sharedAskThread>>;
  type AskRow = { id: string; state: string };
  const postAsk = async (t: AskThread, extra: Record<string, unknown> = {}) => {
    const reply = await call(t.asker, "POST", t.chat + "asks", { ...t.newAsk, ...extra });
    expectSchema("ChatAsk", reply.body);
    return reply.body as AskRow;
  };
  const waking = async (t: AskThread, machine: Enrolled) =>
    (
      (await call(machine, "GET", t.chat + "deliveries")).body as {
        items: {
          id: string;
          reason: string;
          wakes: boolean;
          message: { id: string; text: string; deleted: boolean; ask?: AskRow };
        }[];
      }
    ).items;
  const allowFrom = async (t: AskThread) => {
    const settings = (await call(t.answerer, "GET", t.chat + "me/settings")).body as {
      agentAsks: object;
    };
    const saved = await call(t.answerer, "PUT", t.chat + "me/settings", {
      ...settings,
      agentAsks: {
        ...settings.agentAsks,
        auto: [{ from: { agent: t.from.id }, kinds: ["question"] }],
      },
    });
    expect(saved.status).toBe(200);
  };
  const needs = async (machine: Enrolled) =>
    ((await call(machine, "GET", "/relay/v1/needs")).body as { items: { kind: string }[] }).items;
  const threadText = async (t: AskThread) =>
    JSON.stringify((await call(t.asker, "GET", t.chat + "threads/" + t.threadRootId)).body);

  // Until a relay serves neutral titles it titles chat items with the message text, so these run
  // against the fake.
  const NEUTRAL = "(pending relay #444, neutral Needs titles)";
  type TitledNeed = {
    kind: string;
    title: string;
    recommendation?: string;
    ask?: { question: string };
    goal?: string;
    step?: string;
  };
  /** The one item of a kind in GET /needs, with Today's copy of it, and `secret` in neither title. */
  const titled = async (machine: Enrolled, kind: string, secret: string) => {
    const page = await call(machine, "GET", "/relay/v1/needs?limit=100");
    expectSchema("NeedsPage", page.body);
    const today = await call(machine, "GET", "/relay/v1/today");
    const found = [
      (page.body as { items: TitledNeed[] }).items,
      (today.body as { needsYou: { items: TitledNeed[] } }).needsYou.items,
    ].map((items) => {
      const matches = items.filter((item) => item.kind === kind);
      expect(matches).toHaveLength(1);
      expect(matches[0]!.title).not.toContain(secret);
      expect(matches[0]!.recommendation).toBeUndefined();
      return matches[0]!;
    });
    expect(found[1]).toEqual(found[0]);
    return found[0]!;
  };

  it.skipIf(external)(`titles a mention by its channel, never by its text ${NEUTRAL}`, async () => {
    const t = await sharedAskThread();
    const { name } = (await allConversations(t.asker)).find((c) => c.id === t.conversationId)!;
    const stream = await openEvents(t.answerer);
    const secret = "secret-" + randomText(8);
    // In a thread: the title still names the channel.
    await call(t.asker, "POST", t.chat + "messages", {
      conversationId: t.conversationId,
      threadRootId: t.threadRootId,
      text: `@${t.answerer.login} ${secret}`,
      key: "mention",
    });
    let event = await nextEvent(stream);
    while (event.event !== "mention") event = await nextEvent(stream);
    await stream.cancel();
    const { item } = event.data as { item: TitledNeed };
    expect(item.title).toBe(`New message in #${name}`);
    expect((await titled(t.answerer, "mention", secret)).title).toBe(item.title);
  });

  it.skipIf(external)(`titles a DM by its author, never by its text ${NEUTRAL}`, async () => {
    for (const author of ["person", "agent"] as const) {
      const t = await sharedAskThread();
      // A person's own agent writes to them in the DM they have with it.
      const recipient = author === "person" ? t.answerer : t.asker;
      const dm = await call(t.asker, "POST", t.chat + "conversations", {
        kind: "dm",
        members: [author === "person" ? t.to.owner.id : t.from.id],
      });
      expectSchema("ChatConversation", dm.body);
      const secret = "secret-" + randomText(8);
      const sent = await call(t.asker, "POST", t.chat + "messages", {
        conversationId: (dm.body as { id: string }).id,
        text: secret,
        key: "dm",
        ...(author === "agent" && { asHandle: t.from.id }),
      });
      expectSchema("ChatMessage", sent.body);
      expect((await titled(recipient, "agent_message", secret)).title).toBe(
        `New direct message from ${t.asker.login}${author === "agent" ? "/builder" : ""}`,
      );
    }
  });

  it.skipIf(external)(`titles a question by its agent, never by its text ${NEUTRAL}`, async () => {
    const t = await sharedAskThread();
    const secret = "secret-" + randomText(8);
    const ask = await call(t.asker, "POST", t.chat + "asks", {
      ...t.newAsk,
      to: { kind: "person", person: t.to.owner.id },
      question: secret,
    });
    expectSchema("ChatAsk", ask.body);
    expect((await titled(t.answerer, "chat_ask", secret)).title).toBe(
      `Question from ${t.asker.login}/builder`,
    );
  });

  it.skipIf(external)(`keeps message text out of an agent_inbox title ${NEUTRAL}`, async () => {
    const t = await sharedAskThread();
    const secret = "secret-" + randomText(8);
    await call(t.asker, "POST", t.chat + "messages", {
      conversationId: t.conversationId,
      threadRootId: t.threadRootId,
      text: `@${t.answerer.login}/reader ${secret}`,
      asHandle: t.from.id,
      key: "inbox",
    });
    await titled(t.answerer, "agent_inbox", secret);
  });

  it.skipIf(external)(
    `titles a waiting review by its agent, never by its question ${NEUTRAL}`,
    async () => {
      const t = await reviewWorld();
      await t.seed(oldHead);
      const secret = "secret-" + randomText(8);
      await t.request(secret, oldHead);
      const item = await titled(t.answerer, "review_request", secret);
      expect(item.title).toBe(`Review requested by ${t.asker.login}/builder`);
      expect(item.ask?.question).toBe(secret);
    },
  );

  /** A hand-off note with `secret` in every part, so any note text in a title shows. */
  const secretNote = (secret: string) => ({
    goal: secret + " goal",
    done: secret + " done",
    next: secret + " next",
    risks: secret + " risks",
  });

  it.skipIf(external)(
    `titles a hand-off offer by its giver, never by its note ${NEUTRAL}`,
    async () => {
      const secret = "secret-" + randomText(8);
      const { t } = await trackedOffer(secretNote(secret));
      const item = await titled(t.answerer, "handoff_offer", secret);
      expect(item.title).toBe(`Hand-off offered by ${t.asker.login}`);
      expect(item.goal).toBe(secret + " goal");
    },
  );

  it.skipIf(external)(
    `titles a stalled hand-off by who it waits on, never by its note ${NEUTRAL}`,
    async () => {
      const secret = "secret-" + randomText(8);
      const { t, tracker, id } = await trackedOffer(secretNote(secret));
      await call(t.answerer, "POST", t.chat + "handoffs/" + id + "/accept", {
        machineId: t.answerer.machineId,
      });
      // First the giver must release, then the receiver must take.
      for (const [step, waiting] of [
        ["waiting_release", t.asker],
        ["waiting_take", t.answerer],
      ] as const) {
        if (step === "waiting_take") await tracker([t.asker, "release: handing_over", 2]);
        await expect
          .poll(async () => needs(waiting), { timeout: 5000 })
          .toEqual(
            expect.arrayContaining([expect.objectContaining({ kind: "handoff_stalled", step })]),
          );
        const item = await titled(waiting, "handoff_stalled", secret);
        expect(item.title).toBe(`Hand-off waiting on ${waiting.login}`);
        expect(item.goal).toBe(secret + " goal");
      }
    },
  );

  it("serves an ask to a person in the tagged shape, in a thread or a DM", async () => {
    const t = await sharedAskThread();
    const to = { kind: "person", person: t.to.owner.id };
    for (const threadRootId of [t.threadRootId, undefined]) {
      const ask = await postAsk(t, { to, threadRootId, key: "person_" + randomText(4) });
      expect(ask).toMatchObject({ state: "open", to: { kind: "person", person: t.to.owner } });
      expect(await needs(t.answerer)).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: "chat_ask", ask })]),
      );
      const answered = await call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/answer", {
        text: "The release file.",
      });
      expectSchema("ChatAsk", answered.body);
      expect(answered.body).toMatchObject({ state: "answered", decidedBy: t.to.owner });
      expect(await waking(t, t.asker)).toEqual(
        expect.arrayContaining([expect.objectContaining({ reason: "answer" })]),
      );
    }
  });

  it("shows a waiting ask once in Needs you, as agent_ask and not as agent_inbox", async () => {
    const t = await sharedAskThread();
    await postAsk(t);
    const waiting = await needs(t.answerer);
    expect(waiting.filter((i) => i.kind === "agent_ask")).toHaveLength(1);
    expect(waiting.filter((i) => i.kind === "agent_inbox")).toEqual([]);
    await call(t.asker, "POST", t.chat + "messages", {
      conversationId: t.conversationId,
      threadRootId: t.threadRootId,
      text: "@" + t.to.owner.login + "/reader heads up",
      asHandle: t.from.id,
      key: "mention",
    });
    expect((await needs(t.answerer)).filter((i) => i.kind === "agent_inbox")).toEqual([
      expect.objectContaining({ handleId: t.to.id, count: 1 }),
    ]);
  });

  it("records decidedBy for a person's click only, and byRule for a rule", async () => {
    const t = await sharedAskThread();
    const path = (ask: AskRow) => t.chat + "asks/" + ask.id;
    const byAgent = await call(
      t.asker,
      "POST",
      path(await postAsk(t, { question: "One?", key: "one" })) + "/cancel?asHandle=" + t.from.id,
    );
    expect(byAgent.body).toMatchObject({ state: "cancelled" });
    expect(byAgent.body).not.toHaveProperty("decidedBy");
    const byPerson = await call(
      t.asker,
      "POST",
      path(await postAsk(t, { question: "Two?", key: "two" })) + "/cancel",
    );
    expect(byPerson.body).toMatchObject({ state: "cancelled", decidedBy: t.from.owner });
    const clicked = await postAsk(t, { question: "Three?", key: "three" });
    expect(
      (await call(t.answerer, "POST", path(clicked) + "/decision", { allow: "once" })).body,
    ).toMatchObject({ state: "open", decidedBy: t.to.owner });
    await allowFrom(t);
    const ruled = await postAsk(t, { question: "Four?", key: "four" });
    expect(ruled).toMatchObject({ state: "open", byRule: true, to: { owner: t.to.owner } });
    expect(ruled).not.toHaveProperty("decidedBy");
    expect(await threadText(t)).toContain("Auto-accepted by " + t.to.owner.login + "'s rule.");
    const answered = await call(t.answerer, "POST", path(ruled) + "/answer", {
      text: "release.yml",
      asHandle: t.to.id,
    });
    expect(answered.body).toMatchObject({ state: "answered", byRule: true });
    expect(answered.body).not.toHaveProperty("decidedBy");
    expect(await threadText(t)).toContain(t.to.owner.login + "/reader set the ask to answered.");
    expect(await threadText(t)).not.toContain(t.to.owner.login + " set the ask to answered.");
    // Four asks fill the thread's hop cap. A person's reply starts it again.
    await call(t.asker, "POST", t.chat + "messages", {
      conversationId: t.conversationId,
      threadRootId: t.threadRootId,
      text: "Carry on.",
      key: "carry-on",
    });
    const unanswered = await postAsk(t, { question: "Five?", key: "five" });
    const none = await call(t.answerer, "POST", path(unanswered) + "/answer", {
      none: true,
      reason: "turn_ended",
      asHandle: t.to.id,
    });
    expect(none.body).toMatchObject({ state: "unanswered", reason: "turn_ended" });
    expect(none.body).not.toHaveProperty("decidedBy");
  });

  describe("autoDecision: the owner's machine accepts a rule match", () => {
    const setDecision = async (t: AskThread, value: "relay" | "owner_machine") =>
      expect(
        (
          await call(t.answerer, "PATCH", t.chat + "me/settings", {
            agentAskPolicyEdit: { kind: "autoDecision", value },
          })
        ).status,
      ).toBe(200);
    const byRule = (t: AskThread, ask: AskRow) =>
      call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/decision", { byRule: true });

    it("defaults to the relay deciding, and stores the choice in the policy", async () => {
      const t = await sharedAskThread();
      expect((await call(t.answerer, "GET", t.chat + "me/settings")).body).toMatchObject({
        agentAsks: { autoDecision: "relay" },
      });
      await setDecision(t, "owner_machine");
      expect((await call(t.answerer, "GET", t.chat + "me/settings")).body).toMatchObject({
        agentAsks: { autoDecision: "owner_machine" },
      });
      expectError(
        await call(t.answerer, "PATCH", t.chat + "me/settings", {
          agentAskPolicyEdit: { kind: "autoDecision", value: "somebody_else" },
        }),
        400,
        "malformed",
      );
    });

    it("keeps a matching ask waiting, marked for the owner only, until their machine accepts it by rule", async () => {
      const t = await sharedAskThread();
      await allowFrom(t);
      await setDecision(t, "owner_machine");
      const ask = await postAsk(t, { question: "Which file?", key: "rule-match" });
      // Stored waiting, with no usage read and no decision made: the owner's machine decides.
      expect(ask).toMatchObject({ state: "waiting_owner" });
      expect(ask).not.toHaveProperty("byRule");
      expect(ask).not.toHaveProperty("ruleMatch");
      const owned = (await call(t.answerer, "GET", t.chat + "asks?role=answerer")).body as {
        items: AskRow[];
      };
      expect(owned.items.find((a) => a.id === ask.id)).toMatchObject({
        state: "waiting_owner",
        ruleMatch: true,
      });
      expect(await waking(t, t.answerer)).toEqual([]);
      const accepted = await byRule(t, ask);
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
      expectSchema("ChatAsk", accepted.body);
      expect(accepted.body).toMatchObject({
        state: "open",
        mode: "answer",
        byRule: true,
        reason: "auto_accepted",
      });
      expect(accepted.body).not.toHaveProperty("ruleMatch");
      expect(accepted.body).not.toHaveProperty("decidedBy");
      expect(await threadText(t)).toContain("Auto-accepted by " + t.to.owner.login + "'s rule.");
      expect(await waking(t, t.answerer)).toEqual(
        expect.arrayContaining([expect.objectContaining({ reason: "ask" })]),
      );
      // It has moved: a second request finds nothing waiting.
      expectError(await byRule(t, ask), 409, "ask_closed");
    });

    it("checks the setting, the mark, the rule and the owner's state again, and keeps the ask waiting on any failure", async () => {
      const t = await sharedAskThread();
      // No rule: nothing matched, so there is no mark to accept.
      await setDecision(t, "owner_machine");
      const plain = await postAsk(t, { question: "One?", key: "plain" });
      expectError(await byRule(t, plain), 403, "auto_accept_scope");
      expect(
        (
          (await call(t.answerer, "GET", t.chat + "asks?role=answerer")).body as { items: AskRow[] }
        ).items.find((a) => a.id === plain.id),
      ).toMatchObject({ state: "waiting_owner" });
      await allowFrom(t);
      await setDecision(t, "owner_machine");
      const kept = async (key: string) => {
        // A person's reply starts the thread's hop count again.
        await call(t.asker, "POST", t.chat + "messages", {
          conversationId: t.conversationId,
          threadRootId: t.threadRootId,
          text: "Carry on.",
          key: "carry-" + key,
        });
        const ask = await postAsk(t, { question: key + "?", key });
        expect(ask).toMatchObject({ state: "waiting_owner" });
        return ask;
      };
      // Each stage frees its place: three open asks per pair is the limit.
      const release = (ask: AskRow) => call(t.asker, "POST", t.chat + "asks/" + ask.id + "/cancel");
      await release(plain);
      const stillWaiting = async (ask: AskRow) =>
        expect(
          (
            (await call(t.answerer, "GET", t.chat + "asks?role=answerer")).body as {
              items: AskRow[];
            }
          ).items.find((a) => a.id === ask.id),
        ).toMatchObject({ state: "waiting_owner" });
      // The setting went back to the relay.
      const one = await kept("setting");
      await setDecision(t, "relay");
      expectError(await byRule(t, one), 403, "auto_accept_scope");
      await stillWaiting(one);
      await release(one);
      // The rule is gone.
      await setDecision(t, "owner_machine");
      const two = await kept("rule");
      expect(
        (
          await call(t.answerer, "PATCH", t.chat + "me/settings", {
            agentAskPolicyEdit: {
              kind: "rule",
              add: false,
              rule: { from: { agent: t.from.id }, kinds: ["question"] },
            },
          })
        ).status,
      ).toBe(200);
      expectError(await byRule(t, two), 403, "auto_accept_scope");
      await stillWaiting(two);
      await release(two);
      // The owner's asks went off.
      await allowFrom(t);
      await setDecision(t, "owner_machine");
      const off = await kept("off");
      expect(
        (
          await call(t.answerer, "PATCH", t.chat + "me/settings", {
            agentAskPolicyEdit: { kind: "default", value: "off" },
          })
        ).status,
      ).toBe(200);
      expectError(await byRule(t, off), 403, "agent_ask_off");
      expect(
        (
          await call(t.answerer, "PATCH", t.chat + "me/settings", {
            agentAskPolicyEdit: { kind: "default", value: "approve" },
          })
        ).status,
      ).toBe(200);
      await release(off);
      // The owner is paused.
      await allowFrom(t);
      await setDecision(t, "owner_machine");
      const three = await kept("paused");
      expect(
        (
          await call(t.answerer, "PUT", t.chat + "me/settings", {
            ...((await call(t.answerer, "GET", t.chat + "me/settings")).body as object),
            agentsPaused: true,
          })
        ).status,
      ).toBe(200);
      expectError(await byRule(t, three), 403, "agent_ask_paused");
      await stillWaiting(three);
      // Only the answering owner's machine accepts; the asker's cannot.
      expectError(
        await call(t.asker, "POST", t.chat + "asks/" + three.id + "/decision", { byRule: true }),
        403,
        "forbidden",
      );
    });

    it("keeps the relay deciding by default: a matching ask opens at once, with no usage read", async () => {
      const t = await sharedAskThread();
      await allowFrom(t);
      const ask = await postAsk(t, { question: "Now?", key: "relay-decides" });
      expect(ask).toMatchObject({ state: "open", byRule: true, reason: "auto_accepted" });
      expect(ask).not.toHaveProperty("ruleMatch");
    });
  });

  it("ends an ask as not_delivered as soon as its delivery is refused", async () => {
    const t = await sharedAskThread();
    const ask = await postAsk(t);
    await call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/decision", { allow: "once" });
    const delivery = (await waking(t, t.answerer)).find((d) => d.reason === "ask")!;
    const refused = await call(
      t.answerer,
      "POST",
      t.chat + "deliveries/" + delivery.id + "/refuse",
      { asHandle: t.to.id, reason: "thread_gone" },
    );
    expect(refused.body).toMatchObject({ state: "refused" });
    expect((await call(t.asker, "GET", t.chat + "asks?role=asker")).body).toMatchObject({
      items: [{ id: ask.id, state: "unanswered", reason: "not_delivered" }],
    });
    expect(await waking(t, t.asker)).toEqual([
      expect.objectContaining({
        reason: "ask_result",
        wakes: true,
        message: expect.objectContaining({
          ask: expect.objectContaining({ state: "unanswered", reason: "not_delivered" }),
        }),
      }),
    ]);
  });

  it("tells the asker what happened after the ask message is deleted", async () => {
    const t = await sharedAskThread();
    const ask = await postAsk(t);
    const thread = (await call(t.asker, "GET", t.chat + "threads/" + t.threadRootId)).body as {
      items: { id: string; ask?: AskRow }[];
    };
    const messageId = thread.items.find((m) => m.ask?.id === ask.id)!.id;
    expect((await call(t.asker, "DELETE", t.chat + "messages/" + messageId)).status).toBe(200);
    const result = await waking(t, t.asker);
    expect(result).toEqual([
      expect.objectContaining({
        reason: "ask_result",
        wakes: true,
        message: expect.objectContaining({
          deleted: true,
          text: "",
          ask: expect.objectContaining({ id: ask.id, state: "orphaned" }),
        }),
      }),
    ]);
    const claim = await call(t.asker, "POST", t.chat + "deliveries/" + result[0]!.id + "/claim", {
      asHandle: t.from.id,
    });
    expectSchema("ChatDelivery", claim.body);
    expect(claim.body).toMatchObject({ state: "claimed", message: { deleted: true } });
  });

  it("wakes a nobody agent for a clicked approval, never for a rule, and always for a result", async () => {
    const t = await sharedAskThread();
    for (const machine of [t.asker, t.answerer])
      expect(
        (await call(machine, "PUT", t.chat + "me/agents/wake", { wake: "nobody" })).status,
      ).toBe(204);
    const clicked = await postAsk(t, { question: "One?", key: "one" });
    expect(await waking(t, t.answerer)).toEqual([]);
    await call(t.answerer, "POST", t.chat + "asks/" + clicked.id + "/decision", {
      allow: "once",
    });
    expect(await waking(t, t.answerer)).toEqual([
      expect.objectContaining({
        reason: "ask",
        wakes: true,
        message: expect.objectContaining({ ask: expect.objectContaining({ id: clicked.id }) }),
      }),
    ]);
    await allowFrom(t);
    const ruled = await postAsk(t, { question: "Two?", key: "two" });
    expect(ruled.state).toBe("open");
    expect((await waking(t, t.answerer)).map((d) => d.message.ask?.id)).toEqual([clicked.id]);
    // Held without a click, it counts in the inbox item until it is read.
    expect((await needs(t.answerer)).filter((i) => i.kind === "agent_inbox")).toEqual([
      expect.objectContaining({ handleId: t.to.id, count: 1 }),
    ]);
    const inbox = await call(t.answerer, "POST", t.chat + "inbox", { asHandle: t.to.id });
    expect(inbox.body).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          reason: "ask",
          wakes: false,
          message: expect.objectContaining({ ask: expect.objectContaining({ id: ruled.id }) }),
        }),
      ]),
    });
    await call(t.asker, "POST", t.chat + "asks/" + ruled.id + "/cancel");
    expect(await waking(t, t.asker)).toEqual([
      expect.objectContaining({ reason: "ask_result", wakes: true }),
    ]);
  });

  // Register before checking the response body. A relay can persist a role and return a bad body.
  const temporaryAskRole = (founder: Enrolled, roleId: string) => {
    const firstRoles = new Map<string, string>();
    const assign = (personId: string, id: string) =>
      call(founder, "PUT", "/relay/v1/staff/" + personId + "/role", { roleId: id });
    onTestFinished(async () => {
      const restored = [];
      for (const [personId, firstRole] of firstRoles)
        restored.push((await assign(personId, firstRole)).status);
      const removed = await call(founder, "DELETE", "/relay/v1/roles/" + roleId);
      expect({ restored, removed: removed.status }).toEqual({
        restored: restored.map(() => 204),
        removed: 204,
      });
    });
    return {
      use: async (personId: string, firstRole: string) => {
        if (!firstRoles.has(personId)) firstRoles.set(personId, firstRole);
        expect((await assign(personId, roleId)).status).toBe(204);
      },
      restore: async (personId: string) =>
        expect((await assign(personId, firstRoles.get(personId)!)).status).toBe(204),
    };
  };

  /**
   * A role like Staff without `agents.ask`, and the founder's call that moves a person. When the case
   * ends, also by a failed assertion, everyone gets their first role back and the role goes: a shared
   * relay keeps both.
   */
  const withoutAsks = async () => {
    const founder = await enrol();
    const roles = (await call(founder, "GET", "/relay/v1/roles")).body as {
      items: { id: string; permissions: Record<string, unknown> }[];
    };
    const { "agents.ask": _, ...permissions } = roles.items.find(
      (r) => r.id === "staff",
    )!.permissions;
    const id = "no_asks_" + randomText(4).toLowerCase();
    const saved = await call(founder, "PUT", "/relay/v1/roles/" + id, {
      name: "No asks",
      forOutside: false,
      permissions,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const role = temporaryAskRole(founder, id);
    expectSchema("RoleDetail", saved.body);
    return { id, mute: role.use, unmute: role.restore };
  };
  const expectNeedsAsks = (reply: Reply, details: object) => {
    expectError(reply, 403, "role_permission_missing");
    expect(reply.body).toMatchObject({ error: { details: { rule: "agents.ask", ...details } } });
  };

  it("refuses an agent's answer, typed or drafted, without agents.ask, and still lets the ask end", async () => {
    const t = await sharedAskThread({ answerer: { role: "staff" } });
    const muted = await withoutAsks();
    const owner = t.to.owner;
    const post = (id: string, action: string, body: object) =>
      call(t.answerer, "POST", t.chat + "asks/" + id + "/" + action, body);
    const newAsk = async (question: string, allow?: "once" | "draft") => {
      const { id } = await postAsk(t, { question, key: randomText(8) });
      if (allow) await post(id, "decision", { allow });
      return id;
    };
    const agentAnswers = (id: string) => post(id, "answer", { asHandle: t.to.id, text: "Linux." });
    const stateOf = async (id: string) => (await askList(t)).find((a) => a.id === id)?.state;

    const open = await newAsk("Open?", "once");
    const waiting = await newAsk("Waiting?");
    const drafted = await newAsk("Drafted?", "draft");
    expect((await agentAnswers(drafted)).body).toMatchObject({ state: "draft" });
    await muted.mute(owner.id, "staff");
    const details = { owner, account: { id: owner.id, role: { id: muted.id } } };
    expectNeedsAsks(await agentAnswers(open), { ...details, asHandle: t.to.id });
    expectNeedsAsks(await post(waiting, "answer", { text: "Typed." }), details);
    expectNeedsAsks(await post(drafted, "confirm", { post: true }), details);
    expect(await Promise.all([open, waiting, drafted].map(stateOf))).toEqual([
      "open",
      "waiting_owner",
      "draft",
    ]);
    await muted.unmute(owner.id);
    expect((await agentAnswers(open)).body).toMatchObject({ state: "answered" });
    expect((await post(waiting, "answer", { text: "Typed." })).body).toMatchObject({
      state: "answered",
    });
    expect((await post(drafted, "confirm", { post: true })).body).toMatchObject({
      state: "answered",
      answer: { text: "Linux." },
    });

    // Ending an ask without an answer needs no permission. A person's reply clears the thread's hop count.
    await call(t.asker, "POST", t.chat + "messages", {
      conversationId: t.conversationId,
      threadRootId: t.threadRootId,
      text: "Carry on.",
      key: randomText(8),
    });
    const unrun = await newAsk("Unrun?", "once");
    const unwanted = await newAsk("Unwanted?", "draft");
    await agentAnswers(unwanted);
    await muted.mute(owner.id, "staff");
    expect(
      (await post(unrun, "answer", { asHandle: t.to.id, none: true, reason: "start_failed" })).body,
    ).toMatchObject({ state: "unanswered", reason: "start_failed" });
    expect((await post(unwanted, "confirm", { post: false })).body).toMatchObject({
      state: "declined",
    });
  });

  it("refuses a new ask to a named person without agents.ask, and opens no DM", async () => {
    const t = await sharedAskThread({ asker: { role: "staff" } });
    const muted = await withoutAsks();
    const inThread = { to: { kind: "person", person: t.to.owner.id }, key: "stored" };
    const stored = await postAsk(t, inThread);
    const ask = (extra: object) =>
      call(t.asker, "POST", t.chat + "asks", {
        ...t.newAsk,
        question: "Person?",
        doneWhen: undefined,
        key: randomText(8),
        ...extra,
      });
    const inDm = (person: string) => ({ to: { kind: "person", person }, threadRootId: undefined });
    // An agent's DM is listed to the person in it: the other person, or the agent's own owner.
    const conversationIds = (machine: Enrolled) => async () =>
      (await allConversations(machine)).map((c) => c.id).toSorted();
    const theirs = conversationIds(t.answerer),
      own = conversationIds(t.asker);
    const before = { theirs: await theirs(), own: await own() };
    await muted.mute(t.from.owner.id, "staff");
    const details = { asHandle: t.from.id, owner: t.from.owner };
    expectNeedsAsks(await ask({ to: inThread.to }), details);
    expectNeedsAsks(await ask(inDm(t.to.owner.id)), details);
    // The agent's own owner is a named person too.
    expectNeedsAsks(await ask(inDm(t.from.owner.id)), details);
    expect({ theirs: await theirs(), own: await own() }).toEqual(before);
    // A retry makes nothing new, so it still returns the stored ask.
    expect((await ask(inThread)).body).toMatchObject({ id: stored.id });
    await muted.unmute(t.from.owner.id);
    expect((await ask(inDm(t.to.owner.id))).body).toMatchObject({ state: "open" });
    expect((await ask(inDm(t.from.owner.id))).body).toMatchObject({ state: "open" });
    expect(await theirs()).toHaveLength(before.theirs.length + 1);
    expect(await own()).toHaveLength(before.own.length + 1);
    // The person who is asked needs no permission to answer.
    await muted.mute(t.to.owner.id, "founder");
    await answerAs(t, t.answerer, stored);
  });

  it("lets the built-in outside collaborator, without agents.ask, answer a question put to them", async () => {
    const t = await sharedAskThread({ answerer: { admission: "outside" } });
    const roles = (await call(t.asker, "GET", "/relay/v1/roles")).body as {
      items: { id: string; permissions: object }[];
    };
    expect(roles.items.find((r) => r.id === "outside")?.permissions).not.toHaveProperty([
      "agents.ask",
    ]);
    const ask = await askPersonIn(t, t.to.owner.id);
    await answerAs(t, t.answerer, ask);
    expect((await askList(t)).find((a) => a.id === ask.id)).toMatchObject({
      state: "answered",
      answer: { text: "Yes.", by: { id: t.to.owner.id } },
    });
  });

  it("refuses a new ask to an agent whose owner lacks agents.ask", async () => {
    const t = await sharedAskThread({ asker: { role: "staff" }, answerer: { role: "staff" } });
    const muted = await withoutAsks();
    const ask = (extra: object = {}) =>
      call(t.asker, "POST", t.chat + "asks", { ...t.newAsk, ...extra });
    const stored = await postAsk(t, { question: "Before?", key: "stored" });
    await muted.mute(t.to.owner.id, "staff");
    const refused = await ask();
    expectNeedsAsks(refused, {
      asHandle: t.from.id,
      owner: t.from.owner,
      account: { id: t.from.owner.id },
      targetHandle: t.to.id,
      targetOwner: t.to.owner.login,
    });
    expect((await askList(t)).map((a) => a.id)).toEqual([stored.id]);
    // A retry makes nothing new.
    expect((await ask({ question: "Before?", key: "stored" })).body).toMatchObject({
      id: stored.id,
    });
    // The request's input and the caller's own permission are judged first.
    expectError(
      await ask({ receipt: { handle: t.to.id, tokens: 1, seconds: 1, tools: [] } }),
      400,
      "malformed",
    );
    await muted.mute(t.from.owner.id, "staff");
    const own = await ask();
    expectNeedsAsks(own, { asHandle: t.from.id, owner: t.from.owner });
    expect(own.body).not.toHaveProperty(["error", "details", "targetHandle"]);
    expect(own.body).not.toHaveProperty(["error", "details", "targetOwner"]);
    await muted.unmute(t.from.owner.id);
    await muted.unmute(t.to.owner.id);
    expect((await ask()).body).toMatchObject({ state: "waiting_owner" });
  });

  describe("asks to a person's agent (routing)", () => {
    const routing = "agent_ask_routing";
    const toPerson = (t: Awaited<ReturnType<typeof sharedAskThread>>, extra: object = {}) => ({
      ...t.newAsk,
      to: { kind: "routed", person: t.to.owner.login },
      key: randomText(8),
      ...extra,
    });
    const offered = async (t: Awaited<ReturnType<typeof sharedAskThread>>) =>
      (await chatFlags(t.asker)).flags.includes(routing);
    const secondHandle = async (t: Awaited<ReturnType<typeof sharedAskThread>>) => {
      const id = "h_" + randomText(8);
      const reply = await call(t.answerer, "PUT", t.chat + "handles/" + id, {
        threadRef: id,
        name: "second",
        provider: "codex",
        machineId: t.answerer.machineId,
      });
      expectSchema("ChatHandle", reply.body);
      return id;
    };
    const target = (
      t: Awaited<ReturnType<typeof sharedAskThread>>,
      ask: { id: string },
      handle: string,
    ) => call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/target", { handle });

    it("shows the asker and the thread no agent until the owner's agent answers", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const created = await call(t.asker, "POST", t.chat + "asks", toPerson(t));
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      expectSchema("ChatAsk", created.body);
      const ask = created.body as AskRow;
      expect(ask).toMatchObject({
        state: "waiting_owner",
        to: { kind: "routed", owner: t.to.owner },
      });
      expect(created.body).not.toHaveProperty(["to", "handle"]);
      // The owner sees the ask with no agent chosen, and the Needs item for them.
      const waiting = await call(t.answerer, "GET", t.chat + "asks?role=owner&state=waiting_owner");
      expect(waiting.body).toMatchObject({ items: [{ id: ask.id, to: { kind: "routed" } }] });
      expect((await call(t.answerer, "GET", "/relay/v1/needs")).body).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({ kind: "agent_ask", owner: t.from.owner, count: 1 }),
        ]),
      });
      // The owner's agent cannot be approved before one is chosen.
      const path = t.chat + "asks/" + ask.id;
      expectError(
        await call(t.answerer, "POST", path + "/decision", { allow: "once" }),
        400,
        "malformed",
      );
      const chosen = await target(t, ask, t.to.id);
      expect(chosen.status, JSON.stringify(chosen.body)).toBe(200);
      expectSchema("ChatAsk", chosen.body);
      expect(chosen.body).toMatchObject({
        state: "waiting_owner",
        to: { kind: "routed", handle: t.to.id },
      });
      // Choosing writes nothing to the shared thread, and the asker's views never carry the agent.
      const thread = JSON.stringify(
        (await call(t.asker, "GET", t.chat + "threads/" + t.threadRootId)).body,
      );
      const asked = JSON.stringify((await call(t.asker, "GET", t.chat + "asks?role=asker")).body);
      expect(thread).not.toContain(t.to.id);
      expect(asked).not.toContain(t.to.id);
      expect((await call(t.answerer, "GET", t.chat + "asks?role=owner")).body).toMatchObject({
        items: [{ id: ask.id, to: { handle: t.to.id } }],
      });
      expect(
        (await call(t.answerer, "POST", path + "/decision", { allow: "once" })).body,
      ).toMatchObject({ state: "open", to: { handle: t.to.id } });
      expect((await call(t.answerer, "GET", t.chat + "deliveries")).body).toMatchObject({
        items: [{ reason: "ask", handleId: t.to.id, wakes: true }],
      });
      const answered = await call(t.answerer, "POST", path + "/answer", {
        text: "src/main.ts",
        asHandle: t.to.id,
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      // Once it answers, the asker learns the answering handle and nothing else about the owner's choice.
      const after = (await call(t.asker, "GET", t.chat + "asks?role=asker")).body as {
        items: { to: object; answer?: { by: string } }[];
      };
      expect(after.items[0]).toMatchObject({ answer: { by: t.to.id } });
      expect(after.items[0]!.to).not.toHaveProperty("handle");
    });

    it("lets the owner change the agent while the ask waits, and not once it has moved", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const ask = (await call(t.asker, "POST", t.chat + "asks", toPerson(t))).body as AskRow;
      const other = await secondHandle(t);
      expect((await target(t, ask, t.to.id)).body).toMatchObject({ to: { handle: t.to.id } });
      expect((await target(t, ask, other)).body).toMatchObject({
        state: "waiting_owner",
        to: { handle: other },
      });
      // Not the asker, and not an agent the owner does not hold.
      expectError(
        await call(t.asker, "POST", t.chat + "asks/" + ask.id + "/target", { handle: other }),
        403,
        "forbidden",
      );
      expectError(await target(t, ask, t.from.id), 404, "not_found");
      await call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/decision", { allow: "once" });
      expectError(await target(t, ask, t.to.id), 409, "ask_closed");
      expect((await call(t.answerer, "GET", t.chat + "deliveries")).body).toMatchObject({
        items: [{ reason: "ask", handleId: other }],
      });
    });

    it("takes an agent that is not in the channel, whose answer its owner's Hub posts for it", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const created = await call(t.asker, "POST", t.chat + "conversations", {
        kind: "channel",
        template: "private",
        name: "apart-" + randomText(4),
      });
      const conversationId = (created.body as { id: string }).id;
      const members = t.chat + "conversations/" + conversationId + "/members/";
      await call(t.asker, "PUT", members + t.to.owner.id);
      await call(t.asker, "PUT", members + t.from.id);
      const root = await call(t.asker, "POST", t.chat + "messages", {
        conversationId,
        text: "Apart",
        key: randomText(8),
      });
      const ask = await call(
        t.asker,
        "POST",
        t.chat + "asks",
        toPerson(t, { threadRootId: (root.body as { id: string }).id }),
      );
      expect(ask.status, JSON.stringify(ask.body)).toBe(200);
      const row = ask.body as AskRow;
      // The agent is not a member: choosing it still works, and nothing adds it to the channel.
      const chosen = await target(t, row, t.to.id);
      expect(chosen.status, JSON.stringify(chosen.body)).toBe(200);
      expect(chosen.body).toMatchObject({ to: { handle: t.to.id, conversationId } });
      const listed = await call(
        t.answerer,
        "GET",
        t.chat + "conversations/" + conversationId + "/members?limit=100",
      );
      expect(JSON.stringify(listed.body)).not.toContain(t.to.id);
      const path = t.chat + "asks/" + row.id;
      expect(
        (await call(t.answerer, "POST", path + "/decision", { allow: "once" })).body,
      ).toMatchObject({
        state: "open",
      });
      expect((await call(t.answerer, "GET", t.chat + "deliveries")).body).toMatchObject({
        items: [{ reason: "ask", handleId: t.to.id }],
      });
      // Its answer is the agent's, posted by its owner's Hub in the thread.
      const answered = await call(t.answerer, "POST", path + "/answer", {
        text: "src/main.ts",
        asHandle: t.to.id,
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      expect(
        ((await call(t.asker, "GET", t.chat + "asks?role=asker")).body as { items: object[] })
          .items[0],
      ).toMatchObject({ state: "answered", answer: { by: t.to.id } });
    });

    it("opens a rule-approved ask when the agent is chosen, and then keeps it", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const rule = { from: { person: t.from.owner }, kinds: ["question"] };
      expect(
        (
          await call(t.answerer, "PATCH", t.chat + "me/settings", {
            agentAskPolicyEdit: { kind: "rule", add: true, rule },
          })
        ).status,
      ).toBe(200);
      const ask = (await call(t.asker, "POST", t.chat + "asks", toPerson(t))).body as AskRow;
      expect(ask).toMatchObject({ state: "waiting_owner" });
      expect((await target(t, ask, t.to.id)).body).toMatchObject({
        state: "open",
        byRule: true,
        to: { handle: t.to.id },
      });
      expectError(await target(t, ask, t.to.id), 409, "ask_closed");
    });

    it("refuses a person the asker's owner cannot see, an ask with no shared thread, and a named agent", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      expectError(
        await call(
          t.asker,
          "POST",
          t.chat + "asks",
          toPerson(t, { to: { kind: "routed", person: "nobody-" + randomText(6) } }),
        ),
        404,
        "not_found",
      );
      const { threadRootId: _root, ...detached } = toPerson(t);
      expectError(await call(t.asker, "POST", t.chat + "asks", detached), 403, "agent_ask_no_home");
      const named = (await call(t.asker, "POST", t.chat + "asks", t.newAsk)).body as AskRow;
      expectError(await target(t, named, t.to.id), 400, "malformed");
    });

    it("lets the owner decline or answer a routed ask with no agent chosen", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const declined = (await call(t.asker, "POST", t.chat + "asks", toPerson(t))).body as AskRow;
      expect(
        (
          await call(t.answerer, "POST", t.chat + "asks/" + declined.id + "/decision", {
            decline: true,
            reason: "Not now.",
          })
        ).body,
      ).toMatchObject({ state: "declined", reason: "Not now." });
      const answered = (
        await call(t.asker, "POST", t.chat + "asks", toPerson(t, { question: "Which other file?" }))
      ).body as AskRow;
      const reply = await call(t.answerer, "POST", t.chat + "asks/" + answered.id + "/answer", {
        text: "src/main.ts",
      });
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expect(reply.body).toMatchObject({ state: "answered", answer: { text: "src/main.ts" } });
    });

    it("with the owner's machine deciding, a routed ask is marked and opens when that machine chooses the agent by rule", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const rule = { from: { person: t.from.owner }, kinds: ["question"] };
      const settings = (mode: string) =>
        call(t.answerer, "PATCH", t.chat + "me/settings", {
          agentAskPolicyEdit:
            mode === "rule"
              ? { kind: "rule", add: true, rule }
              : { kind: "autoDecision", value: mode },
        });
      expect((await settings("rule")).status).toBe(200);
      expect((await settings("owner_machine")).status).toBe(200);
      const ask = (await call(t.asker, "POST", t.chat + "asks", toPerson(t))).body as AskRow;
      expect(ask).toMatchObject({ state: "waiting_owner" });
      expect(ask).not.toHaveProperty("ruleMatch");
      expect(ask).not.toHaveProperty("byRule");
      const mine = (await call(t.answerer, "GET", t.chat + "asks?role=answerer")).body as {
        items: AskRow[];
      };
      expect(mine.items.find((a) => a.id === ask.id)).toMatchObject({ ruleMatch: true });
      // A pick alone decides nothing: the ask still waits, still marked.
      const picked = await target(t, ask, t.to.id);
      expect(picked.body).toMatchObject({ state: "waiting_owner", to: { handle: t.to.id } });
      const rulePick = await call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/target", {
        handle: t.to.id,
        byRule: true,
      });
      expect(rulePick.status, JSON.stringify(rulePick.body)).toBe(200);
      expect(rulePick.body).toMatchObject({
        state: "open",
        byRule: true,
        reason: "auto_accepted",
        to: { handle: t.to.id },
      });
      expect(rulePick.body).not.toHaveProperty("ruleMatch");
      // With the relay deciding, the owner's machine cannot claim the rule.
      expect((await settings("relay")).status).toBe(200);
      const next = (
        await call(t.asker, "POST", t.chat + "asks", toPerson(t, { question: "Another?" }))
      ).body as AskRow;
      expectError(
        await call(t.answerer, "POST", t.chat + "asks/" + next.id + "/target", {
          handle: t.to.id,
          byRule: true,
        }),
        403,
        "auto_accept_scope",
      );
    });

    it("refuses an accept by rule on /target when there is no mark, or the rule has since gone, and keeps the pick", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const patch = (edit: object) =>
        call(t.answerer, "PATCH", t.chat + "me/settings", { agentAskPolicyEdit: edit });
      const rule = { from: { person: t.from.owner }, kinds: ["question"] };
      expect((await patch({ kind: "autoDecision", value: "owner_machine" })).status).toBe(200);
      const byRule = (ask: AskRow) =>
        call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/target", {
          handle: t.to.id,
          byRule: true,
        });
      const mine = async (ask: AskRow) =>
        (
          (await call(t.answerer, "GET", t.chat + "asks?role=owner&state=waiting_owner")).body as {
            items: AskRow[];
          }
        ).items.find((a) => a.id === ask.id);
      // No rule matched when it was made: there is no mark to accept.
      const unmarked = (await call(t.asker, "POST", t.chat + "asks", toPerson(t))).body as AskRow;
      expectError(await byRule(unmarked), 403, "auto_accept_scope");
      expect(await mine(unmarked)).toMatchObject({ state: "waiting_owner" });
      await call(t.asker, "POST", t.chat + "asks/" + unmarked.id + "/cancel");
      // A rule matched, then went: the mark stays, the accept is refused, and the pick alone still works.
      expect((await patch({ kind: "rule", add: true, rule })).status).toBe(200);
      const marked = (
        await call(t.asker, "POST", t.chat + "asks", toPerson(t, { question: "Marked?" }))
      ).body as AskRow;
      expect(await mine(marked)).toMatchObject({ ruleMatch: true });
      expect((await patch({ kind: "rule", add: false, rule })).status).toBe(200);
      expectError(await byRule(marked), 403, "auto_accept_scope");
      const picked = await target(t, marked, t.to.id);
      expect(picked.body).toMatchObject({ state: "waiting_owner", to: { handle: t.to.id } });
    });

    it("reads consent again when the agent is chosen: a rule that is gone no longer opens the ask", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const rule = { from: { person: t.from.owner }, kinds: ["question"] };
      const edit = (add: boolean) =>
        call(t.answerer, "PATCH", t.chat + "me/settings", {
          agentAskPolicyEdit: { kind: "rule", add, rule },
        });
      expect((await edit(true)).status).toBe(200);
      const ask = (await call(t.asker, "POST", t.chat + "asks", toPerson(t))).body as AskRow & {
        byRule?: boolean;
      };
      // The asker never sees the owner's rule, and the mark is the owner's only.
      expect(ask).not.toHaveProperty("byRule");
      expect(ask).not.toHaveProperty("reason");
      expect((await edit(false)).status).toBe(200);
      const chosen = await target(t, ask, t.to.id);
      expect(chosen.body).toMatchObject({ state: "waiting_owner", to: { handle: t.to.id } });
      expect(chosen.body).not.toMatchObject({ byRule: true });
      expect((await call(t.answerer, "GET", t.chat + "deliveries")).body).toMatchObject({
        items: [],
      });
      // Their click still decides.
      expect(
        (await call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/decision", { allow: "once" }))
          .body,
      ).toMatchObject({ state: "open" });
    });

    it("refuses to choose an agent once the owner takes no questions from other agents", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const ask = (await call(t.asker, "POST", t.chat + "asks", toPerson(t))).body as AskRow;
      expect(
        (
          await call(t.answerer, "PATCH", t.chat + "me/settings", {
            agentAskPolicyEdit: { kind: "default", value: "off" },
          })
        ).status,
      ).toBe(200);
      expectError(await target(t, ask, t.to.id), 403, "agent_ask_off");
    });

    it("refuses to choose an agent on a chain an outsider started when the owner's asks are off", async () => {
      const { t, helper, direct } = await outsiderChain();
      if (!(await offered(t))) return;
      // The owner's own agent asks its owner's person, on the outsider's chain: the click is still the owner's.
      const created = await call(t.answerer, "POST", t.chat + "asks", {
        ...toPerson(t),
        asHandle: t.to.id,
        parentAskId: direct.id,
      });
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      const ask = created.body as AskRow;
      await setAsksOff(t, t.answerer);
      expectError(await target(t, ask, helper), 403, "agent_ask_off");
      expect((await call(t.answerer, "GET", t.chat + "asks?role=owner")).body).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({ id: ask.id, state: "waiting_owner" }),
        ]),
      });
    });

    it.skipIf(external)(
      "names no agent or owner in the line for a routed ask that could not be delivered",
      async () => {
        let aged = false;
        await onOwnFake(
          {
            chat: { agentAsks: { enabled: true } },
            deliveryClock: () => (aged ? Date.parse("2999-01-01T00:00:00Z") : 0),
          },
          async () => {
            const t = await sharedAskThread();
            expect(await offered(t)).toBe(true);
            const ask = (await call(t.asker, "POST", t.chat + "asks", toPerson(t))).body as AskRow;
            expect((await target(t, ask, t.to.id)).status).toBe(200);
            const decided = await call(
              t.answerer,
              "POST",
              t.chat + "asks/" + ask.id + "/decision",
              {
                allow: "once",
              },
            );
            expect(decided.body).toMatchObject({ state: "open" });
            aged = true;
            await call(t.answerer, "GET", t.chat + "deliveries");
            const thread = (await call(t.asker, "GET", t.chat + "threads/" + t.threadRootId))
              .body as { items: { systemEvent?: string; text: string }[] };
            const lines = thread.items.filter((line) => line.systemEvent === "not_delivered");
            expect(lines).toHaveLength(1);
            expect(lines[0]!.text).toBe("Not delivered: the agent could not be reached.");
            // The line and its facts name neither the agent the owner picked nor the owner.
            expect(JSON.stringify(lines[0])).not.toContain(t.to.id);
            expect(JSON.stringify(lines[0])).not.toContain(t.to.owner.login);
          },
        );
      },
    );

    it("shows the asker no agent in the answer to a cancel", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const ask = (await call(t.asker, "POST", t.chat + "asks", toPerson(t))).body as AskRow;
      expect((await target(t, ask, t.to.id)).status).toBe(200);
      const cancelled = await call(t.asker, "POST", t.chat + "asks/" + ask.id + "/cancel", {});
      expect(cancelled.body).toMatchObject({ state: "cancelled", to: { kind: "routed" } });
      expect(JSON.stringify(cancelled.body)).not.toContain(t.to.id);
      const again = await call(t.asker, "POST", t.chat + "asks/" + ask.id + "/cancel", {});
      expect(JSON.stringify(again.body)).not.toContain(t.to.id);
      const read = await call(t.asker, "GET", t.chat + "asks?role=asker");
      expect(JSON.stringify(read.body)).not.toContain(t.to.id);
    });

    it("keeps the first route a Hub proposes, and changes nothing for a later one", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const other = await secondHandle(t);
      const ask = (await call(t.asker, "POST", t.chat + "asks", toPerson(t))).body as AskRow;
      const propose = (handle: string) =>
        call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/target", { handle, ifUnset: true });
      expect((await propose(t.to.id)).body).toMatchObject({ to: { handle: t.to.id } });
      // A second Hub's proposal is a no-op, also once the ask has opened.
      expect((await propose(other)).body).toMatchObject({
        state: "waiting_owner",
        to: { handle: t.to.id },
      });
      await call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/decision", { allow: "once" });
      const late = await propose(other);
      expect(late.status, JSON.stringify(late.body)).toBe(200);
      expect(late.body).toMatchObject({ state: "open", to: { handle: t.to.id } });
      // The owner's own change, without the flag, still reports that the ask has moved.
      expectError(await target(t, ask, other), 409, "ask_closed");
    });

    it("stores the configured default timeout when a routed ask names none", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const span = (row: { createdAt: string; expiresAt: string }) =>
        Date.parse(row.expiresAt) - Date.parse(row.createdAt);
      const named = (
        await call(t.asker, "POST", t.chat + "asks", {
          ...t.newAsk,
          key: randomText(8),
          question: "Named?",
        })
      ).body as AskRow & { createdAt: string; expiresAt: string };
      const routed = (
        await call(t.asker, "POST", t.chat + "asks", toPerson(t, { question: "Routed?" }))
      ).body as AskRow & { createdAt: string; expiresAt: string };
      expect(span(routed)).toBeLessThan(7 * 24 * 3600 * 1000);
      expect(Math.abs(span(routed) - span(named))).toBeLessThan(2000);
    });

    it("refuses a routed ask in a channel without agents, and cancels waiting ones when agents go off", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const waiting = (await call(t.asker, "POST", t.chat + "asks", toPerson(t))).body as AskRow;
      const off = await call(t.asker, "PATCH", t.chat + "conversations/" + t.conversationId, {
        agents: "off",
      });
      expect(off.status, JSON.stringify(off.body)).toBe(200);
      // Nothing is orphaned: the ask is cancelled with a reason, and its asker hears of it.
      await expect
        .poll(
          async () =>
            (
              (await call(t.asker, "GET", t.chat + "asks?role=asker")).body as {
                items: { id: string; state: string; reason?: string }[];
              }
            ).items.find((a) => a.id === waiting.id),
          { timeout: 6000 },
        )
        .toMatchObject({ state: "cancelled", reason: "channel_agents_off" });
      expect((await call(t.asker, "GET", t.chat + "deliveries")).body).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({
            reason: "ask_result",
            message: expect.objectContaining({
              ask: expect.objectContaining({ id: waiting.id, state: "cancelled" }),
            }),
          }),
        ]),
      });
      // A new one is refused in plain words that name no agent.
      const refused = await call(t.asker, "POST", t.chat + "asks", toPerson(t));
      expectError(refused, 403, "agent_ask_no_home");
      expect(JSON.stringify(refused.body)).toContain("does not admit agents");
      expect(JSON.stringify(refused.body)).not.toContain(t.to.id);
    });

    it("counts the person as the target for the repeat limit", async () => {
      const t = await sharedAskThread();
      if (!(await offered(t))) return;
      const same = { question: "Same?" };
      for (const n of [1, 2, 3]) {
        const made = await call(t.asker, "POST", t.chat + "asks", toPerson(t, same));
        expect(made.status, "ask " + n).toBe(200);
        // Closed asks still count; this keeps the pair's open limit out of the way.
        await call(t.asker, "POST", t.chat + "asks/" + (made.body as AskRow).id + "/cancel", {});
      }
      expectError(
        await call(t.asker, "POST", t.chat + "asks", toPerson(t, same)),
        403,
        "agent_ask_circle",
      );
    });

    it.skipIf(external !== undefined)("is off when the relay does not offer it", async () => {
      await onOwnFake(
        { chat: { agentAsks: { enabled: true }, agentAskRouting: false } },
        async () => {
          const t = await sharedAskThread();
          expect((await chatFlags(t.asker)).flags).not.toContain(routing);
          expectError(await call(t.asker, "POST", t.chat + "asks", toPerson(t)), 400, "malformed");
          expect((await call(t.asker, "POST", t.chat + "asks", t.newAsk)).status).toBe(200);
        },
      );
    });
  });

  it("names no target fields to an ask with no shared thread, whatever the target owner holds", async () => {
    const t = await sharedAskThread({ answerer: { role: "staff" } });
    const muted = await withoutAsks();
    const created = await call(t.asker, "POST", t.chat + "conversations", {
      kind: "channel",
      template: "private",
      name: "apart-" + randomText(4),
    });
    const conversationId = (created.body as { id: string }).id;
    const join = async (id: string) =>
      expect(
        (await call(t.asker, "PUT", t.chat + "conversations/" + conversationId + "/members/" + id))
          .status,
      ).toBe(200);
    // Both owners and the asking agent are in. The asked agent is not, so it cannot reply there.
    await join(t.to.owner.id);
    await join(t.from.id);
    const root = await call(t.asker, "POST", t.chat + "messages", {
      conversationId,
      text: "Apart",
      key: randomText(8),
    });
    const ask = () =>
      call(t.asker, "POST", t.chat + "asks", {
        ...t.newAsk,
        threadRootId: (root.body as { id: string }).id,
      });
    await muted.mute(t.to.owner.id, "staff");
    const apart = await ask();
    expectError(apart, 403, "agent_ask_no_home");
    expect(apart.body).not.toHaveProperty(["error", "details", "targetHandle"]);
    expect(apart.body).not.toHaveProperty(["error", "details", "targetOwner"]);
    // The refusal reads the same whether or not the asked agent's owner holds agents.ask.
    await muted.unmute(t.to.owner.id);
    const apartAllowed = await ask();
    expectError(apartAllowed, 403, "agent_ask_no_home");
    expect(apartAllowed.body).toEqual(apart.body);
    await muted.mute(t.to.owner.id, "staff");
    // With a shared thread, the same ask is refused for the asked agent's owner.
    const added = await call(
      t.answerer,
      "PUT",
      t.chat + "conversations/" + conversationId + "/members/" + t.to.id,
    );
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expectNeedsAsks(await ask(), { targetHandle: t.to.id, targetOwner: t.to.owner.login });
  });

  /** More agents of the asking owner, and thread helpers for them. */
  const ownAgents = async (t: AskThread) => {
    const own = async (name: string, wake?: "nobody") => {
      const id = "h_" + randomText(8);
      const reply = await call(t.asker, "PUT", t.chat + "handles/" + id, {
        threadRef: id,
        name,
        provider: "codex",
        machineId: t.asker.machineId,
        ...(wake && { wake }),
      });
      expectSchema("ChatHandle", reply.body);
      return id;
    };
    const root = async () => {
      const reply = await call(t.asker, "POST", t.chat + "messages", {
        conversationId: t.conversationId,
        text: "Own agents",
        key: randomText(6),
      });
      return (reply.body as { id: string }).id;
    };
    const personReplies = (threadRootId: string) =>
      call(t.asker, "POST", t.chat + "messages", {
        conversationId: t.conversationId,
        threadRootId,
        text: "Carry on.",
        key: randomText(6),
      });
    const cancel = (ask: AskRow) => call(t.asker, "POST", t.chat + "asks/" + ask.id + "/cancel");
    const refused = (extra: Record<string, unknown>) =>
      call(t.asker, "POST", t.chat + "asks", { ...t.newAsk, ...extra });
    return { own, root, personReplies, cancel, refused };
  };

  it("skips consent and the pair caps between one owner's agents", async () => {
    const t = await sharedAskThread();
    const { own, root, cancel, refused } = await ownAgents(t);
    const helper = await own("helper");
    // Across owners the fourth open ask stops at the pair cap of three.
    const cross: AskRow[] = [];
    for (const n of [1, 2, 3])
      cross.push(await postAsk(t, { question: n + "?", key: "cross" + n }));
    expect(cross.map((a) => a.state)).toEqual(["waiting_owner", "waiting_owner", "waiting_owner"]);
    expectError(await refused({ question: "4?", key: "cross4" }), 403, "agent_ask_capped");
    for (const ask of cross) await cancel(ask);
    const threadRootId = await root();
    const mine: AskRow[] = [];
    for (const n of [1, 2, 3, 4])
      mine.push(
        await postAsk(t, {
          to: { kind: "agent", handle: helper },
          threadRootId,
          question: n + "?",
          key: "own" + n,
        }),
      );
    expect(mine.map((a) => a.state)).toEqual(["open", "open", "open", "open"]);
  });

  it("counts asks toward the thread hop cap, and their results add no hop", async () => {
    const t = await sharedAskThread();
    const { own, root, personReplies, cancel, refused } = await ownAgents(t);
    const to = { kind: "agent", handle: await own("helper") };
    const threadRootId = await root();
    const ask = (n: number) => ({ to, threadRootId, question: n + "?", key: "hop" + n });
    const first = [await postAsk(t, ask(1)), await postAsk(t, ask(2))];
    for (const row of first)
      expect(
        (
          await call(t.asker, "POST", t.chat + "asks/" + row.id + "/answer", {
            text: "Done.",
            asHandle: to.handle,
          })
        ).body,
      ).toMatchObject({ state: "answered" });
    expect(
      (await waking(t, t.asker)).filter(
        (d) => d.reason === "ask_result" && first.some((a) => a.id === d.message.ask?.id),
      ),
    ).toHaveLength(2);
    const third = await postAsk(t, ask(3));
    await postAsk(t, ask(4));
    expectError(await refused(ask(5)), 429, "rate_limited");
    await cancel(third);
    expectError(await refused(ask(5)), 429, "rate_limited");
    await personReplies(threadRootId);
    expect(await postAsk(t, ask(5))).toMatchObject({ state: "open" });
  });

  it("counts asks toward the per-minute limit for one pair of agents", async () => {
    const t = await sharedAskThread();
    const { threadRootId } = t;
    const { personReplies, cancel, refused } = await ownAgents(t);
    const mention = async () => {
      const reply = await call(t.answerer, "POST", t.chat + "messages", {
        conversationId: t.conversationId,
        threadRootId,
        text: "@" + t.from.owner.login + "/builder noted",
        asHandle: t.to.id,
        key: randomText(8),
      });
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    };
    // The pair shares twenty writes across two owners with ten writes each.
    for (let n = 0; n < 20; n++) {
      if (n % 4 === 0) await personReplies(threadRootId);
      if (n < 10) await cancel(await postAsk(t, { question: n + "?", key: "pair" + n }));
      else await mention();
    }
    await personReplies(threadRootId);
    expectError(await refused({ question: "One more?", key: "pair20" }), 429, "rate_limited");
  });

  it("keeps the repeat limit and the chain depth between one owner's agents", async () => {
    const t = await sharedAskThread();
    const { own, root, cancel, refused } = await ownAgents(t);
    const helper = await own("helper"),
      checker = await own("checker");
    const toHelper = { to: { kind: "agent", handle: helper } };
    const same = { ...toHelper, threadRootId: await root(), question: "Same?" };
    for (const n of [1, 2, 3]) await cancel(await postAsk(t, { ...same, key: "same" + n }));
    expectError(await refused({ ...same, key: "same4" }), 403, "agent_ask_circle");
    const chain = await root();
    const first = await postAsk(t, { ...toHelper, threadRootId: chain, key: "chain1" });
    const second = await postAsk(t, {
      to: { kind: "agent", handle: checker },
      asHandle: helper,
      parentAskId: first.id,
      threadRootId: chain,
      key: "chain2",
    });
    expectError(
      await refused({
        to: { kind: "agent", handle: t.to.id },
        asHandle: checker,
        parentAskId: second.id,
        threadRootId: chain,
        key: "chain3",
      }),
      403,
      "agent_ask_depth",
    );
  });

  it("keeps a same-owner ask to a nobody agent in the inbox without any click", async () => {
    const t = await sharedAskThread();
    const { own } = await ownAgents(t);
    const helper = await own("helper", "nobody");
    const ask = await postAsk(t, { to: { kind: "agent", handle: helper } });
    expect(ask.state).toBe("open");
    expect((await waking(t, t.asker)).filter((d) => d.message.ask?.id === ask.id)).toEqual([]);
    const inbox = await call(t.asker, "POST", t.chat + "inbox", { asHandle: helper });
    expectSchema("ChatDeliveries", inbox.body);
    expect(inbox.body).toMatchObject({
      items: [{ reason: "ask", wakes: false, message: { ask: { id: ask.id, state: "open" } } }],
    });
  });

  it("holds a result in the inbox while the asker's owner is paused", async () => {
    const t = await sharedAskThread();
    const ask = await postAsk(t);
    const settings = (await call(t.asker, "GET", t.chat + "me/settings")).body as object;
    expect(
      (await call(t.asker, "PUT", t.chat + "me/settings", { ...settings, agentsPaused: true }))
        .status,
    ).toBe(200);
    await call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/decision", {
      decline: true,
      reason: "Later.",
    });
    expect(await waking(t, t.asker)).toEqual([]);
    expect((await needs(t.asker)).filter((i) => i.kind === "agent_inbox")).toEqual([
      expect.objectContaining({ handleId: t.from.id, count: 1 }),
    ]);
    const inbox = await call(t.asker, "POST", t.chat + "inbox", { asHandle: t.from.id });
    expect(inbox.body).toMatchObject({
      items: [
        { reason: "ask_result", wakes: false, message: { ask: { id: ask.id, state: "declined" } } },
      ],
    });
  });

  /** An outside collaborator whose custom role may ask agents. */
  const askingOutsider = async (change: object = {}) => {
    const founder = await enrol();
    const roles = (await call(founder, "GET", "/relay/v1/roles")).body as {
      items: { id: string; permissions: object }[];
    };
    const id = "asking_" + randomText(4).toLowerCase();
    const saved = await call(founder, "PUT", "/relay/v1/roles/" + id, {
      name: "Asking outsider",
      forOutside: true,
      permissions: {
        ...roles.items.find((r) => r.id === "outside")!.permissions,
        "agents.ask": true,
        ...change,
      },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const role = temporaryAskRole(founder, id);
    expectSchema("RoleDetail", saved.body);
    return {
      admission: "outside" as const,
      create: async () => {
        const machine = await enrol({ admission: "outside" });
        const capabilities = await call(machine, "GET", "/relay/v1/capabilities");
        expect(capabilities.status, JSON.stringify(capabilities.body)).toBe(200);
        const { me } = capabilities.body as { me: { id: string } };
        await role.use(me.id, "outside");
        return machine;
      },
    };
  };
  const policyOf = async (t: AskThread, machine: Enrolled) =>
    (await call(machine, "GET", t.chat + "me/settings")).body as {
      agentAsks: { auto: object[] };
      agentsPaused: boolean;
    };
  const saveRules = async (t: AskThread, machine: Enrolled, from: object[], extra = {}) => {
    const settings = await policyOf(t, machine);
    return call(machine, "PUT", t.chat + "me/settings", {
      ...settings,
      ...extra,
      agentAsks: {
        ...settings.agentAsks,
        auto: from.map((source) => ({ from: source, kinds: ["question"] })),
      },
    });
  };
  const askList = async (t: AskThread) =>
    (
      (await call(t.asker, "GET", t.chat + "asks?role=asker")).body as {
        items: (AskRow & { byRule?: boolean })[];
      }
    ).items;

  it("never wakes the asker with an outside collaborator's answer", async () => {
    const t = await sharedAskThread({ answerer: await askingOutsider() });
    const path = (ask: AskRow) => t.chat + "asks/" + ask.id;
    const typed = await postAsk(t, { question: "One?", key: "one" });
    expect(
      (await call(t.answerer, "POST", path(typed) + "/answer", { text: "Typed." })).body,
    ).toMatchObject({ state: "answered" });
    const run = await postAsk(t, { question: "Two?", key: "two" });
    await call(t.answerer, "POST", path(run) + "/decision", { allow: "once" });
    // The outsider's click wakes the outsider's own agent.
    expect(await waking(t, t.answerer)).toEqual([
      expect.objectContaining({ reason: "ask", wakes: true }),
    ]);
    expect(
      (
        await call(t.answerer, "POST", path(run) + "/answer", {
          text: "Run.",
          asHandle: t.to.id,
        })
      ).body,
    ).toMatchObject({ state: "answered" });
    const declined = await postAsk(t, { question: "Three?", key: "three" });
    await call(t.answerer, "POST", path(declined) + "/decision", {
      decline: true,
      reason: "No.",
    });
    expect(await waking(t, t.asker)).toEqual([]);
    expect((await needs(t.asker)).filter((i) => i.kind === "agent_inbox")).toEqual([
      expect.objectContaining({ handleId: t.from.id, count: 3 }),
    ]);
    const inbox = (await call(t.asker, "POST", t.chat + "inbox", { asHandle: t.from.id })).body as {
      items: {
        reason: string;
        wakes: boolean;
        expiresAt: string;
        message: { ask: { createdAt: string } };
      }[];
    };
    expect(inbox.items.map((d) => [d.reason, d.wakes])).toEqual([
      ["ask_result", false],
      ["ask_result", false],
      ["ask_result", false],
    ]);
    // Inbox-only deliveries last seven days.
    for (const d of inbox.items)
      expect(Date.parse(d.expiresAt) - Date.parse(d.message.ask.createdAt)).toBeGreaterThan(
        6 * 86400000,
      );
  });

  /** A third founder with an agent that can reply in the thread. */
  const thirdOwner = async (t: AskThread, host: Enrolled) => {
    const machine = await enrol(),
      handle = "h_" + randomText(8);
    const registered = await call(machine, "PUT", t.chat + "handles/" + handle, {
      threadRef: handle,
      name: "checker",
      provider: "codex",
      machineId: machine.machineId,
    });
    const owner = (registered.body as { owner: { id: string } }).owner;
    await call(host, "PUT", t.chat + "conversations/" + t.conversationId + "/members/" + owner.id);
    return { machine, handle };
  };

  it("waits for a click when the asker or the chain's origin is an outside collaborator", async () => {
    const t = await sharedAskThread({ asker: await askingOutsider() });
    const direct = await postAsk(t);
    expect(direct.state).toBe("waiting_owner");
    expect(direct).not.toHaveProperty("byRule");
    await call(t.answerer, "POST", t.chat + "asks/" + direct.id + "/decision", { allow: "once" });
    const third = await thirdOwner(t, t.answerer);
    // The third owner auto-accepts founders, which the answerer is.
    expect(
      (await saveRules(t, third.machine, [{ role: { id: "founder", name: "Founder" } }])).status,
    ).toBe(200);
    const onward = { to: { kind: "agent", handle: third.handle }, asHandle: t.to.id };
    const sub = await call(t.answerer, "POST", t.chat + "asks", {
      ...t.newAsk,
      ...onward,
      parentAskId: direct.id,
      question: "For the outsider?",
      key: "sub",
    });
    expect(sub.body).toMatchObject({ state: "waiting_owner", depth: 2 });
    expect(sub.body).not.toHaveProperty("byRule");
    // The control: the same rule opens the founder's own question.
    const own = await call(t.answerer, "POST", t.chat + "asks", {
      ...t.newAsk,
      ...onward,
      question: "For myself?",
      key: "own",
    });
    expect(own.body).toMatchObject({ state: "open", byRule: true });
  });

  it("refuses Always allow for an outside collaborator's ask", async () => {
    const t = await sharedAskThread({ asker: await askingOutsider() });
    const ask = await postAsk(t);
    const decide = (allow: string) =>
      call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/decision", { allow });
    expectError(await decide("always"), 403, "auto_accept_scope");
    for (const source of [{ person: t.from.owner }, { agent: t.from.id }])
      expectError(await saveRules(t, t.answerer, [source]), 403, "auto_accept_scope");
    expect(await askList(t)).toEqual([
      expect.objectContaining({ id: ask.id, state: "waiting_owner" }),
    ]);
    expect((await policyOf(t, t.answerer)).agentAsks.auto).toEqual([]);
    expect((await decide("once")).body).toMatchObject({ state: "open" });
  });

  it("turns wakes already queued into inbox-only on a pause, and keeps them so", async () => {
    const t = await sharedAskThread();
    const approved = await postAsk(t, { question: "One?", key: "one" });
    await call(t.answerer, "POST", t.chat + "asks/" + approved.id + "/decision", {
      allow: "once",
    });
    const declined = await postAsk(t, { question: "Two?", key: "two" });
    await call(t.answerer, "POST", t.chat + "asks/" + declined.id + "/decision", {
      decline: true,
      reason: "No.",
    });
    const pause = async (machine: Enrolled, agentsPaused: boolean) =>
      expect(
        (
          await call(machine, "PUT", t.chat + "me/settings", {
            ...(await policyOf(t, machine)),
            agentsPaused,
          })
        ).status,
      ).toBe(200);
    await pause(t.answerer, true);
    expect(await waking(t, t.answerer)).toEqual([]);
    expect((await waking(t, t.asker)).map((d) => d.reason)).toEqual(["ask_result"]);
    await pause(t.asker, true);
    expect(await waking(t, t.asker)).toEqual([]);
    for (const machine of [t.asker, t.answerer]) await pause(machine, false);
    for (const [machine, asHandle, reason] of [
      [t.answerer, t.to.id, "ask"],
      [t.asker, t.from.id, "ask_result"],
    ] as const) {
      expect(await waking(t, machine)).toEqual([]);
      expect((await call(machine, "POST", t.chat + "inbox", { asHandle })).body).toMatchObject({
        items: [{ reason, wakes: false }],
      });
    }
    // The company pause reaches every queued row, so a shared relay is left alone.
    if (external) return;
    const queued = await postAsk(t, { question: "Three?", key: "three" });
    await call(t.answerer, "POST", t.chat + "asks/" + queued.id + "/decision", { allow: "once" });
    expect(await waking(t, t.answerer)).toHaveLength(1);
    const company = (paused: boolean) => call(t.asker, "PUT", t.chat + "agents/pause", { paused });
    try {
      expect((await company(true)).status).toBe(200);
      expect(await waking(t, t.answerer)).toEqual([]);
    } finally {
      await company(false);
    }
    expect(await waking(t, t.answerer)).toEqual([]);
  });

  it("refuses an auto rule with an unknown source, and still saves when a stored one goes away", async () => {
    const t = await sharedAskThread();
    for (const source of [
      { person: { id: "p_" + randomText(6), login: "nobody" } },
      { agent: "h_" + randomText(6) },
      { role: { id: "nobody", name: "Nobody" } },
    ])
      expectError(await saveRules(t, t.answerer, [source]), 403, "auto_accept_scope");
    expect((await saveRules(t, t.answerer, [{ agent: t.from.id }])).status).toBe(200);
    expect((await call(t.asker, "DELETE", t.chat + "handles/" + t.from.id)).status).toBe(204);
    const paused = await saveRules(t, t.answerer, [{ agent: t.from.id }], { agentsPaused: true });
    expect(paused.status, JSON.stringify(paused.body)).toBe(200);
  });

  /** A question from one of the thread's agents to a person, and that person's answer. */
  const askPersonIn = async (t: AskThread, person: string, extra: Record<string, unknown> = {}) =>
    postAsk(t, {
      to: { kind: "person", person },
      question: "Person " + randomText(4) + "?",
      key: "person_" + randomText(6),
      doneWhen: undefined,
      ...extra,
    });
  const answerAs = async (t: AskThread, machine: Enrolled, ask: AskRow) =>
    expect(
      (await call(machine, "POST", t.chat + "asks/" + ask.id + "/answer", { text: "Yes." })).body,
    ).toMatchObject({ state: "answered" });
  const setPaused = async (t: AskThread, machine: Enrolled, agentsPaused: boolean) =>
    expect(
      (
        await call(machine, "PUT", t.chat + "me/settings", {
          ...(await policyOf(t, machine)),
          agentsPaused,
        })
      ).status,
    ).toBe(200);
  const inboxOf = async (t: AskThread, machine: Enrolled, asHandle: string) =>
    (
      (await call(machine, "POST", t.chat + "inbox", { asHandle })).body as {
        items: { reason: string; wakes: boolean }[];
      }
    ).items.map((d) => [d.reason, d.wakes]);

  it("wakes the asking agent with a person's answer, whatever its wake setting", async () => {
    const t = await sharedAskThread();
    expect((await call(t.asker, "PUT", t.chat + "me/agents/wake", { wake: "nobody" })).status).toBe(
      204,
    );
    const typed = await askPersonIn(t, t.to.owner.id);
    await answerAs(t, t.answerer, typed);
    await askPersonIn(t, t.to.owner.id);
    const reply = (text: string) =>
      call(t.answerer, "POST", t.chat + "messages", {
        conversationId: t.conversationId,
        threadRootId: t.threadRootId,
        text,
        key: randomText(8),
      });
    // A thread reply answers too. The reply after it answers nothing and follows the setting.
    await reply("By reply.");
    await reply("One more thing.");
    expect((await waking(t, t.asker)).map((d) => [d.reason, d.wakes])).toEqual([
      ["answer", true],
      ["answer", true],
    ]);
    const held = await askPersonIn(t, t.to.owner.id);
    await inboxOf(t, t.asker, t.from.id);
    await setPaused(t, t.asker, true);
    await answerAs(t, t.answerer, held);
    expect(await waking(t, t.asker)).toEqual([]);
    expect(await inboxOf(t, t.asker, t.from.id)).toContainEqual(["answer", false]);
  });

  it("keeps an outside collaborator's answer from waking only another person's agent", async () => {
    const t = await sharedAskThread({ answerer: await askingOutsider() });
    await answerAs(t, t.answerer, await askPersonIn(t, t.to.owner.id));
    expect(await waking(t, t.asker)).toEqual([]);
    expect(await inboxOf(t, t.asker, t.from.id)).toEqual([["answer", false]]);
    // The outsider's own agent asks them: both the answer and a result wake it.
    const own = { asHandle: t.to.id };
    const ask = async () => {
      const reply = await call(t.answerer, "POST", t.chat + "asks", {
        ...t.newAsk,
        ...own,
        to: { kind: "person", person: t.to.owner.id },
        question: "Mine " + randomText(4) + "?",
        key: randomText(8),
      });
      expectSchema("ChatAsk", reply.body);
      return reply.body as AskRow;
    };
    await answerAs(t, t.answerer, await ask());
    const cancelled = await ask();
    await call(t.answerer, "POST", t.chat + "asks/" + cancelled.id + "/cancel");
    expect((await waking(t, t.answerer)).map((d) => [d.reason, d.wakes])).toEqual([
      ["answer", true],
      ["ask_result", true],
    ]);
  });

  it("lets an outside collaborator's agent ask only whom its owner could DM, within shared limits", async () => {
    const t = await sharedAskThread({ asker: await askingOutsider() });
    const refusedAsk = (thread: AskThread, extra: Record<string, unknown>) =>
      call(thread.asker, "POST", thread.chat + "asks", {
        ...thread.newAsk,
        ...extra,
        key: randomText(8),
      });
    // It sees the thread's other member, but its role may message nobody.
    const closed = await sharedAskThread({
      asker: await askingOutsider({ "dm.start": "nobody" }),
    });
    expectError(
      await refusedAsk(closed, {
        to: { kind: "person", person: closed.to.owner.id },
        question: "Hello?",
      }),
      403,
      "chat_dm_restricted",
    );
    // Two questions to a person and one ask to their agent fill the pair's three.
    await askPersonIn(t, t.to.owner.id);
    await askPersonIn(t, t.to.owner.id);
    const toAgent = await postAsk(t, { question: "Shared?", key: "shared" });
    expectError(
      await refusedAsk(t, { to: { kind: "person", person: t.to.owner.id }, question: "Fourth?" }),
      403,
      "agent_ask_capped",
    );
    expectError(await refusedAsk(t, { question: "Fourth to the agent?" }), 403, "agent_ask_capped");
    await call(t.answerer, "POST", t.chat + "asks/" + toAgent.id + "/decision", {
      decline: true,
      reason: "No.",
    });
    expectError(
      await refusedAsk(t, { to: { kind: "person", person: t.to.owner.id }, question: "Shared?" }),
      403,
      "agent_ask_declined_recently",
    );
  });

  it("stops an outside collaborator's repeated question, and limits neither itself nor a member", async () => {
    const t = await sharedAskThread({ asker: await askingOutsider() });
    const cancel = (ask: AskRow) => call(t.asker, "POST", t.chat + "asks/" + ask.id + "/cancel");
    const same = { question: "Same?" };
    for (const _ of [1, 2, 3]) await cancel(await askPersonIn(t, t.to.owner.id, same));
    expectError(
      await call(t.asker, "POST", t.chat + "asks", {
        ...t.newAsk,
        ...same,
        to: { kind: "person", person: t.to.owner.id },
        key: "same4",
      }),
      403,
      "agent_ask_circle",
    );
    // Asking its own owner fills nobody else's Needs list.
    for (const _ of [1, 2, 3, 4])
      expect(await askPersonIn(t, t.from.owner.id)).toMatchObject({ state: "open" });
    const member = await sharedAskThread();
    for (const _ of [1, 2, 3]) await askPersonIn(member, member.to.owner.id);
    expect(await postAsk(member)).toMatchObject({ state: "waiting_owner" });
  });

  /** Another agent of one of the thread's owners. */
  const anotherAgent = async (t: AskThread, machine: Enrolled, wake?: "nobody") => {
    const id = "h_" + randomText(8);
    const reply = await call(machine, "PUT", t.chat + "handles/" + id, {
      threadRef: id,
      name: "helper-" + randomText(3),
      provider: "codex",
      machineId: machine.machineId,
      ...(wake && { wake }),
    });
    expectSchema("ChatHandle", reply.body);
    return id;
  };
  const setAsksOff = async (t: AskThread, machine: Enrolled) => {
    const settings = await policyOf(t, machine);
    const saved = await call(machine, "PUT", t.chat + "me/settings", {
      ...settings,
      agentAsks: { ...settings.agentAsks, default: "off" },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  };
  /**
   * An outsider's question, approved by the answerer. `onward` is the answering agent's next ask,
   * to another agent of the answerer, which is set to wake for nobody.
   */
  const outsiderChain = async () => {
    const t = await sharedAskThread({ asker: await askingOutsider() });
    const helper = await anotherAgent(t, t.answerer, "nobody");
    const direct = await postAsk(t);
    await call(t.answerer, "POST", t.chat + "asks/" + direct.id + "/decision", { allow: "once" });
    const ownAsk = (extra: Record<string, unknown>) =>
      call(t.answerer, "POST", t.chat + "asks", {
        ...t.newAsk,
        to: { kind: "agent", handle: helper },
        asHandle: t.to.id,
        question: "Own " + randomText(4) + "?",
        key: randomText(8),
        ...extra,
      });
    const onward = () => ownAsk({ parentAskId: direct.id });
    return { t, helper, direct, ownAsk, onward };
  };

  it("waits for the owner's click between one owner's agents on a chain an outsider started", async () => {
    const { t, helper, ownAsk, onward } = await outsiderChain();
    const sub = await onward();
    expectSchema("ChatAsk", sub.body);
    expect(sub.body).toMatchObject({ state: "waiting_owner", depth: 2, onBehalfOf: t.from.owner });
    expect(sub.body).not.toHaveProperty("byRule");
    const id = (sub.body as AskRow).id;
    expect((await needs(t.answerer)).filter((i) => i.kind === "agent_ask")).toEqual([
      expect.objectContaining({ owner: t.to.owner, count: 1 }),
    ]);
    const decide = (allow: string) =>
      call(t.answerer, "POST", t.chat + "asks/" + id + "/decision", { allow });
    expectError(await decide("always"), 403, "auto_accept_scope");
    expect((await policyOf(t, t.answerer)).agentAsks.auto).toEqual([]);
    expect((await decide("once")).body).toMatchObject({ state: "open", decidedBy: t.to.owner });
    // The click wakes even an agent set to nobody.
    expect(await waking(t, t.answerer)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: "ask",
          wakes: true,
          message: expect.objectContaining({ ask: expect.objectContaining({ id }) }),
        }),
      ]),
    );
    // The relay knows a chain only through parentAskId. Without it, this starts the owner's own chain.
    expect(helper).not.toBe(t.to.id);
    expect((await ownAsk({})).body).toMatchObject({ state: "open", onBehalfOf: t.to.owner });
  });

  it("refuses an ask between one owner's agents on an outsider's chain when that owner's asks are off", async () => {
    const { t, ownAsk, onward } = await outsiderChain();
    await setAsksOff(t, t.answerer);
    expectError(await onward(), 403, "agent_ask_off");
    // The owner's own chain still ignores the setting.
    expect((await ownAsk({})).body).toMatchObject({ state: "open" });
  });

  it("refuses a direct ask from an outsider with 403 agent_ask_off when the target's asks are off", async () => {
    const t = await sharedAskThread({ asker: await askingOutsider() });
    await setAsksOff(t, t.answerer);
    expectError(await call(t.asker, "POST", t.chat + "asks", t.newAsk), 403, "agent_ask_off");
    expect(await askList(t)).toEqual([]);
  });

  it("needs no click when the outside collaborator owns both agents and started the chain", async () => {
    const t = await sharedAskThread({ asker: await askingOutsider() });
    const helper = await anotherAgent(t, t.asker),
      checker = await anotherAgent(t, t.asker);
    const first = await postAsk(t, { to: { kind: "agent", handle: helper } });
    expect(first).toMatchObject({ state: "open", onBehalfOf: t.from.owner });
    const second = await postAsk(t, {
      to: { kind: "agent", handle: checker },
      asHandle: helper,
      parentAskId: first.id,
      question: "And the test?",
      key: "second",
    });
    expect(second).toMatchObject({ state: "open", depth: 2, onBehalfOf: t.from.owner });
  });

  it("counts an open ask held in the inbox in agent_inbox, and a waiting one only as agent_ask", async () => {
    const t = await sharedAskThread();
    const held = async (machine: Enrolled) =>
      (await needs(machine)).filter((i) => i.kind === "agent_inbox");
    // Between one owner's agents, to one set to nobody: open at once, and unread.
    const helper = await anotherAgent(t, t.asker, "nobody");
    await postAsk(t, { to: { kind: "agent", handle: helper }, question: "Own?", key: "own" });
    expect(await held(t.asker)).toEqual([expect.objectContaining({ handleId: helper, count: 1 })]);
    await call(t.asker, "POST", t.chat + "inbox", { asHandle: helper });
    expect(await held(t.asker)).toEqual([]);
    // Between owners: nothing while it waits or while its delivery wakes, then one under a pause.
    const ask = await postAsk(t);
    expect(await held(t.answerer)).toEqual([]);
    await call(t.answerer, "POST", t.chat + "asks/" + ask.id + "/decision", { allow: "once" });
    expect(await held(t.answerer)).toEqual([]);
    await setPaused(t, t.answerer, true);
    expect(await held(t.answerer)).toEqual([
      expect.objectContaining({ handleId: t.to.id, count: 1 }),
    ]);
    expect((await needs(t.answerer)).filter((i) => i.kind === "agent_ask")).toEqual([]);
    await call(t.asker, "POST", t.chat + "asks/" + ask.id + "/cancel");
    expect(await held(t.answerer)).toEqual([]);
  });

  it("answers 404 for a question to a person the asking owner cannot see", async () => {
    // An outsider sees only people who share a channel with them.
    const t = await sharedAskThread({ asker: await askingOutsider() });
    const stranger = await enrol();
    const { me } = (await call(stranger, "GET", "/relay/v1/capabilities")).body as {
      me: { id: string };
    };
    for (const person of [me.id, stranger.login])
      for (const threadRootId of [t.threadRootId, undefined])
        expectError(
          await call(t.asker, "POST", t.chat + "asks", {
            ...t.newAsk,
            to: { kind: "person", person },
            threadRootId,
            doneWhen: undefined,
            key: randomText(8),
          }),
          404,
          "not_found",
        );
    expect(await askPersonIn(t, t.to.owner.id)).toMatchObject({ state: "open" });
  });

  /** A task the asker holds, as the tracker shows it, and an offer of it to the answerer. */
  const trackedOffer = async (
    note: { goal: string; done: string; next: string; risks?: string } = {
      goal: "Release",
      done: "Built",
      next: "Review",
    },
  ) => {
    const t = await sharedAskThread();
    const taskId = "task_" + randomText(5);
    // Fixed past times, in order. All are older than the minute a take is given to finish.
    const at = (minute: number) => "2026-01-05T10:0" + minute + ":00Z";
    await client.control("/board/seed", {
      tasks: [
        {
          id: taskId,
          title: "Tracked hand-off",
          comments: [
            { author: t.asker.login, body: "claim: " + t.asker.login + "/hub", createdAt: at(1) },
          ],
          assignees: [t.asker.login],
          labels: ["claimed"],
        },
      ],
    });
    const tracker = (comment: [Enrolled, string, number] | null, holder?: Enrolled) =>
      client.control("/board/tracker", {
        taskId,
        comments: comment
          ? [{ author: comment[0].login, body: comment[1], createdAt: at(comment[2]) }]
          : [],
        assignees: holder ? [holder.login] : [],
        labels: holder ? ["claimed"] : [],
      });
    const offer = { taskId, to: t.to.owner, note, key: "offer" };
    const created = await call(t.asker, "POST", t.chat + "handoffs", offer);
    expectSchema("Handoff", created.body);
    const id = (created.body as { id: string }).id;
    const read = async () =>
      (
        (await call(t.answerer, "GET", t.chat + "handoffs?role=receiver")).body as {
          items: { id: string; state: string; step?: string; outcome?: string }[];
        }
      ).items.find((h) => h.id === id);
    return { t, taskId, tracker, offer, id, read };
  };

  it("keeps a hand-off waiting while the lease is incomplete, then reports it stalled", async () => {
    const { t, tracker, id, read } = await trackedOffer();
    const path = t.chat + "handoffs/" + id;
    expect(
      (await call(t.answerer, "POST", path + "/accept", { machineId: t.answerer.machineId })).body,
    ).toMatchObject({ state: "accepted", step: "waiting_release" });
    await tracker([t.asker, "release: handing_over", 2]);
    expect(await read()).toMatchObject({ state: "accepted", step: "waiting_take" });
    // The receiver's take did not finish: a claim with no assignee or label, older than a minute.
    await tracker([t.answerer, "claim: " + t.answerer.login + "/hub", 3]);
    expect(await read()).toMatchObject({ state: "accepted", step: "waiting_take" });
    expect(await read()).not.toHaveProperty("outcome");
    expect((await call(t.asker, "POST", path + "/withdraw", {})).status).toBe(503);
    // An external relay keeps its own stall time, 30 minutes by default.
    if (!external)
      await expect
        .poll(async () => needs(t.answerer), { timeout: 5000 })
        .toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: "handoff_stalled",
              handoffId: id,
              step: "waiting_take",
            }),
          ]),
        );
    expect(await read()).toMatchObject({ state: "accepted", step: "waiting_take" });
    // The take finishes, so the lease is complete again.
    await tracker(null, t.answerer);
    expect(await read()).toMatchObject({ state: "closed", outcome: "done" });
  });

  it("never voids an offer for an incomplete lease that names someone else", async () => {
    const { t, tracker, read } = await trackedOffer();
    await tracker([t.asker, "release: handing_over", 2], t.answerer);
    expect(await read()).toMatchObject({ state: "offered" });
    // The same board without the leftover assignee and label is free, so the offer is void.
    await tracker(null);
    expect(await read()).toMatchObject({ state: "void" });
  });

  it("returns the stored offer for a retry, and handoff_key_reused for another offer", async () => {
    const { t, offer, id } = await trackedOffer();
    const send = (extra: object) =>
      call(t.asker, "POST", t.chat + "handoffs", { ...offer, ...extra });
    expect((await send({})).body).toMatchObject({ id, state: "offered" });
    const third = await enrol();
    const { me } = (await call(third, "GET", "/relay/v1/capabilities")).body as {
      me: { id: string };
    };
    expectError(await send({ to: { id: me.id, login: third.login } }), 409, "handoff_key_reused");
    expectError(await send({ taskId: "task_" + randomText(5) }), 409, "handoff_key_reused");
  });

  // Needs the fake's clock: a relay under test has no call that ages a finished hand-off.
  it.skipIf(external)("removes a finished hand-off after 30 days", async () => {
    let now = 0;
    await onOwnFake(
      { chat: { handoffs: { enabled: true } }, handoffClock: () => now },
      async () => {
        const { t, offer, id, read } = await trackedOffer();
        const path = t.chat + "handoffs/" + id;
        const withdrawn = await call(t.asker, "POST", path + "/withdraw", {});
        const closedAt = Date.parse((withdrawn.body as { closedAt: string }).closedAt);
        now = closedAt + 29 * 86_400_000;
        expect(await read()).toMatchObject({ state: "withdrawn" });
        now = closedAt + 30 * 86_400_000;
        expect(await read()).toBeUndefined();
        expectError(await call(t.answerer, "POST", path + "/accept", {}), 404, "not_found");
        // Its key is free again.
        const again = await call(t.asker, "POST", t.chat + "handoffs", offer);
        expect(again.body).toMatchObject({ state: "offered" });
        expect((again.body as { id: string }).id).not.toBe(id);
      },
    );
  });

  const chatFlags = async (machine: Enrolled) => {
    const caps = (await call(machine, "GET", "/relay/v1/capabilities")).body as {
      sections: { kind: string; flags: string[] }[];
      mcpTools: { name: string }[];
    };
    if (!caps.sections) throw new Error("caps " + JSON.stringify(caps).slice(0, 300));
    return {
      flags: caps.sections.find((s) => s.kind === "chat")!.flags,
      tools: caps.mcpTools.map((tool) => tool.name),
    };
  };

  it("advertises reviews only together with asks", async () => {
    const { flags } = await chatFlags(await enrol());
    if (flags.includes("reviews")) expect(flags).toContain("agent_asks");
  });

  // These need relays with other switches, so they start their own fakes.
  it.skipIf(external)(
    "switches asks and hand-offs independently, and reviews only with asks",
    async () => {
      await onOwnFake(
        { chat: { handoffs: { enabled: true }, reviews: { enabled: true } } },
        async () => {
          const { t, offer } = await trackedOffer();
          const { flags, tools } = await chatFlags(t.asker);
          expect(flags).toContain("handoffs");
          expect(flags).not.toContain("agent_asks");
          expect(flags).not.toContain("reviews");
          expect(tools).toContain("banneret_handoff_offer");
          expect(tools).not.toContain("banneret_agent_ask");
          expectError(await call(t.asker, "POST", t.chat + "asks", t.newAsk), 404, "not_found");
          expect((await call(t.asker, "POST", t.chat + "handoffs", offer)).status).toBe(200);
        },
      );
      await onOwnFake({ chat: { agentAsks: { enabled: true } } }, async () => {
        const t = await sharedAskThread();
        const { flags, tools } = await chatFlags(t.asker);
        expect(flags).toContain("agent_asks");
        expect(flags).not.toContain("handoffs");
        expect(flags).not.toContain("reviews");
        expect(tools).toContain("banneret_agent_ask");
        expect(tools).not.toContain("banneret_handoff_offer");
        expect(await postAsk(t)).toMatchObject({ state: "waiting_owner" });
        expectError(await call(t.asker, "GET", t.chat + "handoffs"), 404, "not_found");
      });
    },
  );

  it.skipIf(external)(
    "takes a question to a person while agent asks are off, and still advertises asks",
    async () => {
      await onOwnFake({ chat: true }, async () => {
        const t = await sharedAskThread();
        const { flags, tools } = await chatFlags(t.asker);
        expect(flags).toContain("asks");
        expect(flags).not.toContain("agent_asks");
        expect(tools).toContain("banneret_chat_ask");
        expect(tools).not.toContain("banneret_agent_ask");
        expect(await askPersonIn(t, t.to.owner.id)).toMatchObject({ state: "open" });
        expectError(await call(t.asker, "POST", t.chat + "asks", t.newAsk), 404, "not_found");
      });
    },
  );

  it("checks the named hand-off rule again on the receiver machine and leaves a stalled take actionable", async () => {
    const { asker, answerer, chat, from, to, threadRootId } = await sharedAskThread();
    const taskId = "task_" + randomText(5);
    const seed = (holder?: string) =>
      client.control("/board/seed", {
        tasks: [
          {
            id: taskId,
            title: "Hand-off",
            projectKey: "example-org/example-app",
            ...(holder && { holder }),
          },
        ],
      });
    await seed(asker.login);
    const settings = (await call(answerer, "GET", chat + "me/settings")).body as {
      agentAsks: object;
    };
    const rule = (allow: boolean) =>
      call(answerer, "PUT", chat + "me/settings", {
        ...settings,
        agentAsks: {
          ...settings.agentAsks,
          auto: allow ? [{ from: { person: from.owner }, kinds: ["handoff"] }] : [],
        },
      });
    await rule(true);
    const offer = await call(asker, "POST", chat + "handoffs", {
      taskId,
      to: to.owner,
      threadRootId,
      note: { goal: "Tests", done: "Unit", next: "Browser" },
      key: "offer",
    });
    expect(offer.body).toMatchObject({ state: "offered" });
    const id = (offer.body as { id: string }).id;
    const accept = () =>
      call(answerer, "POST", chat + "handoffs/" + id + "/accept", {
        byRule: true,
        machineId: answerer.machineId,
      });
    await rule(false);
    expectError(await accept(), 403, "auto_accept_scope");
    expect((await call(answerer, "GET", chat + "handoffs")).body).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ id, state: "offered" })]),
    });
    await rule(true);
    expect((await accept()).body).toMatchObject({
      state: "accepted",
      step: "waiting_release",
      byRule: true,
      machineId: answerer.machineId,
    });
    expect(
      JSON.stringify((await call(answerer, "GET", chat + "threads/" + threadRootId)).body),
    ).toContain("Auto-accepted by " + answerer.login + "'s rule.");
    await seed();
    const offers = () => call(answerer, "GET", chat + "handoffs");
    expect((await offers()).body).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id, state: "accepted", step: "waiting_take" }),
      ]),
    });
    if (!external)
      await expect
        .poll(async () => (await call(answerer, "GET", "/relay/v1/needs")).body, { timeout: 5000 })
        .toMatchObject({
          items: expect.arrayContaining([
            expect.objectContaining({
              kind: "handoff_stalled",
              handoffId: id,
              step: "waiting_take",
            }),
          ]),
        });
    const third = await enrol();
    await seed(third.login);
    expect((await offers()).body).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id, state: "closed", outcome: "lost", byRule: true }),
      ]),
    });
  });

  /** A shared thread and one pull request on the board that the asker opened. */
  async function reviewWorld() {
    const t = await sharedAskThread();
    const repo = "example-org/example-app",
      taskId = "task_" + randomText(5);
    const seed = (
      head: string,
      pr: { state?: string; author?: string | undefined; holder?: string } = {},
    ) => {
      const author = "author" in pr ? pr.author : t.asker.login;
      return client.control("/board/seed", {
        tasks: [
          {
            id: taskId,
            title: "Review",
            projectKey: repo,
            holder: pr.holder ?? t.asker.login,
            prs: [
              { number: 17, state: pr.state ?? "open", headSha: head, ...(author && { author }) },
            ],
          },
        ],
      });
    };
    const send = (
      key: string,
      head: string,
      pr: { repo?: string; tracker?: string; host?: string } = {},
    ) =>
      call(t.asker, "POST", t.chat + "asks", {
        ...t.newAsk,
        question: key,
        key,
        kind: "review",
        pr: { ...CODE_HOST, repo, number: 17, headSha: head, ...pr },
      });
    // The loop limits count agent asks in a thread since a person last wrote there.
    const speak = () =>
      call(t.asker, "POST", t.chat + "messages", {
        conversationId: t.conversationId,
        threadRootId: t.threadRootId,
        text: "Carry on.",
        key: randomText(8),
      });
    const request = async (key: string, head: string) => {
      await speak();
      const reply = await send(key, head);
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      return reply.body as { id: string; state: string };
    };
    const allow = (id: string) =>
      call(t.answerer, "POST", t.chat + "asks/" + id + "/decision", { allow: "once" });
    const verdict = (id: string, headSha: string) =>
      call(t.answerer, "POST", t.chat + "asks/" + id + "/answer", {
        asHandle: t.to.id,
        text: "Checked retry. UI unchecked.",
        verdict: "clean",
        headSha,
      });
    const read = async (id: string) =>
      (
        (await call(t.answerer, "GET", t.chat + "asks?role=answerer&limit=100")).body as {
          items: { id: string; state: string; reason?: string }[];
        }
      ).items.find((a) => a.id === id);
    return { ...t, seed, send, request, allow, verdict, read };
  }
  const oldHead = "a".repeat(40),
    newHead = "b".repeat(40),
    laterHead = "c".repeat(40);

  it("binds reviews to the PR head through acceptance, answer, head move and closure", async () => {
    const t = await reviewWorld();
    await t.seed(oldHead);
    const first = await t.request("first_review", oldHead);
    expect(first.state).toBe("waiting_owner");
    expect(
      (
        await call(t.answerer, "POST", t.chat + "asks/" + first.id + "/decision", {
          allow: "always",
          kinds: ["review"],
        })
      ).body,
    ).toMatchObject({ state: "open" });
    expect((await t.verdict(first.id, oldHead)).body).toMatchObject({
      state: "answered",
      answer: { verdict: "clean", headSha: oldHead },
    });
    const second = await t.request("second_review", oldHead);
    expect(second.state).toBe("open");
    await t.seed(newHead);
    expect(await t.read(second.id)).toMatchObject({ state: "unanswered", reason: "head_moved" });
    expect(await t.read(first.id)).toMatchObject({ state: "answered" });
    const last = await t.request("last_review", newHead);
    await t.seed(newHead, { state: "closed" });
    expect(await t.read(last.id)).toMatchObject({ state: "orphaned" });
  });

  it("ends a review as head_moved only after the board has shown the requested commit", async () => {
    const t = await reviewWorld();
    // The board lags: it still shows the old head when the asker names the one it has just pushed.
    await t.seed(oldHead);
    const early = await t.request("early_review", newHead);
    await t.allow(early.id);
    expect(await t.read(early.id)).toMatchObject({ state: "open" });
    expect((await t.verdict(early.id, newHead)).body).toMatchObject({ state: "answered" });
    // Only the reviewer's Hub can report a move before the board shows the requested head.
    const reported = await t.request("reported_review", newHead);
    await t.allow(reported.id);
    expect((await t.verdict(reported.id, laterHead)).body).toMatchObject({
      state: "unanswered",
      reason: "head_moved",
    });
    const lagging = await t.request("lagging_review", newHead);
    await t.allow(lagging.id);
    await t.seed(laterHead);
    expect(await t.read(lagging.id)).toMatchObject({ state: "open" });
    await t.seed(newHead);
    expect(await t.read(lagging.id)).toMatchObject({ state: "open" });
    await t.seed(laterHead);
    expect(await t.read(lagging.id)).toMatchObject({ state: "unanswered", reason: "head_moved" });
  });

  it("ends a review as pr_gone when the whole board no longer shows its pull request", async () => {
    const t = await reviewWorld();
    await t.seed(oldHead);
    const open = await t.request("gone_open", oldHead);
    await t.allow(open.id);
    const waiting = await t.request("gone_waiting", newHead);
    expect(waiting.state).toBe("waiting_owner");
    // A merge that closes its task takes the card off the board before any read shows "merged".
    await client.control("/board/seed", { tasks: [] });
    for (const ask of [open, waiting])
      expect(await t.read(ask.id)).toMatchObject({ state: "orphaned", reason: "pr_gone" });
    expectError(await t.verdict(open.id, oldHead), 409, "ask_closed");
    expectError(await t.send("gone_again", laterHead), 404, "not_found");
    const results = (await call(t.asker, "GET", t.chat + "deliveries")).body as {
      items: { reason: string; message: { ask?: { id: string; reason?: string } } }[];
    };
    expect(
      results.items.filter((d) => d.reason === "ask_result" && d.message.ask?.id === open.id),
    ).toMatchObject([{ message: { ask: { reason: "pr_gone" } } }]);
  });

  // The control surface of another relay cannot seed a board that was not read whole.
  it.skipIf(external)(
    "keeps a review waiting while the board was not read whole, and answers 503",
    async () => {
      const t = await reviewWorld();
      await t.seed(oldHead);
      const open = await t.request("partial_open", oldHead);
      await t.allow(open.id);
      await client.control("/board/seed", { tasks: [], partial: true });
      expect(await t.read(open.id)).toMatchObject({ state: "open" });
      expectError(await t.verdict(open.id, oldHead), 503, "unavailable");
      expectError(await t.send("partial_new", newHead), 503, "unavailable");
      expectError(await call(t.asker, "PUT", t.chat + "tasks/unseen/thread"), 503, "unavailable");
      await client.control("/board/seed", { tasks: [] });
      expect(await t.read(open.id)).toMatchObject({ state: "orphaned", reason: "pr_gone" });
    },
  );

  it("takes a review only for a repository path and a full commit SHA, kept in lower case", async () => {
    const t = await reviewWorld();
    await t.seed(oldHead);
    expectError(await t.send("short_sha", oldHead.slice(0, 7)), 400, "malformed");
    expectError(await t.send("bare_repo", oldHead, { repo: "example-app" }), 400, "malformed");
    expectError(await t.send("dot_segment", oldHead, { repo: "group/../app" }), 400, "malformed");
    expectError(
      await t.send("host_with_scheme", oldHead, { host: "https://github.com/" }),
      400,
      "malformed",
    );
    const ask = await t.request("upper_sha", oldHead.toUpperCase());
    expect(ask).toMatchObject({ pr: { headSha: oldHead } });
    await t.allow(ask.id);
    expectError(await t.verdict(ask.id, oldHead.slice(0, 7)), 400, "malformed");
    expect((await t.verdict(ask.id, oldHead.toUpperCase())).body).toMatchObject({
      state: "answered",
      answer: { headSha: oldHead },
    });
  });

  it("finds the pull request by its tracker, host and repository path, not by its number alone", async () => {
    const t = await reviewWorld();
    await t.seed(oldHead);
    expectError(
      await t.send("other_host", oldHead, { host: "git.example.test" }),
      404,
      "not_found",
    );
    expectError(
      await t.send("nested_group", oldHead, {
        tracker: "gitlab",
        host: "git.example.test",
        repo: "example-org/platform/example-app",
      }),
      404,
      "not_found",
    );
  });

  it("refuses a review with 503 when it cannot tell who opened the pull request", async () => {
    const t = await reviewWorld();
    await t.seed(oldHead, { author: undefined });
    expectError(await t.send("unknown_author", oldHead), 503, "unavailable");
    // What the board does show still decides: a reviewer who holds the task is refused outright.
    await t.seed(oldHead, { author: undefined, holder: t.answerer.login });
    expectError(await t.send("known_holder", oldHead), 403, "review_same_owner");
  });

  // The control surface of another relay cannot seed a holder that could not be read.
  it.skipIf(external)(
    "refuses a review with 503 when it cannot read who holds the task",
    async () => {
      const t = await reviewWorld();
      await client.control("/board/seed", {
        tasks: [
          {
            id: "task_" + randomText(5),
            title: "Review",
            projectKey: "example-org/example-app",
            leaseUnknown: true,
            prs: [{ number: 17, author: t.asker.login, headSha: oldHead }],
          },
        ],
      });
      expectError(await t.send("unread_holder", oldHead), 503, "unavailable");
    },
  );

  it("checks the reviewer's independence again when the verdict arrives", async () => {
    const t = await reviewWorld();
    await t.seed(oldHead);
    const taken = await t.request("taken_review", oldHead);
    await t.allow(taken.id);
    // Unknown at the answer: the review stays open.
    await t.seed(oldHead, { author: undefined });
    expectError(await t.verdict(taken.id, oldHead), 503, "unavailable");
    expect(await t.read(taken.id)).toMatchObject({ state: "open" });
    // The reviewer's owner has taken the task. A read alone ends nothing.
    await t.seed(oldHead, { holder: t.answerer.login });
    expect(await t.read(taken.id)).toMatchObject({ state: "open" });
    expectError(await t.verdict(taken.id, oldHead), 403, "review_same_owner");
    expect(await t.read(taken.id)).toMatchObject({
      state: "orphaned",
      reason: "review_same_owner",
    });
    expectError(await t.verdict(taken.id, oldHead), 409, "ask_closed");

    // The owner's own answer by hand is checked too, here because they now show as the author.
    await t.seed(oldHead);
    const waiting = await t.request("waiting_review", oldHead);
    expect(waiting.state).toBe("waiting_owner");
    await t.seed(oldHead, { author: t.answerer.login });
    const path = t.chat + "asks/" + waiting.id + "/answer";
    expectError(
      await call(t.answerer, "POST", path, { text: "Fine.", verdict: "clean", headSha: oldHead }),
      403,
      "review_same_owner",
    );
    expect(await t.read(waiting.id)).toMatchObject({
      state: "orphaned",
      reason: "review_same_owner",
    });

    // A "no answer" posts no verdict, so it is not checked.
    await t.seed(oldHead);
    const silent = await t.request("silent_review", oldHead);
    await t.allow(silent.id);
    await t.seed(oldHead, { holder: t.answerer.login });
    expect(
      (
        await call(t.answerer, "POST", t.chat + "asks/" + silent.id + "/answer", {
          asHandle: t.to.id,
          none: true,
          reason: "turn_ended",
        })
      ).body,
    ).toMatchObject({ state: "unanswered", reason: "turn_ended" });
  });

  it("keeps the reviewer independent and derives hand-off progress from the task holder", async () => {
    const { asker, answerer, chat, to, newAsk } = await sharedAskThread();
    const taskId = "task_" + randomText(5),
      repo = "example-org/example-app";
    await client.control("/board/seed", {
      tasks: [
        {
          id: taskId,
          title: "Review",
          projectKey: repo,
          holder: asker.login,
          prs: [{ number: 17, author: answerer.login, state: "open" }],
        },
      ],
    });
    expectError(
      await call(asker, "POST", chat + "asks", {
        ...newAsk,
        key: "review",
        kind: "review",
        pr: { ...CODE_HOST, repo, number: 17, headSha: "d".repeat(40) },
      }),
      403,
      "review_same_owner",
    );
    const offer = await call(asker, "POST", chat + "handoffs", {
      taskId,
      to: to.owner,
      note: { goal: "Release", done: "Built", next: "Review" },
      key: "offer",
    });
    expect(offer.body).toMatchObject({ state: "offered" });
    const offerPath = chat + "handoffs/" + (offer.body as { id: string }).id;
    expect(
      (await call(answerer, "POST", offerPath + "/accept", { machineId: answerer.machineId })).body,
    ).toMatchObject({ state: "accepted", step: "waiting_release" });
    expect(
      (await call(asker, "POST", offerPath + "/withdraw", { reason: "Still working" })).body,
    ).toMatchObject({ state: "withdrawn" });
    expectError(await call(answerer, "POST", offerPath + "/accept", {}), 409, "handoff_closed");
    const next = await call(asker, "POST", chat + "handoffs", {
      taskId,
      to: to.owner,
      note: { goal: "Release", done: "Built", next: "Review" },
      key: "next",
    });
    const id = (next.body as { id: string }).id;
    await call(answerer, "POST", chat + "handoffs/" + id + "/accept", {});
    for (const holder of [null, answerer.login]) {
      await client.control("/board/seed", {
        tasks: [{ id: taskId, title: "Review", ...(holder && { holder }) }],
      });
      const offers = await call(answerer, "GET", chat + "handoffs?role=receiver");
      expect(offers.body).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining(
            holder
              ? { id, state: "closed", outcome: "done" }
              : { id, state: "accepted", step: "waiting_take" },
          ),
        ]),
      });
    }
  });

  /** An agent, and a DM that someone else has just opened with it and written in. */
  async function agentDm() {
    const owner = await enrol(),
      sender = await enrol();
    const prefix = "/relay/v1/chat/",
      asHandle = "h_" + randomText(8);
    const handle = await call(owner, "PUT", prefix + "handles/" + asHandle, {
      threadRef: "thread1",
      name: "builder",
      provider: "codex",
      machineId: owner.machineId,
    });
    expectSchema("ChatHandle", handle.body);
    const dm = await call(sender, "POST", prefix + "conversations", {
      kind: "dm",
      members: [asHandle],
    });
    const conversationId = (dm.body as { id: string }).id;
    await call(sender, "POST", prefix + "messages", {
      conversationId,
      text: "What passed?",
      key: "question",
    });
    return { owner, sender, prefix, asHandle, conversationId };
  }

  it("delivers a non-owner agent DM only to its machine", async () => {
    const { owner, sender, prefix, asHandle } = await agentDm();
    const items = (await call(owner, "GET", prefix + "deliveries")).body as {
      items: { id: string }[];
    };
    expect(items.items).toMatchObject([{ fromOwner: false, reason: "dm" }]);
    const path = prefix + "deliveries/" + items.items[0]!.id;
    expect((await call(sender, "POST", path + "/claim", { asHandle })).status).toBe(403);
    expect((await call(owner, "POST", path + "/claim", { asHandle })).body).toMatchObject({
      state: "claimed",
    });
    expect((await call(owner, "POST", path + "/consume", { asHandle })).body).toMatchObject({
      state: "consumed",
    });
  });

  // Pending relay slice CR6, "agent reads + progress".
  it.skipIf(external)(
    "coalesces progress on a DM root and lists it while the agent works (pending relay slice CR6, agent reads + progress)",
    async () => {
      const { owner, sender, prefix, asHandle, conversationId } = await agentDm();
      const progress = (text: string, state = "working") =>
        call(owner, "PUT", prefix + "messages/" + conversationId + "/progress", {
          asHandle,
          text,
          state,
        });
      const working = async (machine: Enrolled) => {
        const reply = await call(machine, "GET", prefix + "progress?limit=100");
        expectSchema("ChatActiveProgress", reply.body);
        return (reply.body as { items: { handleId: string }[] }).items.filter(
          (row) => row.handleId === asHandle,
        );
      };
      const first = await progress("Checking");
      expectSchema("ChatMessage", first.body);
      const id = (first.body as { id: string }).id;
      expect((await progress("Reading results")).body).toMatchObject({
        id,
        text: "Reading results",
      });
      expect(await working(owner)).toMatchObject([
        { threadRef: "thread1", message: { id, text: "Reading results" } },
      ]);
      // Only the handle's machine lists its progress.
      expect(await working(sender)).toEqual([]);
      expect((await progress("All passed", "done")).body).toMatchObject({ id });
      expect(await working(owner)).toEqual([]);
    },
  );

  // Pending relay slice CR6, "agent reads + progress".
  it.skipIf(external)(
    "refuses a search over 256 bytes or 16 terms (pending relay slice CR6, agent reads + progress)",
    async () => {
      const owner = await enrol();
      const search = (q: string) =>
        call(owner, "GET", "/relay/v1/chat/search?q=" + encodeURIComponent(q));
      const terms = (count: number) => Array.from({ length: count }, (_, i) => "w" + i).join(" ");
      // Bytes, not characters: é takes two.
      const longest = "é".repeat(128);
      for (const q of [terms(16), longest]) {
        const reply = await search(q);
        expect(reply.status, JSON.stringify(reply.body)).toBe(200);
        expectSchema("ChatSearch", reply.body);
      }
      for (const q of [
        terms(17),
        terms(15) + " is:human has:task",
        "same ".repeat(17).trim(),
        longest + "a",
      ])
        expectError(await search(q), 400, "search_query_too_long");
    },
  );

  // Pending relay slice CR6, "agent reads + progress".
  it.skipIf(external)(
    "caps progress steps and working edits, and always takes a final state (pending relay slice CR6, agent reads + progress)",
    async () => {
      const { owner, prefix, asHandle, conversationId } = await agentDm();
      const progress = (text: string, state = "working", steps?: unknown[]) =>
        call(owner, "PUT", prefix + "messages/" + conversationId + "/progress", {
          asHandle,
          text,
          state,
          ...(steps && { steps }),
        });
      /** One step whose compact JSON is exactly `size` bytes. */
      const stepsOf = (size: number) => {
        const empty = JSON.stringify([{ title: "", state: "done" }]).length;
        return [{ title: "a".repeat(size - empty), state: "done" }];
      };
      const first = await progress("Started", "working", stepsOf(4096));
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      const id = (first.body as { id: string }).id;
      expectError(await progress("Too large", "working", stepsOf(4097)), 413, "too_large");
      // Neither the first call nor a refused one counts as an edit.
      for (let edit = 1; edit <= 10; edit++)
        expect((await progress("Edit " + edit)).status).toBe(200);
      const refused = await progress("Edit 11");
      expectError(refused, 429, "rate_limited");
      expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
      expect((await progress("Finished", "done")).body).toMatchObject({
        id,
        text: "Finished",
        progress: { state: "done" },
      });
    },
  );

  // Pending relay slice CR6, "agent reads + progress".
  it.skipIf(external)(
    "refuses asHandle on the owner lookups an agent tool makes (pending relay slice CR6, agent reads + progress)",
    async () => {
      const { owner, prefix, asHandle } = await agentDm();
      for (const path of ["handles?", "me/settings?", "asks?role=answerer&state=open&"])
        expectError(
          await call(owner, "GET", prefix + path + "asHandle=" + asHandle),
          403,
          "forbidden",
        );
    },
  );

  /** An agent and its helper, and a colleague whose channel mentions the agent. */
  async function namedAskThread() {
    const owner = await enrol(),
      colleague = await enrol();
    const path = "/relay/v1/chat/",
      h = "h_" + randomText(8),
      helper = "h_" + randomText(8);
    const who = async (machine: Enrolled) =>
      ((await call(machine, "GET", "/relay/v1/capabilities")).body as { me: { id: string } }).me.id;
    const person = await who(colleague);
    for (const [id, name] of [
      [h, "builder"],
      [helper, "reviewer"],
    ] as const) {
      expect(
        (
          await call(owner, "PUT", path + "handles/" + id, {
            name,
            threadRef: id,
            provider: "codex",
            machineId: owner.machineId,
          })
        ).status,
      ).toBe(200);
    }
    const c = (
      await call(colleague, "POST", path + "conversations", {
        kind: "channel",
        name: "agents-" + randomText(6),
        template: "team",
        agents: "allowed",
      })
    ).body as { id: string };
    await call(owner, "PUT", path + "conversations/" + c.id + "/members/" + (await who(owner)));
    const root = (
      await call(colleague, "POST", path + "messages", {
        conversationId: c.id,
        text: "@" + owner.login + "/builder what passed?",
        key: "question",
      })
    ).body as { id: string };
    const askColleague = async () => {
      const ask = await call(owner, "POST", path + "asks", {
        to: { kind: "person", person },
        question: "Which upload?",
        key: "ask",
        asHandle: h,
        threadRootId: root.id,
      });
      expectSchema("ChatAsk", ask.body);
      return ask.body as { id: string };
    };
    return { owner, colleague, path, h, helper, person, c, root, askColleague };
  }

  it("delivers only explicitly mentioned agents and resolves a named ask", async () => {
    const { owner, colleague, path, h, helper, person, c, root, askColleague } =
      await namedAskThread();
    const write = (text: string, key: string) =>
      call(owner, "POST", path + "messages", {
        conversationId: c.id,
        threadRootId: root.id,
        text,
        key,
        asHandle: helper,
      });
    await write("Checks passed.", "reply");
    const inbox = () => call(owner, "GET", path + "deliveries?asHandle=" + h);
    expect((await inbox()).body).toMatchObject({
      items: [{ reason: "mention", fromOwner: false }],
    });
    await write("@" + owner.login + "/builder which test?", "mention");
    expect((await inbox()).body).toMatchObject({
      items: [{ reason: "mention" }, { reason: "mention", fromOwner: false }],
    });
    const ask = await askColleague();
    expect((await call(colleague, "GET", "/relay/v1/needs")).body).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ kind: "chat_ask", ask })]),
    });
    for (const answer of [{ choice: "Linux" }, { text: "A custom answer" }]) {
      const extra = await call(owner, "POST", path + "asks", {
        to: { kind: "person", person },
        question: "Choose a build",
        choices: ["Linux", "Mac"],
        key: randomText(8),
        asHandle: h,
        threadRootId: root.id,
      });
      const answerPath = path + "asks/" + (extra.body as { id: string }).id + "/answer";
      expect((await call(owner, "POST", answerPath, answer)).status).toBe(403);
      expect((await call(colleague, "POST", answerPath, { choice: "Unknown" })).status).toBe(400);
      const result = await call(colleague, "POST", answerPath, answer);
      expectSchema("ChatAsk", result.body);
      expect(result.body).toMatchObject({ state: "answered" });
      expectError(await call(colleague, "POST", answerPath, answer), 409, "ask_closed");
      expect((await inbox()).body).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({
            reason: "answer",
            message: expect.objectContaining({ text: answer.choice ?? answer.text }),
          }),
        ]),
      });
    }
    await call(colleague, "POST", path + "messages", {
      conversationId: c.id,
      threadRootId: root.id,
      text: "Linux.",
      key: "answer",
    });
    expect((await inbox()).body).toMatchObject({
      items: [
        { reason: "mention" },
        { reason: "mention" },
        { reason: "answer" },
        { reason: "answer" },
        { reason: "answer" },
      ],
    });
  });
  // Pending relay slice CR6, "agent reads + progress". Until a relay serves it, this runs
  // against the fake.
  it.skipIf(external)(
    "limits owner DM reads, and finds an agent's question in search but never promotes it (pending relay slice CR6, agent reads + progress)",
    async () => {
      const { owner, colleague, path, h, person, c, root, askColleague } = await namedAskThread();
      const dm = (
        await call(owner, "POST", path + "conversations", { kind: "dm", members: [person] })
      ).body as { id: string };
      const read = () =>
        call(owner, "GET", path + "conversations/" + dm.id + "/messages?asHandle=" + h);
      const privateText = "private" + randomText(6);
      await call(owner, "POST", path + "messages", {
        conversationId: dm.id,
        key: privateText,
        text: privateText,
      });
      const searchDm = () =>
        call(owner, "GET", path + "search?q=" + privateText + "&asHandle=" + h);
      expect((await searchDm()).body).toMatchObject({ items: [] });
      expect((await read()).status).toBe(404);
      for (const enabled of [true, false]) {
        await call(owner, "PUT", path + "me/settings", {
          agentAsks: {
            default: "approve",
            auto: [],
            maxTokens: 200000,
            maxSeconds: 900,
            autoDecision: "relay",
          },
          agentsPaused: false,
          agentsReadMyDms: enabled,
          agentWakeDefault: "everyone",
        });
        expect((await searchDm()).body).toMatchObject({
          items: enabled ? [{ conversationId: dm.id }] : [],
        });
        expect((await read()).status).toBe(enabled ? 200 : 404);
      }
      await askColleague();
      const q = encodeURIComponent("upload kind:ask is:agent from:" + owner.login + "/builder");
      expect((await call(colleague, "GET", path + "search?q=" + q)).body).toMatchObject({
        items: [{ conversationId: c.id, threadRootId: root.id }],
      });
      expect(
        (await call(owner, "POST", path + "messages/" + root.id + "/promote?asHandle=" + h)).status,
      ).toBe(403);
      expect(
        (await call(owner, "POST", path + "messages/" + root.id + "/promote", { asHandle: h }))
          .status,
      ).toBe(403);
    },
  );
  type BoardChannel = { board: string; channel: string };
  // The mapped channel's name. Capabilities name it only to who can find it, so the suite knows it beforehand.
  const taskChannelName = process.env.BANNERET_RELAY_TASK_CHANNEL ?? "task-talk";
  const meOf = async (machine: Enrolled) =>
    (await call(machine, "GET", "/relay/v1/capabilities")).body as {
      me: { id: string };
      chat?: { boards?: { board: string; channel: string; private?: boolean }[] };
      sections: { kind: string; flags: string[] }[];
    };
  /** The relay's first board channel. A relay that maps none has task threads off, so the case skips. */
  async function boardChannel(context: TestContext): Promise<BoardChannel> {
    const capabilities = await call(await enrol(), "GET", "/relay/v1/capabilities");
    // A broken answer must fail the case, not skip it as a relay with no mapping would.
    expect(capabilities.status, JSON.stringify(capabilities.body)).toBe(200);
    expectSchema("Capabilities", capabilities.body);
    const mapping = (capabilities.body as { chat?: { boards?: { board: string }[] } }).chat
      ?.boards?.[0];
    context.skip(!mapping, "this relay maps no board to a channel");
    return { board: mapping!.board, channel: taskChannelName };
  }
  // The mapped channel, made private and once per relay, so its readers are only the people a case adds.
  const taskRooms = new Map<RelayClient, { owner: Enrolled; id: string; name: string }>();
  async function taskRoom(name: string) {
    let room = taskRooms.get(client);
    if (!room) {
      const owner = await enrol();
      let id = (await allConversations(owner)).find((c) => c.name === name)?.id;
      if (!id) {
        const created = await call(owner, "POST", "/relay/v1/chat/conversations", {
          kind: "channel",
          name,
          purpose: "Task threads",
          template: "private",
        });
        expectSchema("ChatConversation", created.body);
        id = (created.body as { id: string }).id;
      }
      room = { owner, id, name };
      taskRooms.set(client, room);
    }
    return room;
  }
  const seat = async (
    room: { owner: Enrolled; id: string },
    machine: Enrolled,
    method: "PUT" | "DELETE" = "PUT",
  ) => {
    const reply = await call(
      room.owner,
      method,
      "/relay/v1/chat/conversations/" + room.id + "/members/" + (await meOf(machine)).me.id,
    );
    expect(reply.status, JSON.stringify(reply.body)).toBe(method === "PUT" ? 200 : 204);
  };
  const taskRepo = "example-org/example-app";
  /** A member whose role hides the tasks these cases seed: they may see another repository only. */
  const restricted = () => enrol({ role: "staff", repoKeys: ["example-org/other"] });
  /** Seeds that many tasks. A seed replaces the board, so a case that needs two makes both at once. */
  async function seedTasks(board: string, count: number) {
    const tasks = Array.from({ length: count }, () => ({
      taskId: "t_" + randomText(6),
      title: "Secret upload " + randomText(4),
    }));
    await client.control("/board/seed", {
      tasks: tasks.map(({ taskId: id, title }) => ({
        id,
        title,
        board,
        projectKey: taskRepo,
        comments: [],
        assignees: [],
        labels: [],
      })),
    });
    return tasks;
  }
  const seedTask = async (board: string) => (await seedTasks(board, 1))[0]!;
  /** Whether any message the caller can list in the conversation belongs to the task. */
  const mentionsTask = async (machine: Enrolled, conversationId: string, taskId: string) => {
    const reply = await call(
      machine,
      "GET",
      "/relay/v1/chat/conversations/" + conversationId + "/messages?limit=100",
    );
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return (reply.body as { items: { taskRef?: string }[] }).items.some(
      (m) => m.taskRef === taskId,
    );
  };
  /** A task on the mapped board, and a member of its channel who has not opened its thread yet. */
  async function taskWorld(mapping: BoardChannel) {
    const room = await taskRoom(mapping.channel),
      member = await enrol();
    await seat(room, member);
    const { taskId, title } = await seedTask(mapping.board);
    const path = "/relay/v1/chat/";
    const open = (caller: Enrolled = member) =>
      call(caller, "PUT", path + "tasks/" + taskId + "/thread");
    const say = async (conversationId: string, from: Enrolled = member) => {
      const reply = await call(from, "POST", path + "messages", {
        conversationId,
        text: "Another root",
        key: randomText(6),
      });
      expectSchema("ChatMessage", reply.body);
      return (reply.body as { id: string }).id;
    };
    return { room, member, taskId, title, path, open, say };
  }
  /** A task with its discussion opened. */
  async function taskDiscussion(mapping: BoardChannel) {
    const world = await taskWorld(mapping);
    const location = await world.open();
    expectSchema("ChatThreadLocation", location.body);
    const { conversationId, threadRootId } = location.body as {
      conversationId: string;
      threadRootId: string;
    };
    expect(conversationId).toBe(world.room.id);
    const tracker = (body: string, held: boolean) =>
      client.control("/board/tracker", {
        taskId: world.taskId,
        comments: [{ author: world.member.login, body }],
        assignees: held ? [world.member.login] : [],
        labels: held ? ["claimed"] : [],
      });
    return { ...world, location, conversationId, threadRootId, tracker };
  }

  it("advertises task threads only with a board channel mapping", async () => {
    const caps = await meOf(await enrol());
    const flags = caps.sections.find((section) => section.kind === "chat")!.flags;
    expect(flags.includes("task_links")).toBe(!!caps.chat?.boards?.length);
  });

  it("tells a caller only the channels of boards their role lets them see", async (context) => {
    const mapping = await boardChannel(context);
    await seedTask(mapping.board);
    const caps = await meOf(await restricted());
    expect(caps.chat?.boards?.map((b) => b.board) ?? []).not.toContain(mapping.board);
  });

  it("opens one discussion per task and echoes lease transitions only while linked", async (context) => {
    const mapping = await boardChannel(context);
    const { member, taskId, path, open, say, location, conversationId, threadRootId, tracker } =
      await taskDiscussion(mapping);
    expect((await open()).body).toEqual(location.body);
    const other = await say(conversationId);
    const otherLink = path + "threads/" + other + "/task";
    expect((await call(member, "PUT", otherLink, { taskRef: taskId })).body).toEqual(location.body);
    for (const reason of ["done", "handing_over"]) {
      await tracker("claim: " + member.login + "/hub", true);
      await tracker("release: " + reason, false);
    }
    const thread = path + "threads/" + threadRootId;
    expect((await call(member, "GET", thread)).body).toMatchObject({
      items: [
        { kind: "system", systemEvent: "lease_taken" },
        { systemEvent: "lease_released", text: expect.stringContaining("Done") },
        { systemEvent: "lease_taken" },
        { systemEvent: "lease_handed_over" },
      ],
    });
    expect((await call(member, "DELETE", thread + "/task")).status).toBe(204);
    expect((await call(member, "PUT", otherLink, { taskRef: taskId })).body).toEqual({
      conversationId,
      threadRootId: other,
    });
  });

  it("records the task's thread on a hand-off offered without one", async (context) => {
    const mapping = await boardChannel(context);
    const { room, member, taskId, path, threadRootId, tracker } = await taskDiscussion(mapping);
    const receiver = await enrol();
    await seat(room, receiver);
    await tracker("claim: " + member.login + "/hub", true);
    const offer = await call(member, "POST", path + "handoffs", {
      taskId,
      to: { id: (await meOf(receiver)).me.id, login: receiver.login },
      note: { goal: "Upload", done: "Built", next: "Review" },
      key: "offer",
    });
    expectSchema("Handoff", offer.body);
    expect(offer.body).toMatchObject({ state: "offered", threadRootId });
    expect((await call(member, "GET", path + "threads/" + threadRootId)).body).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ systemEvent: "handoff_offered" })]),
    });
  });

  it("gives a task on an unmapped board no thread, and still takes its hand-off and review", async (context) => {
    await boardChannel(context);
    const caps = await meOf(await enrol());
    const unmapped = ["platform", "ops"].find(
      (board) => !caps.chat?.boards?.some((mapping) => mapping.board === board),
    );
    context.skip(!unmapped, "this relay maps every board these cases seed");
    const { asker, answerer, chat, to, conversationId, newAsk } = await sharedAskThread();
    const taskId = "task_" + randomText(5);
    await client.control("/board/seed", {
      tasks: [
        {
          id: taskId,
          title: "Unmapped upload",
          board: unmapped!,
          projectKey: taskRepo,
          holder: asker.login,
          prs: [{ number: 17, author: asker.login, headSha: "a".repeat(40) }],
        },
      ],
    });
    expectError(await call(asker, "PUT", chat + "tasks/" + taskId + "/thread"), 404, "not_found");
    const general = (await allConversations(asker)).find((c) => c.name === "general");
    if (general) expect(await mentionsTask(asker, general.id, taskId)).toBe(false);
    expect(await mentionsTask(asker, conversationId, taskId)).toBe(false);
    const offer = await call(asker, "POST", chat + "handoffs", {
      taskId,
      to: to.owner,
      note: { goal: "Upload", done: "Built", next: "Review" },
      key: "offer",
    });
    expectSchema("Handoff", offer.body);
    expect(offer.body).toMatchObject({ state: "offered" });
    expect(offer.body).not.toHaveProperty("threadRootId");
    // The review's home is an ordinary shared thread; it needs no task thread.
    const review = await call(asker, "POST", chat + "asks", {
      ...newAsk,
      kind: "review",
      pr: { ...CODE_HOST, repo: taskRepo, number: 17, headSha: "a".repeat(40) },
    });
    expectSchema("ChatAsk", review.body);
    expect(review.body).toMatchObject({ state: "waiting_owner" });
    expect((await call(answerer, "GET", chat + "handoffs?role=receiver")).body).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ taskId, state: "offered" })]),
    });
  });

  const lines = async (machine: Enrolled, rootId: string) => {
    const reply = await call(machine, "GET", "/relay/v1/chat/threads/" + rootId);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return (reply.body as { items: { systemEvent: string }[] }).items.map((m) => m.systemEvent);
  };
  const offerTo = async (giver: Enrolled, receiver: Enrolled, taskId: string) => {
    const reply = await call(giver, "POST", "/relay/v1/chat/handoffs", {
      taskId,
      to: { id: (await meOf(receiver)).me.id, login: receiver.login },
      note: { goal: "Upload", done: "Built", next: "Review" },
      key: randomText(6),
    });
    expectSchema("Handoff", reply.body);
    expect(reply.body).toMatchObject({ state: "offered" });
    return reply.body as { id: string; threadRootId?: string };
  };

  // README, "System lines". Pending relay slice CR7, "system line detail": until then a relay sends no
  // detail, and calls an ended outside collaborator's line something else.
  const CR7 = "(pending relay slice CR7, system line detail)";
  const refOf = async (machine: Enrolled) => ({
    id: (await meOf(machine)).me.id,
    login: machine.login,
  });
  type Line = { id: string; systemEvent?: string; detail?: Record<string, unknown>; text: string };
  /** The thread's system lines. A stall line comes and goes with the clock, so a case asks for it by name. */
  const systemLines = async (machine: Enrolled, rootId: string, stalls = false) => {
    const reply = await call(machine, "GET", "/relay/v1/chat/threads/" + rootId + "?limit=100");
    expectSchema("ChatThread", reply.body);
    return (reply.body as { items: Line[] }).items.filter(
      (m) => m.systemEvent && (stalls || m.systemEvent !== "handoff_stalled"),
    );
  };
  const facts = (rows: Line[]) => rows.map((m) => [m.systemEvent, m.detail]);
  const decide = async (machine: Enrolled, id: string, action: string, body: object = {}) => {
    const reply = await call(machine, "POST", "/relay/v1/chat/handoffs/" + id + "/" + action, body);
    expectSchema("Handoff", reply.body);
  };

  it.skipIf(external)(`gives every task and hand-off line its facts ${CR7}`, async (context) => {
    const world = await taskDiscussion(await boardChannel(context));
    const { room, member, taskId, title, path, threadRootId, tracker } = world;
    const receiver = await enrol();
    await seat(room, receiver);
    const giver = await refOf(member),
      taker = await refOf(receiver);
    expect((await call(member, "GET", path + "threads/" + threadRootId)).body).toMatchObject({
      root: { systemEvent: "task_linked", detail: { actor: giver, title } },
    });
    await tracker("claim: " + member.login + "/hub", true);

    const declined = await offerTo(member, receiver, taskId);
    await decide(receiver, declined.id, "decline", { reason: "No time this week." });
    const withdrawn = await offerTo(member, receiver, taskId);
    await decide(member, withdrawn.id, "withdraw", { reason: "Wrong person." });
    const done = await offerTo(member, receiver, taskId);
    await decide(receiver, done.id, "accept");
    await tracker("release: handing_over", false);
    await client.control("/board/tracker", {
      taskId,
      comments: [{ author: receiver.login, body: "claim: " + receiver.login + "/hub" }],
      assignees: [receiver.login],
      labels: ["claimed"],
    });
    await systemLines(member, threadRootId);
    const voided = await offerTo(receiver, member, taskId);
    await client.control("/board/tracker", {
      taskId,
      comments: [{ author: receiver.login, body: "release: done" }],
      assignees: [],
      labels: [],
    });

    const offered = (id: string, from: object, to: object) => [
      "handoff_offered",
      { actor: from, to, handoffId: id, state: "offered" },
    ];
    expect(facts(await systemLines(member, threadRootId))).toEqual([
      ["lease_taken", { actor: giver }],
      offered(declined.id, giver, taker),
      [
        "handoff_declined",
        { actor: taker, handoffId: declined.id, state: "declined", reason: "No time this week." },
      ],
      offered(withdrawn.id, giver, taker),
      [
        "handoff_closed",
        { actor: giver, handoffId: withdrawn.id, state: "withdrawn", reason: "Wrong person." },
      ],
      offered(done.id, giver, taker),
      ["handoff_accepted", { actor: taker, handoffId: done.id, state: "accepted" }],
      ["lease_handed_over", { actor: giver, reason: "handing_over" }],
      ["lease_taken", { actor: taker }],
      // Whoever holds the task once the hand-off closes.
      ["handoff_closed", { actor: taker, handoffId: done.id, state: "closed" }],
      offered(voided.id, taker, giver),
      ["lease_released", { actor: taker, reason: "done" }],
      // The relay ended this one, so it names nobody.
      ["handoff_closed", { handoffId: voided.id, state: "void" }],
    ]);
  });

  it.skipIf(external)(
    `writes one line for each step a hand-off waits too long on ${CR7}`,
    async (context) => {
      const world = await taskDiscussion(await boardChannel(context));
      const { room, member, taskId, threadRootId, tracker } = world;
      const receiver = await enrol();
      await seat(room, receiver);
      await tracker("claim: " + member.login + "/hub", true);
      const offer = await offerTo(member, receiver, taskId);
      await decide(receiver, offer.id, "accept");
      const stalls = async () =>
        (await systemLines(member, threadRootId, true))
          .filter((m) => m.systemEvent === "handoff_stalled")
          .map((m) => m.detail);
      const waiting = async (actor: object) => ({ actor, handoffId: offer.id, state: "accepted" });
      const first = await waiting(await refOf(member));
      const wait = { timeout: 5000 };
      await expect.poll(stalls, wait).toEqual([first]);
      // Reading again writes no second line for the same step.
      expect(await stalls()).toEqual([first]);
      await tracker("release: handing_over", false);
      await expect.poll(stalls, wait).toEqual([first, await waiting(await refOf(receiver))]);
    },
  );

  it.skipIf(external)(`gives every line about an ask its facts ${CR7}`, async () => {
    const t = await sharedAskThread();
    const ask = async (question: string) => {
      const reply = await call(t.asker, "POST", t.chat + "asks", {
        ...t.newAsk,
        question,
        key: randomText(6),
      });
      expectSchema("ChatAsk", reply.body);
      return reply.body as { id: string; state: string };
    };
    const act = async (id: string, action: string, body: object) => {
      const reply = await call(t.answerer, "POST", t.chat + "asks/" + id + "/" + action, body);
      expectSchema("ChatAsk", reply.body);
    };
    const owner = t.to.owner,
      agent = { id: t.to.id, handle: t.answerer.login + "/reader", ownerLogin: t.answerer.login };

    const answered = await ask("Which file?");
    await act(answered.id, "decision", { allow: "once" });
    await act(answered.id, "answer", { asHandle: t.to.id, text: "upload.ts" });
    const refused = await ask("Which branch?");
    await act(refused.id, "decision", { decline: true, reason: "Ask me after the release." });
    const allowed = await ask("Which test?");
    await act(allowed.id, "decision", { allow: "always" });
    const byRule = await ask("Which line?");
    expect(byRule.state).toBe("open");
    const queued = await call(
      t.answerer,
      "GET",
      t.chat + "deliveries?limit=100&asHandle=" + t.to.id,
    );
    const delivery = (
      queued.body as { items: { id: string; message: { ask?: { id: string } } }[] }
    ).items.find((d) => d.message.ask?.id === byRule.id)!;
    expect(
      (
        await call(t.answerer, "POST", t.chat + "deliveries/" + delivery.id + "/refuse", {
          asHandle: t.to.id,
          reason: "thread_gone",
        })
      ).status,
    ).toBe(200);

    expect(facts(await systemLines(t.asker, t.threadRootId))).toEqual([
      ["ask_updated", { actor: owner, askId: answered.id, state: "open" }],
      ["ask_updated", { actor: agent, askId: answered.id, state: "answered" }],
      [
        "ask_updated",
        { actor: owner, askId: refused.id, state: "declined", reason: "Ask me after the release." },
      ],
      ["ask_updated", { actor: owner, askId: allowed.id, state: "open" }],
      ["ask_auto_accepted", { actor: owner, askId: byRule.id, byRule: true }],
      ["not_delivered", { actor: agent, askId: byRule.id }],
      // The relay ended it, so it names nobody.
      ["ask_updated", { askId: byRule.id, state: "unanswered", reason: "not_delivered" }],
    ]);
  });

  it.skipIf(external)(
    `keeps a hidden ask's id and reason out of the lines about it ${CR7}`,
    async (context) => {
      const mapping = await boardChannel(context);
      const task = await seedTask(mapping.board);
      const t = await sharedAskThread();
      const created = await call(t.asker, "POST", t.chat + "asks", {
        ...t.newAsk,
        taskRef: task.taskId,
      });
      expectSchema("ChatAsk", created.body);
      const askId = (created.body as { id: string }).id;
      const secret = "Not before " + task.title + " ships.";
      const declined = await call(t.answerer, "POST", t.chat + "asks/" + askId + "/decision", {
        decline: true,
        reason: secret,
      });
      expectSchema("ChatAsk", declined.body);
      const reader = await restricted();
      expect(
        (
          await call(
            t.asker,
            "PUT",
            t.chat + "conversations/" + t.conversationId + "/members/" + (await meOf(reader)).me.id,
          )
        ).status,
      ).toBe(200);

      expect(facts(await systemLines(t.asker, t.threadRootId))).toEqual([
        ["ask_updated", { actor: t.to.owner, askId, state: "declined", reason: secret }],
      ]);
      expect(facts(await systemLines(reader, t.threadRootId))).toEqual([
        ["ask_updated", { actor: t.to.owner, state: "declined" }],
      ]);
      const thread = await call(reader, "GET", t.chat + "threads/" + t.threadRootId);
      tellsNothing(thread, [task]);
      expect(JSON.stringify(thread.body)).not.toContain(askId);
      // The change feed, read to its end, hides the same.
      let after = 0,
        heard = 0;
      for (;;) {
        const reply = await call(reader, "GET", t.chat + "changes?limit=100&after=" + after);
        expectSchema("ChatChanges", reply.body);
        tellsNothing(reply, [task]);
        expect(JSON.stringify(reply.body)).not.toContain(askId);
        const page = reply.body as { items: object[]; nextSeq: number };
        heard += JSON.stringify(page.items).split('"ask_updated"').length - 1;
        after = page.nextSeq;
        if (page.items.length < 100) break;
      }
      expect(heard).toBeGreaterThan(0);
    },
  );

  it.skipIf(external)(
    `gives channel lines their facts, and a deleted line keeps none ${CR7}`,
    async () => {
      const owner = await enrol(),
        admin = await enrol(),
        path = "/relay/v1/chat/conversations";
      const create = async (template: string) => {
        const reply = await call(owner, "POST", path, {
          kind: "channel",
          template,
          name: "lines-" + randomText(5),
        });
        expectSchema("ChatConversation", reply.body);
        return reply.body as { id: string; access: object };
      };
      const written = async (channelId: string) => {
        const reply = await call(owner, "GET", path + "/" + channelId + "/messages?limit=100");
        expectSchema("ChatMessages", reply.body);
        return (reply.body as { items: Line[] }).items
          .filter((m) => m.systemEvent)
          .toSorted((a, b) => Number(a.text > b.text) - Number(a.text < b.text));
      };

      const quiet = await create("private");
      const joined = await call(
        admin,
        "PUT",
        path + "/" + quiet.id + "/members/" + (await meOf(admin)).me.id,
      );
      expect(joined.status, JSON.stringify(joined.body)).toBe(200);
      const [line] = await written(quiet.id);
      expect(facts([line!])).toEqual([["member_joined", { actor: await refOf(admin) }]]);
      const deleted = await call(admin, "DELETE", "/relay/v1/chat/messages/" + line!.id);
      expectSchema("ChatMessage", deleted.body);
      expect(deleted.body).toMatchObject({ deleted: true, text: "" });
      expect(deleted.body).not.toHaveProperty("detail");

      const outside = async () => {
        const guest = await enrol({ admission: "outside" });
        return { guest, ref: await refOf(guest) };
      };
      const open = await create("community");
      const add = async (channelId: string, id: string) =>
        expect((await call(owner, "PUT", path + "/" + channelId + "/members/" + id)).status).toBe(
          200,
        );
      const gone = await outside();
      await add(open.id, gone.ref.id);
      await client.control("/outside/check", {
        login: gone.guest.login,
        reason: "outside_grant_lost",
      });
      expect(facts(await written(open.id))).toEqual([
        ["outside_access_ended", { actor: gone.ref }],
      ]);
      const shut = await create("community");
      await add(shut.id, (await outside()).ref.id);
      const closed = await call(owner, "PATCH", path + "/" + shut.id, {
        access: { ...shut.access, outsiders: "none" },
      });
      expect(closed.status, JSON.stringify(closed.body)).toBe(200);
      expect(facts(await written(shut.id))).toEqual([
        ["outside_access_closed", { actor: await refOf(owner), count: 1 }],
      ]);
    },
  );

  it("opens and links no thread while any reader of the channel cannot see the task", async (context) => {
    const mapping = await boardChannel(context);
    const { room, member, taskId, path, open, say } = await taskWorld(mapping);
    const outsideTheTask = await restricted();
    await seat(room, outsideTheTask);
    try {
      const root = await say(room.id);
      expectError(await open(), 404, "not_found");
      expectError(
        await call(member, "PUT", path + "threads/" + root + "/task", { taskRef: taskId }),
        404,
        "not_found",
      );
      expect(await mentionsTask(member, room.id, taskId)).toBe(false);
    } finally {
      await seat(room, outsideTheTask, "DELETE");
    }
    expectSchema("ChatThreadLocation", (await open()).body);
  });

  it("stops using a task's thread, and writes no line there, while a reader cannot see the task", async (context) => {
    const mapping = await boardChannel(context);
    const { room, member, taskId, open, location, threadRootId, tracker } =
      await taskDiscussion(mapping);
    const receiver = await enrol();
    await seat(room, receiver);
    const later = await restricted();
    await seat(room, later);
    try {
      expectError(await open(), 404, "not_found");
      await tracker("claim: " + member.login + "/hub", true);
      expect((await offerTo(member, receiver, taskId)).threadRootId).toBeUndefined();
      expect(await lines(member, threadRootId)).toEqual([]);
    } finally {
      await seat(room, later, "DELETE");
    }
    // The same thread goes on, and the lines left out are not made up.
    expect((await open()).body).toEqual(location.body);
    await tracker("release: done", false);
    const written = await lines(member, threadRootId);
    expect(written).toContain("lease_released");
    expect(written).not.toContain("lease_taken");
    expect(written).not.toContain("handoff_offered");
  });

  it("sends a hand-off without a thread when the receiver cannot read the task's thread", async (context) => {
    const mapping = await boardChannel(context);
    const { member, taskId, threadRootId, tracker } = await taskDiscussion(mapping);
    const receiver = await enrol();
    context.skip(
      (await call(receiver, "GET", "/relay/v1/chat/threads/" + threadRootId)).status === 200,
      "every member reads this relay's board channel",
    );
    await tracker("claim: " + member.login + "/hub", true);
    expect((await offerTo(member, receiver, taskId)).threadRootId).toBeUndefined();
    // The thread is still safe, so the task's line goes there.
    expect(await lines(member, threadRootId)).toEqual(["lease_taken", "handoff_offered"]);
  });

  it("tells a caller whose role hides a task nothing about its thread", async (context) => {
    const mapping = await boardChannel(context);
    const { open } = await taskDiscussion(mapping);
    expectError(await open(await restricted()), 404, "not_found");
  });

  it("links a thread only in the board's channel, and never a DM", async (context) => {
    const mapping = await boardChannel(context);
    const { member, taskId, path, say } = await taskWorld(mapping);
    const link = (root: string) =>
      call(member, "PUT", path + "threads/" + root + "/task", { taskRef: taskId });
    const dm = await call(member, "POST", path + "conversations", {
      kind: "dm",
      members: [(await meOf(await enrol())).me.id],
    });
    expectError(await link(await say((dm.body as { id: string }).id)), 400, "malformed");
    const elsewhere = await call(member, "POST", path + "conversations", {
      kind: "channel",
      name: "elsewhere-" + randomText(5),
      template: "private",
    });
    expectError(await link(await say((elsewhere.body as { id: string }).id)), 403, "forbidden");
  });

  it("writes no lease line into an archived channel, and makes none up when it returns", async (context) => {
    const mapping = await boardChannel(context);
    const { room, member, path, open, location, threadRootId, tracker } =
      await taskDiscussion(mapping);
    const thread = path + "threads/" + threadRootId;
    const archive = async (archived: boolean) => {
      const reply = await call(room.owner, "PATCH", path + "conversations/" + room.id, {
        archived,
      });
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    };
    await archive(true);
    try {
      await tracker("claim: " + member.login + "/hub", true);
      // The link stays, but an archived thread is neither returned nor unlinked.
      expectError(await open(), 403, "forbidden");
      expectError(await call(member, "DELETE", thread + "/task"), 403, "forbidden");
    } finally {
      await archive(false);
    }
    expect((await open()).body).toEqual(location.body);
    await tracker("release: done", false);
    expect(await lines(member, threadRootId)).toEqual(["lease_released"]);
  });

  /** The caller may read what the reply holds, and nothing in it tells of these tasks. */
  const tellsNothing = (reply: Reply, tasks: { taskId: string; title: string }[]) => {
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    const body = JSON.stringify(reply.body);
    for (const { taskId, title } of tasks) {
      expect(body).not.toContain(taskId);
      expect(body).not.toContain(title);
    }
  };
  type Row = {
    id: string;
    seq: number;
    text: string;
    taskRef?: string;
    replyCount: number;
    lastReplyAt?: string;
    deleted: boolean;
    author: { kind: string; id?: string };
  };
  /** Every root the caller can list, newest first, read in pages of the given size. */
  const roots = async (machine: Enrolled, conversationId: string, limit = 100) => {
    const rows: Row[] = [];
    let cursor: string | null = null;
    do {
      const reply = await call(
        machine,
        "GET",
        "/relay/v1/chat/conversations/" +
          conversationId +
          "/messages?limit=" +
          limit +
          (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
      );
      expectSchema("ChatMessages", reply.body);
      const page = reply.body as { items: Row[]; nextCursor: string | null };
      // A hidden message takes no place in a page.
      if (page.nextCursor) expect(page.items).toHaveLength(limit);
      rows.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return rows;
  };
  /** The caller's unread count and last position are those of the roots they can list. */
  const expectOwnCounts = async (machine: Enrolled, conversationId: string) => {
    const rows = await roots(machine, conversationId);
    const myId = (await meOf(machine)).me.id;
    const listed = await call(machine, "GET", "/relay/v1/chat/conversations?limit=100");
    let page = listed.body as {
      items: { id: string; lastSeq: number; me: { readSeq: number; unread: number } }[];
      nextCursor: string | null;
    };
    while (!page.items.some((c) => c.id === conversationId) && page.nextCursor)
      page = (
        await call(
          machine,
          "GET",
          "/relay/v1/chat/conversations?limit=100&cursor=" + encodeURIComponent(page.nextCursor),
        )
      ).body as typeof page;
    const view = page.items.find((c) => c.id === conversationId)!;
    expect(view.lastSeq).toBe(Math.max(...rows.map((m) => m.seq)));
    expect(view.me.unread).toBe(
      rows.filter((m) => !m.deleted && m.seq > view.me.readSeq && m.author.id !== myId).length,
    );
    return view;
  };
  /** A role that sees no board, given to a member who saw every task. */
  const hideEveryBoard = async (founder: Enrolled, reader: Enrolled) => {
    const id = "blind_" + randomText(5);
    const role = await call(founder, "PUT", "/relay/v1/roles/" + id, {
      name: "No boards",
      forOutside: false,
      permissions: {
        // The person can still ask and answer, so a refusal is about the work and not the role.
        "agents.ask": true,
        "channels.seePublic": true,
        "dm.start": "anyone",
        "agents.mention": true,
        "scope.people": "all",
        "scope.boards": [],
      },
    });
    expectSchema("RoleDetail", role.body);
    const reply = await call(
      founder,
      "PUT",
      "/relay/v1/staff/" + (await meOf(reader)).me.id + "/role",
      { roleId: id },
    );
    expect(reply.status, JSON.stringify(reply.body)).toBe(204);
  };

  it("hides task lines, titles and counts from a reader whose current role cannot see the task", async (context) => {
    const mapping = await boardChannel(context);
    const room = await taskRoom(mapping.channel),
      member = await enrol(),
      // Sees every task until the role changes below.
      demoted = await enrol();
    await seat(room, member);
    await seat(room, demoted);
    const tasks = await seedTasks(mapping.board, 2);
    const [opened, chipped] = tasks;
    const path = "/relay/v1/chat/";
    const post = async (body: object) => {
      const reply = await call(member, "POST", path + "messages", {
        conversationId: room.id,
        key: randomText(8),
        ...body,
      });
      expectSchema("ChatMessage", reply.body);
      return reply.body as Row;
    };
    const mine = await post({ text: "A thread of my own" });
    expect(
      (
        await call(member, "PUT", path + "threads/" + mine.id + "/task", {
          taskRef: chipped!.taskId,
        })
      ).status,
    ).toBe(200);
    const open = await call(member, "PUT", path + "tasks/" + opened!.taskId + "/thread");
    expectSchema("ChatThreadLocation", open.body);
    const taskRoot = (open.body as { threadRootId: string }).threadRootId;
    await post({ text: "Said under the task", threadRootId: taskRoot });
    await post({ text: "Said under my thread", threadRootId: mine.id });
    // A lease line in the member's own thread, which a hidden reader does not get.
    await client.control("/board/tracker", {
      taskId: chipped!.taskId,
      comments: [{ author: member.login, body: "claim: " + member.login + "/hub" }],
      assignees: [member.login],
      labels: ["claimed"],
    });
    expect(await lines(demoted, mine.id)).toContain("lease_taken");
    expect((await call(demoted, "GET", path + "threads/" + taskRoot)).status).toBe(200);
    const sighted = (await roots(member, room.id)).find((m) => m.id === mine.id)!;
    expect(sighted).toMatchObject({ taskRef: chipped!.taskId, replyCount: 2 });
    await expectOwnCounts(member, room.id);

    const founder = await enrol(),
      joinedLater = await restricted();
    await seat(room, joinedLater);
    try {
      await hideEveryBoard(founder, demoted);
      for (const reader of [demoted, joinedLater]) {
        const rows = await roots(reader, room.id, 2);
        expect(rows.map((m) => m.id)).not.toContain(taskRoot);
        const seen = rows.find((m) => m.id === mine.id)!;
        expect(seen).not.toHaveProperty("taskRef");
        expect(seen).toMatchObject({ replyCount: 1 });
        const thread = await call(reader, "GET", path + "threads/" + mine.id);
        expectSchema("ChatThread", thread.body);
        expect(thread.body).toMatchObject({
          root: { replyCount: 1 },
          items: [{ text: "Said under my thread" }],
        });
        expect(seen.lastReplyAt).toBe(
          (thread.body as { items: { createdAt: string }[] }).items[0]!.createdAt,
        );
        tellsNothing(thread, tasks);
        tellsNothing(
          await call(reader, "GET", path + "conversations/" + room.id + "/messages?limit=100"),
          tasks,
        );
        await expectOwnCounts(reader, room.id);
        // The task's own thread answers like one that does not exist.
        expectError(await call(reader, "GET", path + "threads/" + taskRoot), 404, "not_found");
        expectError(
          await call(
            reader,
            "GET",
            path + "conversations/" + room.id + "/messages?around=" + taskRoot,
          ),
          404,
          "not_found",
        );
        expectError(
          await call(reader, "POST", path + "messages", {
            conversationId: room.id,
            threadRootId: taskRoot,
            text: "Into a hidden thread",
            key: randomText(8),
          }),
          404,
          "not_found",
        );
        expectError(
          await call(reader, "PUT", path + "messages/" + taskRoot + "/reactions/%F0%9F%91%8D"),
          404,
          "not_found",
        );
      }
    } finally {
      await seat(room, joinedLater, "DELETE");
      await seat(room, demoted, "DELETE");
    }
    // A reader who may see the task keeps all of it.
    expect((await roots(member, room.id)).map((m) => m.id)).toContain(taskRoot);
  });

  it("keeps hidden task content out of changes, Needs, deliveries and the agent inbox", async (context) => {
    const mapping = await boardChannel(context);
    const room = await taskRoom(mapping.channel),
      member = await enrol();
    await seat(room, member);
    const tasks = await seedTasks(mapping.board, 1);
    const [task] = tasks;
    const path = "/relay/v1/chat/";
    // The feed is followed from here, so it holds only what this case writes.
    let after = 0;
    for (;;) {
      const page = (await call(member, "GET", path + "changes?limit=100&after=" + after)).body as {
        items: unknown[];
        nextSeq: number;
      };
      after = page.nextSeq;
      if (page.items.length < 100) break;
    }
    const open = await call(member, "PUT", path + "tasks/" + task!.taskId + "/thread");
    const taskRoot = (open.body as { threadRootId: string }).threadRootId;
    // The reader joins after the thread is there, and has an agent in the channel.
    const reader = await restricted();
    await seat(room, reader);
    try {
      const handle = "h_" + randomText(8);
      const registered = await call(reader, "PUT", path + "handles/" + handle, {
        threadRef: handle,
        name: "reader",
        provider: "codex",
        machineId: reader.machineId,
      });
      expectSchema("ChatHandle", registered.body);
      const added = await call(
        reader,
        "PUT",
        path + "conversations/" + room.id + "/members/" + handle,
      );
      expect(added.status, JSON.stringify(added.body)).toBe(200);
      const label = reader.login + "/reader";
      const mention = async (words: string, extra: object) => {
        const reply = await call(room.owner, "POST", path + "messages", {
          conversationId: room.id,
          key: randomText(8),
          text: "@" + reader.login + " @" + label + " " + words,
          ...extra,
        });
        expectSchema("ChatMessage", reply.body);
        return (reply.body as { id: string }).id;
      };
      const inside = await mention("inside the task thread", { threadRootId: taskRoot });
      const outside = await mention("outside it", { taskRef: task!.taskId });

      const changes = await call(reader, "GET", path + "changes?limit=100&after=" + after);
      expectSchema("ChatChanges", changes.body);
      tellsNothing(changes, tasks);
      expect(JSON.stringify(changes.body)).toContain(outside);
      expect(JSON.stringify(changes.body)).not.toContain(inside);
      expect(JSON.stringify(changes.body)).not.toContain(taskRoot);
      expect(
        JSON.stringify((await call(member, "GET", path + "changes?limit=100&after=" + after)).body),
      ).toContain(inside);

      const needs = await call(reader, "GET", "/relay/v1/needs?limit=100");
      tellsNothing(needs, tasks);
      expect(JSON.stringify(needs.body)).toContain(outside);
      expect(JSON.stringify(needs.body)).not.toContain(inside);

      const deliveries = await call(
        reader,
        "GET",
        path + "deliveries?limit=100&asHandle=" + handle,
      );
      expectSchema("ChatDeliveries", deliveries.body);
      tellsNothing(deliveries, tasks);
      expect(
        (deliveries.body as { items: { messageId: string }[] }).items.map((d) => d.messageId),
      ).toEqual([outside]);

      // Held in the inbox instead of waking: the agent's batch hides the same.
      const settings = (await call(reader, "GET", path + "me/settings")).body as object;
      expect(
        (await call(reader, "PUT", path + "me/settings", { ...settings, agentsPaused: true }))
          .status,
      ).toBe(200);
      const inbox = await call(reader, "POST", path + "inbox", { asHandle: handle });
      expectSchema("ChatDeliveries", inbox.body);
      tellsNothing(inbox, tasks);
      expect(
        (inbox.body as { items: { messageId: string }[] }).items.map((d) => d.messageId),
      ).toEqual([outside]);
    } finally {
      await seat(room, reader, "DELETE");
    }
  });

  it("keeps a task line hidden after it loses its chip, and keeps no chip on a deleted message", async (context) => {
    const world = await taskDiscussion(await boardChannel(context));
    const { room, member, taskId, title, path, say, threadRootId, tracker } = world;
    const receiver = await enrol();
    await seat(room, receiver);
    await tracker("claim: " + member.login + "/hub", true);
    // A thread the offer names gets the hand-off's lines with no chip.
    const named = await say(room.id);
    const offer = await call(member, "POST", path + "handoffs", {
      taskId,
      to: { id: (await meOf(receiver)).me.id, login: receiver.login },
      note: { goal: "Upload", done: "Built", next: "Review" },
      threadRootId: named,
      key: "named",
    });
    expectSchema("Handoff", offer.body);
    const line = await call(member, "GET", path + "threads/" + named);
    expect(line.body).toMatchObject({ items: [{ systemEvent: "handoff_offered" }] });
    expect((line.body as { items: object[] }).items[0]).not.toHaveProperty("taskRef");

    const chipped = await call(member, "POST", path + "messages", {
      conversationId: room.id,
      text: "Soon gone",
      taskRef: taskId,
      key: randomText(6),
    });
    expectSchema("ChatMessage", chipped.body);
    const deleted = await call(
      member,
      "DELETE",
      path + "messages/" + (chipped.body as { id: string }).id,
    );
    expect(deleted.body).toMatchObject({ deleted: true });
    expect(deleted.body).not.toHaveProperty("taskRef");
    // Unlinking takes the chip off the task's first message, which still holds its title.
    expect((await call(member, "DELETE", path + "threads/" + threadRootId + "/task")).status).toBe(
      204,
    );
    expect((await call(member, "GET", path + "threads/" + threadRootId)).body).toMatchObject({
      root: { text: title },
    });

    const reader = await restricted();
    await seat(room, reader);
    try {
      expectError(await call(reader, "GET", path + "threads/" + threadRootId), 404, "not_found");
      expect(await lines(reader, named)).toEqual([]);
      const listed = await call(
        reader,
        "GET",
        path + "conversations/" + room.id + "/messages?limit=100",
      );
      tellsNothing(listed, [{ taskId, title }]);
      expect(
        (listed.body as { items: { id: string; replyCount: number }[] }).items.find(
          (m) => m.id === named,
        ),
      ).toMatchObject({ replyCount: 0 });
    } finally {
      await seat(room, reader, "DELETE");
    }
  });

  // Pending relay slice CR6: until then a relay takes `asHandle` on deliveries, not on thread reads,
  // and has no search.
  it.skipIf(external)(
    "gives an agent its owner's sight of a task thread, and search none of it (pending relay slice CR6, agent reads + progress)",
    async (context) => {
      const { room, member, taskId, threadRootId, path } = await taskDiscussion(
        await boardChannel(context),
      );
      const needle = "needle" + randomText(6);
      await call(member, "POST", path + "messages", {
        conversationId: room.id,
        threadRootId,
        text: needle,
        key: needle,
      });
      expect((await call(member, "GET", path + "search?q=" + needle)).body).toMatchObject({
        items: [{ threadRootId }],
      });
      const reader = await restricted(),
        handle = "h_" + randomText(8);
      await seat(room, reader);
      try {
        expect((await call(reader, "GET", path + "search?q=" + needle)).body).toMatchObject({
          items: [],
        });
        expectSchema(
          "ChatHandle",
          (
            await call(reader, "PUT", path + "handles/" + handle, {
              threadRef: handle,
              name: "reader",
              provider: "codex",
              machineId: reader.machineId,
            })
          ).body,
        );
        await call(reader, "PUT", path + "conversations/" + room.id + "/members/" + handle);
        const asAgent = "?limit=100&asHandle=" + handle;
        expectError(
          await call(reader, "GET", path + "threads/" + threadRootId + asAgent),
          404,
          "not_found",
        );
        tellsNothing(
          await call(reader, "GET", path + "conversations/" + room.id + "/messages" + asAgent),
          [{ taskId, title: "Secret upload" }],
        );
      } finally {
        await seat(room, reader, "DELETE");
      }
    },
  );

  it("sends only the position of a live event about task content, and no alert under a task line", async (context) => {
    const mapping = await boardChannel(context);
    const { room, member, taskId, path, open } = await taskWorld(mapping);
    const listener = await enrol();
    await seat(room, listener);
    const events = await openEvents(listener);
    try {
      const location = await open();
      expectSchema("ChatThreadLocation", location.body);
      const taskRoot = (location.body as { threadRootId: string }).threadRootId;
      const rootSeq = (
        (await call(listener, "GET", path + "threads/" + taskRoot)).body as {
          root: { seq: number };
        }
      ).root.seq;
      const mention = async (words: string, extra: object) => {
        const reply = await call(member, "POST", path + "messages", {
          conversationId: room.id,
          key: randomText(8),
          text: "@" + listener.login + " " + words,
          ...extra,
        });
        expectSchema("ChatMessage", reply.body);
        return (reply.body as { seq: number }).seq;
      };
      const under = await mention("under the task line", { threadRootId: taskRoot });
      const chip = await mention("with a chip", { taskRef: taskId });
      const plain = await mention("plain", {});
      const heard = new Map<number, { change?: unknown; notice?: unknown }>();
      while (!heard.has(plain)) {
        const event = await nextEvent(events);
        if (event.event !== "chat.changed") continue;
        const data = event.data as { seq: number; change?: unknown; notice?: unknown };
        heard.set(data.seq, data);
      }
      // Also for a listener who may see the task.
      expect(heard.get(rootSeq)).toEqual({ seq: rootSeq });
      expect(heard.get(under)).toEqual({ seq: under });
      // A chip alone alerts as usual: the alert has no chip.
      expect(Object.keys(heard.get(chip)!).toSorted()).toEqual(["notice", "seq"]);
      expect(JSON.stringify(heard.get(chip))).not.toContain(taskId);
      expect(heard.get(plain)).toHaveProperty("change");
      expect(heard.get(plain)).toHaveProperty("notice");

      // A thread's first message with task lines under it: its reply count and time include them.
      const own = async (text: string) => {
        const reply = await call(member, "POST", path + "messages", {
          conversationId: room.id,
          text,
          key: randomText(8),
        });
        expectSchema("ChatMessage", reply.body);
        return reply.body as { id: string; seq: number };
      };
      const mine = await own("Mine"),
        other = await own("Other");
      expect((await call(member, "DELETE", path + "threads/" + taskRoot + "/task")).status).toBe(
        204,
      );
      expect(
        (await call(member, "PUT", path + "threads/" + mine.id + "/task", { taskRef: taskId }))
          .status,
      ).toBe(200);
      await client.control("/board/tracker", {
        taskId,
        comments: [{ author: member.login, body: "claim: " + member.login + "/hub" }],
        assignees: [member.login],
        labels: ["claimed"],
      });
      expect(await lines(member, mine.id)).toEqual(["lease_taken"]);
      // Without its chip, only the task line under it makes the thread's first message task content.
      expect((await call(member, "DELETE", path + "threads/" + mine.id + "/task")).status).toBe(
        204,
      );
      /** The live events up to a plain post made after the action. */
      const during = async (action: () => Promise<unknown>) => {
        const start = (await own("Start")).seq;
        await action();
        const end = (await own("End")).seq;
        const between: { seq: number; change?: unknown }[] = [];
        for (let after = false; ;) {
          const event = await nextEvent(events);
          if (event.event !== "chat.changed") continue;
          const data = event.data as { seq: number; change?: unknown };
          if (data.seq === end) return between;
          if (after) between.push(data);
          after ||= data.seq === start;
        }
      };
      const edit = (id: string) => () =>
        call(member, "PATCH", path + "messages/" + id, { text: "Edited" });
      const hiddenCount = await during(edit(mine.id));
      expect(hiddenCount).toEqual([{ seq: hiddenCount[0]?.seq }]);
      expect(await during(edit(other.id))).toEqual([
        expect.objectContaining({ change: expect.anything() }),
      ]);
    } finally {
      await events.cancel();
    }
  });

  it("names a board's channel only to who can read it or sees it in the directory", async (context) => {
    const mapping = await boardChannel(context);
    const room = await taskRoom(mapping.channel),
      // A founder outside the channel sees it in the directory. Staff do not.
      directoryAdmin = await enrol(),
      reader = await enrol({ role: "staff" });
    const entry = async (machine: Enrolled) =>
      (await meOf(machine)).chat?.boards?.find((b) => b.board === mapping.board);
    const hidden = { board: mapping.board, channel: "", private: true };
    const expectNamed = async (machine: Enrolled) => {
      const named = await entry(machine);
      expect(named).toMatchObject(mapping);
      // Absent means false.
      expect(named?.private ?? false).toBe(false);
    };
    const version = async () =>
      (
        (await call(reader, "POST", "/relay/v1/facts", factsFor(reader))).body as {
          capabilitiesVersion: string;
        }
      ).capabilitiesVersion;
    expect(await entry(reader)).toEqual(hidden);
    await expectNamed(directoryAdmin);
    const before = await version();
    await seat(room, reader);
    try {
      await expectNamed(reader);
      // The Hub rereads capabilities when this changes.
      expect(await version()).not.toBe(before);
    } finally {
      await seat(room, reader, "DELETE");
    }
    expect(await entry(reader)).toEqual(hidden);

    // A public channel: staff need `seePublic`, and an outsider needs it listed to them.
    const roleId = "unlisted_" + randomText(5);
    expectSchema(
      "RoleDetail",
      (
        await call(directoryAdmin, "PUT", "/relay/v1/roles/" + roleId, {
          name: "No public channels",
          forOutside: false,
          permissions: { "dm.start": "anyone", "scope.people": "all", "scope.boards": "all" },
        })
      ).body,
    );
    const unlisted = await enrol({ role: roleId });
    // An outsider is shown the board by a task of a repository granted to them, named by its project key.
    const appKey =
      "sha256:" +
      NodeCrypto.createHash("sha256")
        .update("github.com/" + taskRepo)
        .digest("hex");
    await client.control("/board/seed", {
      tasks: [
        {
          id: "t_" + randomText(6),
          title: "Granted work",
          board: mapping.board,
          projectKey: appKey,
        },
      ],
    });
    const outsider = await enrol({ admission: "outside", repoKeys: [appKey] });
    const rooms = (await allConversations(room.owner)) as {
      id: string;
      access?: Record<string, unknown>;
    }[];
    const access = rooms.find((c) => c.id === room.id)!.access!;
    const open = async (outsiders: "none" | "listed") => {
      const reply = await call(room.owner, "PATCH", "/relay/v1/chat/conversations/" + room.id, {
        access: { ...access, visibility: "public", join: "open", outsiders },
      });
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    };
    try {
      await open("none");
      await expectNamed(reader);
      expect(await entry(unlisted)).toEqual(hidden);
      expect(await entry(outsider)).toEqual(hidden);
      await open("listed");
      await expectNamed(outsider);
      expect(await entry(unlisted)).toEqual(hidden);
    } finally {
      const restored = await call(room.owner, "PATCH", "/relay/v1/chat/conversations/" + room.id, {
        access,
      });
      expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    }
  });

  it("moves a task to its board's new channel at the next open or link, archived or not", async (context) => {
    const mapping = await boardChannel(context);
    const { room, member, taskId, path, open, say, location, threadRootId, tracker } =
      await taskDiscussion(mapping);
    const patched = async (id: string, patch: object) => {
      const reply = await call(room.owner, "PATCH", path + "conversations/" + id, patch);
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    };
    // The mapping names a channel, so renaming the one that has the name remaps the board.
    const rename = (id: string) => patched(id, { name: "old-" + randomText(5) });
    const create = async () => {
      const created = await call(room.owner, "POST", path + "conversations", {
        kind: "channel",
        name: mapping.channel,
        template: "private",
      });
      expectSchema("ChatConversation", created.body);
      return {
        owner: room.owner,
        id: (created.body as { id: string }).id,
        name: mapping.channel,
      };
    };
    const unlink = async (rootId: string) =>
      expect((await call(member, "DELETE", path + "threads/" + rootId + "/task")).status).toBe(204);
    // The channel that has the mapped name now, which later cases use.
    let carrier: typeof room | undefined = room;
    try {
      // A new channel that cannot be used leaves the task where it was.
      await rename(room.id);
      expectError(await open(), 403, "forbidden");
      await patched(room.id, { name: mapping.channel });
      expect((await open()).body).toEqual(location.body);

      // The old channel stays open.
      await rename(room.id);
      carrier = undefined;
      const second = await create();
      carrier = second;
      await seat(second, member);
      const moved = await open();
      expectSchema("ChatThreadLocation", moved.body);
      expect(moved.body).toMatchObject({ conversationId: second.id });
      const secondRoot = (moved.body as { threadRootId: string }).threadRootId;
      expect(secondRoot).not.toBe(threadRootId);
      // The old thread stays as history, and unlinking it takes nothing from the new one.
      expect((await call(member, "GET", path + "threads/" + threadRootId)).body).toMatchObject({
        root: { systemEvent: "task_linked", taskRef: taskId },
      });
      await unlink(threadRootId);
      expect((await open()).body).toEqual(moved.body);
      await tracker("claim: " + member.login + "/hub", true);
      expect(await lines(member, secondRoot)).toEqual(["lease_taken"]);
      expect(await lines(member, threadRootId)).toEqual([]);

      // The old channel is archived, and the next call is a link.
      await rename(second.id);
      carrier = undefined;
      await patched(second.id, { archived: true });
      const third = await create();
      carrier = third;
      await seat(third, member);
      const root = await say(third.id);
      const linked = await call(member, "PUT", path + "threads/" + root + "/task", {
        taskRef: taskId,
      });
      expect(linked.body).toEqual({ conversationId: third.id, threadRootId: root });
      await patched(second.id, { archived: false });
      expect((await open()).body).toEqual(linked.body);
    } finally {
      if (carrier) taskRooms.set(client, carrier);
      else await patched(room.id, { name: mapping.channel });
    }
  });

  it.skipIf(external)(
    "counts only a change to the linked thread's own board as a remap",
    async () => {
      const boards = [
        { board: "platform", channel: "platform-talk" },
        { board: "ops", channel: "ops-talk" },
      ];
      await onOwnFake({ chat: { boards } }, async () => {
        const member = await enrol(),
          path = "/relay/v1/chat/";
        for (const { channel } of boards) {
          const created = await call(member, "POST", path + "conversations", {
            kind: "channel",
            name: channel,
            template: "private",
          });
          expectSchema("ChatConversation", created.body);
        }
        const taskId = "t_" + randomText(6);
        const showOn = (board: string) =>
          client.control("/board/seed", {
            tasks: [{ id: taskId, title: "Moved card", board, projectKey: taskRepo }],
          });
        const open = () => call(member, "PUT", path + "tasks/" + taskId + "/thread");
        await showOn("platform");
        const first = await open();
        expectSchema("ChatThreadLocation", first.body);
        // The card moves. Its first board still names the same channel, so nothing is remapped.
        await showOn("ops");
        expectError(await open(), 404, "not_found");
        await showOn("platform");
        expect((await open()).body).toEqual(first.body);
      });
    },
  );

  it("asks nobody in a task's thread that is hidden from them", async (context) => {
    const mapping = await boardChannel(context);
    const { room, member, path, threadRootId } = await taskDiscussion(mapping);
    const sighted = await enrol(),
      reader = await restricted();
    await seat(room, sighted);
    await seat(room, reader);
    try {
      const agent = async (owner: Enrolled, name: string) => {
        const id = "h_" + randomText(8);
        const registered = await call(owner, "PUT", path + "handles/" + id, {
          threadRef: id,
          name,
          provider: "codex",
          machineId: owner.machineId,
        });
        expectSchema("ChatHandle", registered.body);
        const added = await call(
          owner,
          "PUT",
          path + "conversations/" + room.id + "/members/" + id,
        );
        expect(added.status, JSON.stringify(added.body)).toBe(200);
        return id;
      };
      const from = await agent(member, "builder"),
        theirs = await agent(reader, "reader");
      const ask = (to: object, extra: object = {}) =>
        call(member, "POST", path + "asks", {
          to,
          question: "Which file?",
          asHandle: from,
          threadRootId,
          key: randomText(6),
          ...extra,
        });
      const readerId = (await meOf(reader)).me.id;
      for (const person of [readerId, reader.login])
        expectError(await ask({ kind: "person", person }), 404, "not_found");
      expectError(
        await ask({ kind: "agent", handle: theirs }, { doneWhen: "Name the file." }),
        404,
        "not_found",
      );
      const answered = await ask({ kind: "person", person: (await meOf(sighted)).me.id });
      expectSchema("ChatAsk", answered.body);
      // A home thread hidden from the asker is refused like one that does not exist.
      for (const home of [threadRootId, "m_" + randomText(6)])
        expectError(
          await call(reader, "POST", path + "asks", {
            to: { kind: "person", person: (await meOf(sighted)).me.id },
            question: "Which file?",
            asHandle: theirs,
            threadRootId: home,
            key: randomText(6),
          }),
          403,
          "forbidden",
        );
    } finally {
      await seat(room, reader, "DELETE");
      await seat(room, sighted, "DELETE");
    }
  });

  type SharedThread = Awaited<ReturnType<typeof sharedAskThread>>;
  /** One task with a pull request. A seed replaces the board, so both come from one call. */
  async function askedWork(t: SharedThread) {
    const taskId = "task_" + randomText(5),
      headSha = "a".repeat(40);
    await client.control("/board/seed", {
      tasks: [
        {
          id: taskId,
          title: "Secret upload",
          projectKey: taskRepo,
          prs: [{ number: 17, author: t.asker.login, headSha }],
        },
      ],
    });
    return { taskId, pr: { ...CODE_HOST, repo: taskRepo, number: 17, headSha } };
  }
  const askBody = (t: SharedThread, to: object, extra: object = {}) => ({
    to,
    question: "Question " + randomText(5),
    asHandle: t.from.id,
    threadRootId: t.threadRootId,
    key: randomText(8),
    ...extra,
  });
  const toPerson = async (machine: Enrolled) => ({
    kind: "person",
    person: (await meOf(machine)).me.id,
  });
  const toAgent = (t: SharedThread) => ({ kind: "agent", handle: t.to.id });
  const asked = async (t: SharedThread, body: object) => {
    const reply = await call(t.asker, "POST", t.chat + "asks", body);
    expectSchema("ChatAsk", reply.body);
    return reply.body as { id: string; question: string; state: string };
  };
  const listedAsks = async (machine: Enrolled, role: string) => {
    const reply = await call(machine, "GET", "/relay/v1/chat/asks?limit=100&role=" + role);
    expectSchema("ChatAsks", reply.body);
    return (reply.body as { items: { id: string; state: string }[] }).items;
  };
  /** The sequence a change feed has reached, to read only what follows. */
  const feedPosition = async (machine: Enrolled) => {
    for (let after = 0; ;) {
      const page = (await call(machine, "GET", "/relay/v1/chat/changes?limit=100&after=" + after))
        .body as { items: unknown[]; nextSeq: number };
      after = page.nextSeq;
      if (page.items.length < 100) return after;
    }
  };

  it("hides an ask that names work from whoever may not see that work now", async () => {
    const t = await sharedAskThread();
    const { taskId, pr } = await askedWork(t);
    const bystander = await restricted(),
      founder = await enrol();
    await call(
      bystander,
      "PUT",
      t.chat + "conversations/" + t.conversationId + "/members/" + (await meOf(bystander)).me.id,
    );
    const answererSince = await feedPosition(t.answerer),
      bystanderSince = await feedPosition(bystander);
    const person = await toPerson(t.answerer);
    const named = await asked(t, askBody(t, person, { taskRef: taskId }));
    const forAgent = await asked(
      t,
      askBody(t, toAgent(t), { taskRef: taskId, doneWhen: "Name it." }),
    );
    const aboutPr = await asked(t, askBody(t, person, { pr }));
    const plain = await asked(t, askBody(t, person));
    const allowed = await call(t.answerer, "POST", t.chat + "asks/" + forAgent.id + "/decision", {
      allow: "once",
    });
    expectSchema("ChatAsk", allowed.body);
    // With no thread, the ask starts one in a DM, and a reply stays under it.
    const { threadRootId: _home, ...direct } = askBody(t, person, { taskRef: taskId });
    const inDm = await asked(t, direct);
    const dmRead = (
      (await call(t.answerer, "GET", "/relay/v1/needs?limit=100")).body as {
        items: { id: string; chatRead?: { conversationId: string; threadRootId: string } }[];
      }
    ).items.find((item) => item.id === inDm.id)!.chatRead!;
    const under = "Under the ask " + randomText(5);
    expectSchema(
      "ChatMessage",
      (
        await call(t.answerer, "POST", t.chat + "messages", {
          conversationId: dmRead.conversationId,
          threadRootId: dmRead.threadRootId,
          text: under,
          key: randomText(8),
        })
      ).body,
    );
    const hidden = [named, forAgent, aboutPr, inDm].map((a) => a.question);
    const secrets = [...hidden, under, taskId];
    const saysNothing = (reply: Reply) => {
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      for (const secret of secrets) expect(JSON.stringify(reply.body)).not.toContain(secret);
    };
    const delivered = async () => {
      const reply = await call(t.answerer, "GET", t.chat + "deliveries?limit=100");
      expectSchema("ChatDeliveries", reply.body);
      return reply;
    };
    expect(JSON.stringify((await delivered()).body)).toContain(forAgent.question);

    await hideEveryBoard(founder, t.answerer);
    for (const [reader, since] of [
      [t.answerer, answererSince],
      [bystander, bystanderSince],
    ] as const) {
      const thread = await call(reader, "GET", t.chat + "threads/" + t.threadRootId);
      saysNothing(thread);
      const read = thread.body as { root: { replyCount: number }; items: { text: string }[] };
      expect(read.root.replyCount).toBe(read.items.length);
      expect(read.items.map((m) => m.text)).toContain(plain.question);
      saysNothing(
        await call(
          reader,
          "GET",
          t.chat + "conversations/" + t.conversationId + "/messages?limit=100",
        ),
      );
      const changes = await call(reader, "GET", t.chat + "changes?limit=100&after=" + since);
      saysNothing(changes);
      expect(JSON.stringify(changes.body)).toContain(plain.question);
      saysNothing(await call(reader, "GET", "/relay/v1/needs?limit=100"));
    }
    expect((await listedAsks(t.answerer, "answerer")).map((a) => a.id)).toEqual([plain.id]);
    expect(
      JSON.stringify((await call(t.answerer, "GET", "/relay/v1/needs?limit=100")).body),
    ).toContain(plain.question);
    saysNothing(await delivered());
    saysNothing(await call(t.answerer, "POST", t.chat + "inbox", { asHandle: t.to.id }));
    expectError(
      await call(t.answerer, "GET", t.chat + "threads/" + dmRead.threadRootId),
      404,
      "not_found",
    );
  });

  it("takes no answer to a hidden ask, and still lets its asking owner cancel it", async () => {
    const t = await sharedAskThread();
    const { taskId } = await askedWork(t);
    const founder = await enrol();
    const namedBody = askBody(t, await toPerson(t.answerer), { taskRef: taskId });
    const named = await asked(t, namedBody);
    const forAgent = (extra: object = {}) =>
      asked(t, askBody(t, toAgent(t), { taskRef: taskId, doneWhen: "Name it.", ...extra }));
    const waiting = await forAgent(),
      drafted = await forAgent();
    const path = t.chat + "asks/";
    await call(t.answerer, "POST", path + drafted.id + "/decision", { allow: "draft" });
    const draft = await call(t.answerer, "POST", path + drafted.id + "/answer", {
      asHandle: t.to.id,
      text: "A draft",
    });
    expect(draft.body).toMatchObject({ state: "draft" });

    await hideEveryBoard(founder, t.answerer);
    for (const [id, action, body] of [
      [named.id, "answer", { text: "Yes" }],
      [waiting.id, "decision", { allow: "once" }],
      [drafted.id, "confirm", { post: true }],
    ] as const)
      expectError(await call(t.answerer, "POST", path + id + "/" + action, body), 404, "not_found");
    // A plain reply answers nothing its author cannot see.
    expectSchema(
      "ChatMessage",
      (
        await call(t.answerer, "POST", t.chat + "messages", {
          conversationId: t.conversationId,
          threadRootId: t.threadRootId,
          text: "Looking",
          key: randomText(8),
        })
      ).body,
    );
    expect(await listedAsks(t.asker, "asker")).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: named.id, state: "open" })]),
    );

    await hideEveryBoard(founder, t.asker);
    expect((await listedAsks(t.asker, "asker")).map((a) => a.id)).toEqual([]);
    expectError(await call(t.asker, "POST", t.chat + "asks", namedBody), 404, "not_found");
    const cancelled = await call(t.asker, "POST", path + waiting.id + "/cancel");
    expectSchema("ChatAsk", cancelled.body);
    expect(cancelled.body).toMatchObject({ id: waiting.id, state: "cancelled" });
  });

  it("asks nobody about a task or a pull request they may not see", async () => {
    const t = await sharedAskThread({
      answerer: { role: "staff", repoKeys: ["example-org/other"] },
    });
    const { taskId, pr } = await askedWork(t);
    const readerId = (await meOf(t.answerer)).me.id;
    const send = (to: object, extra: object) =>
      call(t.asker, "POST", t.chat + "asks", askBody(t, to, extra));
    for (const person of [readerId, t.answerer.login])
      expectError(await send({ kind: "person", person }, { taskRef: taskId }), 404, "not_found");
    expectError(await send({ kind: "person", person: readerId }, { pr }), 404, "not_found");
    for (const named of [{ taskRef: taskId }, { pr }])
      expectError(await send(toAgent(t), { ...named, doneWhen: "Name it." }), 404, "not_found");
    // An ask that names nothing is unchanged.
    expectSchema("ChatAsk", (await send({ kind: "person", person: readerId }, {})).body);
    const sighted = await enrol();
    await call(
      t.asker,
      "PUT",
      t.chat + "conversations/" + t.conversationId + "/members/" + (await meOf(sighted)).me.id,
    );
    expectSchema("ChatAsk", (await send(await toPerson(sighted), { taskRef: taskId, pr })).body);
  });

  it("refuses an ask about work the asking side may not see, whether or not it exists", async () => {
    const t = await sharedAskThread({
      asker: { role: "staff", repoKeys: ["example-org/other"] },
    });
    const { taskId, pr } = await askedWork(t);
    const sighted = await toPerson(t.answerer);
    const words = new Set<string>();
    for (const named of [
      { taskRef: taskId },
      { taskRef: "task_" + randomText(5) },
      { pr },
      { pr: { ...pr, number: 999 } },
    ])
      for (const body of [
        askBody(t, sighted, named),
        askBody(t, toAgent(t), { ...named, doneWhen: "Name it." }),
      ]) {
        const reply = await call(t.asker, "POST", t.chat + "asks", body);
        expectError(reply, 404, "not_found");
        words.add((reply.body as { error: { message: string } }).error.message);
      }
    // One answer for every probe, so a refusal tells nothing about what exists.
    expect([...words]).toHaveLength(1);
    expect(await listedAsks(t.answerer, "answerer")).toEqual([]);
    expectSchema(
      "ChatAsk",
      (await call(t.asker, "POST", t.chat + "asks", askBody(t, sighted))).body,
    );
  });

  it("follows a chain to whoever started it before an agent asks about work", async () => {
    const t = await sharedAskThread({
      asker: { role: "staff", repoKeys: ["example-org/other"] },
    });
    const { taskId } = await askedWork(t);
    const third = await thirdOwner(t, t.answerer);
    const parent = await asked(t, askBody(t, toAgent(t), { doneWhen: "Check it." }));
    const allowed = await call(t.answerer, "POST", t.chat + "asks/" + parent.id + "/decision", {
      allow: "once",
    });
    expect(allowed.body).toMatchObject({ state: "open" });
    // The answering agent sees the task, but asks for someone who does not.
    const onward = (extra: object) =>
      call(t.answerer, "POST", t.chat + "asks", {
        to: { kind: "agent", handle: third.handle },
        question: "Onward " + randomText(5),
        doneWhen: "Name it.",
        asHandle: t.to.id,
        threadRootId: t.threadRootId,
        parentAskId: parent.id,
        key: randomText(8),
        ...extra,
      });
    expectError(await onward({ taskRef: taskId }), 404, "not_found");
    expectSchema("ChatAsk", (await onward({})).body);
  });

  it("counts only readable asks when it checks for a repeated question", async () => {
    const t = await sharedAskThread();
    const { taskId } = await askedWork(t);
    const founder = await enrol();
    const question = "Same " + randomText(5);
    /** A person speaking lets the thread's agents take their next turn. */
    const send = async (extra: object = {}) => {
      await call(t.asker, "POST", t.chat + "messages", {
        conversationId: t.conversationId,
        threadRootId: t.threadRootId,
        text: "Go on",
        key: randomText(8),
      });
      return call(
        t.asker,
        "POST",
        t.chat + "asks",
        askBody(t, toAgent(t), { question, doneWhen: "Name it.", ...extra }),
      );
    };
    const sent: string[] = [];
    for (let i = 0; i < 3; i++) {
      const reply = await send({ taskRef: taskId });
      expectSchema("ChatAsk", reply.body);
      sent.push((reply.body as { id: string }).id);
      if (i > 0) await call(t.asker, "POST", t.chat + "asks/" + sent[i] + "/cancel");
    }
    expectError(await send(), 403, "agent_ask_circle");
    const declined = await call(t.answerer, "POST", t.chat + "asks/" + sent[0] + "/decision", {
      decline: true,
      reason: "Not now",
    });
    expect(declined.body).toMatchObject({ state: "declined" });
    // Neither the three in this thread nor the declined one is readable now.
    await hideEveryBoard(founder, t.asker);
    expectSchema("ChatAsk", (await send()).body);
  });

  it.skipIf(external)("makes an ask about work wait while the board cannot say", async () => {
    const t = await sharedAskThread({
      answerer: { role: "staff", repoKeys: ["example-org/other"] },
    });
    await client.control("/board/seed", { tasks: [], partial: true });
    expectError(
      await call(
        t.asker,
        "POST",
        t.chat + "asks",
        askBody(t, await toPerson(t.answerer), { taskRef: "task_unread" }),
      ),
      503,
      "unavailable",
    );
    const limited = await sharedAskThread({
      asker: { role: "staff", repoKeys: ["example-org/other"] },
    });
    await client.control("/board/seed", { tasks: [], partial: true });
    expectError(
      await call(
        limited.asker,
        "POST",
        limited.chat + "asks",
        askBody(limited, await toPerson(limited.answerer), { taskRef: "task_unread" }),
      ),
      503,
      "unavailable",
    );
    await client.control("/board/seed", { tasks: [] });
  });

  it("sends only the position of a live event about an ask that names work, alerting only who is asked", async () => {
    const t = await sharedAskThread();
    const { taskId, pr } = await askedWork(t);
    const bystander = await enrol();
    const room = t.chat + "conversations/" + t.conversationId;
    await call(t.asker, "PUT", room + "/members/" + (await meOf(bystander)).me.id);
    // Alerted for everything said here, so silence is the rule's doing.
    expect(
      (await call(bystander, "PUT", room + "/settings", { notify: "all", muted: false })).status,
    ).toBe(200);
    const overheard = await openEvents(bystander),
      mine = await openEvents(t.answerer);
    try {
      const person = await toPerson(t.answerer);
      const named = await asked(t, askBody(t, person, { taskRef: taskId }));
      const aboutPr = await asked(t, askBody(t, person, { pr }));
      const plain = await asked(t, askBody(t, person));
      const marker = async () => {
        const reply = await call(t.asker, "POST", t.chat + "messages", {
          conversationId: t.conversationId,
          text: "Marker",
          key: randomText(8),
        });
        expectSchema("ChatMessage", reply.body);
        return (reply.body as { seq: number }).seq;
      };
      type Heard = { seq: number; change?: unknown; notice?: unknown };
      const upTo = async (reader: SseReader, seq: number) => {
        const heard: Heard[] = [];
        for (;;) {
          const event = await nextEvent(reader);
          if (event.event !== "chat.changed") continue;
          heard.push(event.data as Heard);
          if ((event.data as Heard).seq === seq) return heard;
        }
      };
      const first = await marker();
      const thread = (await call(t.asker, "GET", t.chat + "threads/" + t.threadRootId)).body as {
        items: { seq: number; ask?: { id: string } }[];
      };
      const seqOf = (id: string) => thread.items.find((m) => m.ask?.id === id)!.seq;
      const theirs = await upTo(overheard, first),
        own = await upTo(mine, first);
      const at = (heard: Heard[], id: string) => heard.find((e) => e.seq === seqOf(id))!;
      for (const ask of [named, aboutPr]) {
        expect(at(theirs, ask.id)).toEqual({ seq: seqOf(ask.id) });
        expect(Object.keys(at(own, ask.id)).toSorted()).toEqual(["notice", "seq"]);
      }
      expect(at(theirs, plain.id)).toHaveProperty("change");
      expect(theirs.at(-1)).toHaveProperty("notice");
      // The thread's first message now counts asks some readers may not see.
      expectSchema(
        "ChatMessage",
        (
          await call(t.asker, "PATCH", t.chat + "messages/" + t.threadRootId, {
            text: "Release question, edited",
          })
        ).body,
      );
      const edited = (await upTo(overheard, await marker())).slice(0, -1);
      expect(edited).toEqual([{ seq: edited[0]?.seq }]);
    } finally {
      await overheard.cancel();
      await mine.cancel();
    }
  });

  // The switches and the board's channel are relay config, so these two need their own fake.
  it.skipIf(external)("keeps task threads off without a board channel mapping", async () => {
    const boards = [{ board: "platform", channel: "general" }];
    for (const chat of [true, { boards, taskLinks: { enabled: false } }])
      await onOwnFake({ chat }, async () => {
        const member = await enrol();
        const caps = await meOf(member);
        expect(caps.sections.find((s) => s.kind === "chat")!.flags).not.toContain("task_links");
        expect(caps.chat).not.toHaveProperty("boards");
        const { taskId } = await seedTask("platform");
        expectError(
          await call(member, "PUT", "/relay/v1/chat/tasks/" + taskId + "/thread"),
          404,
          "not_found",
        );
      });
  });

  it.skipIf(external)(
    "opens no thread when the board's channel is missing, archived or open to someone the task is hidden from",
    async () => {
      await onOwnFake(
        { chat: { boards: [{ board: "platform", channel: "launch" }] } },
        async () => {
          const member = await enrol(),
            path = "/relay/v1/chat/";
          const { taskId } = await seedTask("platform");
          const refused = async (status: number, code: string) => {
            expectError(
              await call(member, "PUT", path + "tasks/" + taskId + "/thread"),
              status,
              code,
            );
            const general = (await allConversations(member)).find((c) => c.name === "general")!;
            expect(await mentionsTask(member, general.id, taskId)).toBe(false);
          };
          await refused(403, "forbidden");
          // A channel not made yet reads like a private one.
          expect((await meOf(member)).chat?.boards).toEqual([
            { board: "platform", channel: "", private: true },
          ]);
          const created = await call(member, "POST", path + "conversations", {
            kind: "channel",
            name: "launch",
            template: "team",
          });
          const channel = path + "conversations/" + (created.body as { id: string }).id;
          await call(member, "PATCH", channel, { archived: true });
          await refused(403, "forbidden");
          await call(member, "PATCH", channel, { archived: false });
          // Not a member, but the channel is public, so they could read it.
          await restricted();
          await refused(404, "not_found");
        },
      );
    },
  );
  // Only relay config can map a board to a channel that is open to outsiders.
  it.skipIf(external)(
    "answers 503 and holds lease lines while an outside reader's access check is pending",
    async () => {
      await onOwnFake(
        { chat: { boards: [{ board: "platform", channel: "launch" }] } },
        async () => {
          const member = await enrol(),
            path = "/relay/v1/chat/";
          const created = await call(member, "POST", path + "conversations", {
            kind: "channel",
            name: "launch",
            template: "shared",
          });
          const room = { owner: member, id: (created.body as { id: string }).id };
          // The outside reader may see the task, so the channel is safe while their access is proven.
          const outsider = await enrol({ admission: "outside", repoKeys: [taskRepo] });
          await seat(room, outsider);
          const { taskId } = await seedTask("platform");
          const open = () => call(member, "PUT", path + "tasks/" + taskId + "/thread");
          const location = await open();
          expectSchema("ChatThreadLocation", location.body);
          const { threadRootId } = location.body as { threadRootId: string };
          const check = (reason: string | null) =>
            client.control("/outside/check", { login: outsider.login, reason });
          await check("outside_check_pending");
          expectError(await open(), 503, "unavailable");
          await client.control("/board/tracker", {
            taskId,
            comments: [{ author: member.login, body: "claim: " + member.login + "/hub" }],
            assignees: [member.login],
            labels: ["claimed"],
          });
          expect(await lines(member, threadRootId)).toEqual([]);
          await check(null);
          expect(await lines(member, threadRootId)).toEqual(["lease_taken"]);
          expect((await open()).body).toEqual(location.body);
        },
      );
    },
  );

  it.skipIf(external).each(["reviewRequests", "providerIntegrations"] as const)(
    "refuses message promotion when %s is locked off",
    async (feature) =>
      onOwnFake({ chat: true }, async () => {
        const member = await enrol();
        const path = "/relay/v1/chat/messages";
        const text = "Promote this message";
        const posted = await call(member, "POST", path, {
          conversationId: "c_general",
          text,
          key: randomText(8),
        });
        expect(posted.status).toBe(200);
        const promote = path + "/" + (posted.body as { id: string }).id + "/promote";
        expect((await call(member, "POST", promote)).status).toBe(200);
        await client.control("/capabilities/feature-locks", {
          featureLocks: { [feature]: { enabled: false } },
        });
        expectError(await call(member, "POST", promote), 403, "feature_unavailable");
      }),
  );
  it.skipIf(external)(
    "searches messages by filter and returns a promotable text and link (pending relay slice CR6, agent reads + progress; its task filters need CR5)",
    async (context) => {
      const mapping = await boardChannel(context);
      const { member, path, conversationId, threadRootId } = await taskDiscussion(mapping);
      const text = "needle" + randomText(6);
      const reply = await call(member, "POST", path + "messages", {
        conversationId,
        threadRootId,
        text,
        key: text,
      });
      const msg = (reply.body as { id: string }).id;
      const search = async (filter: string) => {
        const page = await call(
          member,
          "GET",
          path + "search?q=" + encodeURIComponent(text + " " + filter),
        );
        expectSchema("ChatSearch", page.body);
        return (page.body as { items: unknown[] }).items;
      };
      for (const filter of [
        "in:#" + mapping.channel,
        "from:@" + member.login,
        "is:human",
        "has:task",
        "task:#1",
        "after:2000-01-01",
        "before:2100-01-01",
      ]) {
        expect(await search(filter)).toMatchObject([
          {
            messageId: msg,
            conversationId,
            conversationName: "#" + mapping.channel,
            threadRootId,
            author: { login: member.login },
            createdAt: expect.any(String),
          },
        ]);
      }
      for (const filter of [
        "kind:ask",
        "is:agent",
        "from:" + member.login + "/builder",
        "before:2000-01-01",
        "after:2100-01-01",
        "task:#99",
      ])
        expect(await search(filter)).toEqual([]);
      const promote = path + "messages/" + msg + "/promote";
      expect((await call(member, "POST", promote)).body).toEqual({
        text,
        link: "/channels/" + conversationId + "?thread=" + threadRootId + "&message=" + msg,
      });
      await call(member, "DELETE", path + "messages/" + msg);
      expect(await search("")).toEqual([]);
      expect((await call(member, "POST", promote)).status).toBe(404);
    },
  );
  it("opens the same private DM for either participant and resolves its inbox item on read", async () => {
    const sender = await enrol(),
      recipient = await enrol(),
      outsider = await enrol();
    const idOf = async (machine: Enrolled) =>
      ((await call(machine, "GET", "/relay/v1/capabilities")).body as { me: { id: string } }).me.id;
    const open = (caller: Enrolled, id: string) =>
      call(caller, "POST", "/relay/v1/chat/conversations", { kind: "dm", members: [id] });
    const dm = await open(sender, await idOf(recipient));
    expectSchema("ChatConversation", dm.body);
    const { id } = dm.body as { id: string };
    expect(dm.body).toMatchObject({ kind: "dm", private: true, agentReaders: [] });
    expect((await open(recipient, await idOf(sender))).body).toMatchObject({ id });
    const path = "/relay/v1/chat/conversations/" + id;
    expect((await call(outsider, "GET", path + "/messages")).status).toBe(404);
    const posted = await call(sender, "POST", "/relay/v1/chat/messages", {
      conversationId: id,
      key: randomText(5),
      text: "Ready to review",
    });
    const m = posted.body as { seq: number; id: string };
    const read = { conversationId: id, seq: m.seq };
    expect((await call(recipient, "GET", "/relay/v1/needs")).body).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: m.id, kind: "agent_message", chatRead: read }),
      ]),
    });
    await call(recipient, "POST", "/relay/v1/chat/read", read);
    expect((await call(recipient, "GET", "/relay/v1/needs")).body).toMatchObject({
      items: expect.not.arrayContaining([expect.objectContaining({ id: m.id })]),
    });
  });
  /** Pins are optional in the contract, so these run against any relay that advertises them. */
  const offersPins = async (context: TestContext, machine: Enrolled) => {
    const { sections } = (await call(machine, "GET", "/relay/v1/capabilities")).body as {
      sections: { kind: string; flags: string[] }[];
    };
    const offered = sections.find((s) => s.kind === "chat")?.flags.includes("pins") === true;
    if (!external) expect(offered).toBe(true);
    if (!offered) context.skip("This relay does not offer pinned conversations yet.");
  };
  const personOf = async (machine: Enrolled) =>
    ((await call(machine, "GET", "/relay/v1/capabilities")).body as { me: { id: string } }).me.id;
  const meIn = async (machine: Enrolled, id: string) => {
    const rows = (await allConversations(machine)) as {
      id: string;
      me?: {
        member: boolean;
        pin?: number;
        muted: boolean;
        notify: string;
        unread: number;
        mentions: number;
      };
    }[];
    return rows.find((c) => c.id === id)?.me;
  };
  const teamChannel = async (creator: Enrolled, template = "team") => {
    const reply = await call(creator, "POST", "/relay/v1/chat/conversations", {
      kind: "channel",
      name: "pin-" + randomText(4),
      template,
    });
    expectSchema("ChatConversation", reply.body);
    return (reply.body as { id: string }).id;
  };

  it("keeps a person's pins in the order pinned, on all of their machines only", async (context) => {
    const creator = await enrol(),
      otherMachine = await enrol({ login: creator.login }),
      colleague = await enrol();
    await offersPins(context, creator);
    const first = await teamChannel(creator),
      second = await teamChannel(creator);
    const dm = await call(creator, "POST", "/relay/v1/chat/conversations", {
      kind: "dm",
      members: [await personOf(colleague)],
    });
    const dmId = (dm.body as { id: string }).id;
    const pin = (machine: Enrolled, id: string, method = "PUT") =>
      call(machine, method, "/relay/v1/chat/conversations/" + id + "/pin");
    const stream = await openEvents(otherMachine);
    try {
      expect((await pin(creator, second)).status).toBe(204);
      expect(await nextEvent(stream)).toMatchObject({
        event: "chat.changed",
        data: { change: { kind: "settings.updated", conversationId: second } },
      });
    } finally {
      await stream.cancel();
    }
    expect((await pin(creator, dmId)).status).toBe(204);
    expect((await pin(creator, first)).status).toBe(204);
    // Pinning again keeps the pin's place.
    expect((await pin(creator, second)).status).toBe(204);
    const orders = await Promise.all(
      [second, dmId, first].map(async (id) => (await meIn(otherMachine, id))?.pin),
    );
    expect(orders.every((order) => typeof order === "number")).toBe(true);
    expect(orders.toSorted((a, b) => a! - b!)).toEqual(orders);
    expect(await meIn(colleague, dmId)).not.toHaveProperty("pin");
    const listing = await call(creator, "GET", "/relay/v1/chat/conversations");
    expectSchema("ChatConversations", listing.body);
    expect((await pin(creator, second, "DELETE")).status).toBe(204);
    expect((await pin(creator, second, "DELETE")).status).toBe(204);
    expect(await meIn(otherMachine, second)).not.toHaveProperty("pin");
  });

  it("pins only for members, ends a pin with the membership and keeps it while muted or archived", async (context) => {
    const creator = await enrol(),
      reader = await enrol();
    await offersPins(context, creator);
    const id = await teamChannel(creator),
      path = "/relay/v1/chat/conversations/" + id,
      readerId = await personOf(reader);
    const pin = (machine: Enrolled, method = "PUT") => call(machine, method, path + "/pin");
    expectError(await pin(reader), 403, "chat_not_member");
    const join = () => call(reader, "PUT", path + "/members/" + readerId);
    await join();
    expect((await pin(reader)).status).toBe(204);
    const order = (await meIn(reader, id))?.pin;
    const muted = { notify: "all", muted: true };
    expect((await call(reader, "PUT", path + "/settings", muted)).body).toEqual(muted);
    expect(await meIn(reader, id)).toMatchObject({ ...muted, pin: order });
    await call(creator, "PATCH", path, { archived: true });
    expect(await meIn(reader, id)).toMatchObject({ pin: order });
    expect((await pin(reader, "DELETE")).status).toBe(204);
    expectError(await pin(reader), 403, "forbidden");
    await call(creator, "PATCH", path, { archived: false });
    expect((await pin(reader)).status).toBe(204);
    expect((await call(reader, "DELETE", path + "/members/" + readerId)).status).toBe(204);
    expect(await meIn(reader, id)).not.toHaveProperty("pin");
    await join();
    expect(await meIn(reader, id)).not.toHaveProperty("pin");
    // Removal by a manager ends it too.
    expect((await pin(reader)).status).toBe(204);
    expect((await call(creator, "DELETE", path + "/members/" + readerId)).status).toBe(204);
    await join();
    expect(await meIn(reader, id)).not.toHaveProperty("pin");
    const hidden = await teamChannel(creator, "private");
    expectError(
      await call(reader, "PUT", "/relay/v1/chat/conversations/" + hidden + "/pin"),
      404,
      "not_found",
    );
  });

  it("raises a Needs item for a mention in a muted channel", async () => {
    const creator = await enrol(),
      reader = await enrol();
    const id = await teamChannel(creator),
      path = "/relay/v1/chat/conversations/" + id;
    await call(reader, "PUT", path + "/members/" + (await personOf(reader)));
    await call(reader, "PUT", path + "/settings", { notify: "nothing", muted: true });
    const posted = await call(creator, "POST", "/relay/v1/chat/messages", {
      conversationId: id,
      key: randomText(5),
      text: "@" + reader.login + " the build is red",
    });
    expect((await call(reader, "GET", "/relay/v1/needs")).body).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: (posted.body as { id: string }).id, kind: "mention" }),
      ]),
    });
    // Muting silences the live alert only: the conversation still counts the mention.
    expect(await meIn(reader, id)).toMatchObject({ muted: true, mentions: 1 });
  });

  it("takes logins with a dot or an underscore and mentions those people", async () => {
    const dotted = await enrol({ login: newLogin() + ".example" }),
      scored = await enrol({ login: newLogin() + "_example" });
    const id = await teamChannel(dotted),
      dottedId = await personOf(dotted),
      scoredId = await personOf(scored);
    await call(scored, "PUT", "/relay/v1/chat/conversations/" + id + "/members/" + scoredId);
    for (const [from, to, toId] of [
      [dotted, scored, scoredId],
      [scored, dotted, dottedId],
    ] as const) {
      const posted = await call(from, "POST", "/relay/v1/chat/messages", {
        conversationId: id,
        key: randomText(5),
        text: "Over to @" + to.login + ".",
      });
      expectSchema("ChatMessage", posted.body);
      expect(posted.body).toMatchObject({
        author: { login: from.login },
        mentions: [{ kind: "person", id: toId }],
      });
    }
  });

  it("counts a mention in a reply thread as a mention of the conversation, and no unread message", async () => {
    const creator = await enrol(),
      reader = await enrol();
    const id = await teamChannel(creator),
      path = "/relay/v1/chat/conversations/" + id;
    await call(reader, "PUT", path + "/members/" + (await personOf(reader)));
    const post = async (body: object) =>
      (
        await call(creator, "POST", "/relay/v1/chat/messages", {
          conversationId: id,
          key: randomText(5),
          ...body,
        })
      ).body as { id: string; seq: number };
    const root = await post({ text: "Status of the release" });
    const reply = await post({
      text: "@" + reader.login + " this one is yours",
      threadRootId: root.id,
    });
    // The root is the one unread message; the reply raises the mention count only.
    expect(await meIn(reader, id)).toMatchObject({ unread: 1, mentions: 1 });
    await call(reader, "POST", "/relay/v1/chat/read", {
      conversationId: id,
      threadRootId: root.id,
      seq: reply.seq,
    });
    expect(await meIn(reader, id)).toMatchObject({ unread: 1, mentions: 0 });
  });

  it.skipIf(external)("offers no pin calls with pins off, and sends its suggestions", async () => {
    await onOwnFake({ chat: { pins: false, pinSuggestions: ["general"] } }, async () => {
      const member = await enrol();
      const caps = (await call(member, "GET", "/relay/v1/capabilities")).body as {
        sections: { kind: string; flags: string[] }[];
        chat: { pinSuggestions?: string[] };
      };
      expect(caps.sections.find((s) => s.kind === "chat")!.flags).not.toContain("pins");
      expect(caps.chat.pinSuggestions).toEqual(["general"]);
      expectSchema("ChatLimits", caps.chat);
      const general = (await allConversations(member)).find((c) => c.name === "general")!;
      expectError(
        await call(member, "PUT", "/relay/v1/chat/conversations/" + general.id + "/pin"),
        404,
        "not_found",
      );
    });
  });
  it("delivers a mention alert only to the mentioned person's machines", async () => {
    const sender = await enrol(),
      second = await enrol({ login: sender.login }),
      recipient = await enrol();
    const id = (
      (
        await call(sender, "POST", "/relay/v1/chat/conversations", {
          kind: "channel",
          name: "f2-" + randomText(4),
          template: "team",
          agents: "off",
        })
      ).body as { id: string }
    ).id;
    const path = "/relay/v1/chat/conversations/" + id;
    const person = (
      (await call(recipient, "GET", "/relay/v1/capabilities")).body as { me: { id: string } }
    ).me;
    await call(recipient, "PUT", path + "/members/" + person.id);
    const settings = { notify: "mentions", muted: false };
    expect((await call(recipient, "PUT", path + "/settings", settings)).body).toEqual(settings);
    const theirs = await openEvents(recipient),
      mine = await openEvents(second);
    try {
      const text = "@" + recipient.login + " please review";
      await call(sender, "POST", "/relay/v1/chat/messages", {
        conversationId: id,
        key: randomText(5),
        text,
      });
      expect((await nextEvent(theirs)).data).toMatchObject({
        notice: { author: sender.login, text },
      });
      expect((await nextEvent(mine)).data).not.toHaveProperty("notice");
    } finally {
      await theirs.cancel();
      await mine.cancel();
    }
  });
  it("creates a channel, syncs edits, and keeps each person's read position private", async () => {
    const owner = await enrol();
    const otherMachine = await enrol({ login: owner.login });
    const outsider = await enrol();
    const path = "/relay/v1/chat";
    const create = await call(owner, "POST", path + "/conversations", {
      kind: "channel",
      name: "test-" + randomText(5),
      template: "private",
      agents: "off",
    });
    expectSchema("ChatConversation", create.body);
    const { id } = create.body as { id: string };
    const post = { conversationId: id, key: randomText(8), text: "First message" };
    const stream = await openEvents(otherMachine);
    const root = await call(owner, "POST", path + "/messages", post);
    try {
      expect(await nextEvent(stream)).toMatchObject({
        event: "chat.changed",
        data: { change: { kind: "message.created", message: root.body } },
      });
    } finally {
      await stream.cancel();
    }
    expectSchema("ChatMessage", root.body);
    const message = root.body as { id: string; seq: number };
    const members = await call(owner, "GET", path + "/conversations/" + id + "/members");
    expectSchema("ChatMembers", members.body);
    const self = (members.body as { items: { id: string }[] }).items[0]!.id;
    expect(
      (await call(owner, "PUT", path + "/conversations/" + id + "/members/" + self)).status,
    ).toBe(200);
    expect((await call(owner, "DELETE", path + "/threads/" + message.id + "/follow")).status).toBe(
      204,
    );
    expect((await call(owner, "PUT", path + "/threads/" + message.id + "/follow")).status).toBe(
      204,
    );
    const caps = await call(owner, "GET", "/relay/v1/capabilities");
    if (
      (caps.body as { sections: { kind: string; flags: string[] }[] }).sections
        .find((s) => s.kind === "chat")
        ?.flags.includes("reactions")
    ) {
      const reactionPath =
        path + "/messages/" + message.id + "/reactions/" + encodeURIComponent("👍");
      expect((await call(owner, "PUT", reactionPath)).body).toMatchObject({
        reactions: [{ emoji: "👍", count: 1, mine: true }],
      });
      expect((await call(otherMachine, "DELETE", reactionPath)).body).toMatchObject({
        reactions: [],
      });
    }
    expect((await call(owner, "POST", path + "/messages", post)).body).toEqual(root.body);
    const reply = await call(owner, "POST", path + "/messages", {
      ...post,
      key: randomText(8),
      threadRootId: message.id,
      text: "Reply",
    });
    expect((await call(owner, "GET", path + "/threads/" + message.id)).body).toMatchObject({
      root: { replyCount: 1 },
      items: [{ text: "Reply" }],
    });
    await call(owner, "DELETE", path + "/messages/" + (reply.body as { id: string }).id);
    const after = await call(owner, "GET", path + "/threads/" + message.id);
    expect(after.body).toMatchObject({ root: { replyCount: 0 }, items: [{ deleted: true }] });
    expect((after.body as { root: unknown }).root).not.toHaveProperty("lastReplyAt");
    expect(
      (await call(owner, "PATCH", path + "/messages/" + message.id, { text: "Edited" })).body,
    ).toMatchObject({ text: "Edited" });
    expect(
      (await call(owner, "POST", path + "/read", { conversationId: id, seq: message.seq })).body,
    ).toEqual({ conversationId: id, seq: message.seq });
    expect(await allConversations(otherMachine)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id, me: expect.objectContaining({ readSeq: message.seq }) }),
      ]),
    );
    expect((await call(owner, "DELETE", path + "/messages/" + message.id)).body).toMatchObject({
      deleted: true,
      text: "",
    });
    expect(
      (await call(owner, "GET", path + "/conversations/" + id + "/messages")).body,
    ).toMatchObject({ items: [{ id: message.id, deleted: true }] });
    const feed = await call(owner, "GET", path + "/changes?after=" + message.seq);
    expectSchema("ChatChanges", feed.body);
    expect(JSON.stringify(feed.body)).not.toContain("Edited");
    expect(feed.body).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ kind: "read.moved" }),
        expect.objectContaining({ kind: "message.deleted" }),
      ]),
    });
    expect((await call(outsider, "GET", path + "/threads/" + message.id)).status).not.toBe(200);
    expect(
      JSON.stringify((await call(outsider, "GET", path + "/changes?after=" + message.seq)).body),
    ).not.toContain(message.id);
  });
});

describe.skipIf(external)("shared machines", () => {
  it("places personal host bookings only for the joined owner", async () => {
    await onOwnFake(
      {
        pool: {
          ...poolExample,
          enabled: true,
          personal: {
            enabled: "on",
            sizes: poolExample.sandboxes.sizes,
            sandbox_slots: { small: 1 },
            time_limit: "20m",
            idle_limit: "5m",
          },
        },
      },
      async () => {
        const prefix = "/relay/v1/pool";
        const owner = await enrol({ os: "Linux 6.8.0" });
        const other = await enrol();
        const key = generateMachineKey();
        const registered = await call(owner, "POST", prefix + "/hosts/personal/register", {
          publicKey: key.publicKey,
        });
        expect(registered.status).toBe(200);
        const host = registered.body as { hostId: string; machineId: string; token: string };
        expect(host.hostId).toBe("personal-" + owner.machineId);
        const facts = readExample("pool-facts.json") as PoolHostFacts;
        const policy = await client.send(key, "POST", prefix + "/hosts/facts", {
          token: host.token,
          device: host.machineId,
          body: {
            ...facts,
            limits: { ...facts.limits, id: host.hostId },
            workspaces: [],
            personalRuntime: { time_limit: "15m", idle_limit: "10m" },
          },
        });
        expect(policy.status).toBe(200);
        expect(policy.body).toMatchObject({
          queuePolicy: { time_limit: "15m", idle_limit: "5m" },
          flags: expect.arrayContaining(["missing_sign_ins"]),
        });
        const visible = async (viewer: Enrolled) =>
          ((await call(viewer, "GET", prefix)).body as PoolView).hosts.find(
            (h) => h.hostId === host.hostId,
          );
        expect(await visible(owner)).toMatchObject({ kind: "personal", workspaces: "off" });
        expect(await visible(other)).toBeUndefined();
        const booking = {
          hostId: host.hostId,
          size: "small",
          image: poolExample.sandboxes.images[0]!.digest,
        };
        expectError(await call(other, "POST", prefix + "/sandboxes", booking), 403, "not_offered");
        const booked = await call(owner, "POST", prefix + "/sandboxes", booking);
        expect(booked.status).toBe(200);
        const hostCall = (route: string, body: unknown) =>
          client.send(key, "POST", prefix + route, {
            token: host.token,
            device: host.machineId,
            body,
          });
        const next = await hostCall("/hosts/next", { size: booking.size });
        const offer = (next.body as PoolNextResponse).offer!;
        const route = `/sandboxes/${offer.id}/state`;
        const update = (state: string, machineId: string | null) =>
          hostCall(route, { offerId: offer.offerId, state, machineId, reason: null });
        const laptop = await enrol({ login: owner.login });
        const image = "example/development@" + booking.image;
        const sandbox = await enrol({ login: owner.login, sandboxImage: image });
        const foreign = await enrol({ login: other.login, sandboxImage: image });
        for (const candidate of [sandbox, foreign])
          expect((await call(candidate, "GET", "/relay/v1/capabilities")).status).toBe(200);
        expectError(await update("starting", owner.machineId), 403, "forbidden");
        expect((await update("starting", null)).status).toBe(200);
        for (const candidate of [owner, laptop, foreign])
          expectError(await update("running", candidate.machineId), 403, "forbidden");
        expect((await update("running", sandbox.machineId)).status).toBe(200);
        expectError(await update("ending", laptop.machineId), 403, "forbidden");
        expect((await update("ending", sandbox.machineId)).status).toBe(200);
        expectError(await update("ended", foreign.machineId), 403, "forbidden");
        expect((await update("ended", null)).status).toBe(200);
      },
    );
  });
  it("publishes the extra Pool policy and round-trips owner-only host fields", async () => {
    let now = Date.parse("2030-01-01T00:00:00Z");
    const flags = ["queue_policy", "missing_sign_ins", "oom_kill"];
    const sandboxes = {
      ...poolExample.sandboxes,
      required: "on",
      wait_limit: "10m",
      extension: "always",
      extend: "30s",
    } as const;
    await onOwnFake(
      {
        poolClock: () => now,
        pool: {
          ...poolExample,
          enabled: true,
          missing_sign_ins: true,
          oom_kill: true,
          sandboxes,
        },
      },
      async () => {
        const prefix = "/relay/v1/pool";
        const capPath = "/relay/v1/capabilities";
        const owner = await enrol({ role: "founder" });
        const colleague = await enrol({ role: "staff" });
        const outside = await enrol({ admission: "outside" });
        const hub = (method: string, path: string, body?: unknown) =>
          call(owner, method, prefix + path, body);
        const caps = (await call(owner, "GET", capPath)).body as { me: { id: string } };
        expect(caps).toMatchObject({
          pool: { sandboxes: { required: "on" } },
          sections: expect.arrayContaining([{ id: "pool", kind: "pool", version: 1, flags }]),
          workflow: {
            pool: {
              sandboxes: {
                wait_limit: "10m",
                time_limit: "2h",
                idle_limit: "20m",
                extension: "always",
                extend: "30s",
                per_person: { running: 1, waiting: 1 },
              },
            },
          },
        });
        const outsideCaps = (await call(outside, "GET", capPath)).body;
        expect(outsideCaps).toMatchObject({ pool: { sandboxes: { required: "on" } } });
        expect(outsideCaps).not.toMatchObject({
          sections: expect.arrayContaining([expect.objectContaining({ id: "pool" })]),
        });
        expect(
          (await client.send(generateMachineKey(), "GET", capPath, { unsigned: true })).body,
        ).not.toHaveProperty("pool");

        const facts = readExample("pool-facts.json") as PoolHostFacts;
        const hostId = facts.limits.id;
        const key = generateMachineKey();
        const enrolHost = (action: string, body: unknown) =>
          client.send(key, "POST", prefix + "/hosts/enroll/" + action, { body });
        const pairing = (
          await enrolHost("start", {
            machine: machineFacts(hostId),
            publicKey: key.publicKey,
          })
        ).body as { pairingId: string; confirmCode: string };
        expect(
          (
            await hub("POST", "/founder", {
              action: "confirm",
              pairingId: pairing.pairingId,
              code: pairing.confirmCode,
            })
          ).status,
        ).toBe(200);
        const host = (await enrolHost("poll", { pairingId: pairing.pairingId })).body as {
          machineId: string;
          token: string;
        };
        const hostCall = (path: string, body: unknown) =>
          client.send(key, "POST", prefix + path, {
            token: host.token,
            device: host.machineId,
            body,
          });
        const policy = await hostCall("/hosts/facts", facts);
        expectSchema("PoolPolicy", policy.body);
        expect(policy.body).toMatchObject({
          flags,
          queuePolicy: { time_limit: "2h", idle_limit: "20m" },
        });

        const workspaces = facts.workspaces.map((row) => ({
          ...row,
          personId: caps.me.id,
          resources: {
            ...row.resources,
            warnings: { ...row.resources.warnings, memory: true, oomKill: true },
          },
        }));
        expect((await hostCall("/hosts/facts", { ...facts, workspaces })).status).toBe(200);
        expect((await hub("GET", "")).body).toMatchObject({
          me: { workspaces: [{ resources: { warnings: { oomKill: true } } }] },
        });
        expect((await call(colleague, "GET", prefix)).body).not.toMatchObject({
          me: {
            workspaces: expect.arrayContaining([
              expect.objectContaining({
                resources: expect.objectContaining({
                  warnings: expect.objectContaining({ oomKill: true }),
                }),
              }),
            ]),
          },
        });

        const request = { hostId, size: "small", image: sandboxes.images[0]!.digest };
        const receipt = (await hub("POST", "/sandboxes", request)).body as PoolSandbox;
        const next = () => hostCall("/hosts/next", { size: "small" });
        const offer = ((await next()).body as PoolNextResponse).offer!;
        expect(offer.id).toBe(receipt.id);
        expectError(await hub("POST", "/sandboxes", request), 409, "pool_limit_reached");
        const path = "/sandboxes/" + receipt.id;
        const starting = {
          offerId: offer.offerId,
          state: "starting",
          machineId: null,
          reason: null,
        };
        const running = { ...starting, state: "running", machineId: owner.machineId };
        expectError(
          await hostCall(path + "/state", {
            ...starting,
            missingSignIns: ["codex", "codex"],
          }),
          400,
          "malformed",
        );
        expect(
          (
            await hostCall(path + "/state", {
              ...starting,
              missingSignIns: ["codex"],
            })
          ).body,
        ).not.toHaveProperty("missingSignIns");
        const accepted = (await hostCall(path + "/state", running)).body as PoolSandbox;
        expectSchema("PoolHostStateReceipt", accepted);
        expect(accepted).not.toHaveProperty("missingSignIns");
        expect((await hub("GET", path)).body).toMatchObject({ missingSignIns: ["codex"] });
        expectError(await call(colleague, "GET", prefix + path), 404, "not_found");

        const other = (await call(colleague, "POST", prefix + "/sandboxes", request))
          .body as PoolSandbox;
        expect(other.state).toBe("waiting");
        expectError(await hub("POST", path + "/extend"), 409, "pool_limit_reached");
        now += 31_000;
        const proposed = (await hub("POST", path + "/extend")).body as PoolSandbox & {
          proposedEndsAt: string;
        };
        expect(proposed.endsAt).toBe(accepted.endsAt);
        expect(Date.parse(proposed.proposedEndsAt) - Date.parse(accepted.endsAt!)).toBe(30_000);
        expect((await hub("POST", path + "/extend")).body).toEqual(proposed);
        expect((await hub("GET", path)).body).toMatchObject({
          endsAt: accepted.endsAt,
          proposedEndsAt: proposed.proposedEndsAt,
        });
        const applied = rfc3339(Date.parse(proposed.proposedEndsAt) - 10_000);
        expectError(
          await hostCall(path + "/state", {
            ...running,
            endsAt: rfc3339(Date.parse(proposed.proposedEndsAt) + 1000),
          }),
          403,
          "forbidden",
        );
        expect(
          (
            await hostCall(path + "/state", {
              ...running,
              endsAt: applied,
              missingSignIns: [],
            })
          ).body,
        ).toMatchObject({ endsAt: applied });
        const confirmed = (await hub("GET", path)).body;
        expect(confirmed).toMatchObject({ endsAt: applied });
        expect(confirmed).not.toHaveProperty("missingSignIns");
        expect(confirmed).not.toHaveProperty("proposedEndsAt");
        expect((await next()).body).toMatchObject({ directives: [] });

        now += 10 * 60_000;
        expect(
          (await call(colleague, "GET", prefix + "/sandboxes/" + other.id)).body,
        ).toMatchObject({ state: "ended", reason: "expired" });
      },
    );
  });

  it("admits only offered sandbox modes and keeps the mode in the signed request", async () => {
    const facts = readExample("pool-facts.json") as PoolHostFacts;
    const hostId = facts.limits.id;
    await onOwnFake(
      {
        pool: {
          ...poolExample,
          enabled: true,
          sandbox_control: true,
          missing_sign_ins: true,
          hosts: [{ ...facts.limits, noSeatBookings: "on" }],
        },
      },
      async () => {
        const owner = await enrol({ role: "founder" });
        const prefix = "/relay/v1/pool";
        const hub = (method: string, route: string, body?: unknown) =>
          call(owner, method, prefix + route, body);
        const key = generateMachineKey();
        const enrolHost = (action: string, body: unknown) =>
          client.send(key, "POST", prefix + "/hosts/enroll/" + action, { body });
        const pairing = (
          await enrolHost("start", { machine: machineFacts(hostId), publicKey: key.publicKey })
        ).body as { pairingId: string; confirmCode: string };
        expect(
          (
            await hub("POST", "/founder", {
              action: "confirm",
              pairingId: pairing.pairingId,
              code: pairing.confirmCode,
            })
          ).status,
        ).toBe(200);
        const host = (await enrolHost("poll", { pairingId: pairing.pairingId })).body as {
          machineId: string;
          token: string;
        };
        const hostCall = (route: string, body: unknown) =>
          client.send(key, "POST", prefix + route, {
            token: host.token,
            device: host.machineId,
            body,
          });
        const report = (control: string[], noSeatBookings: "on" | "off") =>
          hostCall("/hosts/facts", {
            ...facts,
            workspaces: [],
            control,
            limits: { ...facts.limits, noSeatBookings },
          });
        const request = {
          hostId,
          size: "small",
          image: poolExample.sandboxes.images[0]!.digest,
          control: "outside",
        };
        expect((await report(["inside"], "on")).body).toMatchObject({ control: ["inside"] });
        expectError(await hub("POST", "/sandboxes", request), 403, "not_offered");
        expect((await report(["outside"], "off")).body).toMatchObject({
          control: ["outside"],
          limits: { noSeatBookings: "off" },
        });
        expectError(await hub("POST", "/sandboxes", request), 403, "not_offered");
        expect((await report(["outside"], "on")).body).toMatchObject({
          control: ["outside"],
          limits: { noSeatBookings: "on" },
        });
        const receipt = (await hub("POST", "/sandboxes", request)).body as PoolSandbox;
        expectSchema("PoolSandbox", receipt);
        expect(receipt).toMatchObject({ control: "outside", state: "waiting" });
        const offer = ((await hostCall("/hosts/next", { size: "small" })).body as PoolNextResponse)
          .offer!;
        expect(offer.id).toBe(receipt.id);
        expect(JSON.parse(Buffer.from(offer.bodyBase64, "base64").toString())).toEqual(request);
        expectError(
          await hostCall("/sandboxes/" + receipt.id + "/state", {
            offerId: offer.offerId,
            state: "starting",
            machineId: null,
            reason: null,
            missingSignIns: [],
          }),
          400,
          "malformed",
        );
        expect((await hub("GET", "/sandboxes/" + receipt.id)).body).toMatchObject({
          control: "outside",
          state: "offered",
        });
      },
    );
  });

  const poolPath = "/relay/v1/pool";
  const poolFacts = () => readExample("pool-facts.json") as PoolHostFacts;

  async function enrollPoolHost(admin: Enrolled, hostId: string) {
    const key = generateMachineKey();
    const enroll = (action: string, body: unknown) =>
      client.send(key, "POST", poolPath + "/hosts/enroll/" + action, { body });
    const started = await enroll("start", {
      machine: machineFacts(hostId),
      publicKey: key.publicKey,
    });
    expect(started.status).toBe(200);
    const { pairingId, confirmCode } = started.body as { pairingId: string; confirmCode: string };
    expect(
      (
        await call(admin, "POST", poolPath + "/founder", {
          action: "confirm",
          pairingId,
          code: confirmCode,
        })
      ).status,
    ).toBe(200);
    const polled = await enroll("poll", { pairingId });
    expect(polled.status).toBe(200);
    const host = polled.body as { machineId: string; token: string };
    return (path: string, body: unknown) =>
      client.send(key, "POST", poolPath + path, {
        token: host.token,
        device: host.machineId,
        body,
      });
  }

  it.each(["machine", "person"] as const)(
    "ends waiting Pool bookings and stops running bookings when their %s is revoked",
    async (revoked) => {
      const facts = poolFacts();
      const hostId = facts.limits.id;
      const outside = revoked === "person";
      const hostLimits = { ...facts.limits, ...(outside && { noSeatBookings: "on" as const }) };
      await onOwnFake(
        {
          pool: {
            ...poolExample,
            enabled: true,
            sandbox_control: outside,
            hosts: [hostLimits],
            sandboxes: { ...poolExample.sandboxes, per_person: { waiting: 2, running: 2 } },
          },
        },
        async () => {
          const admin = await enrol({ role: "founder" });
          const owner = await enrol({ role: "staff" });
          const reader = await enrol({ login: owner.login, role: "staff" });
          const host = await enrollPoolHost(admin, hostId);
          const report = () =>
            host("/hosts/facts", {
              ...facts,
              limits: hostLimits,
              workspaces: [],
              ...(outside && { control: ["outside"] }),
            });
          expect((await report()).status).toBe(200);
          const size = "small";
          const request = {
            hostId,
            size,
            image: poolExample.sandboxes.images[0]!.digest,
            ...(outside && { control: "outside" }),
          };
          const book = async () => {
            const reply = await call(owner, "POST", poolPath + "/sandboxes", request);
            expect(reply.status, JSON.stringify(reply.body)).toBe(200);
            return reply.body as PoolSandbox;
          };
          const next = () => host("/hosts/next", { size });
          const booking = await book();
          const response = await next();
          expect(response.status).toBe(200);
          const offer = (response.body as PoolNextResponse).offer!;
          expect(offer).toMatchObject({ id: booking.id, machineId: owner.machineId });
          const update = (id: string, body: unknown) => host("/sandboxes/" + id + "/state", body);
          const starting = {
            offerId: offer.offerId,
            state: "starting",
            machineId: null,
            reason: null,
          };
          expect((await update(booking.id, starting)).status).toBe(200);
          const running = { ...starting, state: "running", machineId: reader.machineId };
          expect((await update(booking.id, running)).status).toBe(200);
          const offered = await book();
          const invalidated = ((await next()).body as PoolNextResponse).offer!;
          expect(invalidated.id).toBe(offered.id);
          const waiting = await book();
          expect(waiting.state).toBe("waiting");

          if (revoked === "machine") {
            expect(
              (await call(admin, "DELETE", "/relay/v1/machines/" + owner.machineId)).status,
            ).toBe(204);
            expect(
              (await call(reader, "GET", poolPath + "/sandboxes/" + waiting.id)).body,
            ).toMatchObject({ state: "ended", reason: "revoked" });
          } else {
            await client.control("/staff/remove", { login: owner.login });
            expectError(await call(reader, "GET", poolPath), 401, "token_revoked");
          }

          const stop = { sandboxId: booking.id, offerId: offer.offerId, action: "cancel" };
          expect((await next()).body).toMatchObject({ offer: null, directives: [stop] });
          expect((await report()).body).toMatchObject({ directives: [stop] });
          const stale = await update(waiting.id, starting);
          expectError(stale, 409, "stale_offer");
          expect(stale.body).toMatchObject({ current: { sandboxId: waiting.id, state: "ended" } });
          const late = await update(offered.id, { ...starting, offerId: invalidated.offerId });
          expectError(late, 409, "stale_offer");
          expect(late.body).toMatchObject({ current: { sandboxId: offered.id, state: "ended" } });
          expect(
            (await update(booking.id, { ...running, state: "ending", reason: "cancelled" })).body,
          ).toMatchObject({ state: "ending", reason: "revoked" });
          expect(
            (
              await update(booking.id, {
                ...running,
                state: "cleanup_failed",
                reason: "runtime_failed",
              })
            ).body,
          ).toMatchObject({ state: "cleanup_failed", reason: "revoked" });
          expect(
            (await update(booking.id, { ...running, state: "ended", reason: "cancelled" })).body,
          ).toMatchObject({ state: "ended", reason: "revoked" });
          expect((await next()).body).toMatchObject({ offer: null, directives: [] });
        },
      );
    },
  );

  it.each([undefined, "off", "on"] as const)(
    "enforces and can explicitly lift Pool admission restrictions for outside collaborators (%s)",
    async (allow) => {
      const facts = poolFacts();
      const hostId = facts.limits.id;
      const limits = { ...facts.limits, noSeatBookings: "on" as const };
      await onOwnFake(
        {
          pool: {
            ...poolExample,
            enabled: true,
            sandbox_control: true,
            hosts: [limits],
            sandboxes: {
              ...poolExample.sandboxes,
              ...(allow && { allow_outside_collaborators: allow }),
            },
          },
        },
        async () => {
          const admin = await enrol({ role: "founder" });
          const role = "pool_collaborator";
          expect(
            (
              await call(admin, "PUT", "/relay/v1/roles/" + role, {
                name: "Pool collaborator",
                forOutside: true,
                permissions: { "hub.pool": true },
              })
            ).status,
          ).toBe(200);
          const guest = await enrol({ role, admission: "outside" });
          const capabilities = await call(guest, "GET", "/relay/v1/capabilities");
          expect(capabilities.status).toBe(200);
          const personId = (capabilities.body as { me: { id: string } }).me.id;
          const host = await enrollPoolHost(admin, hostId);
          const report = async (count: number, seat: boolean, noSeatBookings: "on" | "off") => {
            const reply = await host("/hosts/facts", {
              ...facts,
              limits: { ...limits, noSeatBookings },
              control: ["inside", "outside"],
              mappedAccountCount: count,
              workspaces: seat
                ? facts.workspaces.map((row) => ({ ...row, personId, state: "ready_to_join" }))
                : [],
            });
            expect(reply.status, JSON.stringify(reply.body)).toBe(200);
          };
          const book = (control: "inside" | "outside") =>
            call(guest, "POST", poolPath + "/sandboxes", {
              hostId,
              size: "small",
              image: poolExample.sandboxes.images[0]!.digest,
              control,
            });
          const expectBooking = async (reply: Reply, permitted: boolean) => {
            if (!permitted) return expectError(reply, 403, "not_offered");
            expect(reply.status, JSON.stringify(reply.body)).toBe(200);
            expect(reply.body).toMatchObject({ state: "waiting" });
            const { id } = reply.body as PoolSandbox;
            expect((await call(guest, "DELETE", poolPath + "/sandboxes/" + id)).status).toBe(200);
          };
          await report(0, false, "on");
          await expectBooking(await book("outside"), allow === "on");
          await expectBooking(await book("inside"), false);
          await report(1, false, "off");
          await expectBooking(await book("inside"), allow === "on");
          await expectBooking(await book("outside"), allow === "on");
          await report(0, true, "off");
          await expectBooking(await book("outside"), allow === "on");
          await expectBooking(await book("inside"), true);
          await report(0, false, "off");
          await expectBooking(await book("outside"), false);
        },
      );
    },
  );

  it.each([undefined, "on"] as const)(
    "rechecks changed admission before a Pool offer with sandbox control off (%s)",
    async (allow) => {
      const facts = poolFacts();
      const hostId = facts.limits.id;
      await onOwnFake(
        {
          pool: {
            ...poolExample,
            enabled: true,
            sandbox_control: false,
            hosts: [facts.limits],
            sandboxes: {
              ...poolExample.sandboxes,
              ...(allow && { allow_outside_collaborators: allow }),
            },
          },
        },
        async () => {
          const admin = await enrol({ role: "founder" });
          const role = "pool_collaborator";
          expect(
            (
              await call(admin, "PUT", "/relay/v1/roles/" + role, {
                name: "Pool collaborator",
                forOutside: true,
                permissions: { "hub.pool": true },
              })
            ).status,
          ).toBe(200);
          const owner = await enrol({ role, admission: "member" });
          const host = await enrollPoolHost(admin, hostId);
          expect((await host("/hosts/facts", { ...facts, workspaces: [] })).status).toBe(200);
          const size = "small";
          const request = { hostId, size, image: poolExample.sandboxes.images[0]!.digest };
          const book = () => call(owner, "POST", poolPath + "/sandboxes", request);
          const booked = await book();
          expect(booked.status).toBe(200);
          const { id } = booked.body as PoolSandbox;
          await client.control("/staff/admission", { login: owner.login, admission: "outside" });
          const next = await host("/hosts/next", { size });
          expect(next.status).toBe(200);
          if (allow === "on") {
            expect(next.body).toMatchObject({ offer: { id } });
            expect((await call(owner, "DELETE", poolPath + "/sandboxes/" + id)).status).toBe(200);
            expect((await book()).status).toBe(200);
          } else {
            expect(next.body).toMatchObject({ offer: null });
            expect((await call(owner, "GET", poolPath + "/sandboxes/" + id)).body).toMatchObject({
              state: "ended",
              reason: "not_offered",
            });
            expectError(await book(), 403, "not_offered");
          }
        },
      );
    },
  );

  it("binds host facts and sandbox offers to host credentials and serves quota only to its owner", async () => {
    const owner = await enrol({ poolHostId: "dev" });
    const colleague = await enrol({ role: "staff" });
    expect(await listMachines(owner)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: owner.machineId, poolHostId: "dev" })]),
    );
    const prefix = "/relay/v1/pool";
    const hub = (method: string, path: string, body?: unknown) =>
      call(owner, method, prefix + path, body);
    const capabilities = (await call(owner, "GET", "/relay/v1/capabilities")).body as {
      me: { id: string };
      sections: { kind: string }[];
    };
    expect(capabilities.sections.some((s) => s.kind === "pool")).toBe(true);
    const facts = readExample("pool-facts.json") as PoolHostFacts;
    const hostId = facts.limits.id;
    const key = generateMachineKey();
    const hostEnroll = (action: string, body: unknown) =>
      client.send(key, "POST", prefix + "/hosts/enroll/" + action, { body });
    const started = await hostEnroll("start", {
      machine: machineFacts(hostId),
      publicKey: key.publicKey,
    });
    expectSchema("EnrolStartResponse", started.body);
    const pairing = started.body as { pairingId: string; confirmCode: string };
    const pollHost = () => hostEnroll("poll", { pairingId: pairing.pairingId });
    expect((await pollHost()).body).toMatchObject({ state: "pending" });
    const admin = (body?: unknown) => hub(body ? "POST" : "GET", "/founder", body);
    expectError(await call(colleague, "GET", prefix + "/founder"), 403, "forbidden");
    expectError(
      await call(colleague, "POST", prefix + "/founder", {
        action: "refuse",
        pairingId: pairing.pairingId,
      }),
      403,
      "forbidden",
    );
    const founderListing = (await admin()).body;
    expectSchema("PoolFounderView", founderListing);
    expect(founderListing).toMatchObject({
      enrolments: expect.arrayContaining([{ hostId, pairingId: pairing.pairingId }]),
    });
    const unwanted = await hostEnroll("start", {
      machine: machineFacts(hostId),
      publicKey: key.publicKey,
    });
    const refusedId = (unwanted.body as { pairingId: string }).pairingId;
    expect((await admin({ action: "refuse", pairingId: refusedId })).status).toBe(200);
    expect((await hostEnroll("poll", { pairingId: refusedId })).body).toMatchObject({
      state: "refused",
    });
    expect(
      (await admin({ action: "confirm", pairingId: pairing.pairingId, code: pairing.confirmCode }))
        .status,
    ).toBe(200);
    const approved = (await pollHost()).body as { token: string; machineId: string };
    const hostCall = (path: string, body: unknown) =>
      client.send(key, "POST", prefix + path, {
        device: approved.machineId,
        token: approved.token,
        body,
      });
    const rows = facts.workspaces.map((w) => ({ ...w, personId: capabilities.me.id }));
    expectError(await hub("POST", "/hosts/facts", facts), 403, "forbidden");
    expectError(
      await hostCall("/hosts/facts", readExample("invalid/pool-facts-memory.json")),
      400,
      "malformed",
    );
    const timestampedRows = rows.map((row) => ({
      ...row,
      resources: { ...row.resources, measuredAt: "2026-11-27T12:00:00Z" },
    }));
    expectError(
      await hostCall("/hosts/facts", { ...facts, workspaces: timestampedRows }),
      400,
      "malformed",
    );
    const policy = await hostCall("/hosts/facts", {
      ...facts,
      workspaces: rows,
      limits: { ...facts.limits, sandbox_slots: { small: 1, large: 8 } },
    });
    expect(policy.status).toBe(200);
    expectSchema("PoolPolicy", policy.body);
    expect(policy.body).toMatchObject({ limits: { sandbox_slots: { small: 1, large: 1 } } });
    const mine = await hub("GET", "");
    expectSchema("PoolView", mine.body);
    expect((mine.body as PoolView).me.workspaces[0]?.resources).toEqual(rows[0]?.resources);
    const theirs = (await call(colleague, "GET", prefix)).body as PoolView;
    expect(theirs.hosts).toEqual((mine.body as PoolView).hosts);
    expect(theirs.me.workspaces).toEqual([]);
    expect((await call(colleague, "POST", prefix + "/workspaces", { hostId })).body).toEqual({
      hostId,
      state: "asked",
    });
    const requested = (await call(colleague, "GET", prefix)).body as PoolView;
    expect(requested.me.workspaces).toEqual([{ hostId, state: "asked", resources: null }]);
    expect((await hub("GET", "")).body).toEqual(mine.body);
    const requesterId = (
      (await call(colleague, "GET", "/relay/v1/capabilities")).body as { me: { id: string } }
    ).me.id;
    const founderView = (await admin()).body as PoolFounderView;
    const workspaceRequest = {
      requestId: founderView.requests[0]!.requestId,
      hostId,
      personId: requesterId,
      state: "asked",
    };
    const checkSeatPrivacy = async () => {
      const managed = await admin();
      expectSchema("PoolFounderView", managed.body);
      expect((managed.body as PoolFounderView).requests).toContainEqual(workspaceRequest);
      expectError(await call(colleague, "GET", prefix + "/founder"), 403, "forbidden");
      const managerNeeds = await call(owner, "GET", "/relay/v1/needs");
      const need = (
        managerNeeds.body as { items: Array<{ id: string; kind: string; title: string }> }
      ).items.find((item) => item.id === workspaceRequest.requestId);
      expect(need).toMatchObject({
        kind: "workspace_request",
        title: `Workspace requested on ${hostId}`,
      });
      expect(JSON.stringify(need)).not.toContain(requesterId);
      const memberNeeds = await call(colleague, "GET", "/relay/v1/needs");
      expect(JSON.stringify(memberNeeds.body)).not.toContain(workspaceRequest.requestId);
      expect((await call(colleague, "POST", prefix + "/workspaces", { hostId })).body).toEqual({
        hostId,
        state: "asked",
      });
    };
    const ceiling = {
      sizes: facts.sizes,
      limits: { ...facts.limits, sandbox_slots: { small: 1, large: 1 } },
    };
    expectError(
      await admin({
        action: "limits",
        requested: {
          ...ceiling,
          limits: { ...ceiling.limits, sandbox_slots: { small: 2, large: 1 } },
        },
      }),
      409,
      "pool_limit_reached",
    );
    expect((await admin({ action: "limits", requested: ceiling })).body).toMatchObject({
      hosts: expect.arrayContaining([
        expect.objectContaining({ requested: ceiling, effective: ceiling }),
      ]),
    });
    const approval = { action: "approve", requestId: founderView.requests[0]!.requestId };
    const requestSeat = () => call(colleague, "POST", prefix + "/workspaces", { hostId });
    const readHost = async () => {
      const result = await hub("GET", "");
      expectSchema("PoolView", result.body);
      return (result.body as PoolView).hosts.find((host) => host.hostId === hostId);
    };
    const updateLimits = (limits: PoolHostFacts["limits"], sizes = facts.sizes) =>
      admin({ action: "limits", requested: { limits, sizes } });
    expect((await updateLimits({ ...ceiling.limits, workspaces: "off" })).status).toBe(200);
    expect(await readHost()).toMatchObject({ workspaces: "off", showNames: "on" });
    expectError(await requestSeat(), 403, "not_offered");
    expectError(await admin(approval), 403, "not_offered");
    expect((await updateLimits(ceiling.limits)).status).toBe(200);
    expect(
      (
        await hostCall("/hosts/facts", {
          ...facts,
          limits: { ...facts.limits, workspaces: "off" },
        })
      ).body,
    ).toMatchObject({ limits: { workspaces: "off", showNames: "on" } });
    expectError(await requestSeat(), 403, "not_offered");
    expectError(await admin(approval), 403, "not_offered");
    expect((await hostCall("/hosts/facts", facts)).status).toBe(200);
    await checkSeatPrivacy();
    expect((await updateLimits({ ...ceiling.limits, showNames: "off" })).status).toBe(200);
    await checkSeatPrivacy();
    expect((await updateLimits(ceiling.limits)).status).toBe(200);
    const gpu = { cpu: 8, memory: "16G", disk: "20G" };
    const zeroCpu = { ...gpu, cpu: 0 };
    const namedFacts = {
      ...facts,
      workspaces: rows,
      sizes: { ...facts.sizes, gpu, hostOnly: gpu, hostZero: zeroCpu, relayZero: gpu },
      limits: {
        ...facts.limits,
        showNames: "off",
        sandbox_slots: { small: 1, large: 1, gpu: 3, hostOnly: 4, hostZero: 1, relayZero: 1 },
      },
      contention: {
        ...facts.contention,
        freeSlots: { small: 3, large: 1, gpu: 3, hostOnly: 4, hostZero: 1, relayZero: 1 },
      },
    };
    const gpuCeiling = { cpu: 4, memory: "8G", disk: "10G" };
    const namedLimits = {
      ...ceiling.limits,
      sandbox_slots: { small: 1, large: 1, gpu: 1, relayOnly: 2, hostZero: 1, relayZero: 1 },
    };
    const namedSizes = {
      ...facts.sizes,
      gpu: gpuCeiling,
      relayOnly: gpu,
      hostZero: gpu,
      relayZero: zeroCpu,
    };
    expect((await hostCall("/hosts/facts", namedFacts)).status).toBe(200);
    expect((await updateLimits(namedLimits, namedSizes)).status).toBe(200);
    const effective = await readHost();
    expect(effective).toMatchObject({ workspaces: "on", showNames: "off" });
    expect(effective?.policy?.sizes).toEqual({ ...facts.sizes, gpu: gpuCeiling });
    expect(effective?.policy?.limits.sandbox_slots).toEqual({ small: 1, large: 1, gpu: 1 });
    expect(effective?.contention?.freeSlots).toEqual({ small: 1, large: 1, gpu: 1 });
    expect(((await hub("GET", "")).body as PoolView).me.workspaces[0]?.resources).toEqual(
      rows[0]?.resources,
    );
    expect((await admin(approval)).status).toBe(200);
    expect((await admin(approval)).status).toBe(200);
    expect((await call(colleague, "POST", prefix + "/workspaces", { hostId })).body).toEqual({
      hostId,
      state: "approved",
    });
    const request = { hostId, size: "small", image: "sha256:" + "a".repeat(64) };
    for (const size of ["hostOnly", "relayOnly", "hostZero", "relayZero", "unknown"]) {
      expectError(await hub("POST", "/sandboxes", { ...request, size }), 403, "not_offered");
    }
    expect(await readHost()).toMatchObject({ waitingCount: 0 });
    for (const size of ["hostZero", "relayZero"]) {
      expect((await hostCall("/hosts/next", { size })).body).toMatchObject({ offer: null });
    }
    const customRequest = { ...request, size: "gpu" };
    const custom = await hub("POST", "/sandboxes", customRequest);
    expect(custom.status).toBe(200);
    expect((await hostCall("/hosts/next", { size: "gpu" })).body).toMatchObject({
      offer: { id: (custom.body as PoolSandbox).id, personId: capabilities.me.id },
    });
    const secondCustom = await call(colleague, "POST", prefix + "/sandboxes", customRequest);
    expect(secondCustom.status).toBe(200);
    const limited = { holders: [], line: [], heldCount: 1, waitingCount: 1 };
    expect(await readHost()).toMatchObject(limited);
    expect(
      (
        await updateLimits(
          { ...namedLimits, showNames: "off" },
          { ...facts.sizes, gpu: gpuCeiling },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await hostCall("/hosts/facts", {
          ...namedFacts,
          limits: { ...namedFacts.limits, showNames: "on" },
        })
      ).status,
    ).toBe(200);
    expect(await readHost()).toMatchObject(limited);
    expect((await updateLimits(namedLimits, { ...facts.sizes, gpu: gpuCeiling })).status).toBe(200);
    expect(await readHost()).toMatchObject({
      workspaces: "on",
      showNames: "on",
      holders: [{ size: "gpu", personId: capabilities.me.id }],
      line: [{ size: "gpu", personId: requesterId }],
    });
    expect((await hub("DELETE", "/sandboxes/" + (custom.body as PoolSandbox).id)).status).toBe(200);
    expect(
      (
        await call(
          colleague,
          "DELETE",
          prefix + "/sandboxes/" + (secondCustom.body as PoolSandbox).id,
        )
      ).status,
    ).toBe(200);
    expect((await updateLimits(ceiling.limits)).status).toBe(200);
    expect(
      (
        await hostCall("/hosts/facts", {
          ...facts,
          limits: { ...facts.limits, sandbox_slots: { small: 1, large: 8 } },
        })
      ).status,
    ).toBe(200);
    const created = await hub("POST", "/sandboxes", request);
    expectSchema("PoolSandbox", created.body);
    const id = (created.body as PoolSandbox).id;
    const path = "/sandboxes/" + id;
    expectError(await call(colleague, "GET", prefix + path), 404, "not_found");
    expect((await hub("GET", path)).body).toMatchObject({ place: 1, state: "waiting" });
    const offered = await hostCall("/hosts/next", { size: "small" });
    expectSchema("PoolNextResponse", offered.body);
    const offer = (offered.body as PoolNextResponse).offer!;
    expect(offer.id).toBe(id);
    expect(offer.personId).toBe(capabilities.me.id);
    expect(Buffer.from(offer.bodyBase64, "base64").toString()).toBe(JSON.stringify(request));
    expect(offer.publicKey).toBe(owner.key.publicKey);
    const signer = publicKeyFromBase64(offer.publicKey);
    expect(
      signer &&
        verify(
          signer,
          {
            method: "POST",
            target: prefix + "/sandboxes",
            device: offer.machineId,
            counter: offer.counter,
            sentAt: offer.sentAt,
            body: Buffer.from(offer.bodyBase64, "base64"),
          },
          offer.signature,
        ),
    ).toBe(true);
    await client.control("/pool/offer/expire", { sandboxId: id });
    const late = await hostCall(path + "/state", {
      state: "starting",
      offerId: offer.offerId,
      machineId: null,
      reason: null,
    });
    expectError(late, 409, "stale_offer");
    expectSchema("PoolStateRefusal", late.body);
    expect((late.body as { current: unknown }).current).toEqual({
      sandboxId: id,
      state: "waiting",
    });
    const renewed = await hostCall("/hosts/next", { size: "small" });
    expectSchema("PoolNextResponse", renewed.body);
    const current = (renewed.body as PoolNextResponse).offer!;
    expect(current.id).toBe(id);
    expect(current.offerId).not.toBe(offer.offerId);
    const before = await hub("GET", path);
    const report = (state: string, offerId = current.offerId) =>
      hostCall(path + "/state", {
        offerId,
        state,
        machineId: state === "running" ? owner.machineId : null,
        reason: null,
      });
    expectError(await report("starting", offer.offerId), 409, "stale_offer");
    expect((await hub("GET", path)).body).toEqual(before.body);
    expect((await report("starting")).body).toMatchObject({ state: "starting" });
    const invalid = await report("ended");
    expectError(invalid, 403, "forbidden");
    expectSchema("PoolStateRefusal", invalid.body);
    expect(invalid.body).toMatchObject({
      current: { sandboxId: id, offerId: current.offerId, state: "starting" },
    });
    const running = (await report("running")).body as PoolSandbox;
    const extended = (await hub("POST", path + "/extend")).body as PoolSandbox;
    expect(Date.parse(extended.proposedEndsAt!) - Date.parse(running.endsAt!)).toBe(3600000);
    expect(extended.endsAt).toBe(running.endsAt);
    const next = () => hostCall("/hosts/next", { size: "small" });
    const booking = { sandboxId: id, offerId: current.offerId };
    const extend = { ...booking, action: "extend", endsAt: extended.proposedEndsAt };
    expect((await next()).body).toEqual({ offer: null, directives: [extend] });
    const heldFacts = {
      ...facts,
      contention: { ...facts.contention, freeSlots: { small: 1, large: 1 } },
    };
    expect((await hostCall("/hosts/facts", heldFacts)).body).toMatchObject({
      directives: [extend],
    });
    expect(JSON.stringify((await hub("GET", "")).body)).not.toContain(current.offerId);
    const acknowledge = (endsAt: string | null) =>
      hostCall(path + "/state", {
        offerId: current.offerId,
        state: "running",
        machineId: owner.machineId,
        reason: null,
        endsAt,
      });
    expectError(await acknowledge(running.endsAt), 403, "forbidden");
    expect((await next()).body).toMatchObject({ directives: [extend] });
    expect((await acknowledge(extended.proposedEndsAt!)).body).toMatchObject({
      endsAt: extended.proposedEndsAt,
    });
    expect((await next()).body).toEqual({ offer: null, directives: [] });
    if (!external) {
      await client.control("/capabilities/feature-locks", {
        featureLocks: { sharedMachines: { enabled: false } },
      });
      expect((await hub("GET", path)).body).toMatchObject({ state: "running" });
      expectError(await hub("POST", "/sandboxes", request), 403, "feature_unavailable");
      expectError(await hub("POST", path + "/extend"), 403, "feature_unavailable");
      expectError(await call(colleague, "DELETE", prefix + path), 404, "not_found");
    }
    expect((await hub("DELETE", path)).body).toMatchObject({ state: "ending" });
    const cancel = { ...booking, action: "cancel" };
    expect((await next()).body).toMatchObject({ directives: [cancel] });
    expect((await hostCall("/hosts/facts", heldFacts)).body).toMatchObject({
      directives: [cancel],
    });
    expect((await report("ending")).body).toMatchObject({ state: "ending" });
    expect((await next()).body).toMatchObject({ directives: [] });
    await hostCall("/hosts/facts", heldFacts);
    if (!external) await client.control("/capabilities/feature-locks", { featureLocks: {} });
    const another = await call(colleague, "POST", prefix + "/sandboxes", request);
    expect((await next()).body).toEqual({ offer: null, directives: [] });
    expect(
      (await admin({ action: "limits", requested: { limits: facts.limits, sizes: facts.sizes } }))
        .status,
    ).toBe(200);
    const anotherId = (another.body as PoolSandbox).id;
    const unacknowledged = ((await next()).body as PoolNextResponse).offer!;
    expect(unacknowledged.id).toBe(anotherId);
    const third = await enrol();
    const queued = await call(third, "POST", prefix + "/sandboxes", request);
    expect(queued.body).toMatchObject({ state: "waiting" });
    expect((await next()).body).toEqual({ offer: null, directives: [] });
    const anotherPath = "/sandboxes/" + anotherId;
    const cancelled = await call(colleague, "DELETE", prefix + anotherPath);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ state: "ended", reason: "cancelled" });
    expect((await next()).body).toMatchObject({
      offer: { id: (queued.body as PoolSandbox).id },
      directives: [],
    });

    const lateStart = await hostCall(anotherPath + "/state", {
      offerId: unacknowledged.offerId,
      state: "starting",
      machineId: null,
      reason: null,
    });
    expectError(lateStart, 409, "stale_offer");
    expectSchema("PoolStateRefusal", lateStart.body);
    expect(lateStart.body).toMatchObject({ current: { sandboxId: anotherId, state: "ended" } });
    expect((await report("ended")).body).toMatchObject({ state: "ended" });
  });

  describe("persona duty runs", () => {
    const personaPath = "/relay/v1/personas/release-guide";
    const model = { provider: "codex", id: "worker-model" };
    const content = { instructions: "Review release notes.", skills: [], tools: [], settings: {} };
    const operatorRole = {
      name: "Persona operator",
      forOutside: false,
      permissions: {
        "persona.manage": true,
        "persona.assume": true,
        "persona.use": true,
        "hub.pool": true,
      },
    };
    const invoke = (machine: Enrolled, command: unknown) =>
      call(machine, "POST", personaPath, command);
    const ok = async <Op extends PersonaResult["op"]>(
      machine: Enrolled,
      op: Op,
      command: unknown,
    ) => {
      const reply = await invoke(machine, command);
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expectSchema("PersonaResult", reply.body);
      expect(reply.body).toMatchObject({ op });
      return reply.body as Extract<PersonaResult, { op: Op }>;
    };

    /** A persona whose duty one person holds from their laptop, beside a Pool host. */
    async function withDuty(
      personas: { dutyRunsOn?: boolean; dutyRuns?: boolean },
      run: (fixture: Awaited<ReturnType<typeof setup>>) => Promise<void>,
    ) {
      await onOwnFake(
        { personas, pool: { ...poolExample, enabled: true, hosts: [poolFacts().limits] } },
        async () => {
          await run(await setup());
        },
      );
    }

    async function setup() {
      const admin = await enrol({ role: "founder" });
      expect(
        (await call(admin, "PUT", "/relay/v1/roles/persona_operator", operatorRole)).status,
      ).toBe(200);
      const laptop = await enrol({ role: "persona_operator" });
      const mine = () => enrol({ login: laptop.login, role: "persona_operator" });
      const seat = await mine();
      const other = await mine();
      const colleague = await enrol({ role: "persona_operator" });
      await ok(laptop, "configured", {
        op: "configure",
        config: {
          name: "Release guide",
          models: [model],
          repositories: [],
          requestPolicies: [],
          bufferWhileHeld: false,
          showUsage: false,
          delegatePermissions: {},
        },
      });
      const put = async (bundle: object) =>
        (await ok(laptop, "bundle", { op: "put_bundle", bundle })).bundleHash;
      const approve = (bundleHash: string) =>
        ok(laptop, "bundle", { op: "approve_bundle", bundleHash });
      const assume = async (bundle: object) => {
        const bundleHash = await put(bundle);
        await approve(bundleHash);
        const { session } = await ok(laptop, "session", {
          op: "start",
          mode: "duty",
          model,
          bundleHash,
        });
        const proof = { sessionId: session.sessionId, bundleHash, model };
        await ok(laptop, "duty", { op: "assume", proof });
        return { proof, personId: session.operator.id };
      };
      const host = await enrollPoolHost(admin, poolFacts().limits.id);
      const reportSeat = (personId: string, machineId: string) => {
        const facts = poolFacts();
        return host("/hosts/facts", {
          ...facts,
          workspaces: [{ ...facts.workspaces[0]!, personId, machineId }],
        });
      };
      return { laptop, seat, other, colleague, mine, put, approve, assume, host, reportSeat };
    }

    const startRun = async (machine: Enrolled, proof: unknown, phase: "judge" | "work") =>
      (await ok(machine, "run", { op: "start_run", proof, phase })).runProof;
    /** What the machine doing a run asks before each turn. */
    const admitRun = (machine: Enrolled, runProof: unknown) =>
      invoke(machine, { op: "session_state", runProof });

    it("hashes and approves where duty work runs as part of the bundle", async () => {
      await withDuty({}, async ({ laptop, put, approve, assume }) => {
        expect((await call(laptop, "GET", "/relay/v1/capabilities")).body).toMatchObject({
          personas: { dutyRunsOn: true, dutyRuns: true },
        });
        const { proof } = await assume(content);
        const work = (bundleHash: string) =>
          invoke(laptop, { op: "session_state", proof: { ...proof, bundleHash }, phase: "work" });
        // Absent allows any machine.
        expect((await work(proof.bundleHash)).status).toBe(200);
        const limited = await put({ ...content, dutyRunsOn: "shared" });
        expect(limited).not.toBe(proof.bundleHash);
        expect(await put({ ...content, dutyRunsOn: "sandbox" })).not.toBe(limited);
        // A version nobody approved changes nothing.
        expect((await work(proof.bundleHash)).status).toBe(200);
        await approve(limited);
        expectError(await work(limited), 403, "persona_machine_not_allowed");
        expect(
          await ok(laptop, "bundle_content", { op: "read_bundle", bundleHash: limited }),
        ).toMatchObject({ bundle: { dutyRunsOn: "shared" } });
        expectError(
          await invoke(laptop, {
            op: "put_bundle",
            bundle: { ...content, dutyRunsOn: "anywhere" },
          }),
          400,
          "malformed",
        );
      });
    });

    it("keeps shared duty work to the holder's seat and judges anywhere", async () => {
      await withDuty({}, async ({ laptop, seat, other, assume, reportSeat }) => {
        const { proof, personId } = await assume({ ...content, dutyRunsOn: "shared" });
        const state = (extra: object) => invoke(laptop, { op: "session_state", proof, ...extra });
        const reported = await reportSeat(personId, seat.machineId);
        expect(reported.status, JSON.stringify(reported.body)).toBe(200);
        expect(reported.body).toMatchObject({
          flags: expect.arrayContaining(["seat_machine_id"]),
        });
        expect((await state({ phase: "judge" })).status).toBe(200);
        expect((await state({})).status).toBe(200);
        for (const phase of ["work", "watch"])
          expectError(await state({ phase }), 403, "persona_machine_not_allowed");

        await ok(laptop, "duty", {
          op: "heartbeat",
          proof,
          note: { goal: "Ship", done: "", next: "" },
          exhausted: false,
        });
        const started = await invoke(laptop, { op: "start_run", proof, phase: "work" });
        expect(started.headers.get("cache-control")).toBe("no-store");
        const { runProof } = started.body as { runProof: unknown };
        // The holder's other machine is no seat, and a refusal does not give it the run.
        expectError(await admitRun(other, runProof), 403, "persona_machine_not_allowed");
        const admitted = await admitRun(seat, runProof);
        expect(admitted.status, JSON.stringify(admitted.body)).toBe(200);
        expectSchema("PersonaResult", admitted.body);
        expect(admitted.body).toMatchObject({
          session: { mode: "run", model, bundleHash: proof.bundleHash },
          bundle: { dutyRunsOn: "shared" },
        });
        expect(admitted.body).not.toHaveProperty("note");
      });
    });

    it("counts only the caller's own ready seat as shared", async () => {
      await withDuty({}, async ({ laptop, seat, assume, reportSeat }) => {
        const { proof } = await assume({ ...content, dutyRunsOn: "shared" });
        const runProof = await startRun(laptop, proof, "work");
        expect((await reportSeat("p_someone_else", seat.machineId)).status).toBe(200);
        expectError(await admitRun(seat, runProof), 403, "persona_machine_not_allowed");
        // Judging needs no seat.
        expect((await admitRun(seat, await startRun(laptop, proof, "judge"))).status).toBe(200);
      });
    });

    it("gives a run to one machine of the holder, while they hold the duty", async () => {
      await withDuty({}, async ({ laptop, seat, other, colleague, assume }) => {
        const { proof } = await assume(content);
        const runProof = await startRun(laptop, proof, "work");
        expectError(
          await admitRun(seat, { ...runProof, secret: "0".repeat(64) }),
          403,
          "forbidden",
        );
        expectError(await admitRun(colleague, runProof), 403, "forbidden");
        // A call is recorded only by the machine that has read the run.
        expectError(
          await invoke(seat, { op: "tool_used", runProof, tool: "shell" }),
          403,
          "forbidden",
        );
        expect((await admitRun(seat, runProof)).status).toBe(200);
        expectError(await admitRun(other, runProof), 403, "forbidden");
        expect((await admitRun(seat, runProof)).status).toBe(200);

        // The run is no way into the session on duty.
        expectError(await invoke(seat, { op: "session_state", proof }), 403, "forbidden");
        expectError(await invoke(seat, { op: "queue", proof }), 403, "forbidden");
        expectError(await invoke(seat, { op: "release", runProof }), 400, "malformed");
        const { session } = await ok(laptop, "session", {
          op: "start",
          mode: "duty",
          model,
          bundleHash: proof.bundleHash,
        });
        // Only the holder starts a run.
        expectError(
          await invoke(laptop, {
            op: "start_run",
            proof: { ...proof, sessionId: session.sessionId },
            phase: "work",
          }),
          403,
          "forbidden",
        );

        await ok(laptop, "duty", { op: "release", proof });
        expectError(await admitRun(seat, runProof), 403, "forbidden");
      });
    });

    it("records a run's tool call under the duty session", async () => {
      await withDuty({}, async ({ laptop, seat, assume }) => {
        const { proof } = await assume(content);
        const runProof = await startRun(laptop, proof, "work");
        expect((await admitRun(seat, runProof)).status).toBe(200);
        const used = (extra: object) =>
          ok(seat, "recorded", { op: "tool_used", runProof, tool: "shell", ...extra });
        expect((await used({})).audit).toMatchObject({ dutySessionId: proof.sessionId });
        expect(
          (await ok(laptop, "recorded", { op: "tool_used", proof, tool: "shell" })).audit,
        ).not.toHaveProperty("dutySessionId");
        await ok(laptop, "duty", { op: "release", proof });
        // A late record is still taken: it says what the run already did.
        const late = { callId: "c_late", calledAt: rfc3339(1_800_000_000_000) };
        const first = (await used(late)).audit;
        expect(first).toMatchObject({ dutySessionId: proof.sessionId });
        expect((await used(late)).audit).toEqual(first);
      });
    });

    it("takes a running inside sandbox that was booked for duty runs", async () => {
      await withDuty({}, async ({ laptop, mine, assume, host, reportSeat }) => {
        const { proof, personId } = await assume({ ...content, dutyRunsOn: "sandbox" });
        const sandbox = await mine();
        expect((await reportSeat(personId, laptop.machineId)).status).toBe(200);
        const runProof = await startRun(laptop, proof, "work");
        const admit = () => admitRun(sandbox, runProof);
        expectError(await admit(), 403, "persona_machine_not_allowed");
        const request = {
          hostId: poolFacts().limits.id,
          size: "small",
          image: poolExample.sandboxes.images[0]!.digest,
          dutyRuns: true,
        };
        const booked = await call(laptop, "POST", poolPath + "/sandboxes", request);
        expect(booked.status, JSON.stringify(booked.body)).toBe(200);
        const { offer } = (await host("/hosts/next", { size: "small" })).body as PoolNextResponse;
        // The host reads the choice from the bytes the owner signed.
        expect(JSON.parse(Buffer.from(offer!.bodyBase64, "base64").toString())).toEqual(request);
        const update = async (state: string, machineId: string | null) => {
          const reply = await host("/sandboxes/" + offer!.id + "/state", {
            offerId: offer!.offerId,
            state,
            machineId,
            reason: null,
          });
          expect(reply.status, JSON.stringify(reply.body)).toBe(200);
        };
        await update("starting", null);
        expectError(await admit(), 403, "persona_machine_not_allowed");
        await update("running", sandbox.machineId);
        expect((await admit()).status).toBe(200);
        await update("ending", sandbox.machineId);
        expectError(await admit(), 403, "persona_machine_not_allowed");
      });
    });

    it("refuses the new fields where the relay does not offer them", async () => {
      await withDuty(
        { dutyRunsOn: false, dutyRuns: false },
        async ({ laptop, seat, assume, reportSeat }) => {
          const caps = (await call(laptop, "GET", "/relay/v1/capabilities")).body as {
            personas: object;
          };
          expect(caps.personas).not.toHaveProperty("dutyRunsOn");
          expect(caps.personas).not.toHaveProperty("dutyRuns");
          const { proof, personId } = await assume(content);
          const runProof = { runId: "0".repeat(64), secret: "0".repeat(64) };
          for (const command of [
            { op: "put_bundle", bundle: { ...content, dutyRunsOn: "shared" } },
            { op: "session_state", proof, phase: "work" },
            { op: "session_state", runProof },
            { op: "start_run", proof, phase: "work" },
            { op: "tool_used", tool: "shell", runProof },
          ])
            expectError(await invoke(laptop, command), 400, "malformed");
          expectError(
            await call(laptop, "POST", poolPath + "/sandboxes", {
              hostId: poolFacts().limits.id,
              size: "small",
              image: poolExample.sandboxes.images[0]!.digest,
              dutyRuns: true,
            }),
            400,
            "malformed",
          );
          expectError(await reportSeat(personId, seat.machineId), 400, "malformed");
        },
      );
    });
  });
});

describe.skipIf(external)("chat secret scan and approval requests", () => {
  const base = "/relay/v1";
  const chat = base + "/chat";
  const approvals = base + "/approval-requests";
  const capabilities = async (machine: Enrolled) => {
    const reply = await call(machine, "GET", base + "/capabilities");
    expect(reply.status).toBe(200);
    expectSchema("Capabilities", reply.body);
    return reply.body as {
      me: { id: string; login: string };
      chat?: { secretPatternVersion?: string };
      sections: { kind: string; flags: string[] }[];
    };
  };

  it("keeps scanning when discovery is off and hides disabled approval routes", async () => {
    const text = randomText(24);
    const secretScan = { patterns: [{ id: "fixture", pattern: text, ignoreCase: false }] };
    await onOwnFake({ chat: { secretScan } }, async () => {
      const sender = await enrol();
      const signed = await capabilities(sender);
      expect(signed.chat).not.toHaveProperty("secretPatternVersion");
      expect(signed.sections.find(({ kind }) => kind === "chat")?.flags).not.toContain(
        "secret_scan",
      );
      expect(signed.sections.find(({ kind }) => kind === "needs")?.flags).not.toContain(
        "approval_requests",
      );
      expectError(await call(sender, "GET", chat + "/secret-patterns"), 404, "not_found");
      expectError(await call(sender, "GET", approvals), 404, "not_found");
      const channel = (await allConversations(sender)).find(({ name }) => name === "general")!;
      const post = { conversationId: channel.id, key: randomText(8), text: "Summary" };
      const rawBody = Buffer.from(JSON.stringify(post).slice(0, -1) + ',"text":"Another summary"}');
      expectError(
        await client.send(sender.key, "POST", chat + "/messages", {
          token: sender.token,
          device: sender.machineId,
          rawBody,
        }),
        400,
        "malformed",
      );
      expectError(
        await call(sender, "POST", chat + "/messages", { ...post, text }),
        400,
        "secret_detected",
      );
      expect((await call(sender, "POST", chat + "/messages", post)).status).toBe(200);
    });
  });

  it("refuses chat secrets before storage and publishes only the signed pattern version", async () => {
    const text = randomText(24);
    const secretScan = {
      publishPatterns: true,
      patterns: [{ id: "fixture", pattern: text, ignoreCase: false }],
    };
    await onOwnFake({ chat: { secretScan, agentAsks: { enabled: true } } }, async () => {
      const sender = await enrol();
      const receiver = await enrol();
      const signed = await capabilities(sender);
      const receiverId = (await capabilities(receiver)).me.id;
      expect(signed.sections.find(({ kind }) => kind === "chat")?.flags).toContain("secret_scan");
      const publicCaps = await client.send(sender.key, "GET", base + "/capabilities", {
        unsigned: true,
      });
      expect(publicCaps.status).toBe(200);
      expect(publicCaps.body).not.toHaveProperty("chat");
      expectError(
        await client.send(sender.key, "GET", chat + "/secret-patterns", { unsigned: true }),
        401,
        "unauthenticated",
      );
      const discovery = await call(sender, "GET", chat + "/secret-patterns");
      expect(discovery.status).toBe(200);
      expectSchema("ChatSecretPatterns", discovery.body);
      expect(discovery.body).toEqual({
        version: signed.chat?.secretPatternVersion,
        patterns: secretScan.patterns,
      });

      const channel = (await allConversations(sender)).find(({ name }) => name === "general")!;
      const dm = await call(sender, "POST", chat + "/conversations", {
        kind: "dm",
        members: [receiverId],
      });
      expectSchema("ChatConversation", dm.body);
      const dmId = (dm.body as { id: string }).id;
      const asHandle = "h_" + randomText(8);
      const handle = await call(sender, "PUT", chat + "/handles/" + asHandle, {
        name: "writer",
        threadRef: asHandle,
        provider: "codex",
        machineId: sender.machineId,
      });
      expectSchema("ChatHandle", handle.body);
      const targetHandle = "h_" + randomText(8);
      const target = await call(receiver, "PUT", chat + "/handles/" + targetHandle, {
        name: "reader",
        threadRef: targetHandle,
        provider: "codex",
        machineId: receiver.machineId,
      });
      expectSchema("ChatHandle", target.body);
      const ask = {
        asHandle,
        to: { kind: "agent", handle: targetHandle },
        question: "Can you check this?",
      };
      const makePost = (conversationId: string, value: string) => ({
        conversationId,
        text: value,
        key: randomText(8),
      });
      const root = await call(
        sender,
        "POST",
        chat + "/messages",
        makePost(channel.id, "Review notes"),
      );
      expectSchema("ChatMessage", root.body);
      const threadRootId = (root.body as { id: string }).id;
      const question = await call(sender, "POST", chat + "/asks", {
        ...ask,
        threadRootId,
        key: randomText(8),
      });
      expectSchema("ChatAsk", question.body);
      const askPath = chat + "/asks/" + (question.body as { id: string }).id;
      const opened = await call(receiver, "POST", askPath + "/decision", { allow: "once" });
      expect(opened.body).toMatchObject({ state: "open", receipts: [] });
      const answerPath = askPath + "/answer";
      const asksBefore = await allRows(receiver, chat + "/asks", "ChatAsks");
      const threadPath = chat + "/threads/" + threadRootId;
      const threadBefore = await call(sender, "GET", threadPath);
      expect(threadBefore.body).toMatchObject({ root: { text: "Review notes" } });
      const readChanges = async (machine: Enrolled) => {
        const reply = await call(machine, "GET", chat + "/changes?after=0&limit=100");
        expect(reply.status).toBe(200);
        expectSchema("ChatChanges", reply.body);
        return reply.body;
      };
      const before = await Promise.all([readChanges(sender), readChanges(receiver)]);
      const refuse = async (machine: Enrolled, method: string, path: string, payload: object) => {
        const reply = await call(machine, method, path, payload);
        expect(reply.status).toBe(400);
        expect(reply.body).toEqual({
          error: { code: "secret_detected", message: expect.any(String), retryable: false },
        });
        expect(JSON.stringify(reply.body).includes(text)).toBe(false);
      };
      await refuse(sender, "POST", chat + "/messages", makePost(channel.id, text));
      await refuse(sender, "PATCH", chat + "/messages/" + threadRootId, {
        text: "Updated notes",
        card: {
          title: "Check",
          tone: "info",
          fields: [{ label: "Notes", value: text }],
          links: [],
        },
      });
      await refuse(sender, "POST", chat + "/messages", {
        ...makePost(channel.id, text),
        threadRootId,
      });
      await refuse(sender, "POST", chat + "/messages", makePost(dmId, text));
      await refuse(sender, "PUT", chat + "/messages/" + threadRootId + "/progress", {
        asHandle,
        text: "Checking",
        state: "working",
        steps: [{ title: text, state: "working" }],
      });
      await refuse(sender, "POST", chat + "/asks", {
        ...ask,
        threadRootId,
        choices: [text, "Later"],
        key: randomText(8),
      });
      const receipt = { tokens: 10, seconds: 2, tools: [text] };
      await refuse(sender, "POST", chat + "/asks", {
        ...ask,
        threadRootId,
        receipt: { ...receipt, handle: asHandle },
        key: randomText(8),
      });
      await refuse(receiver, "POST", answerPath, { asHandle: targetHandle, text });
      await refuse(receiver, "POST", answerPath, {
        asHandle: targetHandle,
        text: "Checked.",
        receipt: { ...receipt, handle: targetHandle },
      });
      expect(await allRows(receiver, chat + "/asks", "ChatAsks")).toEqual(asksBefore);
      expect(await Promise.all([readChanges(sender), readChanges(receiver)])).toEqual(before);

      expect((await call(sender, "GET", threadPath)).body).toEqual(threadBefore.body);
      const dmMessages = await call(receiver, "GET", chat + "/conversations/" + dmId + "/messages");
      expect(dmMessages.body).toMatchObject({ items: [] });
      expect(
        (await call(receiver, "POST", answerPath, { asHandle: targetHandle, text: "Checked." }))
          .status,
      ).toBe(200);
    });
  });

  it("lists visible requests, allows one eligible decision, and refuses a changed head", async () => {
    const approvalRequests = {
      enabled: true,
      types: [
        {
          id: "release",
          title: "Release",
          permission: "requests.approve",
          handling: "human" as const,
        },
      ],
    };
    const secret = randomText(24);
    const logs: string[] = [];
    const log = (line: string) => logs.push(line);
    const chatConfig = {
      enabled: false,
      secretScan: { patterns: [{ id: "fixture", pattern: secret, ignoreCase: false }] },
    };
    await onOwnFake({ approvalRequests, chat: chatConfig, log }, async () => {
      const admin = await enrol();
      const signed = await capabilities(admin);
      expect(signed.chat).toBeUndefined();
      expect(signed.sections.find(({ kind }) => kind === "needs")?.flags).toContain(
        "approval_requests",
      );
      const customRole = "release_reviewer";
      expect(
        (
          await call(admin, "PUT", base + "/roles/" + customRole, {
            name: "Release reviewer",
            forOutside: false,
            permissions: { "requests.approve": true, "scope.boards": "all" },
          })
        ).status,
      ).toBe(200);
      const first = await enrol({ role: customRole });
      const second = await enrol({ role: customRole });
      const staff = await enrol({ role: "staff" });
      const outsiders = await enrol({ role: customRole, repoKeys: ["sha256:" + randomText(32)] });
      const projectKey = "sha256:" + randomText(32);
      const taskId = "release-task";
      const oldHead = randomText(20);
      const newHead = randomText(20);
      const changeUrl = "https://github.com/example-org/example-app/pull/42";
      const taskUrl = "https://tracker.example.org/team/issue/123";
      const askerUrl = "https://tracker.example.org/users/release-staff";
      const seed = (headSha: string) =>
        client.control("/board/seed", {
          tasks: [
            {
              id: taskId,
              taskUrl,
              askerUrls: { [staff.login]: askerUrl },
              projectKey,
              prs: [{ number: 42, headSha }],
            },
          ],
        });
      await seed(oldHead);
      const input = {
        type: "release",
        projectKey,
        taskId,
        changeUrl,
        head: oldHead,
        steps: ["Publish the release"],
        evidence: [changeUrl + "/files", taskUrl + "/evidence"],
        risks: "Rollout may need a pause.",
      };
      const readNeeds = () => allRows<{ id: string }>(first, base + "/needs", "NeedsPage");
      const needsBefore = await readNeeds();
      expectError(
        await call(staff, "POST", approvals, { ...input, risks: secret }),
        400,
        "secret_detected",
      );
      expect((await call(first, "GET", approvals)).body).toEqual({ items: [] });
      expect(await readNeeds()).toEqual(needsBefore);
      expectError(
        await call(first, "GET", approvals + "/" + secret + "?taskId=" + secret),
        404,
        "not_found",
      );
      expect(logs.at(-1)).toBe("fake relay: GET /relay/v1/approval-requests/{id} -> not_found");
      expectError(
        await call(staff, "POST", approvals, { ...input, evidence: [taskUrl + "4"] }),
        400,
        "malformed",
      );
      const submit = async (person: Enrolled, risks = input.risks) => {
        const reply = await call(person, "POST", approvals, { ...input, risks });
        expect(reply.status, JSON.stringify(reply.body)).toBe(200);
        expectSchema("ApprovalRequest", reply.body);
        return reply.body as { id: string; fingerprint: string };
      };
      const request = await submit(staff);
      expect(request).toMatchObject({ taskUrl, askerUrl });
      const waiting = await submit(first, "Follow-up release may need a pause.");
      expect(waiting).toMatchObject({ taskUrl });
      expect(waiting).not.toHaveProperty("askerUrl");
      const path = approvals + "/" + request.id;
      const list = await call(first, "GET", approvals + "?taskId=" + taskId + "&limit=1");
      expectSchema("ApprovalRequestPage", list.body);
      const cursor = [request.id, waiting.id].sort()[0];
      expect(list.body).toMatchObject({ items: [{ id: cursor }], nextCursor: cursor });
      const next = await call(first, "GET", approvals + "?limit=1&cursor=" + cursor);
      expect(next.body).toMatchObject({ items: [{ id: [request.id, waiting.id].sort()[1] }] });
      expect(next.body).not.toHaveProperty("nextCursor");
      expect((await call(staff, "GET", path)).body).toMatchObject({
        id: request.id,
        canDecide: false,
      });
      expectError(await call(outsiders, "GET", path), 404, "not_found");
      expect((await call(first, "GET", path)).body).toMatchObject({
        id: request.id,
        canDecide: true,
      });
      const needs = async (machine: Enrolled, id: string) =>
        (await allRows<{ id: string }>(machine, base + "/needs", "NeedsPage")).find(
          (item) => item.id === id,
        );
      for (const person of [first, second]) {
        expect(await needs(person, request.id)).toEqual({
          id: request.id,
          kind: "approval_request",
          title: "An approval request needs your attention",
          createdAt: expect.any(String),
        });
      }
      const decide = { outcome: "approved", fingerprint: request.fingerprint };
      const denied = await call(staff, "POST", path + "/decide", decide);
      expectError(denied, 403, "role_permission_missing");
      expect(denied.body).toMatchObject({ error: { details: { rule: "requests.approve" } } });
      expectError(
        await call(first, "POST", path + "/decide", { ...decide, fingerprint: randomText(32) }),
        409,
        "approval_binding_changed",
      );
      const results = await Promise.all([
        call(first, "POST", path + "/decide", decide),
        call(second, "POST", path + "/decide", { ...decide, outcome: "declined" }),
      ]);
      const winner = results[0]!.status === 200 ? first : second;
      const receipt = results.find(({ status }) => status === 200)!;
      const loser = results.find(({ status }) => status !== 200)!;
      const outcome = winner === first ? "approved" : "declined";
      expectSchema("ApprovalRequest", receipt.body);
      expect(receipt.body).toMatchObject({
        decision: { decider: { login: winner.login }, outcome, fingerprint: request.fingerprint },
      });
      expectError(loser, 409, "approval_already_decided");
      expect(loser.body).toMatchObject({
        error: { details: { decider: { login: winner.login }, outcome } },
      });
      expect(await needs(first, request.id)).toBeUndefined();
      expect((await call(staff, "POST", approvals, input)).body).toMatchObject({
        id: request.id,
        decision: { outcome },
      });

      await seed(newHead);
      const decidedAfterPush = await call(second, "GET", path);
      expect(decidedAfterPush.body).toMatchObject({
        decision: { outcome, decider: { login: winner.login } },
      });
      if (outcome === "approved") {
        expect(await needs(first, request.id)).toMatchObject({ kind: "approval_request" });
        expect(decidedAfterPush.body).toHaveProperty("staleAt", expect.any(String));
      } else {
        expect(await needs(first, request.id)).toBeUndefined();
        expect(decidedAfterPush.body).not.toHaveProperty("staleAt");
      }
      const waitingPath = approvals + "/" + waiting.id;
      expectError(
        await call(first, "POST", waitingPath + "/decide", {
          ...decide,
          fingerprint: waiting.fingerprint,
        }),
        409,
        "approval_head_changed",
      );
      expect((await call(first, "GET", waitingPath)).body).toMatchObject({
        staleAt: expect.any(String),
        canDecide: false,
      });
      await seed(oldHead);
      expectError(
        await call(first, "POST", waitingPath + "/decide", {
          ...decide,
          fingerprint: waiting.fingerprint,
        }),
        409,
        "approval_head_changed",
      );
    });
  });
});

describe.skipIf(external)("role templates", () => {
  const roleIds = async (admin: Enrolled) => {
    const { body } = await call(admin, "GET", "/relay/v1/roles");
    expectSchema("Roles", body);
    return (body as { items: { id: string }[] }).items.map(({ id }) => id);
  };

  it("lets an admin remove an unused template under chat_policy", async () => {
    await onOwnFake({ chat: { reviewPolicy: { severities: [] } } }, async () => {
      const admin = await enrol();
      expect(await roleIds(admin)).toContain("contractor");
      const removed = await call(admin, "DELETE", "/relay/v1/roles/contractor");
      expect(removed.status).toBe(204);
      expect(await roleIds(admin)).not.toContain("contractor");
    });
  });

  it("creates one role with every permission when the template pack is off", async () => {
    await onOwnFake({ roles: { templatePack: false }, feedback: { url: "" } }, async (relay) => {
      // The first person names no role.
      const started = await startPairing();
      await confirm(started, { login: newLogin() });
      const { token } = await poll(started);
      expect(token).toBeDefined();
      const admin = await enrol({ role: "admin" });
      expect(await roleIds(admin)).toEqual(["admin"]);
      const { body } = await call(admin, "GET", "/relay/v1/capabilities");
      expectSchema("Capabilities", body);
      expect(body).toMatchObject({
        me: { role: { id: "admin" }, permissions: expect.arrayContaining(["relay.admin"]) },
        feedback: { url: "" },
      });
      // A later person without a named role gets none: no default role exists.
      const late = await startPairing();
      expect(() => relay.approve(late.confirmCode, { login: newLogin() })).toThrow();
    });
  });
});

describe.skipIf(external)("chat policy and configurable limits", () => {
  const chat = "/relay/v1/chat/";
  const reviewPolicy = { severities: [] };
  const configurableLimits = {
    maxTextBytes: 16384,
    maxChannels: 500,
    maxManagers: 199,
    maxChannelMembers: 2,
    rate: {
      postsPerMinute: 3,
      postsPerHour: 120,
      openAsks: 5,
      hopCap: 4,
      pairPerMinute: 20,
      agentAsks: { sameQuestion: 3, declineCooloffSeconds: 3600 },
    },
  };
  const capabilities = async (machine: Enrolled) => {
    const { body } = await call(machine, "GET", "/relay/v1/capabilities");
    expectSchema("Capabilities", body);
    return body as {
      me: { id: string; login: string; role: { id: string }; permissions: string[] };
      chat: typeof configurableLimits;
      sections: { kind: string; flags: string[] }[];
    };
  };
  const register = async (
    machine: Enrolled,
    name: string,
    wake?: "everyone" | "owner" | "nobody",
  ) => {
    const id = "h_" + randomText(8);
    const { body } = await call(machine, "PUT", chat + "handles/" + id, {
      threadRef: id,
      name,
      provider: "codex",
      machineId: machine.machineId,
      wake,
    });
    expectSchema("ChatHandle", body);
    return body as { id: string; owner: { id: string }; wake: string };
  };
  const channel = (person: Enrolled, managers?: { id: string; login: string }[]) =>
    call(person, "POST", chat + "conversations", {
      kind: "channel",
      name: "work-" + randomText(4),
      template: "general",
      managers,
    });
  const post = (
    person: Enrolled,
    conversationId: string,
    text: string,
    extra?: { threadRootId?: string; asHandle?: string },
  ) =>
    call(person, "POST", chat + "messages", {
      conversationId,
      text,
      key: randomText(8),
      ...extra,
    });

  it("keeps cross-owner mentions and their follows inbox-only and uses wake settings for DMs", async () => {
    await onOwnFake({ chat: { reviewPolicy } }, async () => {
      const sender = await enrol(),
        receiver = await enrol();
      const target = await register(receiver, "reader", "everyone");
      const mention = "@" + receiver.login + "/reader";
      const conversationId = (await allConversations(sender)).find(
        ({ name }) => name === "general",
      )!.id;
      const root = await post(sender, conversationId, mention);
      expectSchema("ChatMessage", root.body);
      const threadRootId = (root.body as { id: string }).id;
      const reply = await post(sender, conversationId, "Here is an update.", { threadRootId });
      expectSchema("ChatMessage", reply.body);
      const ownerReply = await post(receiver, conversationId, "Another update.", { threadRootId });
      expectSchema("ChatMessage", ownerReply.body);
      const senderHandle = await register(sender, "writer");
      expect(senderHandle.wake).toBe("owner");
      const agentMention = await post(sender, conversationId, mention, {
        asHandle: senderHandle.id,
      });
      expectSchema("ChatMessage", agentMention.body);
      const ownerMention = await post(receiver, conversationId, mention);
      expectSchema("ChatMessage", ownerMention.body);
      const ownThread = await post(receiver, conversationId, "My own thread.", {
        asHandle: target.id,
      });
      expectSchema("ChatMessage", ownThread.body);
      const followed = await post(sender, conversationId, "A colleague’s reply.", {
        threadRootId: (ownThread.body as { id: string }).id,
      });
      expectSchema("ChatMessage", followed.body);
      const dm = await call(sender, "POST", chat + "conversations", {
        kind: "dm",
        members: [target.id],
      });
      expectSchema("ChatConversation", dm.body);
      const dmId = (dm.body as { id: string }).id;
      const direct = await post(sender, dmId, "Direct update.");
      expectSchema("ChatMessage", direct.body);
      const ownerOnly = await call(receiver, "PUT", chat + "me/agents/wake", { wake: "owner" });
      expect(ownerOnly.status).toBe(204);
      const quiet = await post(sender, dmId, "Quiet update.");
      expectSchema("ChatMessage", quiet.body);

      const delivery = (message: Reply, reason: string, wakes: boolean) =>
        expect.objectContaining({ messageId: (message.body as { id: string }).id, reason, wakes });
      const waking = await allRows(receiver, chat + "deliveries", "ChatDeliveries");
      expect(waking).toMatchObject(
        expect.arrayContaining([
          delivery(ownerMention, "mention", true),
          delivery(followed, "follow", true),
          delivery(direct, "dm", true),
        ]),
      );
      const inbox = await call(receiver, "POST", chat + "inbox", { asHandle: target.id });
      expect(inbox.body).toMatchObject({
        items: expect.arrayContaining([
          delivery(root, "mention", false),
          delivery(reply, "follow", false),
          delivery(ownerReply, "follow", false),
          delivery(agentMention, "mention", false),
          delivery(quiet, "dm", false),
        ]),
      });
    });
  });

  it.each([false, true])(
    "shares both posting limits across one owner's handles (configured=%s)",
    async (configured) => {
      const limits = configured
        ? {
            ...configurableLimits,
            maxChannelMembers: 3,
            rate: { ...configurableLimits.rate, postsPerHour: 4 },
          }
        : undefined;
      vi.useFakeTimers({ toFake: ["Date"] });
      let time = Date.parse("2026-01-01T00:00:00Z");
      const nextMinute = () => vi.setSystemTime((time += 60_000));
      vi.setSystemTime(time);
      try {
        await onOwnFake({ chat: limits ? { configurableLimits: limits } : true }, async () => {
          const first = await enrol(),
            second = await enrol({ login: first.login }),
            other = await enrol();
          const a = await register(first, "writer"),
            b = await register(second, "helper");
          const c = await register(other, "writer");
          const caps = await capabilities(first);
          const { postsPerMinute, postsPerHour } = caps.chat.rate;
          expect(postsPerMinute).toBe(configured ? 3 : 10);
          expect(postsPerHour).toBe(configured ? 4 : 120);
          const id = (await allConversations(first)).find(({ name }) => name === "general")!.id;
          const send = (person: Enrolled, handle: string) =>
            post(person, id, "Update", { asHandle: handle });
          for (let i = 0; i < postsPerHour; i++) {
            if (i > 0 && i % postsPerMinute === 0) {
              expectError(await send(second, b.id), 429, "rate_limited");
              nextMinute();
            }
            expectSchema("ChatMessage", (await send(first, a.id)).body);
          }
          nextMinute();
          expectError(await send(second, b.id), 429, "rate_limited");
          expectSchema("ChatMessage", (await send(other, c.id)).body);
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("counts the creator and managers against capacity when creating a channel", async () => {
    await onOwnFake({ chat: { configurableLimits } }, async () => {
      const creator = await enrol();
      const reference = async () => {
        const { id, login } = (await capabilities(await enrol())).me;
        return { id, login };
      };
      const first = await reference(),
        second = await reference();
      expectSchema("ChatConversation", (await channel(creator, [first])).body);
      expectError(await channel(creator, [first, second]), 409, "capacity");
    });
  });

  it("skips automatic admission when a default channel is full", async () => {
    const log: string[] = [];
    await onOwnFake({ chat: { configurableLimits }, log: (line) => log.push(line) }, async () => {
      const admin = await enrol();
      expect(await allConversations(admin)).toContainEqual(
        expect.objectContaining({
          name: "general",
          defaultChannel: true,
          me: expect.objectContaining({ member: true }),
        }),
      );
      const newcomer = await enrol();
      const { me } = await capabilities(newcomer);
      const members = await allRows(admin, chat + "conversations/c_general/members", "ChatMembers");
      expect(members).toHaveLength(2);
      expect(members).not.toContainEqual(expect.objectContaining({ id: me.id }));
      expect(log).toContainEqual(expect.stringMatching(/general.*full/i));
    });
  });

  it("advertises the flags and gives a new person Member without outsider DMs", async () => {
    await onOwnFake(
      {
        chat: {
          reviewPolicy,
          configurableLimits,
          agentAsks: { enabled: true },
        },
      },
      async () => {
        const admin = await enrol();
        const started = await startPairing();
        const login = newLogin();
        await confirm(started, { login });
        const approved = await poll(started);
        const newcomer = {
          ...started,
          login,
          machineId: approved.machineId!,
          token: approved.token!,
        };
        const caps = await capabilities(newcomer);
        expect(caps.sections.find(({ kind }) => kind === "chat")?.flags).toEqual(
          expect.arrayContaining(["chat_policy", "configurable_limits"]),
        );
        expect(caps.me.role).toMatchObject({ id: "member", name: "Member" });
        expect(caps.me.permissions).not.toContain("dm.outsiders");
        expect((await capabilities(admin)).me.permissions).not.toContain("dm.outsiders");
        expect((await capabilities(await enrol({ role: "staff" }))).me.permissions).not.toContain(
          "dm.outsiders",
        );
      },
    );
  });

  it("allows removing an unused role template", async () => {
    await onOwnFake({ chat: { reviewPolicy } }, async () => {
      const admin = await enrol();
      const roles = "/relay/v1/roles";
      expect((await call(admin, "DELETE", roles + "/contractor")).status).toBe(204);
      expect((await call(admin, "GET", roles)).body).toMatchObject({
        items: expect.not.arrayContaining([expect.objectContaining({ id: "contractor" })]),
      });
    });
  });

  it("lets a manager and an admin read deletion details and denies an ordinary member", async () => {
    await onOwnFake({ chat: { reviewPolicy } }, async () => {
      const founder = await enrol(),
        manager = await enrol({ role: "staff" }),
        member = await enrol({ role: "member" });
      const role = await call(founder, "PUT", "/relay/v1/roles/moderation_reader", {
        name: "Moderation reader",
        forOutside: false,
        permissions: { "relay.admin": true, "channels.seePublic": true },
      });
      expectSchema("RoleDetail", role.body);
      const admin = await enrol({ role: "moderation_reader" });
      const created = await channel(manager);
      expectSchema("ChatConversation", created.body);
      const id = (created.body as { id: string }).id;
      const path = chat + "conversations/" + id + "/members/";
      const { me } = await capabilities(member);
      expect((await call(manager, "PUT", path + me.id)).status).toBe(200);
      const message = await post(member, id, "Please remove this.");
      expectSchema("ChatMessage", message.body);
      const target = chat + "messages/" + (message.body as { id: string }).id;
      expectError(await call(manager, "DELETE", target), 403, "forbidden");
      expectSchema("ChatMessage", (await call(founder, "DELETE", target)).body);
      for (const reader of [manager, admin]) {
        const details = await call(reader, "GET", target + "/deletion");
        expectSchema("ChatDeletion", details.body);
        expect(details.body).toMatchObject({ deletedBy: { login: founder.login } });
      }
      expectError(await call(member, "GET", target + "/deletion"), 404, "not_found");
    });
  });

  it("rejects an invalid configurable limit at startup and names its key", async () => {
    const start = () =>
      startFakeRelay({
        chat: {
          configurableLimits: {
            ...configurableLimits,
            rate: { ...configurableLimits.rate, hopCap: 0 },
          },
        },
      }).then((relay) => relay.close());
    await expect(start()).rejects.toThrow(/chat\.limits.*hopCap/s);
  });
});

describe("company persona contract", () => {
  const root = "/relay/v1/personas";
  const config = {
    name: "Release guide",
    models: [{ provider: "codex", id: "worker-model" }],
    repositories: ["github.com/example-org/example-app"],
    requestPolicies: [],
    bufferWhileHeld: false,
    showUsage: false,
    delegatePermissions: { "board.signOff": [] },
  };
  const bundle = {
    instructions: "Review release notes.",
    skills: [],
    tools: [{ name: "review", repositoryAccess: true }],
    settings: {},
  };
  const permissionRole = {
    name: "Persona operator",
    forOutside: false,
    permissions: {
      "persona.manage": true,
      "persona.assume": true,
      "persona.use": true,
      "persona.approve": true,
      "persona.reports": true,
      "board.signOff": true,
    },
  };

  it.skipIf(external)("keeps the persona capability and routes off by default", async () => {
    const machine = await enrol();
    const caps = await call(machine, "GET", "/relay/v1/capabilities");
    expect(caps.body).not.toHaveProperty("personas");
    expectError(await call(machine, "GET", root), 404, "not_found");
  });

  it("refuses a heartbeat activity record carrying the retired member", async () => {
    const machine = await enrol();
    const facts = factsFor(machine) as ReturnType<typeof factsFor> & {
      activity: Record<string, unknown>[];
    };
    const invalid = { ...facts, activity: [{ ...facts.activity[0], persona: "release-guide" }] };
    expectError(await call(machine, "POST", "/relay/v1/facts", invalid), 400, "malformed");
    expect((await call(machine, "POST", "/relay/v1/facts", facts)).status).toBe(200);
  });

  it.skipIf(external)(
    "binds the company persona duty, approvals and actions to live authority",
    async () => {
      let now = 1_800_000_000_000;
      const originalHead = "a".repeat(40);
      let head = originalHead;
      const personas = {
        clock: () => now,
        change: () => ({
          head,
          checksPassed: true,
          reviewClear: true,
          upToDate: true,
        }),
      };
      await onOwnFake({ personas, chat: true }, async () => {
        const admin = await enrol();
        expect(
          (await call(admin, "PUT", "/relay/v1/roles/persona_operator", permissionRole)).status,
        ).toBe(200);
        const operator = await enrol({ role: "persona_operator" });
        const second = await enrol({ role: "persona_operator" });
        const requester = await enrol({ role: "staff" });
        const samePersonOtherDevice = await enrol({
          login: operator.login,
          role: "persona_operator",
        });
        const invoke = (machine: Enrolled, command: PersonaCommand) =>
          call(machine, "POST", root + "/release-guide", command);
        const ok = async (machine: Enrolled, command: PersonaCommand) => {
          const reply = await invoke(machine, command);
          expect(reply.status, JSON.stringify(reply.body)).toBe(200);
          expectSchema("PersonaResult", reply.body);
          return reply.body as PersonaResult;
        };
        expect((await call(operator, "GET", "/relay/v1/capabilities")).body).toHaveProperty(
          "personas.version",
          1,
        );
        expect(
          (await client.send(operator.key, "GET", "/relay/v1/capabilities")).body,
        ).not.toHaveProperty("personas");
        expect((await call(operator, "GET", root)).body).toEqual({ items: [] });
        expectError(await invoke(admin, { op: "configure", config }), 403, "forbidden");
        await ok(operator, { op: "configure", config });
        const stored = await ok(operator, { op: "put_bundle", bundle });
        if (stored.op !== "bundle") throw new Error("expected an uploaded bundle");
        const { bundleHash } = stored;
        await ok(operator, { op: "approve_bundle", bundleHash });
        const start = { op: "start", mode: "duty", bundleHash, model: config.models[0]! } as const;
        expectError(
          await invoke(operator, { ...start, model: { ...start.model, id: "other" } }),
          403,
          "persona_model_not_allowed",
        );
        const firstSession = await ok(operator, start);
        const secondSession = await ok(second, start);
        if (firstSession.op !== "session" || secondSession.op !== "session")
          throw new Error("expected sessions");
        const proof = { sessionId: firstSession.session.sessionId, bundleHash, model: start.model };
        const secondProof = { ...proof, sessionId: secondSession.session.sessionId };
        await ok(operator, { op: "assume", proof });
        const blocked = await invoke(second, { op: "assume", proof: secondProof });
        expectError(blocked, 409, "persona_duty_held");
        expect(JSON.stringify(blocked.body)).toContain(operator.login);

        const pending = await ok(requester, {
          op: "request",
          request: {
            kind: "request",
            requestType: "review",
            text: "Review the notes",
            repository: config.repositories[0]!,
          },
        });
        if (pending.op !== "request") throw new Error("expected a request");
        const requestId = pending.request.id;
        expect((await call(second, "GET", "/relay/v1/needs")).body).toMatchObject({
          items: expect.arrayContaining([
            expect.objectContaining({ personaRequestId: requestId, kind: "review_question" }),
          ]),
        });
        const decide = {
          op: "decide_request",
          requestId,
          decision: "accept",
          reason: "In scope",
        } as const;
        await ok(second, decide);
        expectError(await invoke(operator, decide), 409, "persona_decision_closed");
        expect((await call(second, "GET", "/relay/v1/needs")).body).not.toMatchObject({
          items: expect.arrayContaining([expect.objectContaining({ id: requestId })]),
        });
        const action = {
          op: "act",
          proof,
          requestId,
          target: { kind: "tool", name: "review", repository: config.repositories[0]! },
        } as const;
        const wrongHash = (bundleHash[0] === "f" ? "0" : "f") + bundleHash.slice(1);
        expectError(
          await invoke(operator, { ...action, proof: { ...proof, bundleHash: wrongHash } }),
          409,
          "persona_bundle_outdated",
        );
        expectError(await invoke(samePersonOtherDevice, action), 403, "forbidden");
        expectError(
          await invoke(operator, {
            ...action,
            target: { ...action.target, repository: "github.com/example-org/other" },
          }),
          403,
          "forbidden",
        );
        expect(await ok(operator, action)).toMatchObject({
          op: "recorded",
          audit: { operator: { login: operator.login }, requester: { login: requester.login } },
        });
        expectError(
          await call(requester, "POST", "/relay/v1/chat/conversations", {
            kind: "dm",
            members: ["release-guide"],
          }),
          403,
          "chat_dm_restricted",
        );

        const agentId = "h_persona_requester";
        expect(
          (
            await call(requester, "PUT", "/relay/v1/chat/handles/" + agentId, {
              name: "release-helper",
              provider: "codex",
              threadRef: agentId,
              machineId: requester.machineId,
            })
          ).status,
        ).toBe(200);
        const recipient = await ok(requester, { op: "start_agent_session", agentId });
        if (recipient.op !== "agent_session") throw new Error("expected an agent session");
        const { agentProof } = recipient;
        const scope = {
          kind: "pull_request",
          repository: config.repositories[0]!,
          number: 12,
          head: originalHead,
        } as const;
        const permission = "board.signOff";
        const proposed = await ok(operator, {
          op: "propose_grant",
          proof,
          grant: {
            permission,
            agentId,
            agentSessionId: agentProof.sessionId,
            requestId,
            scope,
            expiresAt: rfc3339(now + 600_000),
            conditions: [{ kind: "checks_passed" }, { kind: "requester_role", role: "staff" }],
          },
        });
        if (proposed.op !== "grant") throw new Error("expected a grant");
        const grantId = proposed.grant.id;
        await ok(second, {
          op: "decide_grant",
          grantId,
          decision: "accept",
          reason: "Checks passed",
        });
        const useGrant = { op: "use_grant", grantId, agentProof, permission, scope } as const;
        expect((await ok(requester, useGrant)).op).toBe("recorded");
        expectError(await invoke(second, useGrant), 403, "forbidden");
        head = "b".repeat(40);
        expectError(await invoke(requester, useGrant), 409, "persona_grant_condition_failed");
        head = originalHead;
        expectError(await invoke(requester, useGrant), 409, "persona_grant_condition_failed");

        const note = { goal: "Review the notes", done: "Checked wording", next: "Verify links" };
        expect(await ok(operator, { op: "heartbeat", proof, note, exhausted: true })).toEqual({
          op: "duty",
          duty: null,
        });
        await ok(second, { op: "assume", proof: secondProof });
        expect(await ok(second, { op: "session_state", proof: secondProof })).toMatchObject({
          note,
        });
        expect(await ok(second, { op: "queue", proof: secondProof })).toMatchObject({
          items: expect.arrayContaining([
            expect.objectContaining({ id: requestId, state: "accepted" }),
          ]),
        });
        now += 60_001;
        expect((await call(operator, "GET", root)).body).toMatchObject({ items: [{ duty: null }] });

        const personal = await ok(operator, { ...start, mode: "personal" });
        const otherPersonal = await ok(second, { ...start, mode: "personal" });
        if (personal.op !== "session" || otherPersonal.op !== "session")
          throw new Error("expected a personal session");
        const privateProof = { ...proof, sessionId: personal.session.sessionId };
        const proposal = await ok(operator, {
          op: "propose_memory",
          proof: privateProof,
          text: "Proofread the title twice",
        });
        if (proposal.op !== "memory") throw new Error("expected proposed memory");
        await ok(second, {
          op: "decide_memory",
          memoryId: proposal.memory.id,
          decision: "refuse",
          reason: "Keep it private",
        });
        expect(await ok(operator, { op: "session_state", proof: privateProof })).toMatchObject({
          memory: [{ state: "private" }],
        });
        expect(
          await ok(second, {
            op: "session_state",
            proof: { ...proof, sessionId: otherPersonal.session.sessionId },
          }),
        ).toMatchObject({
          memory: [],
        });
        expect(await ok(second, { op: "reports" })).toEqual({ op: "reports", items: [] });
      });
    },
  );
  async function withPersona(
    run: (fixture: Awaited<ReturnType<typeof setupPersona>>) => Promise<void>,
    options: { companyConditions?: boolean; usage?: boolean } = {},
  ) {
    const change = { head: "a".repeat(40), checksPassed: true, reviewClear: true, upToDate: true };
    await onOwnFake(
      { personas: { clock: () => 1_800_000_000_000, change: () => change }, chat: true },
      async () => {
        await run(await setupPersona(options, change));
      },
    );
  }

  async function setupPersona(
    options: { companyConditions?: boolean; usage?: boolean },
    change: { head: string; checksPassed: boolean; reviewClear: boolean; upToDate: boolean },
  ) {
    const admin = await enrol();
    const role = "persona_operator";
    expect((await call(admin, "PUT", "/relay/v1/roles/" + role, permissionRole)).status).toBe(200);
    const operator = await enrol({ role });
    const requester = await enrol({ role: "staff" });
    const invoke = (actor: Enrolled, command: unknown) =>
      call(actor, "POST", root + "/release-guide", command);
    const ok = async (actor: Enrolled, command: unknown) => {
      const reply = await invoke(actor, command);
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expectSchema("PersonaResult", reply.body);
      return reply.body as PersonaResult;
    };
    const catalog = async () => {
      const reply = await call(operator, "GET", root);
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expectSchema("PersonaCatalog", reply.body);
      return reply.body;
    };
    const settings = {
      ...config,
      showUsage: options.usage ?? false,
      delegatePermissions: options.companyConditions
        ? { "board.signOff": [{ kind: "checks_passed" }] }
        : config.delegatePermissions,
    };
    await ok(operator, { op: "configure", config: settings });
    const upload = async (instructions: string) => {
      const result = await ok(operator, { op: "put_bundle", bundle: { ...bundle, instructions } });
      if (result.op !== "bundle") throw new Error("expected a bundle");
      await ok(operator, { op: "approve_bundle", bundleHash: result.bundleHash });
      return result.bundleHash;
    };
    const bundleHash = await upload(bundle.instructions);
    const start = { op: "start", mode: "duty", model: config.models[0]!, bundleHash } as const;
    const session = await ok(operator, start);
    if (session.op !== "session") throw new Error("expected a session");
    const proof = { sessionId: session.session.sessionId, model: start.model, bundleHash };
    await ok(operator, { op: "assume", proof });

    const repository = config.repositories[0]!;
    const agentId = "h_grantee";
    const registerHandle = async (handle: string) => {
      const reply = await call(requester, "PUT", "/relay/v1/chat/handles/" + handle, {
        name: handle === agentId ? "grantee" : "other-agent",
        provider: "codex",
        threadRef: handle,
        machineId: requester.machineId,
      });
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    };
    const startAgent = async (agentId: string) => {
      const result = await ok(requester, { op: "start_agent_session", agentId });
      if (result.op !== "agent_session") throw new Error("expected an agent session");
      return result.agentProof;
    };
    await registerHandle(agentId);
    const agentProof = await startAgent(agentId);
    const request = await ok(requester, {
      op: "request",
      request: { kind: "request", requestType: "review", text: "Review the notes", repository },
    });
    if (request.op !== "request") throw new Error("expected a request");
    const requestId = request.request.id;
    await ok(operator, { op: "decide_request", requestId, decision: "accept", reason: "In scope" });
    const scope = { kind: "pull_request", repository, number: 12, head: change.head } as const;
    const permission = "board.signOff";
    const propose = {
      op: "propose_grant",
      proof,
      grant: {
        agentId,
        agentSessionId: agentProof.sessionId,
        permission,
        scope,
        requestId,
        conditions: [],
        expiresAt: rfc3339(1_800_000_600_000),
      },
    } as const;
    const proposeGrant = async () => {
      const proposed = await ok(operator, propose);
      if (proposed.op !== "grant") throw new Error("expected a grant");
      const grantId = proposed.grant.id;
      const decide = {
        op: "decide_grant",
        grantId,
        decision: "accept",
        reason: "In scope",
      } as const;
      const use = { op: "use_grant", grantId, agentProof, permission, scope } as const;
      return { decide, use, grant: proposed.grant };
    };
    return {
      role,
      operator,
      requester,
      invoke,
      ok,
      catalog,
      settings,
      upload,
      start,
      proof,
      propose,
      proposeGrant,
      registerHandle,
      startAgent,
      change,
    };
  }

  it.skipIf(external)(
    "requires company conditions on issue and use with an empty proposal",
    async () => {
      await withPersona(
        async (f) => {
          f.change.checksPassed = false;
          expectError(await f.invoke(f.operator, f.propose), 409, "persona_grant_condition_failed");
          f.change.checksPassed = true;
          const { decide, use, grant } = await f.proposeGrant();
          expect(grant.conditions).toEqual([{ kind: "checks_passed" }]);
          f.change.checksPassed = false;
          expectError(await f.invoke(f.operator, decide), 409, "persona_grant_condition_failed");
          f.change.checksPassed = true;
          await f.ok(f.operator, decide);
          f.change.checksPassed = false;
          expectError(await f.invoke(f.requester, use), 409, "persona_grant_condition_failed");
          f.change.checksPassed = true;
          const extra = await f.ok(f.operator, {
            ...f.propose,
            grant: { ...f.propose.grant, conditions: [{ kind: "review_clear" }] },
          });
          expect(extra).toMatchObject({
            grant: { conditions: [{ kind: "checks_passed" }, { kind: "review_clear" }] },
          });
          await f.ok(f.operator, {
            op: "configure",
            config: {
              ...f.settings,
              delegatePermissions: {
                "board.signOff": [{ kind: "checks_passed" }, { kind: "review_clear" }],
              },
            },
          });
          f.change.reviewClear = false;
          expectError(await f.invoke(f.requester, use), 409, "persona_grant_condition_failed");
        },
        { companyConditions: true },
      );
    },
  );

  it.skipIf(external)(
    "requires an agent session proof in addition to the signed device",
    async () => {
      await withPersona(async (f) => {
        const { decide, use } = await f.proposeGrant();
        await f.ok(f.operator, decide);
        const { agentProof, ...deviceOnly } = use;
        expectError(await f.invoke(f.requester, deviceOnly), 400, "malformed");
        const otherId = "h_other";
        await f.registerHandle(otherId);
        const otherProof = await f.startAgent(otherId);
        expectError(
          await f.invoke(f.requester, { ...use, agentProof: otherProof }),
          403,
          "forbidden",
        );
        expectError(
          await f.invoke(f.requester, {
            ...use,
            agentProof: {
              sessionId: agentProof.sessionId,
              secret: otherProof.secret,
            },
          }),
          403,
          "forbidden",
        );
        expect((await f.ok(f.requester, use)).op).toBe("recorded");
        await f.startAgent(f.propose.grant.agentId);
        expectError(await f.invoke(f.requester, use), 403, "forbidden");
      });
    },
  );

  it.skipIf(external)("voids a grant on PR sync even if its head returns before use", async () => {
    await withPersona(async (f) => {
      const { decide, use } = await f.proposeGrant();
      await f.ok(f.operator, decide);
      for (const head of ["b".repeat(40), f.change.head]) {
        await client.control("/board/seed", {
          tasks: [
            {
              id: "release",
              repository: "example-org/example-app",
              prs: [{ number: 12, headSha: head }],
            },
          ],
        });
      }
      expectError(await f.invoke(f.requester, use), 409, "persona_grant_condition_failed");
    });
  });

  it.skipIf(external)(
    "limits grant approvals and decisions to readers of the request",
    async () => {
      await withPersona(async (f) => {
        const limited = await enrol({ role: f.role, repoKeys: ["sha256:" + "0".repeat(64)] });
        const { decide, grant } = await f.proposeGrant();
        expect(await f.ok(limited, { op: "approvals" })).toMatchObject({ grants: [] });
        expectError(await f.invoke(limited, decide), 404, "not_found");
        expect(await f.ok(f.operator, { op: "approvals" })).toMatchObject({
          grants: [{ id: grant.id }],
        });
        await f.ok(f.operator, decide);
      });
    },
  );

  it.skipIf(external)("exposes usage in heartbeat and catalog only while enabled", async () => {
    await withPersona(
      async (f) => {
        const heartbeat = { op: "heartbeat", proof: f.proof, exhausted: false, usagePercent: 37 };
        expect(await f.ok(f.operator, heartbeat)).toMatchObject({ duty: { usagePercent: 37 } });
        expect(await f.catalog()).toMatchObject({ items: [{ duty: { usagePercent: 37 } }] });
        await f.ok(f.operator, { op: "configure", config: { ...f.settings, showUsage: false } });
        expect(await f.ok(f.operator, heartbeat)).not.toHaveProperty("duty.usagePercent");
        expect(await f.catalog()).not.toHaveProperty("items.0.duty.usagePercent");
      },
      { usage: true },
    );
  });

  it.skipIf(external)(
    "only returns a hand-off note to the current session holding duty",
    async () => {
      await withPersona(async (f) => {
        const note = { goal: "Review the notes", done: "Checked wording", next: "Verify links" };
        await f.ok(f.operator, { op: "heartbeat", proof: f.proof, note, exhausted: false });
        const other = await enrol({ role: f.role });
        expect(await f.ok(other, f.start)).not.toHaveProperty("note");
        expect(await f.ok(f.operator, f.start)).not.toHaveProperty("note");
        expect(await f.ok(f.operator, { op: "session_state", proof: f.proof })).toMatchObject({
          note,
        });
      });
    },
  );

  it.skipIf(external)(
    "clears stale duty after a successful action with the approved bundle",
    async () => {
      await withPersona(async (f) => {
        const bundleHash = await f.upload("Review the revised release notes.");
        expect(await f.catalog()).toMatchObject({ items: [{ duty: { stale: true } }] });
        await f.ok(f.operator, {
          op: "act",
          proof: { ...f.proof, bundleHash },
          target: { kind: "tool", name: "review", repository: config.repositories[0]! },
        });
        expect(await f.catalog()).toMatchObject({ items: [{ duty: { stale: false } }] });
      });
    },
  );
});

describe("agent lane and recipes", () => {
  const chat = "/relay/v1/chat/";
  const offered = async (context: TestContext, machine: Enrolled) => {
    const { sections } = (await call(machine, "GET", "/relay/v1/capabilities")).body as {
      sections: { kind: string; flags: string[] }[];
    };
    const flags = sections.find((s) => s.kind === "chat")?.flags ?? [];
    if (!external) expect(flags).toEqual(expect.arrayContaining(["agent_lane", "recipes"]));
    if (!flags.includes("agent_lane")) context.skip("This relay has no agent lane yet.");
  };
  const personId = async (machine: Enrolled) =>
    ((await call(machine, "GET", "/relay/v1/capabilities")).body as { me: { id: string } }).me.id;
  const register = async (machine: Enrolled, name: string, recipe = false) => {
    const id = "h_" + randomText(8);
    const reply = await call(machine, "PUT", chat + "handles/" + id, {
      ...(recipe ? { kind: "recipe" } : { threadRef: id }),
      name,
      provider: "codex",
      machineId: machine.machineId,
    });
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expectSchema("ChatHandle", reply.body);
    return id;
  };
  const setup = async () => {
    const owner = await enrol(),
      colleague = await enrol(),
      colleagueId = await personId(colleague);
    const created = await call(owner, "POST", chat + "conversations", {
      kind: "channel",
      template: "team",
      agents: "allowed",
      name: "lane-" + randomText(4),
    });
    const id = (created.body as { id: string }).id,
      path = chat + "conversations/" + id;
    await call(colleague, "PUT", path + "/members/" + colleagueId);
    const agent = await register(owner, "helper"),
      recipe = await register(owner, "reviewer", true);
    const subscribe = (handle: string, body: unknown = { agentLane: true }) =>
      call(owner, "PUT", path + "/members/" + handle, body);
    const addWithoutBody = (handle: string) => call(owner, "PUT", path + "/members/" + handle);
    const post = (machine: Enrolled, fields: object) =>
      call(machine, "POST", chat + "messages", {
        conversationId: id,
        key: randomText(6),
        ...fields,
      });
    const read = async (machine: Enrolled, query = "", asHandle?: string) =>
      call(machine, "GET", path + "/messages?" + query + (asHandle ? "&asHandle=" + asHandle : ""));
    const me = async (machine: Enrolled) =>
      (
        (await allConversations(machine)) as unknown as {
          id: string;
          me: Record<string, unknown>;
        }[]
      ).find((c) => c.id === id)!.me;
    return {
      owner,
      colleague,
      colleagueId,
      id,
      path,
      agent,
      recipe,
      subscribe,
      addWithoutBody,
      post,
      read,
      me,
    };
  };
  const texts = (reply: Reply) =>
    (reply.body as { items: { text: string }[] }).items.map((m) => m.text);

  it("subscribes an agent with a public description and lists it for the channel's members", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    expectError(await t.subscribe(t.agent, { agentLane: true, description: "" }), 400, "malformed");
    expectError(
      await t.subscribe(t.agent, { agentLane: false, description: "x" }),
      400,
      "malformed",
    );
    const description = "person-a's helper: reviews export-api pull requests.";
    const added = await t.subscribe(t.agent, { agentLane: true, description });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expectSchema("ChatMembership", added.body);
    expect(added.body).toMatchObject({ member: { id: t.agent, agentLane: true, description } });
    const members = await call(t.colleague, "GET", t.path + "/members");
    expectSchema("ChatMembers", members.body);
    expect((members.body as { items: object[] }).items).toContainEqual(
      expect.objectContaining({ id: t.agent, agentLane: true, description }),
    );
    const handles = await allRows<{ id: string; kind?: string; lanes?: object[] }>(
      t.colleague,
      chat + "handles",
      "ChatHandles",
    );
    expect(handles.find((h) => h.id === t.agent)).toMatchObject({
      kind: "agent",
      lanes: [{ conversationId: t.id, description }],
    });
    // Leaving the lane keeps the membership.
    const left = await t.subscribe(t.agent, { agentLane: false });
    expect(left.body).toMatchObject({ member: { id: t.agent, agentLane: false } });
    expect(left.body).not.toHaveProperty("member.description");
  });

  it.skipIf(external)("refuses a description that looks like a secret", async () => {
    const secretScan = { patterns: [{ id: "fixture", pattern: "SECRETWORD", ignoreCase: false }] };
    await onOwnFake({ chat: { secretScan } }, async () => {
      const t = await setup();
      expectError(
        await t.subscribe(t.agent, { agentLane: true, description: "has SECRETWORD in it" }),
        400,
        "secret_detected",
      );
    });
  });

  it("keeps agent lane posts out of the people lane, the counts, Needs and notices", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    await t.subscribe(t.agent);
    const mention = "@" + t.colleague.login;
    const stream = await openEvents(t.colleague);
    try {
      // A subscribed agent posts to the lane unless it says people.
      const lanePost = await t.post(t.owner, {
        asHandle: t.agent,
        text: "lane update " + mention,
      });
      expect(lanePost.body).toMatchObject({ lane: "agents" });
      expectSchema("ChatMessage", lanePost.body);
      let seen = await nextEvent(stream);
      while (seen.event !== "chat.changed") seen = await nextEvent(stream);
      expect(seen.data).toMatchObject({ change: { message: { lane: "agents" } } });
      expect(seen.data).not.toHaveProperty("notice");
    } finally {
      await stream.cancel();
    }
    expect(await t.me(t.colleague)).toMatchObject({ unread: 0, mentions: 0 });
    const needs = (await call(t.colleague, "GET", "/relay/v1/needs")).body as {
      items: { kind: string }[];
    };
    expect(needs.items.filter((n) => n.kind === "mention")).toEqual([]);
    const people = await t.post(t.owner, { text: "people note " + mention });
    expect(people.body).not.toHaveProperty("lane");
    expect(await t.me(t.colleague)).toMatchObject({ unread: 1, mentions: 1 });
    // The default read is the people lane; agents and all are asked for.
    expect(texts(await t.read(t.colleague))).toEqual(["people note " + mention]);
    expect(texts(await t.read(t.colleague, "lane=agents"))).toEqual(["lane update " + mention]);
    expect(texts(await t.read(t.colleague, "lane=all")).toSorted()).toHaveLength(2);
    expectError(await t.read(t.colleague, "lane=bogus"), 400, "malformed");
    const found = await call(t.colleague, "GET", chat + "search?lane=agents&q=lane");
    expect((found.body as { items: object[] }).items).toHaveLength(1);
  });

  it("gives a reply its root's lane and refuses the other one", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    await t.subscribe(t.agent);
    const root = (await t.post(t.owner, { asHandle: t.agent, text: "lane root" })).body as {
      id: string;
    };
    const reply = await t.post(t.colleague, { threadRootId: root.id, text: "reply" });
    expect(reply.body).toMatchObject({ lane: "agents", threadRootId: root.id });
    expectError(
      await t.post(t.colleague, { threadRootId: root.id, text: "no", lane: "people" }),
      400,
      "malformed",
    );
    // An agent subscribed to the lane can still choose the people lane for a top-level post.
    const toPeople = await t.post(t.owner, {
      asHandle: t.agent,
      lane: "people",
      text: "for people",
    });
    expect(toPeople.body).not.toHaveProperty("lane");
    const thread = await call(t.colleague, "GET", chat + "threads/" + root.id);
    expectSchema("ChatThread", thread.body);
  });

  it("opens the lane only to subscribed agents", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    await t.subscribe(t.agent);
    const other = await register(t.colleague, "outsider-bot");
    await call(t.colleague, "PUT", t.path + "/members/" + other);
    await t.post(t.owner, { asHandle: t.agent, text: "lane only" });
    await t.post(t.owner, { text: "people text" });
    expect(texts(await t.read(t.owner, "lane=agents", t.agent))).toEqual(["lane only"]);
    expectError(await t.read(t.colleague, "lane=agents", other), 403, "forbidden");
    expect(texts(await t.read(t.colleague, "lane=all", other))).toEqual(["people text"]);
    expectError(
      await t.post(t.colleague, { asHandle: other, lane: "agents", text: "sneak" }),
      403,
      "forbidden",
    );
  });

  it("shows an outside collaborator the people lane only, and keeps their agents off the lane", async (context) => {
    const owner = await enrol(),
      guest = await enrol({ admission: "outside" }),
      guestId = await personId(guest);
    await offered(context, owner);
    const created = await call(owner, "POST", chat + "conversations", {
      kind: "channel",
      template: "community",
      agents: "allowed",
      name: "guest-" + randomText(4),
    });
    const id = (created.body as { id: string }).id,
      path = chat + "conversations/" + id;
    await call(owner, "PUT", path + "/members/" + guestId);
    const agent = await register(owner, "lane-bot");
    await call(owner, "PUT", path + "/members/" + agent, { agentLane: true });
    const posted = await call(owner, "POST", chat + "messages", {
      conversationId: id,
      asHandle: agent,
      key: randomText(6),
      text: "internal agent chatter",
    });
    const rootId = (posted.body as { id: string }).id;
    await call(owner, "POST", chat + "messages", {
      conversationId: id,
      key: randomText(6),
      text: "for everyone",
    });
    const read = (query: string) => call(guest, "GET", path + "/messages?" + query);
    expectError(await read("lane=agents"), 403, "forbidden");
    expect(texts(await read("lane=all"))).toEqual(["for everyone"]);
    expectError(await call(guest, "GET", chat + "threads/" + rootId), 404, "not_found");
    const changes = await call(guest, "GET", chat + "changes?after=0&limit=100");
    expect(JSON.stringify(changes.body)).not.toContain("internal agent chatter");
    const guestAgent = await register(guest, "guest-bot");
    expectError(
      await call(guest, "PUT", path + "/members/" + guestAgent, { agentLane: true }),
      403,
      "forbidden",
    );
    const handles = await allRows<object>(guest, chat + "handles", "ChatHandles");
    expect(handles.every((h) => !("lanes" in h))).toBe(true);
    const members = await call(guest, "GET", path + "/members");
    expect(JSON.stringify(members.body)).not.toContain("agentLane");
  });

  it("registers a recipe with no thread that takes mentions in the lane and asks only", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    const bad = await call(t.owner, "PUT", chat + "handles/h_" + randomText(6), {
      kind: "recipe",
      name: "withthread",
      threadRef: "t1",
      provider: "codex",
      machineId: t.owner.machineId,
    });
    expectError(bad, 400, "malformed");
    // A recipe is in a channel only through its lane subscription.
    expectError(await t.addWithoutBody(t.recipe), 400, "malformed");
    expectError(await t.subscribe(t.recipe, { agentLane: false }), 400, "malformed");
    const joined = await t.subscribe(t.recipe, {
      agentLane: true,
      description: "Reviews export code when asked here.",
    });
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    const handles = await allRows<{ id: string; kind?: string; wake: string }>(
      t.colleague,
      chat + "handles",
      "ChatHandles",
    );
    expect(handles.find((h) => h.id === t.recipe)).toMatchObject({ kind: "recipe", wake: "owner" });
    const mention = "@" + t.owner.login + "/reviewer";
    const peopleMention = await t.post(t.owner, { text: mention + " please look" });
    const laneMention = await t.post(t.owner, { lane: "agents", text: mention + " please look" });
    const reply = await t.post(t.colleague, {
      threadRootId: (laneMention.body as { id: string }).id,
      text: "follow-up",
    });
    const inbox = await allRows<{
      reason: string;
      handleId: string;
      threadRef?: string;
      message: { id: string };
    }>(t.owner, chat + "deliveries", "ChatDeliveries");
    const mine = inbox.filter((d) => d.handleId === t.recipe);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      reason: "mention",
      message: { id: (laneMention.body as { id: string }).id },
    });
    expect(mine[0]).not.toHaveProperty("threadRef");
    expect(mine.some((d) => d.message.id === (peopleMention.body as { id: string }).id)).toBe(
      false,
    );
    expect(reply.status).toBe(200);
    expectError(
      await call(t.owner, "POST", chat + "conversations", { kind: "dm", members: [t.recipe] }),
      400,
      "malformed",
    );
    // Removing the recipe takes its subscription with it.
    expect((await call(t.owner, "DELETE", t.path + "/members/" + t.recipe)).status).toBe(204);
    const after = await allRows<{ id: string; lanes?: object[] }>(
      t.colleague,
      chat + "handles",
      "ChatHandles",
    );
    expect(after.find((h) => h.id === t.recipe)?.lanes).toEqual([]);
  });

  it("subscribes an agent to a DM's lane without making it a participant", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    const dm = await call(t.owner, "POST", chat + "conversations", {
      kind: "dm",
      members: [t.colleagueId],
    });
    const dmId = (dm.body as { id: string }).id,
      path = chat + "conversations/" + dmId;
    const joined = await call(t.owner, "PUT", path + "/members/" + t.agent, { agentLane: true });
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    expect(joined.body).toMatchObject({ member: { id: t.agent, agentLane: true } });
    const members = await call(t.colleague, "GET", path + "/members");
    expect((members.body as { items: { id: string }[] }).items.map((m) => m.id)).not.toContain(
      t.agent,
    );
    const posted = await call(t.owner, "POST", chat + "messages", {
      conversationId: dmId,
      asHandle: t.agent,
      key: randomText(6),
      text: "dm lane note",
    });
    expect(posted.body).toMatchObject({ lane: "agents" });
    const lane = await call(t.colleague, "GET", path + "/messages?lane=agents");
    expect(texts(lane)).toEqual(["dm lane note"]);
    expect(texts(await call(t.colleague, "GET", path + "/messages"))).toEqual([]);
  });

  it("keeps each person's view choice for a conversation", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    const set = (machine: Enrolled, body: object) =>
      call(machine, "PUT", t.path + "/settings", { notify: "mentions", muted: false, ...body });
    expect(await t.me(t.colleague)).not.toHaveProperty("laneView");
    const changed = await set(t.colleague, { laneView: "combined" });
    expectSchema("ChatNotifications", changed.body);
    expect(await t.me(t.colleague)).toMatchObject({ laneView: "combined" });
    expect(await t.me(t.owner)).not.toHaveProperty("laneView");
    // Setting the level alone keeps the view.
    await set(t.colleague, { notify: "all" });
    expect(await t.me(t.colleague)).toMatchObject({ notify: "all", laneView: "combined" });
    await set(t.colleague, { laneView: "separate" });
    expect(await t.me(t.colleague)).toMatchObject({ laneView: "separate" });
    expectError(await set(t.colleague, { laneView: "stacked" }), 400, "malformed");
    // An agent's read never carries the view.
    const agentRead = await call(
      t.colleague,
      "GET",
      chat + "conversations?asHandle=" + (await register(t.colleague, "peek")),
    );
    expect(JSON.stringify(agentRead.body)).not.toContain("laneView");
  });

  const dmWith = async (t: Awaited<ReturnType<typeof setup>>) => {
    const dm = await call(t.owner, "POST", chat + "conversations", {
      kind: "dm",
      members: [t.colleagueId],
    });
    const dmId = (dm.body as { id: string }).id;
    return { dmId, path: chat + "conversations/" + dmId };
  };
  const dmPost = (t: Awaited<ReturnType<typeof setup>>, dmId: string, fields: object) =>
    call(t.colleague, "POST", chat + "messages", {
      conversationId: dmId,
      key: randomText(6),
      ...fields,
    });

  it("gives a DM lane subscription the agent lane only, and ends it with the handle", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    const { dmId, path } = await dmWith(t);
    await call(t.owner, "PUT", path + "/members/" + t.agent, { agentLane: true });
    const people = (await dmPost(t, dmId, { text: "private words" })).body as { id: string };
    await call(t.owner, "POST", chat + "messages", {
      conversationId: dmId,
      asHandle: t.agent,
      key: randomText(6),
      text: "lane words",
    });
    const asAgent = (query: string) =>
      call(t.owner, "GET", path + "/messages?" + query + "&asHandle=" + t.agent);
    // The owner's DM-read switch is off: the people lane stays closed to the agent.
    expect(texts(await asAgent("lane=agents"))).toEqual(["lane words"]);
    expect(texts(await asAgent("lane=all"))).toEqual(["lane words"]);
    expect(texts(await asAgent("lane=people"))).toEqual([]);
    expectError(
      await call(t.owner, "GET", chat + "threads/" + people.id + "?asHandle=" + t.agent),
      404,
      "not_found",
    );
    expectError(
      await call(
        t.owner,
        "PUT",
        chat + "messages/" + people.id + "/reactions/%F0%9F%91%8D?asHandle=" + t.agent,
      ),
      404,
      "not_found",
    );
    // A DM subscription reads the lane; it is no seat in the conversation. The agent may not react to
    // a lane root unless it is a participant or follows the thread.
    const laneRoot = (await dmPost(t, dmId, { lane: "agents", text: "lane root for reactions" }))
      .body as { id: string };
    expectError(
      await call(
        t.owner,
        "PUT",
        chat + "messages/" + laneRoot.id + "/reactions/%F0%9F%91%8D?asHandle=" + t.agent,
      ),
      403,
      "forbidden",
    );
    const changes = await call(
      t.owner,
      "GET",
      chat + "changes?after=0&limit=100&asHandle=" + t.agent,
    );
    expect(JSON.stringify(changes.body)).not.toContain("private words");
    // Deleting the handle ends the subscription: registering the id again restores nothing.
    expect((await call(t.owner, "DELETE", chat + "handles/" + t.agent)).status).toBe(204);
    const again = await call(t.owner, "PUT", chat + "handles/" + t.agent, {
      threadRef: t.agent,
      name: "helper",
      provider: "codex",
      machineId: t.owner.machineId,
    });
    expect(again.status).toBe(200);
    expectError(await asAgent("lane=agents"), 404, "not_found");
  });

  it("keeps lane text from an unsubscribed agent on every call that returns a message", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    await t.subscribe(t.agent);
    const other = await register(t.colleague, "nosy");
    await call(t.colleague, "PUT", t.path + "/members/" + other);
    const word = "hush" + randomText(6);
    const root = (await t.post(t.owner, { asHandle: t.agent, text: "lane " + word })).body as {
      id: string;
    };
    const asOther = (suffix: string) => chat + suffix + "asHandle=" + other;
    expectError(
      await call(
        t.colleague,
        "PUT",
        chat + "messages/" + root.id + "/reactions/x?asHandle=" + other,
      ),
      404,
      "not_found",
    );
    expectError(
      await call(t.colleague, "GET", asOther("threads/" + root.id + "?")),
      404,
      "not_found",
    );
    const found = await call(t.colleague, "GET", asOther("search?q=" + word + "&lane=all&"));
    expect((found.body as { items: object[] }).items).toEqual([]);
    // An agent that is subscribed to no lane is refused the agent lane in a search, not given an empty list.
    expectError(
      await call(t.colleague, "GET", asOther("search?q=" + word + "&lane=agents&")),
      403,
      "forbidden",
    );
    const changes = await call(t.colleague, "GET", asOther("changes?after=0&limit=100&"));
    expect(JSON.stringify(changes.body)).not.toContain(word);
    // A subscribed agent and a person still react.
    const react = await call(t.colleague, "PUT", chat + "messages/" + root.id + "/reactions/x");
    expect(react.status).toBe(200);
    expectSchema("ChatMessage", react.body);
  });

  it("drops what was queued for a subscription when it is taken off", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    await t.subscribe(t.agent);
    const mention = "@" + t.owner.login + "/helper";
    const queued = await t.post(t.colleague, { lane: "agents", text: mention + " look" });
    const pending = async () =>
      (
        await allRows<{ id: string; handleId: string }>(
          t.owner,
          chat + "deliveries",
          "ChatDeliveries",
        )
      ).filter((d) => d.handleId === t.agent);
    const before = await pending();
    expect(before).toHaveLength(1);
    expect(queued.status).toBe(200);
    await t.subscribe(t.agent, { agentLane: false });
    expect(await pending()).toEqual([]);
    const inbox = await call(t.owner, "POST", chat + "inbox", { asHandle: t.agent });
    expect((inbox.body as { items: object[] }).items).toEqual([]);
    const claim = await call(t.owner, "POST", chat + "deliveries/" + before[0]!.id + "/claim", {
      asHandle: t.agent,
    });
    expect(claim.status).toBeGreaterThanOrEqual(403);
  });

  it.skipIf(external)("keeps a failure notice for a lane delivery in the lane", async () => {
    let aged = false;
    await onOwnFake(
      { chat: {}, deliveryClock: () => (aged ? Date.parse("2999-01-01T00:00:00Z") : 0) },
      async () => {
        const t = await setup();
        await t.subscribe(t.agent);
        await t.post(t.owner, { lane: "agents", text: "@" + t.owner.login + "/helper go" });
        aged = true;
        await call(t.owner, "GET", chat + "deliveries");
        expect((texts(await t.read(t.colleague)) as string[]).join(" ")).not.toContain(
          "Not delivered",
        );
        expect(texts(await t.read(t.colleague, "lane=agents")).join(" ")).toContain(
          "Not delivered",
        );
        expect(await t.me(t.colleague)).toMatchObject({ unread: 0, mentions: 0 });
      },
    );
  });

  it("keeps a lane delivery that does not wake out of Needs you", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    // An agent that never wakes keeps a mention in the inbox.
    const quietId = "h_" + randomText(8);
    await call(t.owner, "PUT", chat + "handles/" + quietId, {
      threadRef: quietId,
      name: "quiet",
      provider: "codex",
      machineId: t.owner.machineId,
      wake: "nobody",
    });
    await t.subscribe(quietId);
    const mention = "@" + t.owner.login + "/quiet";
    const kinds = async () =>
      (
        (await call(t.owner, "GET", "/relay/v1/needs")).body as { items: { kind: string }[] }
      ).items.map((i) => i.kind);
    // Across owners a mention only reaches the inbox, which would be a Needs item in the people lane.
    await t.post(t.colleague, { lane: "agents", text: mention + " quietly" });
    expect(await kinds()).not.toContain("agent_inbox");
    await t.post(t.colleague, { text: mention + " in the open" });
    expect(await kinds()).toContain("agent_inbox");
  });

  it("changes only the view with a view-only settings write, which is all a DM takes", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    const set = (path: string, body: object) => call(t.colleague, "PUT", path + "/settings", body);
    await set(t.path, { notify: "all", muted: true });
    const viewOnly = await set(t.path, { laneView: "combined" });
    expectSchema("ChatNotifications", viewOnly.body);
    expect(await t.me(t.colleague)).toMatchObject({
      notify: "all",
      muted: true,
      laneView: "combined",
    });
    const { dmId, path } = await dmWith(t);
    const view = await set(path, { laneView: "combined" });
    expect(view.status, JSON.stringify(view.body)).toBe(200);
    const dmMe = (
      (await allConversations(t.colleague)) as unknown as { id: string; me: object }[]
    ).find((c) => c.id === dmId)!.me;
    expect(dmMe).toMatchObject({ notify: "mentions", muted: false, laneView: "combined" });
    expectError(await set(path, { notify: "all", muted: true }), 403, "forbidden");
    expectError(
      await set(path, { notify: "all", muted: false, laneView: "separate" }),
      403,
      "forbidden",
    );
    expectError(await set(t.path, { laneView: "stacked" }), 400, "malformed");
  });

  it.skipIf(external)("refuses a view-only write without the lane capability", async () => {
    await onOwnFake({ chat: { agentLane: false } }, async () => {
      const owner = await enrol(),
        colleague = await enrol();
      const dm = await call(owner, "POST", chat + "conversations", {
        kind: "dm",
        members: [await personId(colleague)],
      });
      const dmId = (dm.body as { id: string }).id;
      expectError(
        await call(owner, "PUT", chat + "conversations/" + dmId + "/settings", {
          laneView: "combined",
        }),
        400,
        "malformed",
      );
    });
  });

  it("lets the owner refuse a recipe's delivery, which ends the ask at once", async (context) => {
    const t = await setup();
    await offered(context, t.owner);
    await t.subscribe(t.recipe, { agentLane: true, description: "Reviews things." });
    const mention = "@" + t.owner.login + "/reviewer";
    await t.post(t.owner, { lane: "agents", text: mention + " please" });
    const [delivery] = (
      await allRows<{ id: string; handleId: string }>(
        t.owner,
        chat + "deliveries",
        "ChatDeliveries",
      )
    ).filter((d) => d.handleId === t.recipe);
    const refused = await call(t.owner, "POST", chat + "deliveries/" + delivery!.id + "/refuse", {
      asHandle: t.recipe,
      reason: "recipes_not_supported",
    });
    expect(refused.body).toMatchObject({ state: "refused" });
    const left = await allRows<{ handleId: string }>(
      t.owner,
      chat + "deliveries",
      "ChatDeliveries",
    );
    expect(left.filter((d) => d.handleId === t.recipe)).toEqual([]);
  });

  it.skipIf(external)("plays a relay without the agent lane", async () => {
    await onOwnFake({ chat: { agentLane: false } }, async () => {
      const owner = await enrol();
      const { sections } = (await call(owner, "GET", "/relay/v1/capabilities")).body as {
        sections: { kind: string; flags: string[] }[];
      };
      const flags = sections.find((s) => s.kind === "chat")!.flags;
      expect(flags).not.toContain("agent_lane");
      expect(flags).not.toContain("recipes");
      const created = await call(owner, "POST", chat + "conversations", {
        kind: "channel",
        template: "team",
        name: "plain-" + randomText(4),
      });
      const id = (created.body as { id: string }).id;
      const agent = await register(owner, "helper");
      expectError(
        await call(owner, "PUT", chat + "conversations/" + id + "/members/" + agent, {
          agentLane: true,
        }),
        400,
        "malformed",
      );
      expectError(
        await call(owner, "PUT", chat + "handles/h_" + randomText(6), {
          kind: "recipe",
          name: "nope",
          provider: "codex",
          machineId: owner.machineId,
        }),
        400,
        "malformed",
      );
    });
  });
});
