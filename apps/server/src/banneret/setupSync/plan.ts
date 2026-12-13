// oxlint-disable effecttsgo/node-builtin-import -- The planner assembles paths without performing filesystem I/O.
import * as NodePath from "node:path";
import type { SetupSyncView } from "@t3tools/contracts";
import {
  adapters,
  documentHasSecret,
  mcpCandidates,
  portableDocument,
  readClaudePermissions,
  readCursorRestrictions,
  hooks as readHooks,
  server as readServer,
  safeName,
  safeText,
  unsupportedName,
  type FileStamp,
  type Item,
  type Refusal,
  type SetupAdapter,
  type SetupFile,
  type SetupReader,
} from "./adapters.ts";
import { agentsSettingFile, managedHooksFile, sharedSettings } from "./profilePaths.ts";
import { builtInSecrets, type SecretScanner } from "../safety/secretScan.ts";
import {
  classifyWrite,
  markdownFrontmatter,
  validateCursorMarkdown,
} from "./markdownFrontmatter.ts";
import { preserveTextStyle, requireUniformLineEndings } from "./textStyle.ts";
import {
  compare,
  fingerprint,
  isSynced,
  providers,
  version,
  type Portable,
  type Provider,
  type ProviderVersions,
} from "./model.ts";
import type { AddedProvider } from "./localAdapters.ts";

type Pair<T> = Record<Provider, T>;
export type Versions = Record<string, ProviderVersions>;
type Change = NonNullable<SetupSyncView["preview"]>["changes"][number];

type Entry = Item & { paths: readonly string[] };
type ScopeScan = {
  items: Map<string, Entry>;
  blocked: Set<string>;
  docs: Map<string, string | null>;
  stamps: Map<string, FileStamp | null>;
  paths: ReturnType<SetupAdapter["paths"]>;
  serverNames: readonly string[];
};
export type Scan = Pair<ScopeScan>;
export type Write = { file: SetupFile; change: Change; from?: Provider };
type ScanResult = {
  scan: Scan;
  versions: Versions;
  revision: string;
  skips: SetupSyncView["skips"];
  secrets: Pick<SecretScanner, "has">;
  inventory: readonly string[];
  active: readonly Provider[];
  /** Providers a local adapter adds. They receive translations and are never a source. */
  added: ReadonlyMap<string, Pick<ScopeScan, "blocked" | "docs" | "stamps" | "paths">>;
};

function refusal(error: unknown): Refusal {
  switch ((error as Error | undefined)?.message) {
    case "protected":
      return "protected";
    case "unguarded":
      return "unguarded";
    case "changed":
      return "changed";
    case "unsafe":
      return "unsafe";
    case "secret":
    case "ownership":
    case "format":
    case "mixedLineEndings":
      return (error as Error).message as Refusal;
    case "unsupported":
      return "unsupported";
    default:
      return "unreadable";
  }
}
export { refusal };

async function readFolder(
  reader: SetupReader,
  root: string,
  secrets: Pick<SecretScanner, "has">,
): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  let remaining = 32;
  async function visit(dir: string, depth: number) {
    if (depth > 4) throw new Error("unsafe");
    const entries = await reader.list(NodePath.join(root, dir));
    remaining -= entries.length;
    if (remaining < 0) throw new Error("unsafe");
    for (const name of entries) {
      if (!safeName(name)) throw new Error("unsafe");
      const path = NodePath.join(dir, name);
      if (!/\.(?:md|txt)$/i.test(name)) {
        await visit(path, depth + 1);
        continue;
      }
      const value = (await reader.read(NodePath.join(root, path)))?.text ?? null;
      if (secrets.has(value)) throw new Error("secret");
      if (value === null || !safeText(value)) throw new Error("unsafe");
      markdownFrontmatter(path, value, secrets);
      files[path] = value;
    }
  }
  await visit("", 0);
  return files;
}

async function scanAdapter(
  reader: SetupReader,
  adapter: SetupAdapter,
  home: string,
  project: string | null,
  secrets: Pick<SecretScanner, "has">,
  available: boolean,
  platform: NodeJS.Platform | undefined,
) {
  const stamps = new Map<string, FileStamp | null>();
  let remainingBytes = 2 * 1024 * 1024;
  const snapshot: SetupReader["read"] = async (path, options) => {
    if (remainingBytes <= 0) throw new Error("unsafe");
    const file = await reader.read(path, options);
    requireUniformLineEndings(file?.text ?? null);
    stamps.set(path, file?.stamp ?? null);
    remainingBytes -= Buffer.byteLength(file?.text ?? "");
    if (remainingBytes < 0) throw new Error("unsafe");
    return file;
  };
  const read = async (path: string) => (await snapshot(path))?.text ?? null;
  const bounded: SetupReader = { list: reader.list, read: snapshot };
  const paths = adapter.paths(home, project);
  const items = new Map<string, Entry>();
  const docs = new Map<string, string | null>();
  const blocked = new Set<string>();
  const serverNames: string[] = [];
  const scanned = { items, docs, stamps, blocked, paths, serverNames, collectClaudePermissions };
  if (!available) return scanned;

  function collect(kind: string, path: string, entries: Map<string, Item>) {
    for (const [name, item] of entries) {
      if (secrets.has(name) || secrets.has(item)) {
        if (kind === "permission") blocked.add(kind);
        if (!secrets.has(name)) items.set(`${kind}:${name}`, { reason: "secret", paths: [path] });
        continue;
      }
      items.set(`${kind}:${name}`, { ...item, paths: [path] });
    }
  }

  for (const [path, kinds, extract] of [
    [
      paths.servers,
      adapter.provider === "codex" ? ["server", "permission"] : ["server"],
      (text: string, path: string) => {
        const { servers, permissions } = adapter.readMcp(text);
        serverNames.push(
          ...[...servers.keys()].filter((name) => safeName(name) && !secrets.has(name)),
        );
        collect("server", path, servers);
        collect("permission", path, permissions);
      },
    ],
    [
      paths.hooks,
      adapter.provider === "claudeCode" ? ["hook", "permission"] : ["hook"],
      (text: string, path: string) => {
        collect("hook", path, adapter.readHooks(text));
      },
    ],
  ] as const) {
    try {
      if (!path) throw new Error("unsupported");
      const text = await read(path);
      docs.set(path, text);
      if (text !== null) extract(text, path);
    } catch (error) {
      for (const kind of kinds) {
        blocked.add(kind);
        items.set(kind, { reason: refusal(error), paths: [] });
      }
    }
  }

  if (adapter.provider === "cursor") {
    // A file that could restrict a server and has no known path counts as one that could not be checked.
    const policies: Array<readonly [string, string | null]> = [
      [project ? "project" : "personal", paths.hooks],
    ];
    if (project) policies.push(["personal", adapter.paths(home, null).hooks]);
    if (platform === "linux" || platform === "darwin" || platform === "win32")
      policies.push(["enterprise", managedHooksFile("cursor", platform)]);
    for (const [scope, path] of policies) {
      const id = `permission:cursor-${scope}-hooks`;
      try {
        if (!path) throw new Error("unsupported");
        const text = docs.has(path)
          ? docs.get(path)!
          : ((await snapshot(path, { allowTracked: true }))?.text ?? null);
        docs.set(path, text);
        if (text === null) continue;
        const hooks = adapter.readHooks(text);
        if (
          [...hooks].some(
            ([event, item]) =>
              !safeName(event) ||
              /mcp|^(?:preToolUse|postToolUse(?:Failure)?)$/i.test(event) ||
              (event === "sessionStart" && "reason" in item),
          )
        ) {
          items.set(id, {
            reason: "unsupported",
            server: "*",
            paths: [],
            detail: `A Cursor ${scope} hook may restrict MCP use and has no exact mapping.`,
          });
        }
      } catch (error) {
        items.set(id, {
          reason: refusal(error),
          server: "*",
          paths: [],
          detail: `Cursor ${scope} hook policy could not be verified.`,
        });
      }
    }
  }

  if (paths.permissions === null) {
    blocked.add("permission");
    items.set("permission", { reason: "unsupported", paths: [] });
  }
  for (const path of paths.permissions ?? []) {
    const name = NodePath.basename(path);
    try {
      const text = (await snapshot(path, { allowTracked: true }))?.text ?? null;
      docs.set(path, text);
      if (text === null) continue;
      if (secrets.has(text)) throw new Error("secret");
      for (const [id, rule] of readCursorRestrictions(text)) {
        collect("permission", path, new Map([[`${name}-${id}`, rule]]));
      }
    } catch (error) {
      blocked.add("permission");
      items.set(`permission:${name}`, { reason: refusal(error), paths: [] });
    }
  }

  const sharing = project !== null && adapter.provider === "claudeCode";
  const shared = sharing ? sharedSettings(adapter.provider, home, project) : null;
  if (sharing) {
    try {
      if (!shared) throw new Error("unsupported");
      docs.set(shared, (await snapshot(shared, { allowTracked: true }))?.text ?? null);
    } catch (error) {
      blocked.add("permission");
      items.set("permission:shared-settings", { reason: refusal(error), paths: [] });
    }
  }

  function collectClaudePermissions(inventory: readonly string[]) {
    for (const path of [paths.hooks, shared]) {
      if (!path) continue;
      const text = docs.get(path);
      if (text == null) continue;
      try {
        if (path === shared && secrets.has(text)) throw new Error("secret");
        const rules = readClaudePermissions(text, inventory);
        if (path !== shared) {
          collect("permission", path, rules);
          continue;
        }
        for (const [name, rule] of rules) {
          const server =
            "value" in rule && rule.value.kind === "permission"
              ? rule.value.server
              : "reason" in rule
                ? rule.server
                : undefined;
          if (!server) continue;
          if (secrets.has(name) || secrets.has(server)) throw new Error("secret");
          items.set(`permission:shared-${name}`, {
            reason: "unsupported",
            server,
            detail: "The server is restricted in shared project settings.",
            paths: [path],
          });
        }
      } catch (error) {
        blocked.add("permission");
        items.set(path === shared ? "permission:shared-settings" : "permission", {
          reason: refusal(error),
          paths: [],
        });
      }
    }
  }

  for (const [kind, path] of [
    ["skill", paths.skills],
    ["prompt", paths.prompts],
  ] as const) {
    if (!path) {
      blocked.add(kind);
      continue;
    }
    try {
      const names = await reader.list(path);
      if (names.length > 128) throw new Error("unsafe");
      let unsupported = 0;
      for (const name of names) {
        if (kind === "prompt" && !name.endsWith(".md")) continue;
        const itemName = kind === "prompt" ? name.slice(0, -3) : name;
        if (!safeName(name) || !safeName(itemName) || secrets.has(name)) {
          items.set(
            `${kind}:${unsupportedName(kind === "prompt" ? "Command" : "Skill", ++unsupported)}`,
            {
              reason: secrets.has(name) ? "secret" : "unsupported",
              paths: [],
            },
          );
          continue;
        }
        const entryPath = NodePath.join(path, name);
        const id = `${kind}:${itemName}`;
        try {
          if (kind === "prompt") {
            const text = await read(entryPath);
            if (text === null) continue;
            if (secrets.has(text)) throw new Error("secret");
            if (!safeText(text)) throw new Error("unsafe");
            markdownFrontmatter(entryPath, text, secrets);
            if (adapter.provider === "cursor") validateCursorMarkdown(text, secrets);
            docs.set(entryPath, text);
            if (/\$[1-9]|\$ARGUMENTS|!\x60|@(?:\.\/|\/)/.test(text)) {
              items.set(id, { reason: "unsupported", source: text, paths: [entryPath] });
              continue;
            }
            items.set(id, { value: { kind: "prompt", text }, paths: [entryPath] });
          } else if (kind === "skill") {
            const files = await readFolder(bounded, entryPath, secrets);
            if (Object.keys(files).length === 0) continue;
            if (!files["SKILL.md"]) throw new Error("unsafe");
            if (adapter.provider === "cursor")
              validateCursorMarkdown(files["SKILL.md"], secrets, name);
            const filePaths = Object.keys(files).map((file) => NodePath.join(entryPath, file));
            items.set(id, { value: { kind: "skill", files }, paths: filePaths });
            for (const [file, text] of Object.entries(files))
              docs.set(NodePath.join(entryPath, file), text);
          }
        } catch (error) {
          items.set(id, { reason: refusal(error), paths: [] });
        }
      }
    } catch (error) {
      blocked.add(kind);
      items.set(kind, { reason: refusal(error), paths: [] });
    }
  }
  return scanned;
}

/** The skills and commands a registered adapter can translate for a provider that lacks them. */
async function offerAdded(
  reader: SetupReader,
  entry: AddedProvider,
  paths: ScopeScan["paths"],
  sources: ReadonlyArray<ScopeScan>,
) {
  const skips = new Map<string, SetupSyncView["skips"][number]>();
  const { provider } = entry;
  for (const [id, item] of sources.flatMap((source) => [...source.items])) {
    const [kind, name] = id.split(":");
    const folder = kind === "skill" ? paths.skills : kind === "prompt" ? paths.prompts : null;
    const source =
      "reason" in item
        ? item.source
        : item.value.kind === "prompt"
          ? item.value.text
          : item.value.kind === "skill"
            ? item.value.files["SKILL.md"]
            : undefined;
    if (!name || !folder || !source || !entry.items.some((each) => each === kind)) continue;
    if (skips.has(id)) continue;
    const path = NodePath.join(folder, kind === "skill" ? `${name}/SKILL.md` : `${name}.md`);
    try {
      if (await reader.read(path)) continue;
      const detail = "Its local adapter can translate this item.";
      skips.set(id, { id, provider, reason: "unsupported", source, detail });
    } catch (error) {
      skips.set(id, { id, provider, reason: refusal(error) });
    }
  }
  return [...skips.values()];
}

export function declaredPath(
  path: string,
  home: string,
  project: string | null,
  added: readonly AddedProvider[] = [],
) {
  if (!safeText(path) || !NodePath.isAbsolute(path) || NodePath.normalize(path) !== path)
    return false;
  return [...adapters, ...added].some((adapter) => {
    const allowed = adapter.paths(home, project);
    if (path === allowed.servers || path === allowed.hooks) return true;
    // A provider added by a local adapter declares folders only, never a settings file.
    if (
      !project &&
      isSynced(adapter.provider) &&
      path === agentsSettingFile(adapter.provider, home)
    )
      return true;
    if (allowed.prompts && NodePath.dirname(path) === allowed.prompts) {
      return NodePath.basename(path).endsWith(".md") && safeName(NodePath.basename(path));
    }
    if (!allowed.skills) return false;
    const parts = NodePath.relative(allowed.skills, path).split(NodePath.sep);
    return (
      parts.length >= 2 &&
      parts.length <= 6 &&
      parts.every(safeName) &&
      /\.(?:md|txt)$/i.test(parts.at(-1)!)
    );
  });
}

function value(entry: Entry | undefined) {
  return entry && "value" in entry ? entry.value : undefined;
}

export async function scanSetup(
  reader: SetupReader,
  home: string,
  project: string | null,
  secrets: Pick<SecretScanner, "has"> = builtInSecrets,
  includeCursor = true,
  platform?: NodeJS.Platform,
  adding: readonly AddedProvider[] = [],
): Promise<ScanResult> {
  const active: readonly Provider[] = includeCursor
    ? providers
    : providers.filter((provider) => provider !== "cursor");
  const [claudeCode, codex, cursor] = await Promise.all(
    adapters.map((adapter) =>
      scanAdapter(
        reader,
        adapter,
        home,
        project,
        secrets,
        active.includes(adapter.provider),
        platform,
      ),
    ),
  );
  const scan = { claudeCode: claudeCode!, codex: codex!, cursor: cursor! };
  const inventory = [...new Set(active.flatMap((provider) => scan[provider].serverNames))];
  scan.claudeCode.collectClaudePermissions(inventory);
  const ids = new Set(active.flatMap((provider) => [...scan[provider].items.keys()]));
  const skips: Array<SetupSyncView["skips"][number]> = active.flatMap((provider) =>
    [...scan[provider].items].flatMap(([id, entry]) =>
      "reason" in entry
        ? (entry.source ? active.filter((other) => other !== provider) : [provider]).map(
            (target) => ({
              id,
              provider: target,
              reason: entry.reason,
              ...(entry.detail ? { detail: entry.detail } : {}),
              ...(entry.server ? { server: entry.server } : {}),
              ...(entry.source ? { source: entry.source } : {}),
            }),
          )
        : [],
    ),
  );
  const added = new Map<string, Pick<ScopeScan, "blocked" | "docs" | "stamps" | "paths">>();
  for (const entry of adding) {
    const { provider, refusal: detail } = entry;
    if (detail) {
      skips.push({ id: "adapter", provider, reason: "unsupported", detail });
      continue;
    }
    const paths = entry.paths(home, project);
    const blocked = new Set(["server", "hook", "permission"]);
    if (!paths.skills || !entry.items.includes("skill")) blocked.add("skill");
    if (!paths.prompts || !entry.items.includes("prompt")) blocked.add("prompt");
    added.set(provider, { paths, blocked, docs: new Map(), stamps: new Map() });
    const sources = active.map((source) => scan[source]);
    skips.push(...(await offerAdded(reader, entry, paths, sources)));
  }
  const versions: Versions = Object.fromEntries(
    [...ids].sort().map((id) => [
      id,
      {
        claudeCode: version(value(scan.claudeCode.items.get(id))),
        codex: version(value(scan.codex.items.get(id))),
        ...(includeCursor ? { cursor: version(value(scan.cursor.items.get(id))) } : {}),
      },
    ]),
  );
  const revision = fingerprint(
    JSON.stringify([
      versions,
      skips,
      active.map((provider) =>
        [...scan[provider].docs].map(([path, text]) => [
          path,
          text === null ? null : fingerprint(text),
          scan[provider].stamps.get(path),
        ]),
      ),
    ]),
  );
  return { scan, versions, revision, skips, secrets, inventory, active, added };
}

function display(entry: Entry | undefined) {
  if (!entry || !("value" in entry)) return [];
  const text = entry.value;
  return entry.paths.flatMap((path, index) =>
    safeText(path)
      ? [
          {
            path,
            text:
              text.kind === "skill"
                ? (Object.values(text.files)[index] ?? null)
                : text.kind === "prompt"
                  ? text.text
                  : JSON.stringify(text, null, 2),
          },
        ]
      : [],
  );
}

function serverRules(scan: ScopeScan, name: string) {
  return [...scan.items].filter(
    ([key, entry]) =>
      key.startsWith("permission:") &&
      ("value" in entry
        ? entry.value.kind === "permission" && entry.value.server === name
        : entry.server === name || entry.server === "*"),
  );
}

function cursorHookRestriction(scan: ScopeScan) {
  for (const [key, item] of scan.items) {
    if (key.startsWith("permission:cursor-") && "reason" in item) return item.detail;
  }
}

export function serverRestriction(
  snapshot: ScanResult,
  from: Provider,
  to: Provider,
  name: string,
  deleting: boolean,
) {
  const hook =
    from === "cursor" || to === "cursor" ? cursorHookRestriction(snapshot.scan.cursor) : undefined;
  if (hook) return hook;
  const detail = "The server has a native restriction that cannot be preserved by this change.";
  if (snapshot.scan[from].blocked.has("permission") || snapshot.scan[to].blocked.has("permission"))
    return detail;
  const targetRules = serverRules(snapshot.scan[to], name);
  const restricted = deleting
    ? targetRules.length > 0
    : targetRules.some(([, entry]) => "reason" in entry) ||
      serverRules(snapshot.scan[from], name).some(
        ([key, entry]) =>
          "reason" in entry ||
          !targetRules.some(([other, rule]) => key === other && "value" in rule),
      );
  return restricted ? detail : undefined;
}

export function permissionTranslatable(
  snapshot: ScanResult,
  from: Provider,
  to: Provider,
  id: string,
) {
  if (to === "cursor" || from === "cursor") return false;
  if (snapshot.scan[from].blocked.has("permission") || snapshot.scan[to].blocked.has("permission"))
    return false;
  const rule = value(snapshot.scan[from].items.get(id));
  if (rule?.kind !== "permission") return false;
  const server = `server:${rule.server}`;
  const left = value(snapshot.scan[from].items.get(server));
  const right = value(snapshot.scan[to].items.get(server));
  return (
    !!left &&
    version(left) === version(right) &&
    (to !== "claudeCode" ||
      mcpCandidates(id.slice("permission:".length), snapshot.inventory).length === 1)
  );
}

export function planSetup(
  snapshot: ScanResult,
  agreed: Versions,
  separate: readonly string[],
  resolution?: { id: string; from: Provider },
) {
  const { scan, versions, secrets, active } = snapshot;
  const conflicts: SetupSyncView["conflicts"][number][] = [];
  const skips = [...snapshot.skips];
  const writes: Write[] = [];
  const hooks: Write[] = [];
  const rejectedPaths = new Set<string>();
  const afterByPath = new Map<string, string | null>();
  const absent = { claudeCode: null, codex: null, cursor: null };
  for (const id of new Set([...Object.keys(versions), ...Object.keys(agreed)])) {
    if (resolution ? id !== resolution.id : separate.includes(id)) continue;
    const separator = id.indexOf(":");
    if (separator === -1) continue;
    const kind = id.slice(0, separator);
    const name = id.slice(separator + 1);
    const entryFor = (provider: Provider) => scan[provider].items.get(id);
    const refused = active.some((provider) => {
      const entry = entryFor(provider);
      return entry && "reason" in entry;
    });
    if (refused) continue;
    const eligible = active.filter((provider) => !scan[provider].blocked.has(kind));
    const current = versions[id] ?? absent;
    const comparison =
      resolution && eligible.includes(resolution.from)
        ? {
            kind: "copy" as const,
            from: resolution.from,
            to: eligible.filter((provider) => current[provider] !== current[resolution.from]),
          }
        : compare(current, agreed[id], eligible);
    if (comparison.kind === "unchanged") continue;
    if (comparison.kind === "conflict") {
      conflicts.push({
        id,
        versions: {
          claudeCode: display(entryFor("claudeCode")),
          codex: display(entryFor("codex")),
          ...(eligible.includes("cursor") && (current.cursor != null || agreed[id]?.cursor != null)
            ? { cursor: display(entryFor("cursor")) }
            : {}),
        },
      });
      continue;
    }
    const { from } = comparison;
    const source = value(entryFor(from));
    for (const to of active.filter((provider) => !eligible.includes(provider))) {
      const failure = scan[to].items.get(kind);
      const reason = failure && "reason" in failure ? failure.reason : "unsupported";
      skips.push({
        id,
        provider: to,
        reason,
        ...(source && reason === "unsupported" ? { source: JSON.stringify(source) } : {}),
      });
    }
    for (const to of comparison.to) planCopy(id, kind, name, from, to);
  }

  function planCopy(id: string, kind: string, name: string, from: Provider, to: Provider) {
    const source = value(scan[from].items.get(id));
    const destination = value(scan[to].items.get(id));
    const adapter = adapters.find((adapter) => adapter.provider === to)!;
    const { paths, docs, stamps } = scan[to];
    function add(path: string, after: string | null, approval?: Change["approval"]) {
      const before = docs.get(path) ?? null;
      requireUniformLineEndings(before);
      requireUniformLineEndings(after);
      if ((kind === "prompt" || kind === "skill") && after !== null)
        after = preserveTextStyle(before, after);
      if (kind === "prompt" && (from === "cursor" || to === "cursor"))
        validateCursorMarkdown(after, secrets);
      if (
        secrets.has(path) ||
        documentHasSecret(kind as Portable["kind"], to, before, secrets) ||
        documentHasSecret(kind as Portable["kind"], to, after, secrets)
      ) {
        skips.push({ id, provider: to, reason: "secret" });
        return;
      }
      if (
        !safeText(path) ||
        !portableDocument(kind as Portable["kind"], to, before) ||
        !portableDocument(kind as Portable["kind"], to, after)
      ) {
        skips.push({ id, provider: to, reason: "unsafe" });
        return;
      }
      const change: Change = {
        id,
        provider: to,
        before: { path, text: before },
        after: { path, text: after },
        approval: classifyWrite(
          path,
          before,
          after,
          secrets,
          approval ??
            (source?.kind === "hook"
              ? "hook"
              : !source ||
                  after === null ||
                  source.kind === "server" ||
                  source.kind === "permission"
                ? "confirm"
                : "automatic"),
        ),
      };
      (change.approval === "hook" ? hooks : writes).push({
        change,
        from,
        file: { path, before, after, expected: stamps.get(path) ?? null },
      });
      if (change.approval !== "hook") afterByPath.set(path, after);
    }
    const permissionPath = to === "claudeCode" ? paths.hooks : paths.servers;
    if (kind === "server" && paths.servers) {
      const path = paths.servers;
      const before = afterByPath.get(path) ?? docs.get(path) ?? null;
      const detail = serverRestriction(snapshot, from, to, name, !source);
      if (detail) {
        skips.push({
          id,
          provider: to,
          server: name,
          reason: "unsupported",
          detail,
        });
        return;
      }
      try {
        add(path, adapter.renderServer(before, name, source));
      } catch (error) {
        const reason = refusal(error);
        if (reason === "format") rejectedPaths.add(path);
        skips.push({ id, provider: to, reason });
      }
    } else if (kind === "permission" && permissionPath) {
      if (source?.kind !== "permission" || !permissionTranslatable(snapshot, from, to, id)) {
        skips.push({ id, provider: to, reason: "unsupported" });
        return;
      }
      const before = afterByPath.get(permissionPath) ?? docs.get(permissionPath) ?? null;
      try {
        add(permissionPath, adapter.renderPermission(before, source));
      } catch (error) {
        const reason = refusal(error);
        if (reason === "format") rejectedPaths.add(permissionPath);
        skips.push({ id, provider: to, reason });
      }
    } else if (source?.kind === "hook" && paths.hooks) {
      const path = paths.hooks;
      try {
        add(path, adapter.renderHook(docs.get(path) ?? null, source));
      } catch (error) {
        skips.push({ id, provider: to, reason: refusal(error) });
      }
    } else if (kind === "prompt" && paths.prompts) {
      const path = NodePath.join(paths.prompts, name + ".md");
      const text = source?.kind === "prompt" ? source.text : null;
      try {
        add(path, text, "hook");
      } catch (error) {
        skips.push({ id, provider: to, reason: refusal(error) });
      }
    } else if (kind === "skill" && paths.skills) {
      const files = source?.kind === "skill" ? source.files : {};
      const previous = destination?.kind === "skill" ? destination.files : {};
      try {
        if (from === "cursor" || to === "cursor")
          validateCursorMarkdown(files["SKILL.md"] ?? null, secrets, name);
        const changed = [...new Set([...Object.keys(files), ...Object.keys(previous)])].filter(
          (file) => previous[file] !== files[file],
        );
        for (const file of changed) {
          requireUniformLineEndings(previous[file] ?? null);
          requireUniformLineEndings(files[file] ?? null);
        }
        const definition = [...new Set([...Object.keys(files), ...Object.keys(previous)])].filter(
          (file) => NodePath.basename(file) === "SKILL.md",
        );
        // Keep the entire skill pending if any changed file can be invoked by a local hook.
        let approvals = changed.some((file) => file !== "SKILL.md");
        for (const file of definition) {
          const prior = markdownFrontmatter(file, previous[file] ?? null, secrets);
          const next = markdownFrontmatter(file, files[file] ?? null, secrets);
          if ((prior || next) && (from === "cursor" || to === "cursor"))
            throw new Error("unsupported");
          // An edit to a companion may also change what an installed hook uses.
          if ((prior || next) && Object.hasOwn(files, file)) approvals = true;
        }
        for (const file of changed) {
          const path = NodePath.join(paths.skills, name, file);
          add(path, files[file] ?? null, approvals ? "hook" : undefined);
        }
      } catch (error) {
        skips.push({ id, provider: to, reason: refusal(error) });
      }
    } else {
      skips.push({
        id,
        provider: to,
        reason: "unsupported",
        ...(source ? { source: JSON.stringify(source) } : {}),
      });
    }
  }
  const finalWrites = writes.flatMap((write) => {
    const { path } = write.file;
    if (rejectedPaths.has(path)) {
      skips.push({ id: write.change.id, provider: write.change.provider, reason: "format" });
      return [];
    }
    const after = afterByPath.get(path)!;
    return [
      {
        ...write,
        file: { ...write.file, after },
        change: { ...write.change, after: { path, text: after } },
      },
    ];
  });
  const cursorRestriction = cursorHookRestriction(scan.cursor);
  if (cursorRestriction) {
    for (const name of scan.cursor.serverNames) {
      const id = `server:${name}`;
      if (!skips.some((skip) => skip.id === id && skip.detail === cursorRestriction))
        skips.push({
          id,
          provider: "cursor",
          server: name,
          reason: "unsupported",
          detail: cursorRestriction,
        });
    }
  }
  return { writes: finalWrites, hooks, conflicts, skips };
}

function writeTarget(snapshot: ScanResult, to: string) {
  const target = isSynced(to)
    ? snapshot.active.includes(to) && snapshot.scan[to]
    : snapshot.added.get(to);
  if (!target) throw new Error("unsupported");
  return target;
}

export function planProposal(snapshot: ScanResult, id: string, to: string, raw: string) {
  const target = writeTarget(snapshot, to);
  // An added provider has no server or hook path, so only skill and prompt writes reach it.
  const provider = to as Provider;
  const [sourceKind, name, extra] = id.split(":");
  if (snapshot.secrets.has(raw) || snapshot.secrets.has(name)) throw new Error("secret");
  if (!name || !safeName(name) || extra !== undefined || !safeText(raw)) throw new Error("unsafe");
  const adapter = adapters.find((entry) => entry.provider === provider)!;
  const payload: unknown = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    throw new Error("unsupported");
  if (snapshot.secrets.has(payload)) throw new Error("secret");
  const { kind: proposedKind, ...item } = payload as Record<string, unknown>;
  const kind = proposedKind ?? sourceKind;
  const promptOrSkill =
    (kind === "skill" || kind === "prompt") && (sourceKind === "skill" || sourceKind === "prompt");
  if (
    typeof kind !== "string" ||
    (kind !== sourceKind && !promptOrSkill) ||
    target.blocked.has(kind)
  )
    throw new Error("unsupported");

  function file(path: string, after: string, kind: Portable["kind"], itemId = `${kind}:${name}`) {
    const before = target.docs.get(path) ?? null;
    requireUniformLineEndings(before);
    requireUniformLineEndings(after);
    if (provider === "cursor" && (kind === "skill" || kind === "prompt"))
      validateCursorMarkdown(after, snapshot.secrets, kind === "skill" ? name : undefined);
    if (
      snapshot.secrets.has(path) ||
      documentHasSecret(kind, provider, before, snapshot.secrets) ||
      documentHasSecret(kind, provider, after, snapshot.secrets)
    )
      throw new Error("secret");
    if (!portableDocument(kind, provider, before) || !portableDocument(kind, provider, after))
      throw new Error("unsafe");
    if (kind === "prompt" || kind === "skill") after = preserveTextStyle(before, after);
    const approval = classifyWrite(
      path,
      before,
      after,
      snapshot.secrets,
      kind === "hook" || kind === "prompt" ? "hook" : "confirm",
    );
    if (!safeText(path)) throw new Error("unsafe");
    return {
      file: { path, before, after, expected: target.stamps.get(path) ?? null },
      change: {
        id: itemId,
        provider,
        before: { path, text: before },
        after: { path, text: after },
        approval,
      },
    } satisfies Write;
  }
  if (
    kind === "prompt" &&
    target.paths.prompts &&
    Object.keys(item).length === 1 &&
    typeof item.text === "string" &&
    !/\$[1-9]|\$ARGUMENTS|!`|@(?:\.\/|\/)/.test(item.text)
  ) {
    const path = NodePath.join(target.paths.prompts, name + ".md");
    return [file(path, item.text, "prompt")];
  }
  if (
    kind === "skill" &&
    target.paths.skills &&
    Object.keys(item).length === 1 &&
    typeof item.text === "string"
  ) {
    const path = NodePath.join(target.paths.skills, name, "SKILL.md");
    return [file(path, item.text, "skill")];
  }
  if (kind === "server" && target.paths.servers && !Object.hasOwn(item, "disabled_tools")) {
    if (
      !snapshot.inventory.includes(name) ||
      snapshot.active.some(
        (entry) =>
          snapshot.scan[entry].blocked.has("permission") ||
          serverRules(snapshot.scan[entry], name).length > 0,
      )
    )
      throw new Error("unsupported");
    const candidate = readServer(item, provider);
    if (!("value" in candidate))
      throw new Error(candidate.reason === "secret" ? "secret" : "unsafe");
    const path = target.paths.servers;
    const after = adapter.renderServer(target.docs.get(path) ?? null, name, candidate.value);
    if (after === null) throw new Error("unsupported");
    return [file(path, after, "server")];
  }
  if (
    kind === "hook" &&
    target.paths.hooks &&
    item.event === "SessionStart" &&
    Object.keys(item).length === 2
  ) {
    const native = JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: "command", command: item.command }] }] },
    });
    const candidate = readHooks(native).get("SessionStart");
    if (!candidate || !("value" in candidate)) throw new Error("unsafe");
    const path = target.paths.hooks;
    return [
      file(
        path,
        adapter.renderHook(target.docs.get(path) ?? null, candidate.value),
        "hook",
        "hook:SessionStart",
      ),
    ];
  }
  throw new Error("unsupported");
}
