// Banneret Hub: the Setup tab's Machines, Access and Rules and skills sections (PRD-ORCH-thread-header R4). Nothing
// here is a store. Reading and removing are the person's, as the server verifies it, and each is scoped to the
// orchestrator's workspace: a company shows the person's machines enrolled there, Personal shows their own.
import {
  CROSS_WORKSPACE_WS_METHODS,
  ORCHESTRATOR_SETUP_METHOD,
  OrchestratorSetupError,
  severeHostPressureKinds,
  type BanneretPeerGrant,
  type OrchestratorSetupRequest,
  type SetupAccess,
  type SetupAccessRef,
  type SetupMachine,
  type SetupRule,
  type SetupTab,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { PeerLinks } from "../peer/PeerLinks.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { readMachine } from "./resources/MachineReading.ts";
import { crossWorkspaceRpcHandlers } from "./crossWorkspacePeers.ts";
import { PERSONAL_KEY, loadScopes } from "./OrchestratorScope.ts";
import { readDesignations } from "./OrchestratorState.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import { describeSkill, skillCatalog } from "./skills/catalog.ts";

export interface LinkRow {
  readonly environmentId: string;
  readonly label: string;
  readonly access: string;
  readonly expiresAt: number;
  readonly status: "reachable" | "unreachable" | "expired";
}

/** Everything the tab reads or removes, so the rules can be run against any world. */
export interface SetupSources {
  /** The workspace the orchestrator thread holds a role in, or undefined when it holds none there. */
  readonly holds: (
    scope: string,
    threadId: ThreadId,
  ) => Effect.Effect<{ readonly relayOrigin: string | undefined } | undefined>;
  /** Personal: this machine and the person's linked machines. */
  readonly ownMachines: Effect.Effect<ReadonlyArray<SetupMachine>>;
  /** A company: the person's own machines enrolled with that relay, never a colleague's. */
  readonly companyMachines: (relayOrigin: string) => Effect.Effect<ReadonlyArray<SetupMachine>>;
  readonly links: Effect.Effect<ReadonlyArray<LinkRow>>;
  readonly grants: Effect.Effect<ReadonlyArray<BanneretPeerGrant>>;
  readonly unlink: (environmentId: string) => Effect.Effect<void, OrchestratorSetupError>;
  readonly revokeGrant: (
    linkId: string,
    threadId: ThreadId,
  ) => Effect.Effect<void, OrchestratorSetupError>;
  /** The skills the thread's agent sees: its note boxes and disabled skills apply. */
  readonly skills: (
    threadId: ThreadId,
  ) => Effect.Effect<
    ReadonlyArray<{ name: string; description: string; layer: string; locked: boolean }>
  >;
}

const refuse = (code: OrchestratorSetupError["code"], message: string) =>
  new OrchestratorSetupError({ code, message });

/** The layer a skill comes from, in the words the panel uses. */
export const sourceOfLayer = (layer: string): SetupRule["source"] =>
  layer === "company"
    ? "Company"
    : layer === "personal"
      ? "Personal"
      : layer === "default"
        ? "Built-in"
        : "Project";

const sameRef = (a: SetupAccessRef, b: SetupAccessRef) =>
  a.type === "link"
    ? b.type === "link" && a.environmentId === b.environmentId
    : b.type === "grant" && a.linkId === b.linkId && a.threadId === b.threadId;

export const makeSetupTab = (sources: SetupSources) => {
  const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

  const accessRows = Effect.fn("BanneretSetupTab.access")(function* (now: number) {
    const links = yield* sources.links;
    const grants = yield* sources.grants;
    return [
      ...links.map((link): SetupAccess => ({
        direction: "reach",
        ref: { type: "link", environmentId: link.environmentId as never },
        title: link.label,
        access: link.access,
        expiresAt: iso(link.expiresAt),
        state:
          link.status === "expired" || link.expiresAt <= now
            ? "expired"
            : link.status === "unreachable"
              ? "unreachable"
              : "active",
      })),
      ...grants.map((grant): SetupAccess => ({
        direction: "reached",
        ref: { type: "grant", linkId: grant.linkId, threadId: grant.threadId },
        title:
          grant.title ??
          `${grant.environmentLabel ?? grant.linkLabel ?? "Host unavailable"} · ${grant.threadId}`,
        access: null,
        expiresAt: null,
        state: "active",
      })),
    ];
  });

  const read = Effect.fn("BanneretSetupTab.read")(function* (
    scope: string,
    threadId: ThreadId,
    person: Effect.Effect<boolean>,
  ) {
    if (!(yield* person))
      return yield* refuse("not_person", "Only a confirmed device of the person can read this.");
    const held = yield* sources.holds(scope, threadId);
    if (held === undefined)
      return yield* refuse(
        "not_orchestrator",
        "That thread is not an orchestrator in this workspace.",
      );
    const now = yield* Clock.currentTimeMillis;
    const personal = scope === PERSONAL_KEY;
    const skills = yield* sources.skills(threadId);
    return {
      // A company shows the person's machines enrolled there and no linked peers; Personal shows their own.
      machines: personal
        ? yield* sources.ownMachines
        : held.relayOrigin === undefined
          ? []
          : yield* sources.companyMachines(held.relayOrigin),
      // Peer links and their grants belong to the person's own machine, so a company's panel shows none.
      access: personal ? yield* accessRows(now) : [],
      // Skills only: a note has no title to show, and a company panel never carries Personal text.
      rules: skills
        .filter((skill) => personal || skill.layer !== "personal")
        .map((skill): SetupRule => ({
          title: skill.name,
          description: skill.description,
          source: sourceOfLayer(skill.layer),
          skill: true,
          locked: skill.locked,
        })),
    } satisfies SetupTab;
  });

  /** Removes one access entry the tab shows, for the person; answers with the tab after. */
  const removeAccess = Effect.fn("BanneretSetupTab.removeAccess")(function* (
    scope: string,
    threadId: ThreadId,
    ref: SetupAccessRef,
    person: Effect.Effect<boolean>,
  ) {
    const before = yield* read(scope, threadId, person);
    if (!before.access.some((row) => sameRef(row.ref, ref)))
      return yield* refuse("not_found", "That access is not listed here.");
    if (ref.type === "link") yield* sources.unlink(ref.environmentId);
    else yield* sources.revokeGrant(ref.linkId, ref.threadId);
    return yield* read(scope, threadId, person);
  });

  return { read, removeAccess };
};

const percent = (used: number, limit: number | null) =>
  limit === null || limit <= 0 ? null : Math.min(100, Math.round((used / limit) * 100));

type CrossHandlers = Effect.Success<ReturnType<typeof crossWorkspaceRpcHandlers>>;

/** Grants and their removal through the Settings handlers, so a session that is no person's sees and removes none. */
export const grantSources = (cross: CrossHandlers) => ({
  grants: cross[CROSS_WORKSPACE_WS_METHODS.list]().pipe(
    Effect.map((list) => (list.person ? list.grants : [])),
    Effect.orElseSucceed((): ReadonlyArray<BanneretPeerGrant> => []),
  ),
  revokeGrant: (linkId: string, threadId: ThreadId) =>
    cross[CROSS_WORKSPACE_WS_METHODS.act]({ kind: "revoke", linkId, threadId }).pipe(
      Effect.asVoid,
      Effect.mapError(() => refuse("unavailable", "Could not remove that grant.")),
    ),
});

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The tab wired to this machine's services. */
const makeLiveSources = Effect.fn("BanneretSetupTab.liveSources")(function* (
  person: Effect.Effect<boolean>,
) {
  const environment = yield* ServerEnvironment;
  const enrolment = yield* BanneretEnrolment;
  const peerLinks = yield* Effect.serviceOption(PeerLinks);
  const cross = grantSources(yield* crossWorkspaceRpcHandlers(person));
  const resourceContext = yield* Effect.context<Effect.Services<ReturnType<typeof readMachine>>>();
  const catalogContext = yield* Effect.context<Effect.Services<ReturnType<typeof skillCatalog>>>();
  const scopes =
    yield* Effect.context<
      Effect.Services<typeof readDesignations | ReturnType<typeof loadScopes>>
    >();

  const linkList = Option.isNone(peerLinks)
    ? Effect.succeed([])
    : peerLinks.value.list.pipe(Effect.orElseSucceed(() => []));

  /** What this machine reports of itself, or nothing when it cannot be read. */
  const here = readMachine().pipe(
    Effect.provideContext(resourceContext),
    Effect.option,
    Effect.map(
      Option.match({
        onNone: () => ({ loadPercent: null, diskPercent: null, warning: null }),
        onSome: ({ own, host, machine }) => {
          const disk = own.disk;
          const busy =
            own.memory?.warn === true ||
            own.cpu?.warn === true ||
            severeHostPressureKinds(machine.pressure).some((kind) => kind !== "disk");
          return {
            // A seat's own memory cap where it has one, otherwise the host's memory.
            loadPercent:
              own.memory?.limit != null
                ? percent(own.memory.used, own.memory.limit)
                : percent(
                    machine.memoryTotalBytes - host.memAvailableBytes,
                    machine.memoryTotalBytes,
                  ),
            diskPercent: disk === null ? null : percent(disk.used, disk.limit),
            warning: disk?.warn
              ? "Disk is almost full: new agents may fail to save work."
              : busy
                ? "Heavy load: new agents will wait."
                : null,
          };
        },
      }),
    ),
  );

  const sources: SetupSources = {
    holds: Effect.fn("BanneretSetupTab.holds")(
      function* (scope: string, threadId: ThreadId) {
        const state = (yield* readDesignations)[scope];
        const held =
          state !== undefined &&
          (state.main === threadId || Object.values(state.projects).includes(threadId));
        if (!held) return undefined;
        const found = (yield* loadScopes()).find((candidate) => candidate.key === scope);
        return found === undefined ? undefined : { relayOrigin: found.relayOrigin };
      },
      Effect.provideContext(scopes),
      Effect.orElseSucceed(() => undefined),
    ),
    ownMachines: Effect.gen(function* () {
      const linked = (yield* linkList).map((link): SetupMachine => ({
        id: link.environmentId,
        name: link.label,
        group: "own",
        online: link.status === "reachable",
        offlineSince:
          link.status === "reachable" || link.lastReachedAt === null
            ? null
            : DateTime.formatIso(link.lastReachedAt),
        loadPercent: null,
        diskPercent: null,
        warning: null,
      }));
      return [
        {
          id: "this-machine",
          name: "This machine",
          group: "own",
          online: true,
          offlineSince: null,
          ...(yield* here),
        },
        ...linked,
      ];
    }),
    companyMachines: Effect.fn("BanneretSetupTab.companyMachines")(
      function* (relayOrigin: string) {
        const relay = yield* enrolment.relay(relayOrigin);
        const me = relay === undefined ? undefined : (yield* relay.status).me?.login;
        if (relay === undefined || me === undefined) return [];
        const own = [];
        let cursor: string | undefined;
        for (let page = 0; page < 20; page += 1) {
          const reply = yield* relay.machines(cursor);
          own.push(
            ...reply.items.filter(
              (machine) => machine.revokedAt === undefined && same(machine.ownerLogin, me),
            ),
          );
          if (reply.nextCursor === null) break;
          cursor = reply.nextCursor;
        }
        const resources = yield* here;
        return own.map((machine): SetupMachine => ({
          id: machine.id,
          name: machine.label,
          group: "company",
          online: machine.connected,
          offlineSince: machine.connected ? null : machine.lastHeardAt,
          ...(machine.thisMachine
            ? resources
            : { loadPercent: null, diskPercent: null, warning: null }),
        }));
      },
      Effect.orElseSucceed(() => []),
    ),
    links: Effect.map(linkList, (list) =>
      list.map((link) => ({
        environmentId: link.environmentId,
        label: link.label,
        access: link.access,
        expiresAt: DateTime.toEpochMillis(link.expiresAt),
        status: link.status,
      })),
    ),
    grants: cross.grants,
    unlink: (environmentId) =>
      Option.isNone(peerLinks)
        ? Effect.fail(refuse("unavailable", "Linked machines are off here."))
        : peerLinks.value.unlink(environmentId as never).pipe(
            Effect.asVoid,
            Effect.mapError(() => refuse("unavailable", "Could not remove that link.")),
          ),
    revokeGrant: cross.revokeGrant,
    skills: Effect.fn("BanneretSetupTab.skills")(
      function* (threadId: ThreadId) {
        const catalog = yield* skillCatalog(threadId, yield* environment.getEnvironmentId);
        return [...catalog.skills.values()].map(describeSkill);
      },
      Effect.provideContext(catalogContext),
      Effect.orElseSucceed(() => []),
    ),
  };
  return sources;
});

const isSetupError = Schema.is(OrchestratorSetupError);
const asSetupError = (error: unknown) =>
  isSetupError(error) ? error : refuse("unavailable", "The Setup tab could not be read.");

/** One call for the tab and the person's removal of access. */
export const orchestratorSetupRpcHandlers = Effect.fn("BanneretSetupTab.rpcHandlers")(function* (
  person: Effect.Effect<boolean>,
) {
  const tab = makeSetupTab(yield* makeLiveSources(person));
  return {
    [ORCHESTRATOR_SETUP_METHOD]: (input: OrchestratorSetupRequest) =>
      (input.kind === "read"
        ? tab.read(input.scope, input.threadId, person)
        : tab.removeAccess(input.scope, input.threadId, input.access, person)
      ).pipe(Effect.mapError(asSetupError)),
  };
});
