// oxlint-disable effecttsgo/node-builtin-import -- The journal needs durable file and directory handles before starting provider writes.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { SetupSyncInput, SetupSyncView } from "@t3tools/contracts";

import { addedProviders, type AddedProvider, type LocalTranslation } from "./localAdapters.ts";
import { instructionNotices } from "./instructions.ts";
import type { SelfInvocation } from "@t3tools/shared/nodeRuntime";
import {
  adapters,
  documentHasSecret,
  portableDocument,
  safeName,
  safeText,
  type DocumentKind,
  type FileStamp,
  type SetupFile,
} from "./adapters.ts";
import {
  agentsSettingId,
  agentsSettingState,
  isAgentsSetting,
  planAgentsSetting,
  savedAfter,
  type Saved as SavedSetting,
} from "./agentsSetting.ts";
import { agentsSettingFile } from "./profilePaths.ts";
import { builtInSecrets, type SecretScanner } from "../safety/secretScan.ts";
import { setupJournal } from "./journal.ts";
import { backupPattern } from "./journalRecords.ts";
import { classifyWrite } from "./markdownFrontmatter.ts";
import type { Provider } from "./model.ts";
import { nativeFiles, type SetupFiles } from "./files.ts";
import {
  DEFAULT_BATCH_MS,
  PREVIEW_MS,
  RETENTION_MS,
  fingerprint,
  isSynced,
  referenceMarkerPath,
  sameStamp,
  writableOn,
} from "./model.ts";
import {
  declaredPath,
  permissionTranslatable,
  planProposal,
  planSetup,
  refusal,
  scanSetup,
  serverRestriction,
  type Versions,
  type Write,
} from "./plan.ts";
import { requireUniformLineEndings } from "./textStyle.ts";

type SecretPolicy = Pick<SecretScanner, "has">;
type Action = SetupSyncInput["action"];
type Change = SetupSyncView["outcomes"][number];
type Preview = NonNullable<SetupSyncView["preview"]>;
type Batch = {
  revision: string;
  versions: Versions;
  preview: Preview;
  writes: readonly Write[];
  hooks: readonly Write[];
  undoOf?: string;
};
type Affected = Pick<Change, "id" | "provider" | "approval">;
type BackupFile = { file: SetupFile; items: readonly Affected[] };
type Backup = {
  path: string;
  writes: readonly BackupFile[];
  staged: Record<string, FileStamp | null>;
  settled?: boolean;
  time: number;
  root: string | null;
  undoOf?: string;
};
type Saved = {
  enabled: boolean;
  batchMinutes: number;
  agreed: Versions;
  separate: readonly string[];
  observed: string | null;
  root: string | null;
  /** The AGENTS.md setting saved from here. Apart from sync: turning sync off keeps it. */
  agentsSetting?: SavedSetting;
};
type Phase =
  | { kind: "watching" }
  | { kind: "pending"; since: number; deadline: number }
  | { kind: "preview"; batch: Batch };
type Scope = {
  saved: Saved;
  phase: Phase;
  conflicts: SetupSyncView["conflicts"];
  skips: SetupSyncView["skips"];
  outcomes: SetupSyncView["outcomes"];
  backups: Backup[];
  lastScan: Awaited<ReturnType<typeof scanSetup>> | null;
  /** As last read. The ordinary status reads no provider file. */
  agentsSetting?: SetupSyncView["agentsSetting"];
};

const absent = { claudeCode: null, codex: null };
const readsSetting = new Set<Action["kind"]>(["agentsSetting", "apply", "cancel", "undo"]);
const hash = /^[a-f0-9]{64}$/;
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function attributes(value: unknown) {
  return (
    record(value) &&
    typeof value.mode === "number" &&
    Number.isInteger(value.mode) &&
    value.mode >= 0 &&
    value.mode <= 0o7777 &&
    [value.uid, value.gid].every(
      (id) => typeof id === "number" && Number.isInteger(id) && id >= 0 && id < 2 ** 32 - 1,
    )
  );
}

function matches(value: unknown, text: string | null): boolean {
  if (text === null) return value === null;
  return (
    record(value) &&
    attributes(value) &&
    typeof value.mtime === "string" &&
    /^-?\d+$/.test(value.mtime) &&
    value.hash === fingerprint(text)
  );
}
function storedScope(value: unknown, root: string | null): value is Saved {
  return (
    record(value) &&
    value.root === root &&
    typeof value.enabled === "boolean" &&
    typeof value.batchMinutes === "number" &&
    Number.isInteger(value.batchMinutes) &&
    value.batchMinutes >= 1 &&
    value.batchMinutes <= 120 &&
    Array.isArray(value.separate) &&
    value.separate.every((entry) => typeof entry === "string" && safeText(entry)) &&
    (value.observed === null ||
      (typeof value.observed === "string" && hash.test(value.observed))) &&
    (value.agentsSetting === undefined ||
      (record(value.agentsSetting) &&
        Object.values(value.agentsSetting).every(
          (list) => Array.isArray(list) && list.every((entry) => typeof entry === "string"),
        ))) &&
    record(value.agreed) &&
    Object.values(value.agreed).every(
      (pair) =>
        record(pair) &&
        [pair.claudeCode, pair.codex, pair.cursor ?? null].every(
          (version) => version === null || (typeof version === "string" && hash.test(version)),
        ),
    )
  );
}

function storedFile(
  write: unknown,
  home: string,
  root: string | null,
  secrets: SecretPolicy,
  added: readonly AddedProvider[],
  publishing = false,
): write is BackupFile {
  if (!record(write) || !record(write.file) || !Array.isArray(write.items) || !write.items.length)
    return false;
  const { path, before, after, expected, restore } = write.file;
  if (
    typeof path !== "string" ||
    !declaredPath(path, home, root, added) ||
    (before !== null && typeof before !== "string") ||
    (after !== null && typeof after !== "string") ||
    !matches(expected, before) ||
    (restore !== undefined && !attributes(restore)) ||
    secrets.has([path, before, after])
  )
    return false;
  return write.items.every((item: unknown) => {
    if (
      !record(item) ||
      typeof item.id !== "string" ||
      !(item.approval === "automatic" || item.approval === "confirm" || item.approval === "hook") ||
      secrets.has(item.id) ||
      !safeText(item.id)
    )
      return false;
    const adapter = [...adapters, ...added].find(({ provider }) => provider === item.provider);
    if (!adapter) return false;
    const provider = adapter.provider as Provider;
    const paths = adapter.paths(home, root);
    const [kind, name, extra] = item.id.split(":");
    if (!name || (kind !== "permission" && !safeName(name)) || extra !== undefined) return false;
    const expectedPath =
      kind === "setting"
        ? !root && agentsSettingFile(provider, home)
        : kind === "server"
          ? paths.servers
          : kind === "hook"
            ? paths.hooks
            : kind === "permission"
              ? provider === "codex"
                ? paths.servers
                : paths.hooks
              : kind === "prompt" && paths.prompts
                ? NodePath.join(paths.prompts, name + ".md")
                : null;
    const skill = kind === "skill" && paths.skills ? NodePath.join(paths.skills, name) : null;
    if (kind === "skill") {
      if (!skill || !path.startsWith(skill + NodePath.sep)) return false;
    } else if (path !== expectedPath) return false;
    const executable =
      kind === "prompt" || (skill !== null && path !== NodePath.join(skill, "SKILL.md"));
    try {
      return (
        classifyWrite(path, before, after, secrets, item.approval, publishing && executable) ===
          item.approval &&
        !documentHasSecret(kind as DocumentKind, provider, before, secrets) &&
        !documentHasSecret(kind as DocumentKind, provider, after, secrets) &&
        portableDocument(kind as DocumentKind, provider, before) &&
        portableDocument(kind as DocumentKind, provider, after)
      );
    } catch {
      return false;
    }
  });
}

function storedBackup(
  value: unknown,
  home: string,
  root: string | null,
  secrets: SecretPolicy,
  added: readonly AddedProvider[],
): value is Backup {
  return (
    record(value) &&
    value.root === root &&
    typeof value.time === "number" &&
    Number.isFinite(value.time) &&
    (value.undoOf === undefined ||
      (typeof value.undoOf === "string" && backupPattern.test(value.undoOf))) &&
    (value.settled === undefined || value.settled === true) &&
    Array.isArray(value.writes) &&
    record(value.staged) &&
    value.writes.every(
      (write) =>
        storedFile(write, home, root, secrets, added) &&
        (!Object.hasOwn(value.staged as object, write.file.path)
          ? !value.settled
          : matches((value.staged as Record<string, unknown>)[write.file.path], write.file.after)),
    )
  );
}

function safeSkips(skips: SetupSyncView["skips"], secrets: SecretPolicy): SetupSyncView["skips"] {
  return skips.flatMap((skip) => {
    if (secrets.has(skip.id) || secrets.has(skip.server)) return [];
    if (!secrets.has(skip.source) && !secrets.has(skip.detail)) return [skip];
    return [{ id: skip.id, provider: skip.provider, reason: "secret" as const }];
  });
}

export function makeSetupSync(
  stateDir: string,
  home: string,
  platform: NodeJS.Platform,
  filesFor: (root: string) => SetupFiles = (root) => nativeFiles(root, platform),
  now = Date.now,
  translate?: (skip: SetupSyncView["skips"][number], project: boolean) => Promise<LocalTranslation>,
  getSecrets: () => Promise<SecretPolicy> = async () => builtInSecrets,
  invocation?: SelfInvocation,
  cursorInstalled: () => Promise<boolean> = async () => false,
) {
  let secrets: SecretPolicy = builtInSecrets;
  let added: readonly AddedProvider[] = [];
  const base = NodePath.join(stateDir, "banneret", "setup-sync");
  const scopes = new Map<string, Scope>();
  const journals = new Map<string, ReturnType<typeof setupJournal>>();
  const disablePending = new Set<string>();
  // Present means this machine is reference only: setup sync never writes a provider file on it.
  const referenceMarker = referenceMarkerPath(stateDir);
  let marking = false;
  async function referenceOnly() {
    if (marking) return true;
    return NodeFSP.lstat(referenceMarker).then(
      () => true,
      (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
    );
  }
  async function setReferenceOnly(on: boolean) {
    try {
      if (on) {
        await NodeFSP.mkdir(NodePath.dirname(referenceMarker), { recursive: true });
        await NodeFSP.writeFile(referenceMarker, "");
      } else {
        await NodeFSP.rm(referenceMarker, { force: true });
      }
    } finally {
      marking = false;
    }
  }
  /** Drops everything that offers a write. The next scan after unmarking rebuilds it from the files. */
  function hold(scope: Scope) {
    scope.phase = { kind: "watching" };
    scope.lastScan = null;
    scope.conflicts = [];
    scope.skips = [];
  }
  /** The batch wait, counted from the latest edit. */
  function pending(scope: Scope, since = now()): Phase {
    return { kind: "pending", since, deadline: since + scope.saved.batchMinutes * 60_000 };
  }
  let queue = Promise.resolve();
  function serial<T>(run: () => Promise<T>) {
    const next = queue.then(run);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function journal(key: string) {
    let store = journals.get(key);
    if (!store) {
      store = setupJournal(NodePath.join(base, fingerprint(key)), platform, invocation);
      journals.set(key, store);
    }
    return store;
  }
  async function load(key: string, root: string | null) {
    const existing = scopes.get(key);
    if (existing?.saved.root === root) return existing;
    const store = journal(key);
    const raw = await store.read("scope.json");
    const saved = storedScope(raw, root) ? raw : null;
    const scope: Scope = {
      saved:
        saved?.root === root
          ? {
              enabled: saved.enabled,
              batchMinutes: saved.batchMinutes,
              agreed: Object.fromEntries(
                Object.entries(saved.agreed).filter(([id]) => !secrets.has(id)),
              ),
              separate: saved.separate.filter((id) => !secrets.has(id)),
              observed: saved.observed,
              root,
              ...(saved.agentsSetting ? { agentsSetting: saved.agentsSetting } : {}),
            }
          : {
              enabled: false,
              batchMinutes: DEFAULT_BATCH_MS / 60_000,
              agreed: {},
              separate: [],
              observed: null,
              root,
            },
      phase: { kind: "watching" },
      conflicts: [],
      skips: [],
      outcomes: [],
      backups: [],
      lastScan: null,
    };
    for (const path of await store.list()) {
      const backup = await store.read(path);
      if (!storedBackup(backup, home, root, secrets, added)) continue;
      if (now() - backup.time >= RETENTION_MS) {
        await store.remove(path);
        continue;
      }
      if (backup.settled) {
        scope.backups.push({ ...backup, path });
        continue;
      }
      const files = filesFor(root ?? home);
      const completed: BackupFile[] = [];
      for (const write of backup.writes) {
        if (!declaredPath(write.file.path, home, root, added)) continue;
        const current = await files.read(write.file.path).catch(() => undefined);
        const staged = backup.staged?.[write.file.path];
        if (
          staged !== undefined &&
          current !== undefined &&
          sameStamp(current?.stamp ?? null, staged)
        ) {
          completed.push(write);
        } else if (
          current === undefined ||
          !sameStamp(current?.stamp ?? null, write.file.expected)
        ) {
          scope.skips = [
            ...scope.skips,
            ...write.items.map(({ id, provider }) => ({
              id,
              provider,
              reason: "changed" as const,
            })),
          ];
        }
      }
      if (completed.length) {
        const settled: Backup = { ...backup, path, writes: completed, settled: true };
        await store.save(path, settled);
        scope.backups.push(settled);
      } else {
        await store.remove(path);
      }
    }
    scope.backups.sort((a, b) => a.time - b.time);
    scopes.set(key, scope);
    return scope;
  }

  function persist(key: string, scope: Scope) {
    return journal(key).save("scope.json", scope.saved);
  }

  async function expire(key: string, scope: Scope) {
    const expired = scope.backups.filter((backup) => now() - backup.time >= RETENTION_MS);
    for (const backup of expired) await journal(key).remove(backup.path);
    if (expired.length) scope.backups = scope.backups.filter((backup) => !expired.includes(backup));
  }

  function eligible(scope: Scope, backup: Backup, write: BackupFile) {
    return (
      !write.items.some(({ id }) => id.startsWith("permission:")) &&
      storedFile(write, home, scope.saved.root, secrets, added) &&
      !scope.backups.some(
        (undo) =>
          undo.undoOf === backup.path &&
          undo.writes.some(({ file }) => file.path === write.file.path),
      )
    );
  }

  function undoCandidate(scope: Scope) {
    return scope.backups.findLast(
      (backup) =>
        !backup.undoOf &&
        now() - backup.time < RETENTION_MS &&
        backup.writes.some((write) => eligible(scope, backup, write)),
    );
  }

  const items = (backup: Backup) => backup.writes.flatMap((write) => write.items);

  async function scan(scope: Scope, files: SetupFiles) {
    const result = await scanSetup(
      files,
      home,
      scope.saved.root,
      secrets,
      await cursorInstalled(),
      platform,
      added,
    );
    scope.lastScan = result;
    return result;
  }

  const supported = writableOn(platform);
  async function show(scope: Scope, includeInstructions: boolean): Promise<SetupSyncView> {
    const batch = scope.phase.kind === "preview" ? scope.phase.batch : null;
    const reference = await referenceOnly();
    const instructions =
      supported && includeInstructions
        ? await instructionNotices(home, scope.saved.root, platform, secrets)
        : { notices: [], skips: [] };
    const skips = [...safeSkips(scope.skips, secrets), ...instructions.skips];
    const attention =
      skips.length > 0 ||
      scope.conflicts.length > 0 ||
      (batch && (batch.hooks.length > 0 || batch.preview.deadline === null));
    const undoable = undoCandidate(scope);
    return {
      enabled: scope.saved.enabled,
      supported,
      ...(scope.agentsSetting ? { agentsSetting: scope.agentsSetting } : {}),
      instructions: instructions.notices,
      batchMinutes: scope.saved.batchMinutes,
      status:
        scope.phase.kind === "pending"
          ? "pending"
          : attention
            ? "attention"
            : batch
              ? "syncing"
              : "synced",
      deadline:
        scope.phase.kind === "pending" ? scope.phase.deadline : (batch?.preview.deadline ?? null),
      preview: batch?.preview ?? null,
      conflicts: scope.conflicts,
      hooks: batch?.hooks.map(({ change }) => change) ?? [],
      skips,
      outcomes: scope.outcomes,
      canUndo:
        !reference &&
        undoable !== undefined &&
        (scope.saved.enabled || isAgentsSetting(items(undoable))),
      ...(reference ? { referenceOnly: true } : {}),
    };
  }

  function setPreview(
    scope: Scope,
    kind: Preview["kind"],
    writes: readonly Write[],
    hooks: readonly Write[],
    undoOf?: string,
  ) {
    const revision = scope.lastScan!.revision;
    const preview: Preview = {
      token: NodeCrypto.randomUUID(),
      kind,
      deadline: kind === "automatic" ? now() + PREVIEW_MS : null,
      changes: writes.map(({ change }) => change),
    };
    scope.phase = {
      kind: "preview",
      batch: {
        revision,
        versions: scope.lastScan!.versions,
        preview,
        writes,
        hooks,
        ...(undoOf ? { undoOf } : {}),
      },
    };
  }

  function prepare(scope: Scope, first: boolean) {
    const plan = planSetup(scope.lastScan!, scope.saved.agreed, scope.saved.separate);
    scope.conflicts = plan.conflicts;
    scope.skips = plan.skips;
    if (first || plan.writes.length || plan.hooks.length) {
      const kind = first
        ? "first"
        : plan.writes.some(({ change }) => change.approval === "confirm") ||
            plan.writes.length === 0
          ? "confirm"
          : "automatic";
      setPreview(scope, kind, plan.writes, plan.hooks);
    } else {
      scope.phase = { kind: "watching" };
    }
  }

  async function apply(
    key: string,
    scope: Scope,
    files: SetupFiles,
    writes: readonly Write[],
    {
      suppress = false,
      undoOf,
      reviewedSource,
      adaptation = false,
    }: {
      suppress?: boolean;
      undoOf?: string;
      reviewedSource?: Versions;
      adaptation?: boolean;
    } = {},
  ) {
    const grouped = new Map<string, Write[]>();
    for (const write of writes) {
      const group = grouped.get(write.file.path);
      if (group) group.push(write);
      else grouped.set(write.file.path, [write]);
    }
    const successful: Change[] = [];
    const after: BackupFile[] = [...grouped.values()].map((group) => ({
      file: group.at(-1)!.file,
      items: group.map(({ change: { id, provider, approval } }) => ({ id, provider, approval })),
    }));
    const current = reviewedSource || adaptation ? await scan(scope, files) : null;
    const path = `backup-${NodeCrypto.randomUUID()}.json`;
    const store = journal(key);
    const backup: Backup = {
      path,
      writes: after.filter((write) =>
        storedFile(write, home, scope.saved.root, secrets, added, true),
      ),
      root: scope.saved.root,
      time: now(),
      ...(undoOf ? { undoOf } : {}),
      staged: {},
    };
    if (backup.writes.length) await store.save(path, backup);
    const writeSkips: SetupSyncView["skips"][number][] = [];
    const completed: BackupFile[] = [];
    for (const write of after) {
      if (disablePending.has(key) || (await referenceOnly())) break;
      const group = grouped.get(write.file.path)!;
      try {
        if (!backup.writes.includes(write)) {
          if (secrets.has([write.file.before, write.file.after])) throw new Error("secret");
          throw new Error("protected");
        }
        if (
          reviewedSource &&
          group.some(({ change, from: source }) => {
            const to = change.provider;
            if (
              !source ||
              !isSynced(to) ||
              !current!.active.includes(source) ||
              !current!.active.includes(to)
            )
              return true;
            const native = current!.scan[source];
            const target = current!.scan[to];
            const entry = native.items.get(change.id);
            const [kind, name] = change.id.split(":");
            const destination = target.items.get(change.id) ?? target.items.get(kind!);
            if (destination && "reason" in destination && destination.reason === "protected")
              throw new Error("protected");
            return (
              (kind === "server" &&
                serverRestriction(
                  current!,
                  source,
                  to,
                  name!,
                  current!.versions[change.id]?.[source] == null,
                )) ||
              (kind === "permission" && !permissionTranslatable(current!, source, to, change.id)) ||
              native.blocked.has(kind!) ||
              target.blocked.has(kind!) ||
              (entry && "reason" in entry) ||
              current!.active.some(
                (provider) =>
                  (reviewedSource[change.id]?.[provider] ?? null) !==
                  (current!.versions[change.id]?.[provider] ?? null),
              )
            );
          })
        )
          throw new Error("changed");
        if (
          adaptation &&
          group.some(({ change }) => {
            const [kind, name] = change.id.split(":");
            if (kind !== "server") return false;
            // Only a synced provider has a server file.
            const to = change.provider as Provider;
            return (
              !current!.inventory.includes(name!) ||
              !current!.active.includes(to) ||
              current!.active.some(
                (source) =>
                  serverRestriction(current!, source, to, name!, false) ||
                  serverRestriction(current!, to, source, name!, false),
              )
            );
          })
        )
          throw new Error("changed");
        if (!declaredPath(write.file.path, home, scope.saved.root, added))
          throw new Error("protected");
        await files.replace(write.file, async (stamp) => {
          backup.staged[write.file.path] = stamp;
          await store.save(path, backup);
          if (disablePending.has(key) || (await referenceOnly())) throw new Error("stale");
        });
        completed.push(write);
        successful.push(...group.map(({ change }) => change));
      } catch (error) {
        writeSkips.push(
          ...group.map(({ change }) => ({
            id: change.id,
            provider: change.provider,
            reason: refusal(error),
          })),
        );
      }
    }
    scope.skips = [...scope.skips, ...writeSkips];
    if (completed.length) {
      const settled = { ...backup, writes: completed, settled: true };
      await store.save(path, settled);
      scope.backups.push(settled);
    }
    if (backup.writes.length && completed.length === 0) await store.remove(path);
    const reviewed = reviewedSource ?? scope.lastScan?.versions ?? {};
    const result = await scan(scope, files);
    scope.saved.observed = result.revision;
    agreeEquivalent(scope, result);
    for (const { id, provider } of successful) {
      // A translation for an added provider says nothing about whether the synced ones agree.
      if (adaptation && isSynced(provider)) scope.saved.agreed[id] = result.versions[id] ?? absent;
    }
    if (suppress) scope.saved.agreed = result.versions;
    const appliedIds = new Set(successful.map(({ id }) => id));
    if (
      Object.keys(result.versions).some(
        (id) =>
          !appliedIds.has(id) &&
          JSON.stringify(result.versions[id]) !== JSON.stringify(reviewed[id]),
      )
    ) {
      scope.saved.observed = null;
    }
    if (successful.length) scope.outcomes = successful;
    await persist(key, scope);
    return successful;
  }

  /** Where a scope goes after the setting's own preview: sync, when on, looks again. */
  const afterSetting = (scope: Scope): Phase =>
    scope.saved.enabled ? pending(scope) : { kind: "watching" };

  /** Writes the setting's preview, or its undo, with sync on or off. */
  async function applySetting(key: string, scope: Scope, files: SetupFiles, batch: Batch) {
    if (
      batch.undoOf &&
      !scope.backups.some(
        (backup) => backup.path === batch.undoOf && now() - backup.time < RETENTION_MS,
      )
    )
      throw new Error("stale");
    const done = await apply(
      key,
      scope,
      files,
      batch.writes,
      batch.undoOf ? { undoOf: batch.undoOf } : {},
    );
    for (const write of batch.writes) {
      if (done.includes(write.change))
        scope.saved.agentsSetting = savedAfter(scope.saved.agentsSetting ?? {}, home, write);
    }
    scope.phase = afterSetting(scope);
    await persist(key, scope);
  }

  function agreeEquivalent(scope: Scope, result: Awaited<ReturnType<typeof scanSetup>>) {
    for (const [id, versions] of Object.entries(result.versions)) {
      const kind = id.split(":")[0]!;
      const eligible = result.active.filter(
        (provider) =>
          !(provider === "cursor" && kind === "permission") &&
          !result.scan[provider].blocked.has(kind),
      );
      const first = eligible[0];
      if (
        first &&
        eligible.length > 1 &&
        versions[first] != null &&
        eligible.every((provider) => versions[provider] === versions[first])
      ) {
        scope.saved.agreed[id] = {
          ...(scope.saved.agreed[id] ?? absent),
          ...Object.fromEntries(eligible.map((provider) => [provider, versions[provider]])),
        };
      }
    }
    for (const id of Object.keys(scope.saved.agreed)) {
      if (
        !Object.hasOwn(result.versions, id) &&
        !Object.values(result.scan).some(({ blocked }) => blocked.has(id.split(":")[0]!))
      )
        delete scope.saved.agreed[id];
    }
  }

  async function tick(key: string, scope: Scope, files: SetupFiles) {
    const previous = scope.lastScan;
    const result = await scan(scope, files);
    if (
      (previous?.revision ?? scope.saved.observed) !== result.revision ||
      (scope.saved.observed === null && scope.phase.kind === "watching")
    ) {
      scope.phase = pending(scope);
      return;
    }
    if (!previous && scope.saved.observed === result.revision) {
      const plan = planSetup(result, scope.saved.agreed, scope.saved.separate);
      scope.conflicts = plan.conflicts;
      scope.skips = [...scope.skips, ...plan.skips];
    }
    const phase = scope.phase;
    if (phase.kind === "pending" && phase.deadline <= now()) {
      prepare(scope, false);
      if (scope.phase.kind === "watching") {
        scope.saved.observed = result.revision;
        agreeEquivalent(scope, result);
        await persist(key, scope);
      }
    } else if (
      phase.kind === "preview" &&
      phase.batch.preview.deadline !== null &&
      phase.batch.preview.deadline <= now()
    ) {
      await apply(key, scope, files, phase.batch.writes, { reviewedSource: phase.batch.versions });
      const hooks = planSetup(scope.lastScan!, scope.saved.agreed, scope.saved.separate).hooks;
      if (hooks.length) setPreview(scope, "confirm", [], hooks);
      else scope.phase = { kind: "watching" };
    }
  }

  function expected(scope: Scope, token: string) {
    if (scope.phase.kind !== "preview" || scope.phase.batch.preview.token !== token) {
      throw new Error("stale");
    }
    return scope.phase.batch;
  }

  function clearUnsafeView(scope: Scope) {
    const sensitive = (change: Change) => secrets.has([change.id, change.before, change.after]);
    if (
      scope.phase.kind === "preview" &&
      [...scope.phase.batch.writes, ...scope.phase.batch.hooks].some(({ change }) =>
        sensitive(change),
      )
    ) {
      const writes = [...scope.phase.batch.writes, ...scope.phase.batch.hooks];
      scope.skips = [
        ...scope.skips,
        ...writes.flatMap(({ change }) =>
          sensitive(change)
            ? [{ id: change.id, provider: change.provider, reason: "secret" as const }]
            : [],
        ),
      ];
      scope.phase = scope.saved.enabled ? pending(scope) : { kind: "watching" };
    }
    scope.outcomes = scope.outcomes.filter((change) => !sensitive(change));
    scope.conflicts = scope.conflicts.filter((conflict) => !secrets.has(conflict));
  }

  return {
    run(key: string, root: string | null, action: Action) {
      if (action.kind === "disable") disablePending.add(key);
      // Set before queueing, so a batch already being applied stops at its next write.
      if (supported && action.kind === "referenceOnly" && action.referenceOnly) marking = true;
      return serial(async () => {
        secrets = await getSecrets();
        added = await addedProviders(stateDir, platform);
        const scope = await load(key, root);
        clearUnsafeView(scope);
        if (!supported) {
          if (action.kind !== "status") throw new Error("unavailable");
          return show(scope, false);
        }
        const files = filesFor(root ?? home);
        if (action.kind === "referenceOnly") await setReferenceOnly(action.referenceOnly);
        if (await referenceOnly()) {
          hold(scope);
          if (!["status", "disable", "batch", "referenceOnly"].includes(action.kind))
            throw new Error("referenceOnly");
        }
        switch (action.kind) {
          case "status":
          case "referenceOnly":
            break;
          case "preview":
          case "syncNow":
            if (action.kind === "syncNow" && !scope.saved.enabled) throw new Error("stale");
            await scan(scope, files);
            prepare(scope, !scope.saved.enabled);
            break;
          case "disable":
            scope.saved.enabled = false;
            scope.phase = { kind: "watching" };
            scope.lastScan = null;
            scope.skips = [];
            scope.conflicts = [];
            scope.outcomes = [];
            scope.saved.agreed = {};
            scope.saved.separate = [];
            scope.saved.observed = null;
            await persist(key, scope);
            disablePending.delete(key);
            break;
          case "batch":
            scope.saved.batchMinutes = action.minutes;
            if (scope.phase.kind === "pending") scope.phase = pending(scope, scope.phase.since);
            await persist(key, scope);
            break;
          case "agentsSetting": {
            // The person's own settings only: a project's file is the team's.
            if (root !== null) throw new Error("stale");
            const plan = await planAgentsSetting(
              files,
              home,
              action.on,
              scope.saved.agentsSetting ?? {},
              secrets,
            );
            await scan(scope, files);
            scope.skips = [
              ...scope.skips.filter(({ id }) => id !== agentsSettingId),
              ...plan.skips,
            ];
            if (plan.writes.length) setPreview(scope, "setting", plan.writes, []);
            else scope.phase = afterSetting(scope);
            break;
          }
          case "cancel": {
            const batch = expected(scope, action.token);
            if (isAgentsSetting(batch.preview.changes)) {
              scope.phase = afterSetting(scope);
              break;
            }
            scope.phase = { kind: "watching" };
            if (batch.preview.kind !== "undo" && batch.preview.kind !== "resolution") {
              scope.saved.observed = batch.revision;
              await persist(key, scope);
            }
            break;
          }
          case "resolve": {
            if (!scope.saved.enabled || !scope.conflicts.some(({ id }) => id === action.id))
              throw new Error("stale");
            const result = await scan(scope, files);
            if (action.choice === "separate") {
              scope.saved.separate = [...scope.saved.separate, action.id];
              scope.conflicts = scope.conflicts.filter(({ id }) => id !== action.id);
              scope.saved.observed = result.revision;
              await persist(key, scope);
            } else {
              const plan = planSetup(result, scope.saved.agreed, scope.saved.separate, {
                id: action.id,
                from: action.choice,
              });
              scope.skips = plan.skips;
              setPreview(scope, "resolution", plan.writes, plan.hooks);
            }
            break;
          }
          case "localAdapter":
          case "proposal": {
            const skip = safeSkips(scope.skips, secrets).find(
              (item) => item.id === action.id && item.provider === action.provider && item.source,
            );
            if (!scope.saved.enabled || !skip) throw new Error("stale");
            const translated =
              action.kind === "proposal"
                ? { proposal: action.proposal }
                : await translate?.(skip, root !== null);
            if (!translated || "refusal" in translated) {
              const detail = translated?.refusal ?? "No local adapter is available.";
              scope.skips = scope.skips.map((item) =>
                item.id === skip.id && item.provider === skip.provider ? { ...item, detail } : item,
              );
              break;
            }
            const result = await scan(scope, files);
            let writes;
            try {
              writes = planProposal(result, action.id, action.provider, translated.proposal);
            } catch (error) {
              const reason = refusal(error);
              if (reason !== "secret" && reason !== "mixedLineEndings") throw error;
              scope.skips = scope.skips.map((item) =>
                item.id === skip.id && item.provider === skip.provider
                  ? { id: item.id, provider: item.provider, reason }
                  : item,
              );
              break;
            }
            setPreview(
              scope,
              "proposal",
              writes.filter(({ change }) => change.approval !== "hook"),
              writes.filter(({ change }) => change.approval === "hook"),
            );
            break;
          }
          case "undo": {
            const backup = undoCandidate(scope);
            if (!backup || (!scope.saved.enabled && !isAgentsSetting(items(backup))))
              throw new Error("stale");
            const { scan: snapshot } = await scan(scope, files);
            const writes: Write[] = [];
            for (const entry of backup.writes) {
              if (!eligible(scope, backup, entry)) continue;
              const { file, items } = entry;
              const expected = backup.staged[file.path]!;
              try {
                const current = await files.read(file.path);
                if (!sameStamp(current?.stamp ?? null, expected)) throw new Error("changed");
                requireUniformLineEndings(file.after);
                requireUniformLineEndings(file.before);
                for (const item of items) {
                  writes.push({
                    file: {
                      path: file.path,
                      before: file.after,
                      after: file.before,
                      expected,
                      ...(file.expected ? { restore: file.expected } : {}),
                    },
                    change: {
                      ...item,
                      before: { path: file.path, text: file.after },
                      after: { path: file.path, text: file.before },
                      approval: classifyWrite(
                        file.path,
                        file.after,
                        file.before,
                        secrets,
                        "confirm",
                        // Every writable path outside the MCP inventory can affect execution,
                        // except that the setting only says which files are read.
                        !isAgentsSetting([item]) &&
                          (!isSynced(item.provider) ||
                            file.path !== snapshot[item.provider].paths.servers),
                      ),
                    },
                  });
                }
              } catch (error) {
                scope.skips = [
                  ...scope.skips,
                  ...items.map(({ id, provider }) => ({ id, provider, reason: refusal(error) })),
                ];
              }
            }
            setPreview(
              scope,
              "undo",
              writes.filter(({ change }) => change.approval !== "hook"),
              writes.filter(({ change }) => change.approval === "hook"),
              backup.path,
            );
            break;
          }
          case "apply":
          case "approveHook": {
            const batch = expected(scope, action.token);
            if (isAgentsSetting(batch.preview.changes)) {
              if (action.kind !== "apply") throw new Error("stale");
              await applySetting(key, scope, files, batch);
              break;
            }
            if (action.kind === "approveHook") {
              const latest = await scan(scope, files);
              if (latest.revision !== batch.revision) {
                scope.phase = pending(scope);
                throw new Error("stale");
              }
            }
            if (action.kind === "apply" && batch.preview.kind === "first")
              scope.saved.enabled = true;
            if (!scope.saved.enabled || disablePending.has(key)) throw new Error("stale");
            const candidate = batch.undoOf
              ? scope.backups.find(
                  (backup) => backup.path === batch.undoOf && now() - backup.time < RETENTION_MS,
                )
              : undefined;
            if (batch.preview.kind === "undo" && !candidate) throw new Error("stale");
            const writes =
              action.kind === "approveHook"
                ? batch.hooks.filter(
                    ({ change }) =>
                      change.id === action.id &&
                      (action.provider === undefined || change.provider === action.provider),
                  )
                : batch.writes;
            if (
              action.kind === "approveHook" &&
              new Set(writes.map(({ change }) => change.provider)).size !== 1
            )
              throw new Error("stale");
            if (
              action.kind === "apply" &&
              (batch.preview.kind === "proposal" || batch.hooks.length > 0) &&
              batch.preview.kind !== "first" &&
              !writes.length
            )
              throw new Error("stale");
            await apply(key, scope, files, writes, {
              suppress: !!candidate,
              adaptation: batch.preview.kind === "proposal",
              ...(candidate ? { undoOf: candidate.path } : {}),
              ...(batch.preview.kind === "proposal" || batch.preview.kind === "undo"
                ? {}
                : { reviewedSource: batch.versions }),
            });
            const savedSkips = scope.skips;
            scope.phase = { kind: "watching" };
            const next = planSetup(scope.lastScan!, scope.saved.agreed, scope.saved.separate);
            const hooks = candidate
              ? batch.hooks.filter((entry) => !writes.includes(entry))
              : next.hooks.filter(
                  ({ change }) =>
                    !savedSkips.some(
                      ({ id, provider }) => id === change.id && provider === change.provider,
                    ),
                );
            const remaining =
              candidate && action.kind === "approveHook"
                ? batch.writes
                : action.kind === "approveHook"
                  ? next.writes.filter(({ change }) =>
                      batch.writes.some((entry) => entry.change.id === change.id),
                    )
                  : [];
            if (hooks.length || remaining.length)
              setPreview(scope, candidate ? "undo" : "confirm", remaining, hooks, candidate?.path);
            scope.conflicts = next.conflicts;
            scope.skips = savedSkips;
            break;
          }
        }
        // Read when the person opens the settings or changes a file, never by a poll.
        const opened = action.kind === "status" && action.includeInstructions === true;
        if (root === null && (opened || readsSetting.has(action.kind)))
          scope.agentsSetting = await agentsSettingState(
            files,
            home,
            scope.saved.agentsSetting ?? {},
          );
        return show(scope, action.kind === "status" && action.includeInstructions === true);
      });
    },
    hasEnabled() {
      return [...scopes.values()].some((scope) => scope.saved.enabled);
    },
    tick(key: string, root: string | null) {
      return serial(async () => {
        if (!supported || scopes.get(key)?.saved.enabled === false) return;
        secrets = await getSecrets();
        added = await addedProviders(stateDir, platform);
        const scope = await load(key, root);
        if (!scope.saved.enabled) return;
        clearUnsafeView(scope);
        await expire(key, scope);
        if (await referenceOnly()) return hold(scope);
        await tick(key, scope, filesFor(root ?? home));
      });
    },
  };
}
