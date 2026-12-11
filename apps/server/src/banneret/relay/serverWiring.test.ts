// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalFetchInEffect:off globalTimers:off globalTimersInEffect:off - boots the real server in a child process and calls it over HTTP and WebSocket.
// Banneret Hub: the enrolment service reaches clients only through server.ts's layer wiring. The
// service is a Context.Reference whose default answers "not running", so a unit test cannot see a
// dropped provide line; this boots the real server and calls banneretRelay.probe over /ws. The feed
// is a reference too (its default answers "not joined"), so the second test joins a fake relay.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import * as NodeFSP from "node:fs/promises";
import * as NodeSqlite from "node:sqlite";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "node:crypto";
import { startFakeRelay } from "@t3tools/banneret-relay-fake";
import {
  BANNERET_RELAY_FEED_WS_METHODS,
  BANNERET_RELAY_WS_METHODS,
  BANNERET_WORKSPACES_WS_METHODS,
  BANNERET_WORKTREES_WS_METHODS,
  CommandId,
  ExecutionEnvironmentDescriptor,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  PERSON_DEVICE_WS_METHOD,
  type PoolConfig,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  WORKSPACE_FILES_WS_METHODS,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import { Socket } from "effect/socket";

import poolFixture from "../../../../../docs/banneret/relay-v1/examples/pool-config.json" with { type: "json" };
import { deviceFingerprint } from "../firstDevice.ts";
import { projectPathKey } from "./Facts.ts";
import { bootServer, stopServer } from "./serverFixture.ts";

const decodeToken = Schema.decodeUnknownSync(Schema.Struct({ access_token: Schema.String }));
const decodePairing = Schema.decodeUnknownSync(Schema.Struct({ credential: Schema.String }));
const decodeTicket = Schema.decodeUnknownSync(Schema.Struct({ ticket: Schema.String }));
const decodeDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);
const decodeRegistration = Schema.decodeUnknownSync(Schema.Struct({ client_id: Schema.String }));
const decodeDecision = Schema.decodeUnknownSync(Schema.Struct({ redirectTo: Schema.String }));

const exchange = (
  server: Awaited<ReturnType<typeof bootServer>>,
  credential: string,
  headers: Record<string, string> = {},
) =>
  fetch(`${server.origin}/oauth/token`, {
    method: "POST",
    headers,
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: credential,
      subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    }),
  });

/** Exchanges the desktop bootstrap token for a session, then mints a WebSocket ticket. */
async function desktopBearer(server: Awaited<ReturnType<typeof bootServer>>) {
  await server.ready;
  const tokenResponse = await exchange(server, server.bootstrap);
  return decodeToken(await tokenResponse.json()).access_token;
}

async function webSocketTicket(server: Awaited<ReturnType<typeof bootServer>>, bearer?: string) {
  const token = bearer ?? (await desktopBearer(server));
  const ticketResponse = await fetch(`${server.origin}/api/auth/websocket-ticket`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
    },
  });
  return decodeTicket(await ticketResponse.json()).ticket;
}

/**
 * Signs in the way an outside MCP client does, with a pairing code, and returns a tool call that
 * answers with the whole reply as text.
 */
async function outsideMcpClient(server: Awaited<ReturnType<typeof bootServer>>, bearer: string) {
  const post = (path: string, body: string, headers: Record<string, string>) =>
    fetch(server.origin + path, { method: "POST", headers, body });
  const postJson = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    post(path, JSON.stringify(body), { "content-type": "application/json", ...headers });
  const pairing = decodePairing(
    await (
      await postJson(
        "/api/auth/pairing-token",
        { label: "Outside client" },
        {
          Authorization: `Bearer ${bearer}`,
          [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
        },
      )
    ).json(),
  );
  const redirectUri = "http://localhost:51234/callback";
  const { client_id: clientId } = decodeRegistration(
    await (
      await postJson("/oauth/mcp/register", {
        client_name: "Outside client",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
      })
    ).json(),
  );
  const verifier = "v".repeat(43);
  const { redirectTo } = decodeDecision(
    await (
      await postJson("/oauth/mcp/decision", {
        authorization: {
          response_type: "code",
          client_id: clientId,
          redirect_uri: redirectUri,
          code_challenge: NodeCrypto.createHash("sha256").update(verifier).digest("base64url"),
          code_challenge_method: "S256",
          resource: `${server.origin}/mcp`,
        },
        decision: { _tag: "pairing-code", access: "auto", code: pairing.credential },
      })
    ).json(),
  );
  const { access_token: token } = decodeToken(
    await (
      await post(
        "/oauth/mcp/token",
        new URLSearchParams({
          grant_type: "authorization_code",
          code: new URL(redirectTo).searchParams.get("code")!,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
          resource: `${server.origin}/mcp`,
        }).toString(),
        { "content-type": "application/x-www-form-urlencoded" },
      )
    ).json(),
  );
  const headers = {
    Authorization: `Bearer ${token}`,
    accept: "application/json, text/event-stream",
  };
  const initialized = await postJson(
    "/mcp",
    {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "wiring-check", version: "1" },
      },
    },
    headers,
  );
  const session = {
    ...headers,
    "mcp-session-id": initialized.headers.get("mcp-session-id")!,
    "mcp-protocol-version": "2025-06-18",
  };
  await postJson("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, session);
  return async (name: string, args: Record<string, unknown>) =>
    (
      await postJson(
        "/mcp",
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
        session,
      )
    ).text();
}

const webSocketProtocol = Effect.fnUntraced(function* (
  server: Awaited<ReturnType<typeof bootServer>>,
  bearer?: string,
) {
  const ticket = yield* Effect.promise(() => webSocketTicket(server, bearer));
  return RpcClient.layerProtocolSocket().pipe(
    Layer.provide(
      Socket.layerWebSocket(
        `${server.origin.replace("http:", "ws:")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`,
      ).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal)),
    ),
    Layer.provide(RpcSerialization.layerJson),
  );
});

it.live("local desktop authentication and a new pairing work without device confirmation", () =>
  Effect.gen(function* () {
    const server = yield* Effect.acquireRelease(
      Effect.promise(() => bootServer(undefined, undefined, true)),
      (booted) => Effect.promise(() => stopServer(booted)),
    );
    yield* Effect.promise(() => server.ready);
    const secretPath = NodePath.join(
      server.home,
      "userdata",
      "desktop",
      `desktop-attach-${server.child.pid}`,
    );
    const secret = yield* Effect.promise(() => NodeFSP.readFile(secretPath, "utf8"));
    const window = Math.floor((yield* Clock.currentTimeMillis) / (12 * 60 * 60 * 1000));
    const bootstrap = NodeCrypto.createHmac("sha256", secret)
      .update(`t3-desktop-bootstrap:${window}`)
      .digest("hex");
    const forwarded = { "x-forwarded-for": "198.51.100.27" };
    expect((yield* Effect.promise(() => exchange(server, bootstrap, forwarded))).status).toBe(401);
    const desktop = { ...server, bootstrap };
    const bearer = yield* Effect.promise(() => desktopBearer(desktop));
    const state = yield* Effect.promise(() =>
      fetch(`${server.origin}/api/auth/session`, {
        headers: {
          ...forwarded,
          Authorization: `Bearer ${bearer}`,
          [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
        },
      }).then((response) => response.json()),
    );
    expect(state).toMatchObject({ authenticated: false });
    const socketTicket = yield* Effect.promise(() => webSocketTicket(server, bearer));
    const refused = yield* Effect.promise(() =>
      fetch(
        `${server.origin}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(socketTicket)}`,
        { headers: forwarded },
      ),
    );
    expect(refused.status).toBe(401);
    const protocol = yield* webSocketProtocol(desktop, bearer);
    const pair = yield* Effect.promise(async () => {
      const reply = await fetch(`${server.origin}/api/auth/pairing-token`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
          [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
        },
        body: JSON.stringify({ label: "Paired PC" }),
      });
      return decodePairing(await reply.json());
    });
    const paired = yield* webSocketProtocol({ ...server, bootstrap: pair.credential });
    yield* Effect.gen(function* () {
      const client = yield* RpcClient.make(WsRpcGroup);
      const list = yield* client[PERSON_DEVICE_WS_METHOD]({ action: "list" });
      expect(list).toMatchObject({ canConfirm: true, unconfirmed: 0, firstDeviceAvailable: false });
      expect(list.devices.find(({ label }) => label === "Paired PC")).toMatchObject({
        confirmable: false,
      });
      const readPaired = Effect.gen(function* () {
        const pc = yield* RpcClient.make(WsRpcGroup);
        return yield* pc[PERSON_DEVICE_WS_METHOD]({ action: "list" });
      }).pipe(Effect.provide(paired));
      const pairedStatus = yield* readPaired;
      expect(pairedStatus).toMatchObject({
        canConfirm: true,
        unconfirmed: 0,
        firstDeviceAvailable: false,
        firstDeviceCode: null,
      });
      expect(pairedStatus).not.toHaveProperty("identityChallenge");
      expect(pairedStatus).not.toHaveProperty("confirmFrom");
    }).pipe(Effect.provide(protocol));
  }).pipe(Effect.scoped),
);

it.live(
  "banneretRelay.probe through the real server answers the address rule, not 'not running'",
  () =>
    Effect.gen(function* () {
      const server = yield* Effect.acquireRelease(
        Effect.promise(() => bootServer()),
        (booted) => Effect.promise(() => stopServer(booted)),
      );
      const protocol = yield* webSocketProtocol(server);
      const outcome = yield* Effect.gen(function* () {
        const client = yield* RpcClient.make(WsRpcGroup);
        return yield* client[BANNERET_RELAY_WS_METHODS.probe]({
          origin: "http://127.evil.example",
        }).pipe(Effect.flip);
      }).pipe(Effect.provide(protocol));
      expect(outcome).toMatchObject({
        _tag: "BanneretRelayError",
        message: "The relay must use https.",
      });
    }).pipe(Effect.scoped),
);

/** Joins the fake relay, which approves at once; the server finishes setup on its own schedule. */
const joinRelay = Effect.fnUntraced(function* (
  client: RpcClient.FromGroup<typeof WsRpcGroup, RpcClientError>,
  url: string,
) {
  yield* client[BANNERET_RELAY_WS_METHODS.start]({
    origin: url,
    label: "Wiring check",
    kind: "server",
  });
  yield* client[BANNERET_RELAY_WS_METHODS.status]({}).pipe(
    Effect.repeat({
      until: (list) =>
        list.enrolments.some(
          (view) => view.relayOrigin === new URL(url).origin && view.state === "configured",
        ),
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- the server is a subprocess and /ws has no enrolment change stream; status is a local read.
      schedule: Schedule.spaced("100 millis"),
    }),
    Effect.timeoutOrElse({
      duration: "20 seconds",
      orElse: () => Effect.die(new Error("the machine never finished joining")),
    }),
  );
});

it.live(
  "banneretRelay.today through the real server reads the relay once the machine has joined",
  () =>
    Effect.gen(function* () {
      const fake = yield* Effect.acquireRelease(
        Effect.promise(() => startFakeRelay({ port: 0, retryAfterMs: 50 })),
        (relay) => Effect.promise(() => relay.close()),
      );
      const server = yield* Effect.acquireRelease(
        Effect.promise(() => bootServer()),
        (booted) => Effect.promise(() => stopServer(booted)),
      );
      const protocol = yield* webSocketProtocol(server);
      const today = yield* Effect.gen(function* () {
        const client = yield* RpcClient.make(WsRpcGroup);
        yield* joinRelay(client, fake.url);
        expect(
          yield* client[BANNERET_RELAY_FEED_WS_METHODS.approvalRequests]({
            relayOrigin: fake.url,
            action: { kind: "list", taskId: "release-task" },
          }),
        ).toEqual({ kind: "off" });
        return yield* client[BANNERET_RELAY_FEED_WS_METHODS.today]({
          relayOrigin: fake.url,
        });
      }).pipe(Effect.provide(protocol));
      expect(today.joined).toBe(true);
      expect(today.value?.needsYou.items).toEqual([]);
    }).pipe(Effect.scoped),
);

// The janitor is a reference too: without its provide line, calls answer "not running" and a
// fresh install keeps cleanup off.
it.live("a fresh server ships worktree cleanup on and measures its worktree disk", () =>
  Effect.gen(function* () {
    const server = yield* Effect.acquireRelease(
      Effect.promise(() => bootServer()),
      (booted) => Effect.promise(() => stopServer(booted)),
    );
    const protocol = yield* webSocketProtocol(server);
    const outcome = yield* Effect.gen(function* () {
      const client = yield* RpcClient.make(WsRpcGroup);
      const disk = yield* client[BANNERET_WORKTREES_WS_METHODS.disk]({});
      const needs = yield* client[BANNERET_WORKTREES_WS_METHODS.needs]({ workspaceId: "personal" });
      const rules = yield* client[WS_METHODS.serverGetSettings]({}).pipe(
        Effect.map((settings) => settings.storageCleanup),
        Effect.repeat({
          until: (current) => current.worktreeAfterDays !== null,
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- the server is a subprocess; the rules are written once it has started.
          schedule: Schedule.spaced("100 millis"),
        }),
        Effect.timeoutOrElse({
          duration: "20 seconds",
          orElse: () => Effect.die(new Error("cleanup was never turned on")),
        }),
      );
      return { disk, needs, rules };
    }).pipe(Effect.provide(protocol));
    expect(outcome.rules).toMatchObject({
      worktreeAfterDays: 7,
      worktreeSettledAfterDays: 0,
      worktreeOnMerge: true,
      worktreeOnDelete: true,
    });
    expect(outcome.disk.freeBytes).toBeGreaterThan(0);
    expect(outcome.needs).toEqual([]);
  }).pipe(Effect.scoped),
);

it.live("redeems workspace file transfer URLs without a session", () =>
  Effect.gen(function* () {
    const server = yield* Effect.acquireRelease(
      Effect.promise(() => bootServer()),
      (booted) => Effect.promise(() => stopServer(booted)),
    );
    const protocol = yield* webSocketProtocol(server);
    const company = NodePath.join(server.home, "company");
    const personal = NodePath.join(server.home, "personal");
    const fixture = (root: string, contents: string) =>
      Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.join(root, "docs"), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(root, "docs", "report.txt"), contents);
      });
    yield* fixture(company, "company work");
    yield* fixture(personal, "personal work");

    yield* Effect.gen(function* () {
      const client = yield* RpcClient.make(WsRpcGroup);
      const { environmentId } = yield* Effect.promise(async () =>
        decodeDescriptor(await (await fetch(server.origin + "/.well-known/t3/environment")).json()),
      );
      for (const [title, workspaceRoot] of [
        ["Company", company],
        ["Personal", personal],
      ] as const) {
        yield* client[WS_METHODS.projectsMutate]({
          type: "project.create",
          commandId: CommandId.make(title),
          projectId: ProjectId.make(title),
          title,
          workspaceRoot,
        });
      }
      const workspace = {
        id: "company-files",
        name: "Company",
        kind: "enterprise",
        relay: { origin: "https://company.example", displayName: "Company" },
        projectKeys: [projectPathKey(environmentId, company)],
        updatedAt: "2026-01-01T00:00:00Z",
      } as const;
      yield* client[BANNERET_WORKSPACES_WS_METHODS.put]({ workspaces: [workspace] });

      const download = (relativeUrl: string) =>
        Effect.promise(() => fetch(server.origin + relativeUrl));
      for (const [cwd, contents] of [
        [company, "company work"],
        [personal, "personal work"],
      ] as const) {
        const signed = yield* client[WORKSPACE_FILES_WS_METHODS.createDownloadUrl]({
          cwd,
          relativePath: "docs/report.txt",
        });
        const response = yield* download(signed.relativeUrl);
        const body = yield* Effect.promise(() => response.text());
        expect({ status: response.status, body }).toEqual({ status: 200, body: contents });
      }

      const folder = yield* client[WORKSPACE_FILES_WS_METHODS.createDownloadUrl]({
        cwd: company,
        relativePath: "docs",
      });
      const archive = yield* download(folder.relativeUrl);
      expect(archive.status).toBe(200);
      expect(archive.headers.get("content-type")).toBe("application/zip");
      expect(archive.headers.get("content-disposition")).toContain('filename="docs.zip"');
      const zip = yield* Effect.promise(() => archive.arrayBuffer());
      expect(new Uint8Array(zip, 0, 4)).toEqual(new Uint8Array([0x50, 0x4b, 0x03, 0x04]));

      const upload = yield* client[WORKSPACE_FILES_WS_METHODS.createUploadUrl]({
        cwd: company,
        relativePath: "received.txt",
        sizeBytes: 3,
        overwrite: false,
      });
      const post = () =>
        Effect.promise(() =>
          fetch(server.origin + upload.relativeUrl, { method: "POST", body: "abc" }),
        );
      expect((yield* post()).status).toBe(204);
      expect(
        yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(company, "received.txt"), "utf8"),
        ),
      ).toBe("abc");

      yield* client["server.banneretFeaturesSet"]({
        workspaceId: null,
        feature: "workspaceFileTransfer",
        enabled: false,
      });
      expect((yield* download(folder.relativeUrl)).status).toBe(403);
      expect((yield* post()).status).toBe(403);

      yield* client["server.banneretFeaturesSet"]({
        workspaceId: null,
        feature: "workspaceFileTransfer",
        enabled: true,
      });
      yield* client[BANNERET_WORKSPACES_WS_METHODS.put]({
        workspaces: [{ ...workspace, deleted: true, updatedAt: "2026-01-02T00:00:00Z" }],
      });
      expect((yield* download(folder.relativeUrl)).status).toBe(403);
      expect((yield* post()).status).toBe(403);
    }).pipe(Effect.provide(protocol));
  }).pipe(Effect.scoped),
);

/** A server on a company machine: `bootServer` hands this process's environment to it. */
async function bootPoolHost(poolHostId = "pool-host-1") {
  process.env.BANNERET_POOL_HOST_ID = poolHostId;
  try {
    return await bootServer();
  } finally {
    Reflect.deleteProperty(process.env, "BANNERET_POOL_HOST_ID");
  }
}

it.live("does not start with a malformed pool host ID", () =>
  Effect.gen(function* () {
    const server = yield* Effect.acquireRelease(
      Effect.promise(() => bootPoolHost("pool.host")),
      (booted) => Effect.promise(() => stopServer(booted)),
    );
    const failure = yield* Effect.promise(() =>
      server.ready.then(
        () => "started",
        (error: Error) => error.message,
      ),
    );
    expect(failure).toContain("BANNERET_POOL_HOST_ID is malformed");
  }).pipe(Effect.scoped),
);

// The transfer check reads references: on the asset route, in `projects.readFile`, in content search,
// on every diff, including the pull request diff's own HTTP route, and in MCP tools. Without their
// wiring a company machine cannot tell who owns a file or who provides it, and refuses everything.
/** Writes a finished command and a failed edit into a thread, as an agent's turn would. */
function addToolItems(home: string, threadId: string) {
  const database = new NodeSqlite.DatabaseSync(NodePath.join(home, "userdata", "statev2.sqlite"));
  const at = "2026-12-10T00:00:00.000Z";
  const insert = database.prepare(
    `INSERT INTO orchestration_v2_projection_turn_items
       (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json, inline_work_output)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
  );
  const items = [
    {
      id: "preview-command",
      type: "command_execution",
      status: "completed",
      input: "cat notes.txt",
      output: "printed-by-the-command",
      exitCode: 0,
    },
    {
      id: "preview-edit",
      type: "file_change",
      status: "failed",
      fileName: "notes.txt",
      diffStr: "+edited-by-the-agent",
    },
  ];
  for (const [ordinal, item] of items.entries()) {
    const payload = {
      ...item,
      threadId,
      ordinal,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
    };
    insert.run(item.id, threadId, ordinal, item.type, item.status, at, JSON.stringify(payload));
  }
  database.close();
}

it.live("sends files from a company machine once the company's relay lists it", () =>
  Effect.gen(function* () {
    const fake = yield* Effect.acquireRelease(
      Effect.promise(() =>
        startFakeRelay({
          port: 0,
          retryAfterMs: 50,
          pool: {
            ...(poolFixture as PoolConfig),
            enabled: true,
            hosts: (poolFixture as PoolConfig).hosts.map((host) => ({
              ...host,
              id: "pool-host-1",
            })),
          },
        }),
      ),
      (relay) => Effect.promise(() => relay.close()),
    );
    const server = yield* Effect.acquireRelease(
      Effect.promise(() => bootPoolHost()),
      (booted) => Effect.promise(() => stopServer(booted)),
    );
    const project = NodePath.join(server.home, "project");
    const shot = NodePath.join(project, "shot.png");
    const notes = NodePath.join(project, "notes.txt");
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(project);
      await NodeFSP.writeFile(shot, "preview");
      await NodeFSP.writeFile(notes, "notes\n");
      const git = (...args: ReadonlyArray<string>) =>
        NodeUtil.promisify(NodeChildProcess.execFile)("git", ["-C", project, ...args]);
      await git("init", "--quiet");
      await git("remote", "add", "origin", "https://github.com/example/example.git");
      await git("add", ".");
      await git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "one");
      await NodeFSP.writeFile(notes, "notes\nchanged line\n");
    });
    const bearer = yield* Effect.promise(() => desktopBearer(server));
    const protocol = yield* webSocketProtocol(server, bearer);
    const pullRequest = {
      projectId: ProjectId.make("preview"),
      repository: "example/example",
      number: 1,
    };
    yield* Effect.gen(function* () {
      const client = yield* RpcClient.make(WsRpcGroup);
      yield* client[WS_METHODS.projectsMutate]({
        type: "project.create",
        commandId: CommandId.make("preview"),
        projectId: ProjectId.make("preview"),
        title: "Preview",
        workspaceRoot: project,
      });
      const threadId = ThreadId.make("preview");
      yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: "thread.create",
        commandId: CommandId.make("preview-thread"),
        threadId,
        projectId: ProjectId.make("preview"),
        title: "Preview",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* Effect.sync(() => addToolItems(server.home, threadId));
      const threadOverHttp = (path: string) =>
        Effect.promise(async () => {
          const response = await fetch(`${server.origin}/api/orchestration/threads/${path}`, {
            headers: {
              Authorization: `Bearer ${bearer}`,
              [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
            },
          });
          expect(response.status).toBe(200);
          return response.text();
        });
      // Each way the app reads the timeline, as the text it receives.
      const command = { threadId, itemId: TurnItemId.make("preview-command") };
      const timeline = Effect.gen(function* () {
        const item = yield* client[ORCHESTRATION_V2_WS_METHODS.getTurnItem](command);
        const output = yield* client[ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput](
          command,
        ).pipe(Stream.runHead);
        const subscribed = yield* client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
          threadId,
        }).pipe(Stream.runHead);
        return {
          item: JSON.stringify(item),
          output: JSON.stringify(output),
          subscribed: JSON.stringify(subscribed),
          snapshot: yield* threadOverHttp(threadId),
          transcript: yield* threadOverHttp(`${threadId}/transcript`),
        };
      });
      const preview = Effect.gen(function* () {
        const signed = yield* client[WS_METHODS.assetsCreateUrl]({
          resource: { _tag: "media-file", threadId: ThreadId.make("preview"), path: shot },
        });
        return (yield* Effect.promise(() => fetch(server.origin + signed.relativeUrl))).status;
      });
      const read = client[WS_METHODS.projectsReadFile]({ cwd: project, relativePath: "notes.txt" });
      const search = client[WS_METHODS.projectsSearchContents]({
        cwd: project,
        query: "changed",
        limit: 10,
        caseSensitive: false,
        wholeWord: false,
        useRegex: false,
      });
      const diff = client[WS_METHODS.reviewGetDiffPreview]({ cwd: project });
      const diffContents = client[WS_METHODS.pullRequestsDiffFileContents]({
        ...pullRequest,
        changeType: "change",
        oldPath: "notes.txt",
        newPath: "notes.txt",
      });
      // Without a signed-in forge the diff itself fails, so only the reason is compared.
      const httpDiffReason = Effect.promise(async () => {
        const response = await fetch(`${server.origin}/api/pull-requests/diff`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
            [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
          },
          body: JSON.stringify(pullRequest),
        });
        return ((await response.json()) as { reason?: string }).reason;
      });

      const mcp = yield* Effect.promise(() => outsideMcpClient(server, bearer));
      // The guide is written from the diff. No guide exists yet, so an allowed read finds none.
      const guide = Effect.promise(() =>
        mcp("read_pull_request_guide", {
          host: "github.com",
          repository: pullRequest.repository,
          number: pullRequest.number,
        }),
      );
      // A new project's remote is read in the background, and until then the guide tool finds no
      // checkout to refuse. Listing the projects reads it now.
      expect(yield* Effect.promise(() => mcp("t3_project_list", {}))).toContain("example/example");

      // No company has been joined, so nobody provides this machine yet.
      expect(yield* guide).toContain("company_locked");
      expect(yield* preview).toBe(403);
      expect(yield* Effect.flip(read)).toMatchObject({ failure: "company_locked" });
      expect(yield* Effect.flip(search)).toMatchObject({ failure: "company_locked" });
      expect(yield* Effect.flip(diff)).toMatchObject({ reason: "company_locked" });
      expect(yield* Effect.flip(diffContents)).toMatchObject({ reason: "company_locked" });
      expect(yield* httpDiffReason).toBe("company_locked");
      const locked = yield* timeline;
      for (const read of Object.values(locked)) {
        expect(read).not.toContain("printed-by-the-command");
        expect(read).not.toContain("edited-by-the-agent");
      }
      // The rows stay, and the output panel says why it is empty.
      expect(locked.subscribed).toContain("cat notes.txt");
      expect(locked.output).toContain("company has locked file transfer");

      yield* joinRelay(client, fake.url);
      const unlocked = yield* timeline;
      expect(unlocked.item).toContain("printed-by-the-command");
      expect(unlocked.output).toContain("printed-by-the-command");
      expect(unlocked.subscribed).toContain("edited-by-the-agent");
      expect(unlocked.snapshot).toContain("edited-by-the-agent");
      expect(unlocked.transcript).toContain("printed-by-the-command");
      expect(yield* preview).toBe(200);
      expect(yield* read).toMatchObject({ contents: "notes\nchanged line\n" });
      expect((yield* search).matches.map((match) => match.lineContent)).toEqual(["changed line"]);
      expect(JSON.stringify((yield* diff).sources)).toContain("changed line");
      expect(yield* Effect.flip(diffContents)).not.toMatchObject({ reason: "company_locked" });
      expect(yield* httpDiffReason).not.toBe("company_locked");
      const unlockedGuide = yield* guide;
      expect(unlockedGuide).toContain('"result"');
      expect(unlockedGuide).not.toContain("company_locked");
    }).pipe(Effect.provide(protocol));
  }).pipe(Effect.scoped),
);

it.live("device revoke works with workspace device confirmation off", () =>
  Effect.gen(function* () {
    const server = yield* Effect.acquireRelease(
      Effect.promise(() => bootServer()),
      (value) => Effect.promise(() => stopServer(value)),
    );
    const bearer = yield* Effect.promise(() => desktopBearer(server));
    const pair = (label: string) =>
      Effect.promise(async () => {
        const reply = await fetch(`${server.origin}/api/auth/pairing-token`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${bearer}`,
            "Content-Type": "application/json",
            [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
          },
          body: JSON.stringify({ label }),
        });
        const { credential } = decodePairing(await reply.json());
        return decodeToken(await (await exchange(server, credential)).json()).access_token;
      });
    const phone = yield* pair("Phone");
    const desktop = yield* pair("Desktop app on this computer");
    const newestDesktop = yield* pair("Desktop app on this computer");
    const protocol = yield* webSocketProtocol(server, bearer);
    const target = yield* Effect.gen(function* () {
      const client = yield* RpcClient.make(WsRpcGroup);
      const states = yield* client[PERSON_DEVICE_WS_METHOD]({ action: "list" });
      return states.devices.find(({ label }) => label === "Phone")?.sessionId;
    }).pipe(Effect.provide(protocol));
    expect(target).toBeDefined();
    const cli = (args: string[]) =>
      Effect.promise(() =>
        NodeUtil.promisify(NodeChildProcess.execFile)(process.execPath, [
          NodePath.join(import.meta.dirname, "../../bin.ts"),
          "device",
          "revoke",
          ...args,
          "--base-dir",
          server.home,
        ]).then(({ stdout }) => stdout),
      );
    const authenticated = (token: string) =>
      Effect.promise(async () => {
        const reply = await fetch(`${server.origin}/api/auth/session`, {
          headers: {
            Authorization: `Bearer ${token}`,
            [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
          },
        });
        return reply.json();
      });
    expect(yield* cli(["--stale", "--yes"])).toContain("Revoked 0 pairings.");
    expect(yield* authenticated(desktop)).toMatchObject({ authenticated: true });
    expect(yield* authenticated(newestDesktop)).toMatchObject({ authenticated: true });
    expect(yield* authenticated(phone)).toMatchObject({ authenticated: true });
    expect(yield* cli([deviceFingerprint(target!), "--yes"])).toContain("Revoked 1 pairing.");
    expect(yield* authenticated(phone)).toMatchObject({ authenticated: false });
  }).pipe(Effect.scoped),
);
