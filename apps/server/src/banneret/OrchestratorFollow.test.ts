// An orchestrator follows its thread to another machine (ORCH-03, phase A). Two machines of one person
// share a company's fake relay; each has its own state folder. The relay record is what the machines agree
// on; each machine's `orchestrators.json` is what it acts on. The Default cases at the end have no relay: a
// project role travels as the sending Hub's signed word, and a main is asked of the machine that holds it.
// @effect-diagnostics nodeBuiltinImport:off - a pairing proof names the hash of its verifier.
import * as NodeCrypto from "node:crypto";
import * as PlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type AuthClientSession,
  AuthSessionId,
  EnvironmentId,
  OrchestratorMcpThreadImportInput,
  ProjectId,
  TASK_LEASE_WS_METHODS,
  ThreadId,
  TurnItemId,
  type HandoffRoleStatement,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { generateMachineKey, RelayClient, startFakeRelay } from "@t3tools/banneret-relay-fake";
import * as Effect from "effect/Effect";
import { WorkspacePolicySource } from "./workspacePolicy.ts";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import {
  HttpClient,
  HttpClientResponse,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ThreadImportService } from "../orchestration-v2/ThreadImportService.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadHandoff } from "../peer/handoff/ThreadHandoff.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  defaultMainHandlers,
  departingDefaultRoles,
  linkedDefaultMainRoute,
  releaseMovedDefaultMain,
} from "./defaultRoles.ts";
import { importedThreadId } from "./handoffDestination.ts";
import { linkedDefaultMainPath } from "./httpDispatchCatalog.ts";
import { pairingRedirect } from "./linkedOrchestratorProof.ts";
import {
  departureForwarding,
  guardRoles,
  importLayer,
  layer as guardedHandoff,
  resolveHandoffTarget,
} from "./handoffGuard.ts";
import { isLinkedThread } from "./linkedThread.ts";
import { releaseDeparted, selection as selectOrchestrator } from "./Orchestrator.ts";
import { followRoles, rolesToFollow, syncCompanyQuietly } from "./OrchestratorRelay.ts";
import { loadScopes } from "./OrchestratorScope.ts";
import {
  designationLock,
  readDesignations,
  reserveHandoffStart,
  saveDesignations,
} from "./OrchestratorState.ts";
import { bindPeerLinkEnvironment } from "./peerLinkEnvironment.ts";
import { BanneretEnrolment, type RelayEnrolment } from "./relay/Enrolment.ts";
import { RelayCallError } from "./relay/RelayClient.ts";
import { readScratchOwners, recordScratchOwner } from "./ScratchOwnership.ts";
import * as Workspaces from "./Workspaces.ts";
import { webSocketProvenance } from "./webSocketThreadIntake.ts";

const selection: typeof selectOrchestrator = (input, asker = "person", session, expectedHolder) =>
  selectOrchestrator(input, asker, session, expectedHolder);

const repo = ProjectId.make("repo");
const scratch = ProjectId.make("scratch");
const remoteUrl = "https://git.example.test/org/app";
import { registerSensitiveCards, type SensitiveCard } from "./sensitiveCards.ts";
import { everyToolAsks } from "./safeguards.testkit.ts";

const COMPANY = "company";
const SCRATCH_DESTINATION = ProjectId.make("banneret:no-project");

interface Machine {
  readonly environmentId: string;
  readonly machineId: string;
  /** What the Hub's relay client does with a signed call, against the fake. */
  readonly signed: Pick<RelayEnrolment, "signedGet" | "signedChat">;
  readonly heard: () => Promise<void>;
  /** Makes this machine's writes to the designation routes fail, as an unreachable relay does. */
  readonly refuseWrites: { on: boolean };
  /** `on` makes the relay answer every PUT as it does when the person's list is full. */
  readonly full: { on: boolean; puts: number };
}

const facts = (environmentId: string, label: string) => ({
  environmentId,
  label,
  kind: "laptop",
  hostname: "host",
  os: "Linux",
  hubVersion: "0.4.2",
  policyFingerprint: null,
  sandbox: { enabled: false, image: null },
});

/** One machine of the person, enrolled on the relay. `unsupported` answers 404, as a relay without the routes. */
async function enrolMachine(
  origin: string,
  environmentId: string,
  label: string,
  unsupported = false,
): Promise<Machine> {
  const client = new RelayClient(origin);
  const key = generateMachineKey();
  const started = await client.send(key, "POST", "/relay/v1/enroll/start", {
    body: { publicKey: key.publicKey, machine: facts(environmentId, label) },
  });
  const { pairingId } = started.body as { pairingId: string };
  const polled = await client.send(key, "POST", "/relay/v1/enroll/poll", { body: { pairingId } });
  const { machineId, token } = polled.body as { machineId: string; token: string };
  const refuseWrites = { on: false };
  const full = { on: false, puts: 0 };
  const send = (method: string, target: string, body?: unknown) =>
    Effect.promise(async () => {
      if (method === "PUT" && target.includes("/orchestrators")) {
        full.puts += 1;
        if (full.on)
          return {
            status: 409,
            body: { error: { code: "capacity", message: "Too many orchestrator designations." } },
          };
      }
      if (unsupported && target.includes("/orchestrators"))
        return { status: 404, body: { error: { code: "not_found", message: "none" } } };
      if (refuseWrites.on && method !== "GET" && target.includes("/orchestrators"))
        return { status: 503, body: { error: { code: "unavailable", message: "down" } } };
      const reply = await client.send(key, method, target, {
        token,
        device: machineId,
        ...(body === undefined ? {} : { body }),
      });
      return { status: reply.status, body: reply.body };
    }).pipe(
      Effect.flatMap((reply) =>
        reply.status >= 400
          ? Effect.fail(
              new RelayCallError({
                status: reply.status,
                code: (reply.body as { error?: { code?: string } })?.error?.code ?? "unknown",
                message: "refused",
                retryable: reply.status >= 500,
              }),
            )
          : Effect.succeed({
              status: reply.status,
              etag: undefined,
              body: reply.body,
              bytes: new Uint8Array(),
            }),
      ),
    );
  return {
    environmentId,
    machineId,
    refuseWrites,
    full,
    signed: {
      signedGet: (target) => send("GET", target),
      signedChat: (method, path, body) => send(method, "/relay/v1/" + path, body),
    },
    heard: async () => {
      await client.send(key, "POST", "/relay/v1/facts", {
        token,
        device: machineId,
        body: { machine: facts(environmentId, label), activity: [] },
      });
    },
  };
}

const project = (environmentId: string) =>
  ({
    id: repo,
    workspaceRoot: "/repo",
    repositoryIdentity: { locator: { remoteUrl } },
    environmentId,
  }) as unknown as OrchestrationProjectShell;
const scratchProject = {
  id: scratch,
  workspaceRoot: "/scratch",
  repositoryIdentity: null,
} as unknown as OrchestrationProjectShell;

/** One machine's Hub: its own state folder, the company joined, and the threads it holds. */
const hub = Effect.fn(function* (
  origin: string,
  machine: Machine,
  approvals = true,
  joined = true,
) {
  let projectRow = project(machine.environmentId);
  const departed = new Set<ThreadId>();
  /** Where a thread of this machine went, for the cases that care which thread it became. */
  const movedTo = new Map<ThreadId, { environmentId: EnvironmentId; threadId: ThreadId }>();
  /** Imported threads that already exist here, as after an import that is sent again. */
  const present = new Set<ThreadId>();
  const working = new Set<ThreadId>();
  const settled: ThreadId[] = [];
  const deleted: ThreadId[] = [];
  const shell = (id: ThreadId): OrchestrationV2ThreadShell => ({
    ...liveThreadShell(id),
    projectId: [...scratchThreads].includes(id) ? scratch : repo,
    ...(departed.has(id) || movedTo.has(id)
      ? {
          handoff: {
            state: "departed" as const,
            handoffId: "h1",
            environmentId: EnvironmentId.make("elsewhere"),
            label: "Elsewhere",
            threadId: ThreadId.make("moved"),
            ...movedTo.get(id),
          },
        }
      : {}),
  });
  const scratchThreads = new Set<ThreadId>();
  const enrolment = Layer.succeed(BanneretEnrolment, {
    ...BanneretEnrolment.defaultValue(),
    relay: () => Effect.succeed(machine.signed as unknown as RelayEnrolment),
    status: (relayOrigin: string) =>
      Effect.succeed({
        state: "configured" as const,
        workspaceId: "ent-0000000000000000",
        relayOrigin,
        displayName: "Company workspace",
        me: {
          id: "p_me",
          login: "person-a",
          role: { id: "founder", name: "Founder" },
          admission: "member" as const,
          permissions: [],
        },
      }),
  });
  const layer = Layer.mergeAll(
    enrolment,
    Layer.mock(OrchestratorV2)({}),
    Layer.mock(ServerEnvironment)({
      getEnvironmentId: Effect.succeed(machine.environmentId as never),
    }),
    Layer.mock(ProjectService)({
      listShells: () => Effect.succeed([projectRow, scratchProject]),
      getShell: (id) =>
        Effect.succeed(
          id === scratch
            ? Option.some(scratchProject)
            : id === repo
              ? Option.some(projectRow)
              : Option.none(),
        ),
    }),
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      ensureScratchProject: Effect.succeed({ projectId: scratch }),
      isScratchProject: (id) => Effect.succeed(id === scratch),
      folderForThread: () => Effect.succeedSome("/scratch/folder-for-thread"),
    }),
    Layer.mock(ThreadManagementService)({
      // A thread an import is about to create is not there yet.
      getThreadShell: (id) =>
        Effect.succeed(id.startsWith("thread:import:") && !present.has(id) ? null : shell(id)),
      getThreadRecords: (id) =>
        Effect.succeed({
          thread: shell(id),
          runs: working.has(id) ? [{ id: "run", status: "running" }] : [],
          runtimeRequests: [],
        } as never),
      dispatch: (command) =>
        Effect.sync(() => {
          if (command.type === "thread.settle") settled.push(command.threadId);
          if (command.type === "thread.delete") deleted.push(command.threadId);
          return {} as never;
        }),
    }),
    // Not used by what these cases do; `selection` names them.
    Layer.mock(ProviderRegistry)({}),
    Layer.mock(ScheduledTaskService)({}),
    Layer.mock(ServerSettingsService)({
      getSettings: Effect.succeed({ defaultRuntimeMode: "full-access" } as never),
    }),
    Layer.mock(ThreadLaunchService)({
      launch: () => Effect.succeed({ threadId: ThreadId.make("thread-created") } as never),
    }),
  ).pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "orch-follow-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, PlatformCrypto.layer)),
  );
  const company = Workspaces.put({
    workspaces: [
      {
        id: COMPANY,
        name: "Company workspace",
        kind: "enterprise",
        updatedAt: "2026-12-01T00:00:00Z",
        projectKeys: [`path:${machine.environmentId}:/repo`],
        relay: { origin, displayName: "Company workspace" },
      },
    ],
  });
  // One state folder for the machine's whole test, however many calls run against it.
  const cards: SensitiveCard[] = [];
  yield* registerSensitiveCards(EnvironmentId.make(machine.environmentId), (card) =>
    Effect.sync(() => {
      cards.push(card);
      return true;
    }),
  );
  const context = yield* Layer.build(layer);
  // A machine that joined no company has only the person's Default.
  if (joined) yield* company.pipe(Effect.provideContext(context));
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    effect.pipe(
      Effect.provideContext(context),
      Effect.provideService(WorkspacePolicySource, () =>
        approvals ? { approvals: everyToolAsks, deviceConfirmation: true } : undefined,
      ),
    );
  /** A link session here that was paired by `from`, as the receiver's own record names it. */
  const link = (
    from: string,
    pairing?: {
      readonly pending: Omit<Parameters<typeof bindPeerLinkEnvironment>[1], "peerLink">;
      readonly proof: NonNullable<Parameters<typeof bindPeerLinkEnvironment>[2]>;
    },
  ) =>
    run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sessionId = `link-from-${from}`;
        yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, client_label,
          issued_at, expires_at) VALUES (${sessionId}, 'mcp-client', '', 'bearer-access-token', 'T3 Code',
          '2026-01-01T00:00:00Z', '2999-01-01T00:00:00Z')`;
        yield* bindPeerLinkEnvironment(
          sessionId,
          {
            peerLink: true,
            redirectUri: `http://127.0.0.1/t3code-peer-link?environment=${from}`,
            ...pairing?.pending,
          },
          pairing?.proof,
        );
        return sessionId;
      }),
    );
  return {
    run,
    link,
    departed,
    movedTo,
    present,
    working,
    settled,
    deleted,
    cards,
    scratchThreads,
    project: project(machine.environmentId),
    moveProject: (workspaceRoot: string, remoteUrl: string) => {
      projectRow = {
        ...projectRow,
        workspaceRoot,
        repositoryIdentity: { locator: { remoteUrl } },
      } as OrchestrationProjectShell;
    },
  };
});

type Hub = Effect.Success<ReturnType<typeof hub>>;

const relayHeld = (machine: Machine) =>
  machine.signed.signedGet("/relay/v1/orchestrators").pipe(
    Effect.map(
      (reply) =>
        (
          reply.body as {
            items: Array<{
              slot: string;
              environmentId: string;
              threadId: string;
              previous?: { environmentId: string; threadId: string; settle?: true };
            }>;
          }
        ).items,
    ),
  );

/** Two machines of one person and a Hub for each, over one fake relay. */
const world = Effect.acquireRelease(
  Effect.promise(async () => {
    const relay = await startFakeRelay({ port: 0 });
    const home = await enrolMachine(relay.url, "machine-a", "Laptop");
    const away = await enrolMachine(relay.url, "machine-b", "Desktop");
    return { relay, home, away, origin: relay.url };
  }),
  ({ relay }) => Effect.promise(() => relay.close()),
);

const old = ThreadId.make("thread-old");
const arrived = ThreadId.make("thread-new");
const sourceOf = (environmentId = "machine-a", threadId: ThreadId = old) => ({
  environmentId: EnvironmentId.make(environmentId),
  threadId,
});

/** The import as upstream sends it, through the receiving guard, landing as `arrived`. */
const importing = (
  destination: Hub,
  input: {
    readonly link: string;
    readonly projectId: ProjectId;
    readonly workspaceId?: string | null;
    readonly from?: string;
    readonly access?: "full-access" | "approval-required";
    readonly role?: HandoffRoleStatement | undefined;
  },
  imported: { count: number; as?: ThreadId } = { count: 0 },
) =>
  destination.run(
    Effect.gen(function* () {
      const services = yield* Effect.context<ProjectService | ServerEnvironment>();
      const service = yield* Effect.service(ThreadImportService).pipe(
        Effect.provide(
          importLayer.pipe(
            Layer.provide(
              Layer.mock(ThreadImportService)({
                importThread: () =>
                  Effect.sync(() => {
                    imported.count += 1;
                    return {
                      threadId: imported.as ?? arrived,
                      projectId: repo,
                      created: true,
                      runId: null,
                    };
                  }),
              }),
            ),
            Layer.provide(Layer.succeedContext(services)),
          ),
        ),
      );
      return yield* service.importThread({
        source: {
          environmentId: input.from ?? "machine-a",
          threadId: old,
          handoffId: "h1",
          ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
          ...(input.role ? { defaultRoles: input.role } : {}),
        },
        projectId: input.projectId,
        title: "Plan",
        linkOrigin: {
          sessionId: input.link,
          label: "Link",
          ...(input.access ? { access: input.access } : {}),
        },
      } as never);
    }),
  );

const designated = (machine: Hub, relayOrigin: string) =>
  machine.run(selection({ action: "get", relayOrigin }));
const asHome = (origin: string, home: Machine) => hub(origin, home);

it.effect(
  "a company main arrives without the role, then the destination person can designate it",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { origin, home, away } = yield* world;
        const source = yield* asHome(origin, home);
        const destination = yield* hub(origin, away);
        yield* source.run(selection({ action: "set", threadId: old, relayOrigin: origin }));
        expect((yield* relayHeld(home)).map((r) => [r.slot, r.environmentId, r.threadId])).toEqual([
          ["main", "machine-a", old],
        ]);
        const link = yield* destination.link("machine-a");

        const landed = yield* importing(destination, {
          link,
          projectId: repo,
          workspaceId: COMPANY,
        });
        expect(landed.threadId).toBe(arrived);
        expect((yield* designated(destination, origin)).main).toBeNull();
        expect(yield* relayHeld(away)).toMatchObject([
          { slot: "main", environmentId: "machine-a", threadId: old },
        ]);
        const makeMain = {
          action: "set",
          threadId: arrived,
          relayOrigin: origin,
          replace: "keep",
        } as const;
        expect(yield* destination.run(Effect.flip(selection(makeMain, "agent")))).toMatchObject({
          detail: "Only a confirmed device of the person can change the main orchestrator.",
        });
        expect((yield* destination.run(selection(makeMain, "person"))).main).toBe(arrived);
        expect(yield* relayHeld(away)).toMatchObject([
          {
            slot: "main",
            environmentId: "machine-b",
            threadId: arrived,
            previous: { environmentId: "machine-a", threadId: old },
          },
        ]);

        // A retry of the same move changes nothing: the relay already names the thread that landed.
        yield* importing(destination, { link, projectId: repo, workspaceId: COMPANY });
        expect((yield* designated(destination, origin)).main).toBe(arrived);
        expect(yield* relayHeld(away)).toHaveLength(1);

        // The source keeps its offline MAIN until the person resolves the conflict here.
        source.departed.add(old);
        yield* source.run(releaseDeparted(old, { environmentId: "machine-b", threadId: arrived }));
        const afterSource = yield* designated(source, origin);
        expect(afterSource.main).toBeNull();
        expect(yield* source.run(readDesignations)).toMatchObject({ company: { main: old } });
        expect(afterSource.elsewhere).toEqual([
          {
            role: "main",
            slot: "main",
            environmentId: "machine-b",
            threadId: arrived,
            machineId: away.machineId,
            machine: "Desktop",
            online: false,
          },
        ]);
      }),
    ),
);

it.effect("the source keeps its role while the relay does not name where the thread went", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { relay, origin, home } = yield* world;
      const source = yield* asHome(origin, home);
      yield* source.run(selection({ action: "set", threadId: old, relayOrigin: origin }));
      source.departed.add(old);
      // The destination never wrote the record: it is another person's machine, or its write failed.
      yield* source.run(releaseDeparted(old, { environmentId: "machine-b", threadId: arrived }));
      expect(yield* source.run(readDesignations)).toMatchObject({ company: { main: old } });
      expect(yield* relayHeld(home)).toMatchObject([{ environmentId: "machine-a", threadId: old }]);

      // A destination whose relay lacks the routes imports the thread without the role.
      const quiet = yield* Effect.promise(() =>
        enrolMachine(relay.url, "machine-c", "Third", true),
      );
      const destination = yield* hub(origin, quiet);
      const link = yield* destination.link("machine-a");
      yield* importing(destination, { link, projectId: repo, workspaceId: COMPANY });
      expect((yield* designated(destination, origin)).main).toBeNull();
    }),
  ),
);

it.effect(
  "a link that names no machine moves no role: the import is refused and the source keeps it",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { origin, home, away } = yield* world;
        const source = yield* asHome(origin, home);
        yield* source.run(selection({ action: "set", threadId: old, relayOrigin: origin }));
        const destination = yield* hub(origin, away);
        // No link record here names the sender, so the payload's claim is not trusted with a role.
        const refusal = yield* importing(destination, {
          link: "unknown-link",
          projectId: repo,
          workspaceId: COMPANY,
        }).pipe(Effect.flip);
        expect(refusal).toMatchObject({ code: "capability_denied" });
        expect((yield* designated(destination, origin)).main).toBeNull();
        expect(yield* relayHeld(home)).toMatchObject([
          { environmentId: "machine-a", threadId: old },
        ]);
      }),
    ),
);

it.effect("a project role that changes during handoff leaves the arrival undesignated", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home, away } = yield* world;
      const source = yield* asHome(origin, home);
      const destination = yield* hub(origin, away);
      yield* source.run(
        selection({ action: "set", threadId: old, projectId: repo, relayOrigin: origin }),
      );
      const roles = yield* destination.run(rolesToFollow(destination.project, sourceOf(), null));
      // Meanwhile the person sets another project orchestrator on the first machine: the record's revision moves on.
      yield* source.run(
        selection({
          action: "set",
          threadId: ThreadId.make("other"),
          projectId: repo,
          replace: "keep",
          relayOrigin: origin,
        }),
      );
      yield* destination.run(
        followRoles(destination.project, roles, { threadId: arrived, projectId: repo }, null),
      );
      expect(yield* destination.cards.at(-1)!.approve).toBe(false);
      expect((yield* designated(destination, origin)).projects).toEqual({});
      expect(yield* relayHeld(away)).toMatchObject([
        { environmentId: "machine-a", threadId: "other" },
      ]);
    }),
  ),
);

it.effect("a failed relay write leaves the imported thread without its role", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home, away } = yield* world;
      const source = yield* asHome(origin, home);
      const destination = yield* hub(origin, away);
      yield* source.run(
        selection({ action: "set", threadId: old, projectId: repo, relayOrigin: origin }),
      );
      const link = yield* destination.link("machine-a");
      away.refuseWrites.on = true;
      yield* importing(destination, { link, projectId: repo, workspaceId: COMPANY });
      expect(yield* destination.cards.at(-1)!.approve).toBe(false);
      expect((yield* designated(destination, origin)).projects).toEqual({});
      expect(yield* relayHeld(home)).toMatchObject([{ environmentId: "machine-a", threadId: old }]);
      away.refuseWrites.on = false;
      yield* importing(destination, { link, projectId: repo, workspaceId: COMPANY });
      expect(yield* destination.cards.at(-1)!.approve).toBe(true);
      expect((yield* designated(destination, origin)).projects).toEqual({ [repo]: arrived });
    }),
  ),
);

it.effect(
  "a No project main keeps its company workspace without taking the destination's main slot",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { origin, home, away } = yield* world;
        const source = yield* asHome(origin, home);
        const destination = yield* hub(origin, away);
        source.scratchThreads.add(old);
        yield* source.run(recordScratchOwner(old, COMPANY));
        yield* source.run(selection({ action: "set", threadId: old, relayOrigin: origin }));
        const link = yield* destination.link("machine-a");
        const imported = { count: 0 };
        yield* importing(
          destination,
          { link, projectId: SCRATCH_DESTINATION, workspaceId: COMPANY },
          imported,
        );
        expect(imported.count).toBe(1);
        expect(yield* destination.run(readScratchOwners)).toMatchObject({ [arrived]: COMPANY });
        destination.scratchThreads.add(arrived);
        expect((yield* designated(destination, origin)).main).toBeNull();
        expect(yield* relayHeld(away)).toMatchObject([
          { environmentId: "machine-a", threadId: old },
        ]);
      }),
    ),
);

it.effect(
  "a Default thread from the company's machine lands as the person's own, with no role",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { origin, home, away } = yield* world;
        const source = yield* asHome(origin, home);
        const destination = yield* hub(origin, away);
        yield* source.run(selection({ action: "set", threadId: old, relayOrigin: origin }));
        const link = yield* destination.link("machine-a");
        const imported = { count: 0 };
        yield* importing(
          destination,
          { link, projectId: SCRATCH_DESTINATION, workspaceId: null },
          imported,
        );
        expect(imported.count).toBe(1);
        expect(Object.values(yield* destination.run(readScratchOwners))).not.toContain(COMPANY);
        expect((yield* designated(destination, origin)).main).toBeNull();
        expect(yield* relayHeld(home)).toMatchObject([
          { environmentId: "machine-a", threadId: old },
        ]);
      }),
    ),
);

it.effect(
  "a No project thread of a company lands only where that company is joined and lists the sender",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { origin, away } = yield* world;
        const destination = yield* hub(origin, away);
        const link = yield* destination.link("machine-a");
        // A company this machine has not joined.
        const unjoined = yield* importing(destination, {
          link,
          projectId: SCRATCH_DESTINATION,
          workspaceId: "other-company",
        }).pipe(Effect.flip);
        expect(String((unjoined as { message?: string }).message)).toContain("has not joined");
        // A sender the company's relay does not list.
        const stranger = yield* destination.link("machine-z");
        const unlisted = yield* importing(destination, {
          link: stranger,
          from: "machine-z",
          projectId: SCRATCH_DESTINATION,
          workspaceId: COMPANY,
        }).pipe(Effect.flip);
        expect(String((unlisted as { message?: string }).message)).toContain("not in it");
        // A link that never named its machine says how to repair it.
        const unnamed = yield* destination.link("");
        const unknown = yield* importing(destination, {
          link: unnamed,
          projectId: SCRATCH_DESTINATION,
          workspaceId: COMPANY,
        }).pipe(Effect.flip);
        expect(String((unknown as { message?: string }).message)).toContain(
          "Link the two machines again",
        );
      }),
    ),
);

it.effect("setting up a main here asks before it replaces the one on another machine", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home, away } = yield* world;
      const source = yield* asHome(origin, home);
      const other = yield* hub(origin, away);
      yield* source.run(selection({ action: "set", threadId: old, relayOrigin: origin }));
      yield* Effect.promise(() => home.heard());

      // Neither a new main nor a chosen thread replaces it unasked.
      const created = yield* other
        .run(selection({ action: "create", relayOrigin: origin }))
        .pipe(Effect.flip);
      expect(created.message).toContain("settle the orchestrator on Laptop");
      const set = yield* other
        .run(selection({ action: "set", threadId: arrived, relayOrigin: origin }))
        .pipe(Effect.flip);
      expect(set.message).toContain("settle the orchestrator on Laptop");
      expect(yield* relayHeld(away)).toMatchObject([{ environmentId: "machine-a", threadId: old }]);

      // Keep both: the record is replaced and says who it replaced; the old thread is not settled.
      yield* other.run(
        selection({ action: "set", threadId: arrived, replace: "keep", relayOrigin: origin }),
      );
      expect(yield* relayHeld(away)).toMatchObject([
        { environmentId: "machine-b", threadId: arrived, previous: { threadId: old } },
      ]);
      yield* source.run(
        Effect.gen(function* () {
          const scope = (yield* loadScopes()).find(
            (candidate) => candidate.relayOrigin === origin,
          )!;
          yield* designationLock.withPermits(1)(syncCompanyQuietly(scope, null));
        }),
      );
      expect(yield* designated(source, origin)).toMatchObject({
        main: old,
        elsewhere: [{ role: "main", environmentId: "machine-b", threadId: arrived }],
      });
      expect(source.settled).toEqual([]);
      const reclaim = {
        action: "set",
        threadId: old,
        replace: "keep",
        relayOrigin: origin,
      } as const;
      expect(yield* source.run(Effect.flip(selection(reclaim, "agent")))).toMatchObject({
        detail: expect.stringContaining("Only a confirmed device"),
      });
      yield* source.run(selection(reclaim, "person"));
      expect(yield* relayHeld(home)).toMatchObject([
        {
          slot: "main",
          environmentId: "machine-a",
          threadId: old,
          previous: { threadId: arrived },
        },
      ]);
      expect(yield* designated(source, origin)).not.toHaveProperty("elsewhere");
    }),
  ),
);

it.effect(
  "a signed peer replacement never settles or clears MAIN without local person approval",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { origin, home, away } = yield* world;
        const source = yield* asHome(origin, home);
        const other = yield* hub(origin, away);
        yield* source.run(selection({ action: "set", threadId: old, relayOrigin: origin }));
        yield* other.run(
          selection({ action: "set", threadId: arrived, replace: "settle", relayOrigin: origin }),
        );
        expect(yield* relayHeld(away)).toMatchObject([
          { previous: { threadId: old, settle: true } },
        ]);
        const reconcile = source.run(
          Effect.gen(function* () {
            const scope = (yield* loadScopes()).find(
              (candidate) => candidate.relayOrigin === origin,
            )!;
            yield* designationLock.withPermits(1)(syncCompanyQuietly(scope, null));
          }),
        );
        // Still working: nothing is settled and the role is not dropped yet.
        source.working.add(old);
        yield* reconcile;
        expect(source.settled).toEqual([]);
        expect(yield* source.run(readDesignations)).toMatchObject({ company: { main: old } });
        // An idle thread is still held locally because the record proves only device authority.
        source.working.delete(old);
        yield* reconcile;
        expect(source.settled).toEqual([]);
        expect(yield* source.run(readDesignations)).toMatchObject({ company: { main: old } });
        yield* source.run(selection({ action: "set", threadId: null, relayOrigin: origin }));
        expect(yield* source.run(readDesignations)).toMatchObject({ company: { main: null } });
      }),
    ),
);

it.effect("relay project replacement cannot settle the thread that still holds main", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home, away } = yield* world;
      const source = yield* asHome(origin, home);
      const other = yield* hub(origin, away);
      yield* source.run(selection({ action: "set", threadId: old, relayOrigin: origin }));
      yield* source.run(
        selection({ action: "set", projectId: repo, threadId: old, relayOrigin: origin }),
      );
      yield* other.run(
        selection({
          action: "set",
          projectId: repo,
          threadId: arrived,
          replace: "settle",
          relayOrigin: origin,
        }),
      );
      expect(yield* relayHeld(away)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ slot: "main", environmentId: "machine-a", threadId: old }),
          expect.objectContaining({
            threadId: arrived,
            previous: expect.objectContaining({ settle: true }),
          }),
        ]),
      );
      yield* source.run(
        Effect.gen(function* () {
          const scope = (yield* loadScopes()).find(
            (candidate) => candidate.relayOrigin === origin,
          )!;
          yield* designationLock.withPermits(1)(syncCompanyQuietly(scope, null));
        }),
      );
      expect(source.settled).toEqual([]);
      expect(yield* source.run(readDesignations)).toMatchObject({
        company: { main: old, projects: { [repo]: old } },
      });
      expect(source.cards.at(-1)).toMatchObject({
        name: "orchestrator.reconcile",
        target: { threadId: old },
      });
      expect(yield* source.cards.at(-1)!.approve).toBe(true);
      expect(yield* source.run(readDesignations)).toMatchObject({
        company: { main: old, projects: {} },
      });
    }),
  ),
);

it.effect("two mains nobody took over are both left alone", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home, away } = yield* world;
      const source = yield* asHome(origin, home);
      const other = yield* hub(origin, away);
      // Designated while the relay could not be reached, so the relay never heard of the first.
      yield* source.run(saveDesignations(COMPANY, { main: old, projects: {} }));
      yield* other.run(selection({ action: "set", threadId: arrived, relayOrigin: origin }));
      yield* source.run(
        Effect.gen(function* () {
          const scope = (yield* loadScopes()).find(
            (candidate) => candidate.relayOrigin === origin,
          )!;
          yield* designationLock.withPermits(1)(syncCompanyQuietly(scope, null));
        }),
      );
      expect((yield* designated(source, origin)).main).toBe(old);
      expect(yield* relayHeld(home)).toMatchObject([
        { environmentId: "machine-b", threadId: arrived },
      ]);
    }),
  ),
);

it.effect("a handoff leaves an existing destination main intact", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home, away } = yield* world;
      yield* (yield* asHome(origin, home)).run(
        selection({ action: "set", threadId: old, relayOrigin: origin }),
      );
      const destination = yield* hub(origin, away);
      yield* destination.run(
        saveDesignations(COMPANY, { main: ThreadId.make("own"), projects: {} }),
      );
      const link = yield* destination.link("machine-a");
      const imported = { count: 0 };
      yield* importing(destination, { link, projectId: repo, workspaceId: COMPANY }, imported);
      expect(imported.count).toBe(1);
      expect((yield* designated(destination, origin)).main).toBe("own");
    }),
  ),
);

it.effect("a handoff retry cannot install a main named by a relay record", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, away } = yield* world;
      const destination = yield* hub(origin, away);
      const link = yield* destination.link("machine-a");
      yield* away.signed.signedChat(
        "PUT",
        "orchestrators/main?revision=absent",
        { threadId: arrived },
        "roles",
      );
      yield* importing(destination, { link, projectId: repo, workspaceId: COMPANY });
      expect((yield* designated(destination, origin)).main).toBeNull();
      expect((yield* relayHeld(away))[0]).toMatchObject({ slot: "main", threadId: arrived });
    }),
  ),
);

it.effect.each([true, false])(
  "a project orchestrator follows with workspace approvals %s",
  (approvals) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { origin, home, away } = yield* world;
        const source = yield* asHome(origin, home);
        yield* source.run(
          selection({ action: "set", threadId: old, projectId: repo, relayOrigin: origin }),
        );
        const [held] = yield* relayHeld(home);
        expect(held?.slot).toMatch(/^project-[0-9a-f]{64}$/);
        const destination = yield* hub(origin, away, approvals);
        const link = yield* destination.link("machine-a");
        yield* importing(destination, { link, projectId: repo, workspaceId: COMPANY });
        if (approvals) {
          expect((yield* designated(destination, origin)).projects).toEqual({});
          expect(yield* destination.cards.at(-1)!.approve).toBe(true);
        } else {
          expect(destination.cards).toEqual([]);
        }
        expect((yield* designated(destination, origin)).projects).toEqual({ [repo]: arrived });
        expect(yield* relayHeld(away)).toMatchObject([{ slot: held?.slot, threadId: arrived }]);
      }),
    ),
);

it.effect("a machine the relay hears from reads as online", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home, away } = yield* world;
      const destination = yield* hub(origin, away);
      yield* destination.run(selection({ action: "set", threadId: arrived, relayOrigin: origin }));
      yield* Effect.promise(() => away.heard());
      const reply = yield* designated(yield* asHome(origin, home), origin);
      expect(reply.elsewhere?.map((role) => [role.machine, role.online])).toEqual([
        ["Desktop", true],
      ]);
    }),
  ),
);

it.effect("a thread holding a role is refused a move the relay cannot carry", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { relay, origin, home } = yield* world;
      const quiet = yield* Effect.promise(() =>
        enrolMachine(relay.url, "machine-q", "Quiet", true),
      );
      const personal = yield* hub(origin, quiet);

      // A Default role has no relay to confirm it with: it moves, on the person's word.
      yield* personal.run(saveDesignations("personal", { main: old, projects: {} }));
      expect((yield* personal.run(guardRoles(old).pipe(Effect.flip))).message).toContain(
        "Only a confirmed device of the person",
      );
      yield* personal.run(guardRoles(old, true));

      // A company whose relay lacks the routes cannot carry one either.
      yield* personal.run(saveDesignations("personal", { main: null, projects: {} }));
      yield* personal.run(saveDesignations(COMPANY, { main: old, projects: {} }));
      expect((yield* personal.run(guardRoles(old, true).pipe(Effect.flip))).message).toContain(
        "can't keep an orchestrator across machines yet",
      );

      const source = yield* hub(origin, home);
      yield* source.run(saveDesignations(COMPANY, { main: old, projects: {} }));
      expect((yield* source.run(guardRoles(old).pipe(Effect.flip))).message).toContain(
        "Only a confirmed device of the person",
      );
      expect(yield* relayHeld(home)).toEqual([]);
      expect((yield* source.run(Effect.flip(guardRoles(old, true)))).message).toContain(
        "Could not confirm this orchestrator",
      );
      expect(yield* relayHeld(home)).toEqual([]);
      expect(yield* source.cards.at(-1)!.approve).toBe(true);
      yield* source.run(guardRoles(old, true));
      expect(yield* relayHeld(home)).toMatchObject([{ environmentId: "machine-a", threadId: old }]);

      // A thread with no role is not asked anything.
      yield* source.run(guardRoles(ThreadId.make("plain")));
    }),
  ),
);

it.effect("a handoff cannot pick up MAIN between authorization and recording the move", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home } = yield* world;
      const source = yield* asHome(origin, home);
      const designate = selection({ action: "set", threadId: old, relayOrigin: origin });
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* reserveHandoffStart(old);
          expect((yield* source.run(Effect.flip(designate))).message).toContain(
            "Wait for this thread's move",
          );
        }),
      );
      expect((yield* source.run(designate)).main).toBe(old);
    }),
  ),
);

it.effect("only a verified WebSocket caller can start a handoff for company MAIN", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home, away } = yield* world;
      const source = yield* asHome(origin, home);
      source.scratchThreads.add(old);
      yield* source.run(recordScratchOwner(old, COMPANY));
      yield* source.run(selection({ action: "set", threadId: old, relayOrigin: origin }));
      const environmentId = EnvironmentId.make(away.environmentId);
      let started = 0;
      const fixtures = Layer.merge(
        Layer.mock(ProjectEnrichmentService)({
          readRepositoryIdentity: () => Effect.succeed(null),
        }),
        Layer.mock(ThreadHandoff)({
          start: () =>
            Effect.sync(() => {
              started += 1;
              return {
                state: "departing",
                handoffId: "test",
                label: "Destination",
                environmentId,
                projectId: repo,
              };
            }),
        }),
      );
      yield* source.run(
        Effect.gen(function* () {
          const handoff = yield* ThreadHandoff;
          const attempt = (subject: string) => {
            const sessionId = AuthSessionId.make(subject);
            const auth = {
              listClientSessions: () =>
                Effect.succeed([
                  {
                    sessionId,
                    current: true,
                    subject,
                    client: { deviceType: "desktop" },
                  } as AuthClientSession,
                ]),
            };
            const ws = webSocketProvenance({ sessionId }, auth, {
              dispatchCommand: () => Effect.void,
              launchThread: () => Effect.void,
            });
            return ws.asCaller(handoff.start({ threadId: old, environmentId }));
          };
          expect((yield* Effect.flip(attempt("one-time-token"))).message).toContain(
            "A confirmed device must approve",
          );
          expect(started).toBe(0);
          expect((yield* attempt("desktop-bootstrap")).state).toBe("departing");
          expect(started).toBe(1);
        }).pipe(Effect.provide(guardedHandoff.pipe(Layer.provide(fixtures)))),
      );
    }),
  ),
);

it("a thread moved over a full-access link, or adopted, counts as a local thread", () => {
  const origin = { sessionId: "s", label: "Link · app" } as const;
  const moved = "thread:import:abc";
  // Started by a linked agent: stays linked, whatever the link's access.
  expect(isLinkedThread({ id: "t", linkOrigin: { ...origin, access: "full-access" } })).toBe(true);
  expect(isLinkedThread({ id: "t", linkOrigin: origin })).toBe(true);
  // Moved here: local over full access, or once adopted; fenced below full access.
  expect(isLinkedThread({ id: moved, linkOrigin: { ...origin, access: "full-access" } })).toBe(
    false,
  );
  expect(isLinkedThread({ id: moved, linkOrigin: { ...origin, adopted: true } })).toBe(false);
  expect(
    isLinkedThread({ id: moved, linkOrigin: { ...origin, access: "approval-required" } }),
  ).toBe(true);
  expect(isLinkedThread({ id: "plain" })).toBe(false);
});

it.effect("role reconciliation holds a new repository slot until its exact card is approved", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home } = yield* world;
      const source = yield* asHome(origin, home);
      yield* source.run(
        selection({ action: "set", projectId: repo, threadId: old, relayOrigin: origin }),
      );
      const before = yield* relayHeld(home);
      const reconcile = source.run(
        Effect.gen(function* () {
          const scope = (yield* loadScopes()).find(
            (candidate) => candidate.relayOrigin === origin,
          )!;
          yield* designationLock.withPermits(1)(syncCompanyQuietly(scope, null));
        }),
      );
      source.moveProject("/new/root", "https://git.example.test/org/new-repo");
      yield* reconcile;
      expect(yield* relayHeld(home)).toEqual(before);
      const first = source.cards.at(-1)!;
      expect(first.target).toMatchObject({
        projectId: repo,
        threadId: old,
        payloadHash: expect.any(String),
      });
      source.moveProject("/another/root", "https://git.example.test/org/another-repo");
      expect(yield* first.approve).toBe(false);
      yield* reconcile;
      const current = source.cards.at(-1)!;
      expect(current.target.slot).not.toBe(first.target.slot);
      expect(yield* current.approve).toBe(true);
      expect(yield* relayHeld(home)).toContainEqual(
        expect.objectContaining({ slot: current.target.slot, threadId: old }),
      );
    }),
  ),
);

it.effect("a project role is not published while the project has no owner", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home } = yield* world;
      const source = yield* hub(origin, home, false);
      yield* source.run(
        Effect.gen(function* () {
          yield* Workspaces.put({
            workspaces: [
              {
                id: "solo",
                name: "Mine",
                kind: "solo",
                updatedAt: "2026-12-02T00:00:00Z",
                projectKeys: [`path:${home.environmentId}:/repo`],
              },
            ],
          });
          yield* saveDesignations(COMPANY, { main: null, projects: { [repo]: old } });
          const scope = (yield* loadScopes()).find(
            (candidate) => candidate.relayOrigin === origin,
          )!;
          yield* designationLock.withPermits(1)(syncCompanyQuietly(scope, null));
        }),
      );
      expect(yield* relayHeld(home)).toEqual([]);
    }),
  ),
);

it.effect("a handoff without a project override uses the project in its pending request", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home, away } = yield* world;
      const source = yield* asHome(origin, home);
      const environmentId = EnvironmentId.make(away.environmentId);
      const turnItemId = TurnItemId.make("request");
      const projectId = ProjectId.make("requested-project");
      yield* source.run(
        Effect.gen(function* () {
          const service = yield* ThreadHandoff;
          expect(
            yield* resolveHandoffTarget(service, { threadId: old, environmentId, turnItemId }),
          ).toEqual({
            threadId: old,
            environmentId,
            turnItemId,
            projectId,
          });
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ThreadHandoff)({}),
              Layer.mock(ProjectEnrichmentService)({}),
              Layer.mock(ThreadManagementService)({
                getThreadRecords: () =>
                  Effect.succeed({
                    turnItems: [
                      {
                        id: turnItemId,
                        type: "handoff_request",
                        handoffStatus: "pending",
                        environmentId,
                        projectId,
                      },
                    ],
                  } as never),
              }),
            ),
          ),
        ),
      );
    }),
  ),
);

const FULL = "The relay refused this: you have too many orchestrator records.";

it.effect("a role the relay refuses is not kept, and the person is told why", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home } = yield* world;
      const machine = yield* asHome(origin, home);
      home.full.on = true;
      const asked = yield* machine.run(readDesignations);

      for (const input of [
        { action: "set", threadId: old, relayOrigin: origin },
        { action: "set", threadId: old, projectId: repo, relayOrigin: origin },
      ] as const) {
        expect(yield* machine.run(Effect.flip(selection(input)))).toMatchObject({ detail: FULL });
      }
      const after = yield* machine.run(readDesignations);
      expect(after.company?.main ?? null).toBeNull();
      expect(after.company?.projects ?? {}).toEqual({});
      expect(after.company?.choice).toBe(asked.company?.choice);
      expect(yield* relayHeld(home)).toEqual([]);

      // Nothing is left for a later sync to send.
      const sent = home.full.puts;
      yield* machine.run(
        Effect.gen(function* () {
          for (const scope of yield* loadScopes()) yield* syncCompanyQuietly(scope, null);
        }),
      );
      expect(home.full.puts).toBe(sent);
    }),
  ),
);

it.effect("a new main thread is removed when the relay refuses the role", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home } = yield* world;
      const machine = yield* asHome(origin, home);
      home.full.on = true;
      const refusal = yield* machine.run(
        Effect.flip(
          selection({
            action: "create",
            relayOrigin: origin,
            model: { instanceId: "codex", model: "m" } as never,
          }),
        ),
      );
      expect(refusal).toMatchObject({ detail: FULL });
      expect(machine.deleted).toEqual(["thread-created"]);
      expect((yield* machine.run(readDesignations)).company?.main ?? null).toBeNull();
    }),
  ),
);

it.effect("a refused background publish is not sent again until the role changes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, home } = yield* world;
      const machine = yield* hub(origin, home, false);
      const sync = machine.run(
        Effect.gen(function* () {
          for (const scope of yield* loadScopes())
            yield* designationLock.withPermits(1)(syncCompanyQuietly(scope, null));
        }),
      );
      // Set while the relay cannot be reached: the role stays here, still to be published.
      home.refuseWrites.on = true;
      yield* machine.run(selection({ action: "set", threadId: old, relayOrigin: origin }));
      home.refuseWrites.on = false;
      home.full.on = true;
      const before = home.full.puts;

      yield* sync;
      yield* sync;
      yield* sync;
      expect(home.full.puts).toBe(before + 1);
      expect((yield* machine.run(readDesignations)).company?.main).toBe(old);

      // Another thread takes the role: that is a new record, sent once.
      yield* machine.run(saveDesignations(COMPANY, { main: arrived, projects: {} }));
      yield* sync;
      yield* sync;
      expect(home.full.puts).toBe(before + 2);

      // The person setting the role again always asks the relay, and gets its answer.
      const again = selection({ action: "set", threadId: arrived, relayOrigin: origin });
      expect(yield* machine.run(Effect.flip(again))).toMatchObject({ detail: FULL });
      expect(home.full.puts).toBe(before + 3);
      home.full.on = false;
      yield* machine.run(again);
      expect(yield* relayHeld(home)).toMatchObject([{ slot: "main", threadId: arrived }]);
    }),
  ),
);

/** The person's laptop and desktop, with no company, and the laptop's Default orchestrator of `repo`. */
const defaultMachines = Effect.gen(function* () {
  const { origin, home, away } = yield* world;
  const source = yield* hub(origin, home, true, false);
  const destination = yield* hub(origin, away, true, false);
  yield* source.run(saveDesignations("personal", { main: null, projects: { [repo]: old } }));
  return { source, destination };
});

const statement = (source: Hub, to = "machine-b") =>
  source.run(departingDefaultRoles({ id: old, projectId: repo }, EnvironmentId.make(to)));

const decodeImportSource = Schema.decodeUnknownEffect(
  OrchestratorMcpThreadImportInput.fields.source,
);

/**
 * The laptop's import of `old` sent through the departure check, as the desktop's import tool reads it.
 * `claimed` is a role the caller put in the payload itself.
 */
const departing = (source: Hub, claimed?: HandoffRoleStatement) =>
  source.run(
    Effect.gen(function* () {
      let sent: unknown;
      const peer = Layer.mock(PeerForwarding)({
        call: ((_scope: unknown, _tool: unknown, _to: unknown, params: { source: unknown }) =>
          Effect.sync(() => {
            sent = params.source;
            return {} as never;
          })) as unknown as PeerForwarding["Service"]["call"],
      });
      const enrichment = Layer.mock(ProjectEnrichmentService)({
        readRepositoryIdentity: () => Effect.succeed(null),
      });
      yield* Effect.flatMap(PeerForwarding, (forwarding) =>
        forwarding.call(
          {} as never,
          ProjectToolkit.tools.t3_thread_import,
          EnvironmentId.make("machine-b"),
          {
            source: {
              environmentId: "machine-a",
              threadId: old,
              handoffId: "h1",
              ...(claimed ? { defaultRoles: claimed } : {}),
            },
          } as never,
        ),
      ).pipe(
        Effect.provide(departureForwarding.pipe(Layer.provide(peer), Layer.provide(enrichment))),
      );
      return yield* decodeImportSource(sent);
    }),
  );

/** A link the laptop made to the desktop, proving the laptop's signing key as a real pairing does. */
const provenLink = Effect.fn(function* (source: Hub, destination: Hub) {
  const audience = EnvironmentId.make("machine-b");
  const address = "https://desktop.example.test";
  const { redirectUri, verifier } = yield* source.run(
    Effect.gen(function* () {
      const redirect = pairingRedirect(
        "http://127.0.0.1/t3code-peer-link",
        {
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("machine-a"),
          } as never),
        },
        yield* ServerSecretStore.ServerSecretStore,
        Effect.die,
      );
      return yield* redirect(address, audience);
    }),
  );
  return yield* destination.link("machine-a", {
    pending: {
      redirectUri,
      resource: `${address}/mcp`,
      codeChallenge: NodeCrypto.createHash("sha256").update(verifier).digest("base64url"),
    },
    proof: { verifier, audience },
  });
});

const defaultProjects = (machine: Hub) =>
  machine.run(readDesignations).pipe(Effect.map((all) => all.personal?.projects ?? {}));

it.effect("a Default project orchestrator follows its thread to a machine it links to", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { source, destination } = yield* defaultMachines;
      const link = yield* provenLink(source, destination);
      const { defaultRoles: role } = yield* departing(source);
      expect(role).toBeDefined();
      const lands = importedThreadId({
        environmentId: EnvironmentId.make("machine-a"),
        threadId: old,
        handoffId: "h1",
      } as never);
      const moved = {
        link,
        projectId: repo,
        workspaceId: null,
        access: "full-access",
        role,
      } as const;
      yield* importing(destination, moved, { count: 0, as: lands });
      expect(yield* defaultProjects(destination)).toEqual({});
      expect(yield* destination.cards.at(-1)!.approve).toBe(true);
      expect(yield* defaultProjects(destination)).toEqual({ [repo]: lands });

      // A retry of the same move is not refused for the role it already carried.
      const retried = { count: 0, as: lands };
      yield* importing(destination, moved, retried);
      expect(retried.count).toBe(1);
      expect(destination.cards).toHaveLength(1);
    }),
  ),
);

it.effect.each([
  "a link below full access",
  "a pairing that proved no key",
  "a statement for another machine",
  "a statement that was changed",
] as const)("a Default thread lands without its role over %s", (broken) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { source, destination } = yield* defaultMachines;
      const link =
        broken === "a pairing that proved no key"
          ? yield* destination.link("machine-a")
          : yield* provenLink(source, destination);
      const signed = (yield* statement(
        source,
        broken === "a statement for another machine" ? "machine-c" : "machine-b",
      ))!;
      const imported = { count: 0 };
      yield* importing(
        destination,
        {
          link,
          projectId: repo,
          workspaceId: null,
          access: broken === "a link below full access" ? "approval-required" : "full-access",
          role:
            broken === "a statement that was changed"
              ? { ...signed, claims: signed.claims.replace(/project-[0-9a-f]/, "project-x") }
              : signed,
        },
        imported,
      );
      expect(imported.count).toBe(1);
      expect(destination.cards).toEqual([]);
      expect(yield* defaultProjects(destination)).toEqual({});
    }),
  ),
);

it.effect("a Default project role never replaces the one the destination holds", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { source, destination } = yield* defaultMachines;
      yield* destination.run(
        saveDesignations("personal", { main: null, projects: { [repo]: ThreadId.make("own") } }),
      );
      const link = yield* provenLink(source, destination);
      const imported = { count: 0 };
      const refusal = yield* Effect.flip(
        importing(
          destination,
          {
            link,
            projectId: repo,
            workspaceId: null,
            access: "full-access",
            role: yield* statement(source),
          },
          imported,
        ),
      );
      expect(String(refusal.message)).toContain("already has an orchestrator");
      expect(imported.count).toBe(0);
      expect(yield* defaultProjects(destination)).toEqual({ [repo]: "own" });
    }),
  ),
);

it.effect("a role statement the caller put in the payload does not go out", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { source } = yield* defaultMachines;
      const stated = (yield* departing(source)).defaultRoles;
      expect(stated).toBeDefined();
      yield* source.run(saveDesignations("personal", { main: null, projects: {} }));
      expect((yield* departing(source, stated)).defaultRoles).toBeUndefined();
    }),
  ),
);

/** Two machines with no company and so no safeguard; `old` is the laptop's main orchestrator. */
const mainMachines = Effect.gen(function* () {
  const { origin, home, away } = yield* world;
  const source = yield* hub(origin, home, false, false);
  const destination = yield* hub(origin, away, false, false);
  yield* source.run(saveDesignations("personal", { main: old, projects: {} }));
  return { source, destination };
});

/** The laptop moving `old` through the guard, and the role statement that goes out with it. */
const moveStartedBy = (source: Hub, by: "the person" | "an agent") => {
  const environmentId = EnvironmentId.make("machine-b");
  let stated: HandoffRoleStatement | undefined;
  const fixtures = Layer.merge(
    Layer.mock(ProjectEnrichmentService)({
      readRepositoryIdentity: () => Effect.succeed(null),
    }),
    Layer.mock(ThreadHandoff)({
      options: () => Effect.succeed([]),
      start: () =>
        departing(source).pipe(
          Effect.orDie,
          Effect.map(({ defaultRoles }) => {
            stated = defaultRoles;
            return {
              state: "departing" as const,
              handoffId: "h1",
              label: "Desktop",
              environmentId,
              projectId: repo,
            };
          }),
        ),
    }),
  );
  const sessionId = AuthSessionId.make("desktop-bootstrap");
  const app = webSocketProvenance(
    { sessionId },
    {
      listClientSessions: () =>
        Effect.succeed([
          {
            sessionId,
            current: true,
            subject: "desktop-bootstrap",
            client: { deviceType: "desktop" },
          } as AuthClientSession,
        ]),
    },
    { dispatchCommand: () => Effect.void, launchThread: () => Effect.void },
  );
  return source.run(
    Effect.gen(function* () {
      const handoff = yield* ThreadHandoff;
      const start = handoff.start({ threadId: old, environmentId, projectId: repo });
      yield* by === "the person" ? app.asCaller(start) : start;
      return stated;
    }).pipe(Effect.provide(guardedHandoff.pipe(Layer.provide(fixtures)))),
  );
};

it.effect("the move picker offers a Default orchestrator its destinations", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { source } = yield* mainMachines;
      yield* source.run(saveDesignations("personal", { main: old, projects: { [repo]: old } }));
      const offered = [
        {
          environmentId: EnvironmentId.make("machine-b"),
          label: "Desktop",
          projectId: null,
          reason: null,
          projectSelectionRequired: true,
          projectChoices: [{ id: repo, title: "App", workspaceRoot: "/repo" }],
        },
      ];
      const fixtures = Layer.merge(
        Layer.mock(ProjectEnrichmentService)({
          readRepositoryIdentity: () => Effect.succeed(null),
        }),
        Layer.mock(ThreadHandoff)({ options: () => Effect.succeed(offered) }),
      );
      const options = yield* source.run(
        Effect.flatMap(ThreadHandoff, (handoff) => handoff.options(old)).pipe(
          Effect.provide(guardedHandoff.pipe(Layer.provide(fixtures))),
        ),
      );
      expect(options).toEqual(offered);
    }),
  ),
);

const defaultMain = (machine: Hub) =>
  machine.run(readDesignations).pipe(Effect.map((all) => all.personal?.main ?? null));

/** The move of `old` as the desktop receives it, over a full-access link the laptop proved. */
const personsMove = Effect.fn(function* (source: Hub, destination: Hub) {
  return {
    link: yield* provenLink(source, destination),
    projectId: repo,
    workspaceId: null,
    access: "full-access",
    role: yield* moveStartedBy(source, "the person"),
  } as const;
});

it.effect("a Default main follows its thread when the person starts the move", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { source, destination } = yield* mainMachines;
      // The thread leads its project too, and both roles go.
      yield* source.run(saveDesignations("personal", { main: old, projects: { [repo]: old } }));
      const moved = yield* personsMove(source, destination);
      yield* importing(destination, moved);
      expect(yield* defaultMain(destination)).toBe(arrived);
      expect(yield* defaultProjects(destination)).toEqual({ [repo]: arrived });
      expect(destination.cards).toEqual([]);

      // An import sent again changes nothing the person has chosen since.
      destination.present.add(
        importedThreadId({
          environmentId: EnvironmentId.make("machine-a"),
          threadId: old,
          handoffId: "h1",
        } as never),
      );
      yield* destination.run(saveDesignations("personal", { main: null, projects: {} }));
      yield* importing(destination, { ...moved, projectId: repo });
      expect(yield* defaultMain(destination)).toBeNull();
    }),
  ),
);

it.effect("a move an agent starts leaves the main orchestrator role behind", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { source } = yield* mainMachines;
      expect(yield* moveStartedBy(source, "an agent")).toBeUndefined();
      // Nor does it ride on a move the person started before.
      expect(yield* moveStartedBy(source, "the person")).toBeDefined();
      expect(yield* moveStartedBy(source, "an agent")).toBeUndefined();
    }),
  ),
);

it.effect.each(["says yes", "has since picked another"] as const)(
  "a machine with its own main asks which stays, and the person %s",
  (answer) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { source, destination } = yield* mainMachines;
        const own = ThreadId.make("own");
        yield* destination.run(saveDesignations("personal", { main: own, projects: {} }));
        const imported = { count: 0 };
        yield* importing(destination, yield* personsMove(source, destination), imported);
        // The thread moves either way, and nothing is replaced while the card waits.
        expect(imported.count).toBe(1);
        expect(yield* defaultMain(destination)).toBe(own);
        expect(destination.cards).toHaveLength(1);
        const card = destination.cards[0]!;
        expect(card).toMatchObject({
          always: true,
          name: "orchestrator.handoff",
          threadId: arrived,
          target: { role: "main", replaces: liveThreadShell(own).title },
        });
        if (answer === "has since picked another") {
          const other = ThreadId.make("other");
          yield* destination.run(saveDesignations("personal", { main: other, projects: {} }));
          expect(yield* destination.run(card.stillCurrent!)).toBe(false);
          expect(yield* destination.run(card.approve)).toBe(false);
          expect(yield* defaultMain(destination)).toBe(other);
        } else {
          expect(yield* destination.run(card.approve)).toBe(true);
          expect(yield* defaultMain(destination)).toBe(arrived);
        }
      }),
    ),
);

it.effect("a main coming back to the machine it left is not asked about", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { source, destination } = yield* mainMachines;
      // The desktop still names the thread that went to the laptop and is now coming home.
      const left = ThreadId.make("left");
      destination.movedTo.set(left, {
        environmentId: EnvironmentId.make("machine-a"),
        threadId: old,
      });
      yield* destination.run(saveDesignations("personal", { main: left, projects: {} }));
      yield* importing(destination, yield* personsMove(source, destination));
      expect(destination.cards).toEqual([]);
      expect(yield* defaultMain(destination)).toBe(arrived);
    }),
  ),
);

it.effect("a main that moved away is given up once the other machine holds it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { source } = yield* mainMachines;
      source.movedTo.set(old, {
        environmentId: EnvironmentId.make("machine-b"),
        threadId: arrived,
      });
      let there = ThreadId.make("own");
      const links = Layer.merge(
        Layer.mock(PeerLinks)({
          enabled: Effect.succeed(true),
          resolve: () =>
            Effect.succeed({ url: "https://desktop.example.test", token: "bearer" } as never),
        }),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.sync(() => HttpClientResponse.fromWeb(request, Response.json({ main: there }))),
          ),
        ),
      );
      const release = source.run(releaseMovedDefaultMain.pipe(Effect.provide(links)));
      yield* release;
      expect(yield* defaultMain(source)).toBe(old);
      there = arrived;
      yield* release;
      expect(yield* defaultMain(source)).toBeNull();
    }),
  ),
);

it.effect("a Default main is read from the linked machine that holds it, over full access", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { origin, away } = yield* world;
      const holder = yield* hub(origin, away, true, false);
      yield* holder.run(saveDesignations("personal", { main: old, projects: {} }));
      let access: "full-access" | "approval-required" = "full-access";
      let linkedEnvironmentsEnabled = true;
      let silent = false;
      let asked = 0;
      // The holder's real route answers.
      const answer = (url: URL) =>
        holder.run(
          Effect.scoped(
            Effect.gen(function* () {
              const handler = yield* HttpRouter.toHttpEffect(linkedDefaultMainRoute);
              return yield* handler.pipe(
                Effect.provideService(
                  HttpServerRequest.HttpServerRequest,
                  HttpServerRequest.fromWeb(new Request(url)),
                ),
              );
            }),
          ).pipe(
            Effect.provide(
              Layer.mergeAll(
                ServerSettingsService.layerTest({ linkedEnvironmentsEnabled }),
                Layer.mock(EnvironmentAuth)({
                  authenticateMcpClient: () =>
                    Effect.succeed({
                      sessionId: AuthSessionId.make("link"),
                      label: "Laptop",
                      access,
                      peerLink: true,
                    }),
                }),
              ),
            ),
            Effect.orDie,
          ),
        );
      const http = HttpClient.make((request, url) => {
        asked += 1;
        expect(url.pathname).toBe(linkedDefaultMainPath);
        if (silent) return Effect.never;
        return answer(url).pipe(
          Effect.map((response) =>
            HttpClientResponse.fromWeb(request, HttpServerResponse.toWeb(response)),
          ),
        );
      });
      let person = true;
      let main: ThreadId | null = null;
      const handlers = yield* defaultMainHandlers(
        Effect.sync(() => person),
        () => Effect.sync(() => ({ main, projects: {} })),
      ).pipe(
        Effect.provide(
          Layer.merge(
            Layer.mock(PeerLinks)({
              enabled: Effect.succeed(true),
              names: Effect.succeed([
                { environmentId: EnvironmentId.make("machine-b"), label: "Desktop" },
              ]),
              resolve: () =>
                Effect.succeed({ url: "https://desktop.example.test", token: "bearer" } as never),
            }),
            Layer.succeed(HttpClient.HttpClient, http),
          ),
        ),
      );
      const read = handlers[TASK_LEASE_WS_METHODS.orchestrator]({ action: "get" });
      const there = {
        role: "main",
        slot: "main",
        environmentId: "machine-b",
        threadId: old,
        machineId: "machine-b",
        machine: "Desktop",
        online: true,
      };
      expect((yield* read).elsewhere).toEqual([there]);

      // A machine that stops answering still shows, as offline.
      silent = true;
      const waiting = yield* Effect.forkChild(read);
      yield* TestClock.adjust("3 seconds");
      expect((yield* Fiber.join(waiting)).elsewhere).toEqual([{ ...there, online: false }]);
      silent = false;

      access = "approval-required";
      expect((yield* read).elsewhere).toBeUndefined();
      access = "full-access";
      linkedEnvironmentsEnabled = false;
      expect((yield* read).elsewhere).toBeUndefined();
      linkedEnvironmentsEnabled = true;
      holder.departed.add(old);
      expect((yield* read).elsewhere).toBeUndefined();
      holder.departed.delete(old);

      // Nobody else's link is used for an agent, nor while this machine has its own main.
      const before = asked;
      person = false;
      expect((yield* read).elsewhere).toBeUndefined();
      person = true;
      main = ThreadId.make("own");
      expect((yield* read).elsewhere).toBeUndefined();
      expect(asked).toBe(before);
    }),
  ),
);
