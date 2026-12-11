// @effect-diagnostics nodeBuiltinImport:off - one id for the batch an import is confirmed as.
// Banneret Hub: `memory.providerFiles`, the person's side of provider files: what each file already
// has, and notes imported by link (docs/hub/map/memory.md#provider-files). Words go from a file into a
// note only when the person asks for those exact words, and provider files are never written.
import * as NodeCrypto from "node:crypto";
import {
  MEMORY_FILE_CHANGED,
  TaskLeaseError,
  type EnvironmentId,
  type MemoryProviderFilesRequest,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { threadOwner, threadWorkspace } from "../plugins/workspace.ts";
import { memoryAccess } from "./access.ts";
import { safeMemoryPayload, type MemoryScan } from "./files.ts";
import type { NoteLink } from "./fileLinkState.ts";
import { nearTexts } from "./memoryModels.ts";
import { readMemoryMode } from "./modeStore.ts";
import {
  digestOf,
  fileDrivers,
  readProviderFile,
  ruleEntries,
  type ProviderFile,
} from "./providerFiles.ts";
import {
  fileMatchingEnabled,
  filesFor,
  loadedFiles,
  matchOf,
  setFileMatching,
  type LoadedFile,
} from "./providerMatch.ts";
import type { NoteStore } from "./store.ts";

const names = { claudeAgent: "Claude", codex: "Codex" } as const;
const drivers = { Claude: "claudeAgent", Codex: "codex" } as const;
const layers = ["workspace", "personal"] as const;
type Layer = (typeof layers)[number];
const longest = 4096;

const refused = (detail: string) => new TaskLeaseError({ reason: "unavailable", detail });
const isRefusal = Schema.is(TaskLeaseError);

const sourceId = (file: ProviderFile) => `${file.driver}:${file.path}`;
const layerOf = (file: ProviderFile): Layer => (file.where === "home" ? "personal" : "workspace");

/** The same rule of the same file is the same note, so importing it again adds nothing. */
const linkedKey = (file: ProviderFile, text: string) => {
  const stem = file.path
    .split(/[/\\]/)
    .at(-1)!
    .toLowerCase()
    .replace(/\.md$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return `linked-${stem || "file"}-${digestOf(file.path + "\n" + text).slice(0, 16)}`;
};

/** The project, when it belongs to the workspace `owner`. No project belongs to none. */
const workspaceProject = Effect.fn("BanneretMemory.files.project")(function* (
  threadId: ThreadId,
  projectId: ProjectId,
  environment: EnvironmentId,
  owner: string | undefined,
) {
  const { readRepositoryIdentity } = yield* ProjectEnrichmentService;
  const found = yield* threadOwner(threadId, projectId, environment, readRepositoryIdentity);
  return found && !found.scratch && found.owner?.id === owner ? found.project : null;
});

/** A file's text, refused whole when the secret list matches anything in it. */
const readSafely = Effect.fn("BanneretMemory.files.read")(function* (
  path: string,
  scan: MemoryScan,
) {
  const read = yield* Effect.promise(() => readProviderFile(path));
  if (!read) return yield* refused("That file can no longer be read.");
  yield* Effect.try({
    try: () => scan(read.content),
    catch: (error) => refused(error instanceof Error ? error.message : "Refused."),
  });
  return read;
});

/** Whether a linked note's source still reads as it did, and the new wording to offer if not. */
async function sourceState(link: NoteLink, note: string, scan: MemoryScan) {
  const read = await readProviderFile(link.path);
  if (!read) return { state: "missing" as const, line: link.line, change: null };
  const entries = ruleEntries(read.content, link.topic);
  const same = entries.find((entry) => digestOf(entry.text) === link.hash);
  if (same) return { state: "current" as const, line: same.line, change: null };
  const [near] = nearTexts(
    note,
    entries.map((entry) => entry.text),
    1,
  );
  const next =
    entries.find((entry) => entry.text === near) ??
    entries.find((entry) => entry.line === link.line);
  const change =
    next && next.text.length <= longest && safeMemoryPayload(read.content, scan)
      ? { digest: read.digest, line: next.line, text: next.text }
      : null;
  return { state: "changed" as const, line: link.line, change };
}

const run = Effect.fn("BanneretMemory.providerFiles")(function* (
  input: MemoryProviderFilesRequest,
) {
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const access = yield* memoryAccess(input.threadId, environment);
  if (!access.orchestrator) return yield* refused("Open this from an orchestrator chat.");
  if (!["read", "preview", "import"].includes(input.kind) && !access.main)
    return yield* refused(
      "Only the main orchestrator creates, deletes, changes or restores memory.",
    );
  const open = <T>(layer: Layer, use: (store: NoteStore) => T) =>
    layer === "personal" ? access.openPersonal(use, undefined, false) : access.open(use);

  const { thread } = yield* (yield* ThreadManagementService).getThreadRecords(input.threadId, []);
  const settings = yield* (yield* ServerSettingsService).getSettings;
  const own = thread.providerInstanceId;
  const ownDriver = own ? (settings.providerInstances[own]?.driver ?? own) : undefined;
  const scan = yield* access.secretScan;
  const workspace = yield* threadWorkspace(input.threadId, thread.projectId, environment);
  const owner = workspace?.owner?.id;
  const projectOf = (id: ProjectId) => workspaceProject(input.threadId, id, environment, owner);
  /** A note under this page, which for the main orchestrator may be another project's. */
  const noteIn = (store: NoteStore, key: string) => {
    const note = store.reviewable(key, access.main);
    if (!note) throw new Error("Unknown note.");
    return note;
  };
  const named = "projectId" in input ? input.projectId : undefined;
  // Set when the main orchestrator reads a project it is not in.
  const other = named === thread.projectId ? undefined : named;
  let root = access.root ?? undefined;
  let otherTitle: string | undefined;
  if (other) {
    if (!access.main)
      return yield* refused("Only the main orchestrator imports another project's files.");
    const project = yield* projectOf(other);
    if (!project || project.archivedAt)
      return yield* refused("That project is not in this workspace.");
    root = project.workspaceRoot;
    otherTitle = project.title;
  }
  // The chat's own account for its provider, the default one for the other.
  const filesIn = (folder: string | undefined) =>
    Effect.forEach(fileDrivers, (driver) =>
      filesFor(driver, own && ownDriver === driver ? own : driver, folder),
    ).pipe(
      Effect.map((found) => found.flat().filter((file) => safeMemoryPayload(file.path, scan))),
    );
  const files = yield* filesIn(root);
  const sourceFile = (id: string) => {
    const file = files.find((candidate) => sourceId(candidate) === id);
    return file
      ? Effect.succeed(file)
      : Effect.fail(refused("That file is not one of this project's provider files."));
  };

  let preview = null;
  let imported = null;
  switch (input.kind) {
    case "read":
      break;
    case "setMatching":
      yield* setFileMatching(input.enabled);
      break;
    case "sendAnyway":
      yield* open(input.layer, (store) => {
        noteIn(store, input.key);
        store.files.setSendAnyway(input.key, drivers[input.provider], input.on);
      });
      break;
    case "unlink":
      yield* open(input.layer, (store) => {
        noteIn(store, input.key);
        store.files.unlink(input.key);
      });
      break;
    case "preview": {
      const file = yield* sourceFile(input.source);
      const read = yield* readSafely(file.path, scan);
      const all = ruleEntries(read.content, file.topic);
      const short = all.filter((entry) => entry.text.length <= longest);
      const entries = yield* open(layerOf(file), (store) =>
        short.map((entry) => ({ ...entry, linked: store.hasAny(linkedKey(file, entry.text)) })),
      );
      preview = {
        source: input.source,
        digest: read.digest,
        entries,
        skipped: all.length - short.length,
      };
      break;
    }
    case "import": {
      const file = yield* sourceFile(input.source);
      const read = yield* readSafely(file.path, scan);
      if (read.digest !== input.digest) return yield* refused(MEMORY_FILE_CHANGED);
      const picked = ruleEntries(read.content, file.topic).filter(
        (entry) => input.lines.includes(entry.line) && entry.text.length <= longest,
      );
      const batch = NodeCrypto.randomUUID();
      const layer = layerOf(file);
      const proposed = yield* open(
        layer,
        (store) =>
          picked.filter((entry) =>
            store.importLinked(
              {
                key: linkedKey(file, entry.text),
                text: entry.text,
                // A home file is the person's own rules; a project file is what the project says.
                kind: layer === "personal" ? "feedback" : "project",
                scope: layer === "personal" ? "personal" : "project",
                source: `${names[file.driver]} · ${file.label}:${entry.line}`.slice(0, 512),
                why: `Imported from ${file.label}`,
                ...(other && layer === "workspace" ? { projectId: other } : {}),
              },
              {
                driver: file.driver,
                path: file.path,
                label: file.label,
                line: entry.line,
                hash: digestOf(entry.text),
                topic: !!file.topic,
              },
              batch,
              otherTitle && `${otherTitle} · ${file.label}`,
            ),
          ).length,
      );
      imported = { proposed, skipped: input.lines.length - proposed };
      break;
    }
    case "update": {
      const { link, projectId } = yield* open(input.layer, (store) => ({
        projectId: noteIn(store, input.key).projectId,
        link: store.files.linkOf(input.key),
      }));
      if (!link) return yield* refused("That note is not linked to a file.");
      if (
        projectId &&
        projectId !== thread.projectId &&
        !(yield* projectOf(projectId as ProjectId))
      )
        return yield* refused("That project is not in this workspace.");
      const read = yield* readSafely(link.path, scan);
      const entry = ruleEntries(read.content, link.topic).find(({ line }) => line === input.line);
      if (read.digest !== input.digest || !entry || entry.text.length > longest)
        return yield* refused("The file changed since you saw it. Check it again.");
      yield* open(input.layer, (store) =>
        store.relinkAsMain(
          input.key,
          input.version,
          { ...link, line: entry.line, hash: digestOf(entry.text) },
          entry.text,
        ),
      );
      break;
    }
  }

  const matching = yield* fileMatchingEnabled;
  const { mode } = yield* readMemoryMode(owner ?? null);
  const shells = access.main ? yield* (yield* ProjectService).listShells() : [];
  const projects = yield* Effect.forEach(
    shells,
    (shell) =>
      projectOf(shell.id).pipe(
        Effect.map((project) =>
          project && !project.archivedAt
            ? [
                {
                  id: shell.id,
                  title: shell.title,
                  current: shell.id === (other ?? thread.projectId),
                },
              ]
            : [],
        ),
      ),
    { concurrency: 8 },
  );
  const load = (found: ReadonlyArray<ProviderFile>) =>
    Effect.promise(async () => {
      const byDriver = new Map<string, LoadedFile[]>();
      for (const driver of fileDrivers)
        byDriver.set(
          driver,
          await loadedFiles(
            found.filter((file) => file.driver === driver),
            mode === "layered",
          ),
        );
      return byDriver;
    });
  const loaded = yield* load(files);
  const imports = access.main ? yield* open("workspace", (store) => store.mainImports()) : [];
  // The other projects those notes belong to, with the files their own chats load. One that has left
  // this workspace is absent, and nothing of it is read.
  const elsewhere = new Map(
    (yield* Effect.forEach(
      new Set(imports.map(({ projectId }) => projectId as ProjectId)),
      Effect.fnUntraced(function* (id) {
        const project = id === thread.projectId ? null : yield* projectOf(id);
        if (!project) return [];
        const theirs = yield* load(yield* filesIn(project.workspaceRoot));
        return [[id as string, { title: project.title, loaded: theirs }] as const];
      }),
    )).flat(),
  );
  const stored = yield* Effect.forEach(layers, (layer) =>
    open(layer, (store) => {
      const matches = new Map<
        string,
        {
          alsoIn: {
            provider: "Claude" | "Codex";
            file: string;
            line: number;
            sendAnyway: boolean;
          }[];
          sentTo: ("Claude" | "Codex")[];
        }
      >();
      for (const driver of fileDrivers) {
        const candidates = [
          ...store.deliverableNotes(driver).map((note) => ({ note, against: loaded, title: "" })),
          ...(layer === "workspace" ? [...elsewhere] : []).flatMap(([id, project]) =>
            store
              .deliverableNotes(driver, id)
              .map((note) => ({ note, against: project.loaded, title: project.title })),
          ),
        ];
        for (const { note, against, title } of candidates) {
          const entry = matches.get(note.key) ?? { alsoIn: [], sentTo: [] };
          matches.set(note.key, entry);
          const match = matchOf(store, note, against.get(driver)!);
          const sendAnyway = store.files.sendAnyway(note.key).includes(driver);
          if (match)
            entry.alsoIn.push({
              provider: names[driver],
              file:
                title && match.file.where === "project"
                  ? `${title} · ${match.file.label}`
                  : match.file.label,
              line: match.line,
              sendAnyway,
            });
          if (!matching || !match || sendAnyway) entry.sentTo.push(names[driver]);
        }
      }
      const versions = new Map(
        store.list(false, access.main).map((note) => [note.key, note.version]),
      );
      return {
        matches: [...matches]
          .filter(([, match]) => match.alsoIn.length)
          .map(([key, match]) => ({ layer, key, ...match })),
        links: store.files.links().flatMap((link) => {
          const note = store.reviewable(link.key, access.main);
          return note ? [{ link, version: versions.get(link.key) ?? "", ...note }] : [];
        }),
      };
    }),
  );
  // A note of another project is followed only while that project is still in this workspace.
  const linked = stored.flatMap((store, i) =>
    store.links.flatMap((entry) => {
      const away = !!entry.projectId && entry.projectId !== thread.projectId;
      const project = away ? elsewhere.get(entry.projectId!) : undefined;
      return away && !project ? [] : [{ ...entry, layer: layers[i]!, project }];
    }),
  );
  const links = yield* Effect.promise(() =>
    Promise.all(
      linked.map(async ({ layer, link, version, text, project }) => ({
        layer,
        key: link.key,
        version,
        provider: names[link.driver],
        // Two projects' files share names, so another project's says which it is.
        file: project ? `${project.title} · ${link.label}` : link.label,
        ...(await sourceState(link, text, scan)),
      })),
    ),
  );
  const followed = new Set(
    linked.flatMap(({ layer, link }) => (layer === "workspace" ? [link.key] : [])),
  );
  return {
    matching,
    ...(access.main ? { projects: projects.flat() } : {}),
    sources: files.map((file) => ({
      id: sourceId(file),
      provider: names[file.driver],
      file: file.label,
      learned: file.learned,
      personal: file.where === "home",
    })),
    matches: stored.flatMap((store) => store.matches),
    links,
    // Unlinked, or its project has left: the note still says where it came from.
    ...(access.main
      ? {
          unlinked: imports.flatMap(({ key, source }) =>
            source && !followed.has(key)
              ? [{ layer: "workspace" as const, key, file: source }]
              : [],
          ),
        }
      : {}),
    preview,
    imported,
  };
});

export const providerFileHandlers = {
  "memory.providerFiles": (input: MemoryProviderFilesRequest) =>
    run(input).pipe(
      Effect.mapError((error) => (isRefusal(error) ? error : refused(error.message))),
    ),
};
