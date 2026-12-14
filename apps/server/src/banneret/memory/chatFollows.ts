// Banneret Hub: "What this chat follows" (`memory.chatFollows`), the one read behind it
// (docs/hub/map/skills-and-instructions.md#what-this-chat-follows). In order: the instruction files
// the chat's provider reads, the Hub's memory rules, the company's rules. It writes no file, asks no
// model and keeps no state.
import {
  ProviderDriverKind,
  TaskLeaseError,
  type ChatFollows,
  type EnvironmentId,
  type MemoryRole,
  type ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { JOIN_URI } from "../agents/join.ts";
import { Features } from "../Features.ts";
import { isLinkedThread } from "../linkedThread.ts";
import { threadWorkspace } from "../plugins/workspace.ts";
import { isOutsideThread } from "../sandbox/OutsideThread.ts";
import { hubServes, unavailable } from "./access.ts";
import { agentAccess, readsNotes } from "./agentAccess.ts";
import { instructionChain } from "./instructionChain.ts";
import { clashes } from "./layers.ts";
import { observedMemoryMode, sessionInstructions } from "./modeLaunch.ts";
import { instanceHomeFolder } from "./providerMatch.ts";
import type { NoteStore } from "./store.ts";

// Facts and skills are looked up, not followed.
const notRules = new Set(["reference", "skill"]);
const indexRoom = 6144;

type Rule = ChatFollows["memory"]["rules"][number];

/** One store's rules: those its index sends, then those waiting for a matching path. */
const storeRules =
  (thread: ThreadId, driver: string, room: number, first: boolean, skip: Set<string>) =>
  (store: NoteStore) => {
    const index = store.index({ thread, driver }, room, first, skip);
    const byPath = new Map(
      store.deliverableNotes(driver).flatMap(({ key }) => {
        const paths = store.scopeFor(key).pathGlobs;
        return paths && !skip.has(key) ? [[key, paths] as const] : [];
      }),
    );
    const rule = (key: string): Rule[] => {
      const note = store.read(key);
      const kind = String(note.kind);
      if (notRules.has(kind)) return [];
      const layer = String(note.scope) as Rule["layer"];
      const paths = byPath.get(key);
      return [
        {
          key,
          text: String(note.text).slice(0, 512),
          kind,
          layer,
          standing: layer === "personal" && (kind === "user" || kind === "feedback"),
          ...(paths ? { paths } : {}),
        },
      ];
    };
    return {
      sent: index.keys.filter((key) => !byPath.has(key)).flatMap(rule),
      waiting: [...byPath.keys()].flatMap(rule),
      omitted: index.omitted,
      bytes: index.bytes,
    };
  };

const memoryRules = Effect.fn("BanneretMemory.chatFollows.memory")(function* (
  thread: ThreadId,
  environment: EnvironmentId,
  driver: string,
) {
  const none = { boxes: [], rules: [] as Rule[], omitted: 0 };
  if (!(yield* hubServes(thread, environment, "memory"))) return none;
  const access = yield* agentAccess(thread, environment);
  if (!readsNotes(access.boxes)) return { ...none, boxes: access.boxes };
  // A key both stores hold is sent from one of them, as in the turn's index.
  const clash = yield* clashes(access);
  const lost = (personal: boolean) =>
    new Set(clash.filter((c) => (c.winner === "personal") !== personal).map((c) => c.key));
  const shared = access.notes
    ? yield* access.open(storeRules(thread, driver, indexRoom, true, lost(false)), "watcher")
    : undefined;
  const own = access.personal
    ? yield* access.openPersonal(
        storeRules(thread, driver, indexRoom - (shared?.bytes ?? 0), !shared, lost(true)),
        "watcher",
      )
    : undefined;
  return {
    boxes: access.boxes,
    rules: [
      ...(shared?.sent ?? []),
      ...(own?.sent ?? []),
      ...(shared?.waiting ?? []),
      ...(own?.waiting ?? []),
    ],
    omitted: (shared?.omitted ?? 0) + (own?.omitted ?? 0),
  };
});

const chatFollows = Effect.fn("BanneretMemory.chatFollows")(function* (threadId: ThreadId) {
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const { thread, providerThreads } = yield* (yield* ThreadManagementService).getThreadRecords(
    threadId,
    ["providerThreads"],
  );
  if (isLinkedThread(thread) || thread.guestShare || thread.deletedAt || thread.archivedAt)
    return yield* unavailable();
  const workspace = yield* threadWorkspace(threadId, thread.projectId, environment);
  if (!workspace) return yield* unavailable();
  const instance = thread.providerInstanceId;
  const active = providerThreads.find(
    (provider) =>
      provider.id === thread.activeProviderThreadId && provider.providerInstanceId === instance,
  );
  const driver =
    active?.driver ??
    providerThreads.find((provider) => provider.providerInstanceId === instance)?.driver ??
    (yield* (yield* ServerSettingsService).getSettings).providerInstances[instance]?.driver ??
    ProviderDriverKind.make(instance);
  const profile = builtInProfileData.find(({ id }) => id === driver);
  // A chat run outside the workspace sandbox loads no files from this machine.
  const outside = isOutsideThread(threadId);
  const startFolder = outside ? null : (thread.worktreePath ?? workspace.root ?? null);
  const providerHome = yield* instanceHomeFolder(driver, instance);
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const chain = outside
    ? { files: [], unknownLevels: [], checks: [], found: false }
    : yield* Effect.promise(() =>
        instructionChain({
          driver,
          session: active && sessionInstructions(threadId, instance, active.providerSessionId),
          startFolder: startFolder ?? undefined,
          home,
          providerHome,
          fullAccess: thread.runtimeMode === "full-access",
          company: workspace.owner?.kind === "enterprise",
          platform,
          find: JOIN_URI,
        }),
      );
  const launched = observedMemoryMode(threadId, instance)?.mode;
  const owner = workspace.owner;
  let company: ChatFollows["company"] = null;
  if (owner?.kind === "enterprise") {
    const features = yield* Features;
    const tools = yield* features.toolPolicy(owner.relay?.origin, owner.id);
    const memory = yield* features.memoryPolicy(owner.relay?.origin, owner.id);
    const role: MemoryRole = workspace.main
      ? "globalOrchestrator"
      : workspace.orchestrator
        ? "projectOrchestrator"
        : "ordinary";
    const rule = memory?.[role];
    company = {
      name: owner.name,
      joinPageLinked: chain.found,
      policy: tools === null || memory === null ? "unreadable" : "readable",
      tools: Object.entries(tools ?? {})
        .map(([id, { value, locked }]) => ({ id, value, locked }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      ...(rule ? { memory: rule } : {}),
    };
  }
  return {
    provider: { driver, name: profile?.name ?? driver, profile: !!profile },
    startFolder,
    files: chain.files,
    unknownLevels: chain.unknownLevels,
    checks: chain.checks,
    memory: {
      ...(yield* memoryRules(threadId, environment, driver)),
      providerMemory:
        launched === "layered"
          ? ("asConfigured" as const)
          : launched === "unconfirmed"
            ? ("offRequested" as const)
            : ("unknown" as const),
    },
    company,
  } satisfies ChatFollows;
});

export const chatFollowsHandlers = {
  "memory.chatFollows": ({ threadId }: { readonly threadId: ThreadId }) =>
    chatFollows(threadId).pipe(
      Effect.mapError(
        (error) => new TaskLeaseError({ reason: "unavailable", detail: error.message }),
      ),
    ),
};
