// Banneret Hub: which notes a provider already has in its own files, so delivery leaves them out for
// that provider and still sends them to the others (docs/hub/map/memory.md#provider-files). Off until
// the person turns it on for the machine. Any failure sends the note.
import { ClaudeSettings, CodexSettings, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";
import { ServerConfig } from "../../config.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { resolveClaudeHomePath } from "../../provider/Drivers/ClaudeHome.ts";
import { resolveCodexHomeLayout } from "../../provider/Drivers/CodexHomeLayout.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { isOutsideThread } from "../sandbox/OutsideThread.ts";
import type { agentAccess } from "./agentAccess.ts";
import { safeMemoryPayload } from "./files.ts";
import { judgeSameRules } from "./memoryModels.ts";
import { allowsLearnedRules, sessionInstructions, type CodexInstructions } from "./modeLaunch.ts";
import {
  digestOf,
  exactLine,
  isFileDriver,
  loadedPart,
  launchLimit,
  providerFiles,
  readProviderFile,
  ruleEntries,
  type FileDriver,
  type ProviderFile,
  type RuleEntry,
} from "./providerFiles.ts";
import type { NoteStore } from "./store.ts";

const marker = (stateDir: string) => `${stateDir}/banneret/memory-file-matching`;

export const fileMatchingEnabled = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.exists(marker((yield* ServerConfig).stateDir));
}).pipe(Effect.orElseSucceed(() => false));

export const setFileMatching = Effect.fn("BanneretMemory.files.setMatching")(function* (
  enabled: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const { stateDir } = yield* ServerConfig;
  if (!enabled) return yield* fs.remove(marker(stateDir), { force: true });
  yield* fs.makeDirectory(`${stateDir}/banneret`, { recursive: true });
  yield* fs.writeFileString(marker(stateDir), "");
});

interface Homes {
  readonly claudeHome?: string | undefined;
  readonly codexHome?: string | undefined;
  readonly codexMemoryHome?: string | null | undefined;
}

const decodeClaude = Schema.decodeUnknownEffect(ClaudeSettings);
const decodeCodex = Schema.decodeUnknownEffect(CodexSettings);

/** Where a provider instance keeps its own files. A home that cannot be resolved is not read. */
const instanceHomes = Effect.fn("BanneretMemory.files.homes")(
  function* (driver: FileDriver, instanceId: string) {
    const settings = yield* (yield* ServerSettingsService).getSettings;
    const entry = settings.providerInstances[ProviderInstanceId.make(instanceId)];
    if (entry ? entry.driver !== driver : instanceId !== driver) return {} as Homes;
    const environment = yield* mergeProviderInstanceEnvironment(
      entry?.environment,
      yield* HostProcess.Environment,
    );
    if (driver === "claudeAgent") {
      const config = yield* decodeClaude(entry?.config ?? {});
      return { claudeHome: yield* resolveClaudeHomePath(config, environment) } as Homes;
    }
    const config = yield* decodeCodex(entry?.config ?? {});
    const layout = yield* resolveCodexHomeLayout({
      ...config,
      homePath: config.homePath.trim() || environment.CODEX_HOME?.trim() || "",
    });
    return {
      codexHome: layout.sharedHomePath,
      // A second Codex account without its own home set may keep memories in one the Hub manages.
      codexMemoryHome:
        layout.mode === "authOverlay"
          ? layout.effectiveHomePath
          : instanceId === driver
            ? undefined
            : null,
    } as Homes;
  },
  Effect.orElseSucceed(() => ({}) as Homes),
);

/**
 * A provider instance's own home folder, when it is not the profile's default: undefined keeps the
 * default, null means it cannot be told.
 */
export const instanceHomeFolder = Effect.fn("BanneretMemory.files.home")(function* (
  driver: string,
  instanceId: string,
) {
  if (isFileDriver(driver)) {
    const homes = yield* instanceHomes(driver, instanceId);
    return (driver === "claudeAgent" ? homes.claudeHome : homes.codexHome) ?? null;
  }
  const profile = builtInProfileData.find(({ id }) => id === driver);
  const folder = profile?.instructions.homeFolder;
  const variable = folder && "value" in folder ? folder.value.env : null;
  if (!variable) return undefined;
  const settings = yield* (yield* ServerSettingsService).getSettings;
  const environment = yield* mergeProviderInstanceEnvironment(
    settings.providerInstances[ProviderInstanceId.make(instanceId)]?.environment,
    yield* HostProcess.Environment,
  );
  return environment[variable]?.trim() || undefined;
});

/** The files a provider instance has for a project. */
export const filesFor = Effect.fn("BanneretMemory.files.list")(function* (
  driver: FileDriver,
  instanceId: string,
  root: string | undefined,
) {
  const homes = yield* instanceHomes(driver, instanceId);
  const files = yield* Effect.promise(() =>
    providerFiles({
      root,
      claudeHome: homes.claudeHome,
      codexHome: homes.codexHome,
      codexMemoryHome: homes.codexMemoryHome,
    }),
  );
  return files.filter((file) => file.driver === driver);
});

export interface LoadedFile {
  readonly file: ProviderFile;
  readonly digest: string;
  readonly entries: ReadonlyArray<RuleEntry>;
}

/** What a session has from its start: instruction files always, learned memory only when Layered. */
export async function loadedFiles(
  files: ReadonlyArray<ProviderFile>,
  learned: boolean,
  instructions?: CodexInstructions,
): Promise<LoadedFile[]> {
  const loaded = await Promise.all(
    files.map(async (file) => {
      const limit = launchLimit(file, files, instructions);
      if (!limit || (file.learned && !learned)) return [];
      const read = await readProviderFile(file.path);
      if (!read) return [];
      const part = loadedPart(read.content, limit);
      const entries = ruleEntries(part, file.topic);
      // A cached semantic match for a longer version must not suppress a clipped rule.
      return [{ file, digest: digestOf(part), entries }];
    }),
  );
  return loaded.flat();
}

type Note = { readonly key: string; readonly text: string };

/** Where the provider already has the note: word for word, or as a memory model found it. */
export function matchOf(store: NoteStore, note: Note, files: ReadonlyArray<LoadedFile>) {
  const wording = digestOf(note.text);
  for (const loaded of files) {
    const line =
      exactLine(note.text, loaded.entries) ?? store.files.matched(note.key, loaded.digest, wording);
    if (line) return { file: loaded.file, line };
  }
  return undefined;
}

/** The notes to leave out for this provider, and those a memory model has not been asked about. */
export function reviewHeld(store: NoteStore, driver: FileDriver, files: ReadonlyArray<LoadedFile>) {
  const held = new Set<string>();
  const unasked: Note[] = [];
  for (const note of store.deliverableNotes(driver)) {
    if (store.files.sendAnyway(note.key).includes(driver)) continue;
    if (matchOf(store, note, files)) held.add(note.key);
    else if (
      files.some(
        ({ digest }) => store.files.matched(note.key, digest, digestOf(note.text)) === undefined,
      )
    )
      unasked.push(note);
  }
  return { held, unasked };
}

type Access = Effect.Success<ReturnType<typeof agentAccess>>;
export type MatchAccess = Pick<
  Access,
  "notes" | "personal" | "open" | "openPersonal" | "root" | "secretScan"
>;

const askedPerRun = 6;

/**
 * Asks a memory model about notes no file says word for word. It runs for the chat's own provider, so
 * with Same provider only a provider's file text reaches no other provider's model.
 */
export const judgeFileMatches = Effect.fn("BanneretMemory.files.judge")(function* (
  access: MatchAccess,
  thread: ThreadId,
  files: ReadonlyArray<LoadedFile>,
  unasked: ReadonlyArray<Note & { readonly layer: "workspace" | "personal" }>,
) {
  for (const note of unasked.slice(0, askedPerRun)) {
    const scan = yield* access.secretScan;
    if (!safeMemoryPayload(note.text, scan)) continue;
    const offered = files.map((loaded) => ({
      ...loaded,
      entries: loaded.entries.filter((entry) => safeMemoryPayload(entry.text, scan)),
    }));
    const same = yield* judgeSameRules(
      thread,
      note.text,
      offered.flatMap((loaded) => loaded.entries.map((entry) => entry.text)),
    );
    if (!same) return;
    const save = (store: NoteStore) => {
      for (const loaded of offered)
        store.files.saveMatch(
          note.key,
          loaded.digest,
          digestOf(note.text),
          loaded.entries.find((entry) => same.get(entry.text))?.line ?? 0,
        );
    };
    yield* note.layer === "personal"
      ? access.openPersonal(save, "watcher")
      : access.open(save, "watcher");
  }
});

/** Keys to leave out of what a provider is sent, per store. */
export interface Held {
  readonly workspace: ReadonlySet<string>;
  readonly personal: ReadonlySet<string>;
}
const noneHeld: Held = { workspace: new Set(), personal: new Set() };

type MatchPurpose = "preview" | "delivery";
type Matcher = (
  access: MatchAccess,
  thread: ThreadId,
  driver: FileDriver,
  purpose: MatchPurpose,
) => Effect.Effect<Held>;
let matcher: Matcher | undefined;

/** A chat run outside the workspace sandbox loads no provider files, so nothing is held back. */
export const heldByProvider = (
  access: MatchAccess,
  thread: string | undefined,
  driver: string | undefined,
  purpose: MatchPurpose = "delivery",
) =>
  matcher && thread && isFileDriver(driver) && !isOutsideThread(thread)
    ? matcher(access, ThreadId.make(thread), driver, purpose)
    : Effect.succeed(noneHeld);

export const setupProviderMatching = Effect.gen(function* () {
  const threads = yield* ThreadManagementService;
  const judging = new Set<ThreadId>();
  const match = Effect.fn("BanneretMemory.files.held")(function* (
    access: MatchAccess,
    thread: ThreadId,
    driver: FileDriver,
    purpose: MatchPurpose,
  ) {
    if (!(yield* fileMatchingEnabled)) return noneHeld;
    const { thread: row, providerThreads } = yield* threads.getThreadRecords(thread, [
      "providerThreads",
    ]);
    const instance = row.providerInstanceId;
    if (!instance) return noneHeld;
    const mine = providerThreads.filter((provider) => provider.providerInstanceId === instance);
    const session = mine.find(({ id }) => id === row.activeProviderThreadId) ?? mine.at(-1);
    const learned = !!session && allowsLearnedRules(thread, instance, session.providerSessionId);
    const files = yield* filesFor(driver, instance, access.root ?? undefined);
    const loaded = yield* Effect.promise(() =>
      loadedFiles(
        files,
        learned,
        session && sessionInstructions(thread, instance, session.providerSessionId),
      ),
    );
    if (!loaded.length) return noneHeld;
    const review = (store: NoteStore) => reviewHeld(store, driver, loaded);
    const shared = access.notes ? yield* access.open(review, "watcher") : undefined;
    const own = access.personal ? yield* access.openPersonal(review, "watcher") : undefined;
    const unasked = [
      ...(shared?.unasked ?? []).map((note) => ({ ...note, layer: "workspace" as const })),
      ...(own?.unasked ?? []).map((note) => ({ ...note, layer: "personal" as const })),
    ];
    if (purpose === "delivery" && unasked.length && !judging.has(thread)) {
      judging.add(thread);
      // A turn never waits for a model: what it finds applies from the next delivery.
      yield* judgeFileMatches(access, thread, loaded, unasked).pipe(
        Effect.ensuring(Effect.sync(() => judging.delete(thread))),
        Effect.ignoreCause,
        Effect.forkDetach,
      );
    }
    return {
      workspace: shared?.held ?? noneHeld.workspace,
      personal: own?.held ?? noneHeld.personal,
    };
  });
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof match>>>();
  const installed: Matcher = (access, thread, driver, purpose) =>
    match(access, thread, driver, purpose).pipe(
      Effect.provideContext(context),
      Effect.catchCause(() => Effect.succeed(noneHeld)),
    );
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      matcher = installed;
    }),
    () =>
      Effect.sync(() => {
        if (matcher === installed) matcher = undefined;
      }),
  );
});
