// Banneret Hub: the provider switch notice. It reads provider profiles and the thread's own records,
// never a provider's files, and writes nothing. It keeps no state.
import {
  PROVIDER_DISPLAY_NAMES,
  providerHandoffEnds,
  TaskLeaseError,
  type ContextHandoffId,
  type EnvironmentId,
  type OrchestrationV2ThreadProjection,
  type ProviderDriverKind,
  type ProviderSwitchSide,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
// By path: a package dependency would add a line to an upstream manifest. Only the data file:
// the kit's other entry points load zod, which the server executable cannot.
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { hubServes } from "./access.ts";
import { agentAccess, agentMemoryBoxes, readsNotes } from "./agentAccess.ts";
import { acrossNoteLayers } from "./layers.ts";
import type { PromptHook } from "./promptHook.ts";
import { offersSwitchDraft } from "./switchDraft.ts";
import { switchNoteText } from "./switchNote.ts";

const profileOf = (driver: ProviderDriverKind) =>
  builtInProfileData.find((profile) => profile.id === driver);

const nameOf = (driver: ProviderDriverKind) =>
  profileOf(driver)?.name ?? PROVIDER_DISPLAY_NAMES[driver] ?? driver;

const list = (names: ReadonlyArray<string>, last: "and" | "or") =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ${last} ${names.at(-1)}`;

const rule = (names: ReadonlyArray<string>, take: "all" | "firstNonEmpty" | "firstExisting") =>
  list(names, take === "all" ? "and" : "or");

/** The file names a profile says its provider looks for. A part that is not known stays null. */
export function switchSide(driver: ProviderDriverKind): ProviderSwitchSide {
  const profile = profileOf(driver);
  if (!profile) {
    return { name: nameOf(driver), integrated: false, project: null, personal: null };
  }
  const { instructions } = profile;
  const { names, fallback } = instructions.project;
  let project: string | null = null;
  if ("value" in names && "value" in fallback) {
    project = rule(names.value.names, names.value.take);
    if (fallback.value.when === "noPrimaryFileOnTheWalk") {
      project += `. ${list(fallback.value.names, "and")} only when none of these is found`;
    } else if (fallback.value.when === "afterPrimaryNamesInEachFolder") {
      if (fallback.value.names.length) project += `, then ${list(fallback.value.names, "or")}`;
    }
  }
  const { homeFolder, user } = instructions;
  // A provider known to read no personal file is integrated, and names none.
  const personalKnown = "value" in user && (user.value === null || "value" in homeFolder);
  let personal: string | null = null;
  if ("value" in homeFolder && "value" in user && user.value) {
    const { names: own, take, otherwise } = user.value;
    personal = rule(
      own.map((name) => `${homeFolder.value.path}/${name}`),
      take,
    );
    if (otherwise) personal += `, else ${list(otherwise, "or")}`;
  }
  return {
    name: profile.name,
    integrated: project !== null && personalKnown,
    project,
    personal,
  };
}

/** Only threads whose Memory value reads notes receive a private index and show its count. */
const indexedNotes = Effect.fn("BanneretMemory.indexedNotes")(
  function* (threadId: ThreadId, environment: EnvironmentId) {
    if (!(yield* hubServes(threadId, environment, "memory"))) return null;
    const access = yield* agentAccess(threadId, environment);
    if (!readsNotes(access.boxes)) return null;
    // The watcher mode never waits for a lock, so a turn cannot stall here, and starts no git copy.
    const counts = yield* acrossNoteLayers(access, (store) => store.counts().total, "watcher");
    return counts.reduce((sum, { value }) => sum + value, 0);
  },
  Effect.catchCause(() => Effect.succeed(null)),
);

export const switchNotice = Effect.fn("BanneretMemory.switchNotice")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly from: ProviderDriverKind;
    readonly to: ProviderDriverKind;
    readonly handoffId?: ContextHandoffId | undefined;
  }) {
    const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
    const handoff =
      input.handoffId === undefined
        ? undefined
        : (yield* (yield* ThreadManagementService).getThreadRecords(input.threadId, [
            "contextHandoffs",
          ])).contextHandoffs.find((candidate) => candidate.id === input.handoffId);
    const history = handoff?.history;
    // A recorded handoff is a switch already made: only a picked one can still be drafted for.
    const continuity =
      input.handoffId === undefined && (yield* offersSwitchDraft(input.threadId, environment));
    return {
      ...(continuity ? { continuity } : {}),
      from: switchSide(input.from),
      to: switchSide(input.to),
      notes: yield* indexedNotes(input.threadId, environment),
      // Delivery can drop more than the handoff did, so what was delivered wins.
      carried: history
        ? {
            items: handoff.delivery?.itemIds.length ?? history.messages.length,
            of: history.messages.length + history.omittedItems,
          }
        : null,
    };
  },
  Effect.mapError((e) => new TaskLeaseError({ reason: "unavailable", detail: e.message })),
);

/** The change of provider a run's handoff records, or null when the provider stayed the same. */
export function runSwitch(
  records: Pick<OrchestrationV2ThreadProjection, "turnItems" | "runs" | "providerThreads">,
  runId: RunId,
) {
  const item = records.turnItems.findLast(
    (candidate) => candidate.type === "handoff" && candidate.runId === runId,
  );
  if (item?.type !== "handoff") return null;
  const ends = providerHandoffEnds(item, records.runs);
  if (!ends) return null;
  const driverOf = (instance: typeof ends.from) =>
    records.providerThreads.find((thread) => thread.providerInstanceId === instance)?.driver;
  const from = driverOf(ends.from);
  const to = driverOf(ends.to);
  return from === undefined || to === undefined || from === to
    ? null
    : { item, from, to, resumed: ends.resumed };
}

/** The note for the first turn of a run that moved the thread to another provider. */
const switchContextNotes = (
  change: ReturnType<typeof runSwitch>,
  noteIndex: boolean,
  chatSummary: boolean,
) =>
  change
    ? [
        {
          // One key for each switch: adapters skip a note they have already sent under a key.
          key: `banneret_switch_${change.item.ordinal}`,
          text: switchNoteText({
            from: nameOf(change.from),
            resumed: change.resumed,
            noteIndex,
            chatSummary,
          }),
          updatedAt: DateTime.formatIso(change.item.updatedAt),
        },
      ]
    : [];

export const setupSwitchNote = Effect.fn("BanneretMemory.setupSwitchNote")(function* (chat: {
  readonly hasSummary: (thread: ThreadId) => boolean;
}) {
  const threads = yield* ThreadManagementService;
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const note = Effect.fn("BanneretMemory.switchNote")(
    function* (threadId: ThreadId, runId: RunId) {
      // Most runs have no handoff, so only the run's own items are read first.
      const { turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
        turnItemRunId: runId,
      });
      if (!turnItems.some((item) => item.type === "handoff")) return [];
      const records = yield* threads.getThreadRecords(threadId, ["runs", "providerThreads"]);
      const change = runSwitch({ ...records, turnItems }, runId);
      if (!change) return [];
      const { boxes } = yield* agentMemoryBoxes(threadId, environment);
      return switchContextNotes(
        change,
        (yield* indexedNotes(threadId, environment)) !== null,
        boxes.includes("chat") && chat.hasSummary(threadId),
      );
    },
    Effect.catchCause(() => Effect.succeed([])),
  );
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof note>>>();
  const hook: PromptHook = (thread, run) => note(thread, run).pipe(Effect.provideContext(context));
  return hook;
});
