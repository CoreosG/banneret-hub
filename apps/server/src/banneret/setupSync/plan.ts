// @effect-diagnostics nodeBuiltinImport:off -- The planner assembles paths without performing filesystem I/O.
import * as NodePath from "node:path";
import type { SetupSyncView } from "@t3tools/contracts";
import {
  adapters,
  documentHasSecret,
  mcpCandidates,
  portableDocument,
  readClaudePermissions,
  hooks as readHooks,
  server as readServer,
  safeName,
  safeText,
  type FileStamp,
  type Item,
  type Refusal,
  type SetupAdapter,
  type SetupFile,
  type SetupReader,
} from "./adapters.ts";
import { builtInSecrets, type SecretScanner } from "../safety/secretScan.ts";
import { classifyWrite, markdownFrontmatter } from "./markdownFrontmatter.ts";
import { preserveTextStyle, requireUniformLineEndings } from "./textStyle.ts";
import { compare, fingerprint, providers, version, type Portable, type Provider } from "./model.ts";

type Pair<T> = Record<Provider, T>;
export type Versions = Record<string, Pair<string | null>>;
type Change = NonNullable<SetupSyncView["preview"]>["changes"][number];

type Entry = Item & { paths: readonly string[] };
type ScopeScan = {
  items: Map<string, Entry>;
  blocked: Set<string>;
  docs: Map<string, string | null>;
  stamps: Map<string, FileStamp | null>;
  paths: ReturnType<SetupAdapter["paths"]>;
};
export type Scan = Pair<ScopeScan>;
export type Write = { file: SetupFile; change: Change };
type ScanResult = {
  scan: Scan;
  versions: Versions;
  revision: string;
  skips: SetupSyncView["skips"];
  secrets: Pick<SecretScanner, "has">;
  inventory: readonly string[];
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
) {
  const stamps = new Map<string, FileStamp | null>();
  let remainingBytes = 2 * 1024 * 1024;
  const snapshot: SetupReader["read"] = async (path, options) => {
    if (remainingBytes <= 0) throw new Error("unsafe");
    const file = await reader.read(path, options);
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
      (text: string) => {
        const { servers, permissions } = adapter.readMcp(text);
        serverNames.push(...servers.keys());
        collect("server", paths.servers, servers);
        collect("permission", paths.servers, permissions);
      },
    ],
    [
      paths.hooks,
      adapter.provider === "claudeCode" ? ["hook", "permission"] : ["hook"],
      (text: string) => {
        collect("hook", paths.hooks, adapter.readHooks(text));
      },
    ],
  ] as const) {
    try {
      const text = await read(path);
      docs.set(path, text);
      if (text !== null) extract(text);
    } catch (error) {
      for (const kind of kinds) {
        blocked.add(kind);
        items.set(kind, { reason: refusal(error), paths: [] });
      }
    }
  }

  const shared =
    project && adapter.provider === "claudeCode"
      ? NodePath.join(project, ".claude", "settings.json")
      : null;
  if (shared) {
    try {
      docs.set(shared, (await snapshot(shared, { allowTracked: true }))?.text ?? null);
    } catch (error) {
      blocked.add("permission");
      items.set("permission:shared-settings", { reason: refusal(error), paths: [] });
    }
  }

  function collectClaudePermissions(inventory: readonly string[]) {
    for (const path of shared ? [paths.hooks, shared] : [paths.hooks]) {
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
      for (const name of names) {
        if (!safeName(name) || secrets.has(name)) continue;
        const entryPath = NodePath.join(path, name);
        const id = `${kind}:${kind === "prompt" ? name.replace(/\.md$/, "") : name}`;
        try {
          if (kind === "prompt" && name.endsWith(".md")) {
            const text = await read(entryPath);
            if (text === null) continue;
            if (secrets.has(text)) throw new Error("secret");
            if (!safeText(text)) throw new Error("unsafe");
            markdownFrontmatter(entryPath, text, secrets);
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
  return { items, docs, stamps, blocked, paths, serverNames, collectClaudePermissions };
}

export function declaredPath(path: string, home: string, project: string | null) {
  if (!safeText(path) || !NodePath.isAbsolute(path) || NodePath.normalize(path) !== path)
    return false;
  return adapters.some((adapter) => {
    const allowed = adapter.paths(home, project);
    if (path === allowed.servers || path === allowed.hooks) return true;
    if (allowed.prompts && NodePath.dirname(path) === allowed.prompts) {
      return NodePath.basename(path).endsWith(".md") && safeName(NodePath.basename(path));
    }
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
): Promise<ScanResult> {
  const [claudeCode, codex] = await Promise.all(
    adapters.map((adapter) => scanAdapter(reader, adapter, home, project, secrets)),
  );
  const scan = { claudeCode: claudeCode!, codex: codex! };
  const inventory = [...new Set(providers.flatMap((provider) => scan[provider].serverNames))];
  scan.claudeCode.collectClaudePermissions(inventory);
  const ids = new Set([...scan.claudeCode.items.keys(), ...scan.codex.items.keys()]);
  const skips = providers.flatMap((provider) =>
    [...scan[provider].items].flatMap(([id, entry]) =>
      "reason" in entry
        ? [
            {
              id,
              provider: entry.source ? providers.find((other) => other !== provider)! : provider,
              reason: entry.reason,
              ...(entry.detail ? { detail: entry.detail } : {}),
              ...(entry.server ? { server: entry.server } : {}),
              ...(entry.source ? { source: entry.source } : {}),
            },
          ]
        : [],
    ),
  );
  const versions: Versions = Object.fromEntries(
    [...ids].sort().map((id) => [
      id,
      {
        claudeCode: version(value(scan.claudeCode.items.get(id))),
        codex: version(value(scan.codex.items.get(id))),
      },
    ]),
  );
  const revision = fingerprint(
    JSON.stringify([
      versions,
      skips,
      providers.map((provider) =>
        [...scan[provider].docs].map(([path, text]) => [
          path,
          text === null ? null : fingerprint(text),
          scan[provider].stamps.get(path),
        ]),
      ),
    ]),
  );
  return { scan, versions, revision, skips, secrets, inventory };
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

export function serverRestricted(
  snapshot: ScanResult,
  from: Provider,
  to: Provider,
  name: string,
  deleting: boolean,
) {
  if (snapshot.scan[from].blocked.has("permission") || snapshot.scan[to].blocked.has("permission"))
    return true;
  const targetRules = serverRules(snapshot.scan[to], name);
  if (deleting) return targetRules.length > 0;
  if (targetRules.some(([, entry]) => "reason" in entry)) return true;
  return serverRules(snapshot.scan[from], name).some(
    ([key, entry]) =>
      "reason" in entry || !targetRules.some(([other, rule]) => key === other && "value" in rule),
  );
}

export function permissionTranslatable(
  snapshot: ScanResult,
  from: Provider,
  to: Provider,
  id: string,
) {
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
  const { scan, versions, secrets } = snapshot;
  const conflicts: SetupSyncView["conflicts"][number][] = [];
  const skips = [...snapshot.skips];
  const writes: Write[] = [];
  const hooks: Write[] = [];
  const rejectedPaths = new Set<string>();
  const afterByPath = new Map<string, string | null>();
  const absent = { claudeCode: null, codex: null };
  for (const id of new Set([...Object.keys(versions), ...Object.keys(agreed)])) {
    if (resolution ? id !== resolution.id : separate.includes(id)) continue;
    const separator = id.indexOf(":");
    if (separator === -1) continue;
    const kind = id.slice(0, separator);
    const name = id.slice(separator + 1);
    const entries = { claudeCode: scan.claudeCode.items.get(id), codex: scan.codex.items.get(id) };
    const refused = providers.some((provider) => {
      const entry = entries[provider];
      return entry && "reason" in entry;
    });
    if (refused) continue;
    const comparison = resolution
      ? {
          kind: "copy" as const,
          from: resolution.from,
          to: providers.find((provider) => provider !== resolution.from)!,
        }
      : compare(versions[id] ?? absent, agreed[id]);
    if (comparison.kind === "unchanged") continue;
    if (comparison.kind === "conflict") {
      conflicts.push({
        id,
        versions: { claudeCode: display(entries.claudeCode), codex: display(entries.codex) },
      });
      continue;
    }
    const { from, to } = comparison;
    const source = value(entries[from]);
    if (scan[from].blocked.has(kind) || scan[to].blocked.has(kind)) {
      skips.push({
        id,
        provider: to,
        reason: "unsupported",
        ...(source ? { source: JSON.stringify(source) } : {}),
      });
      continue;
    }
    const destination = value(entries[to]);
    const adapter = adapters.find((adapter) => adapter.provider === to)!;
    const { paths, docs, stamps } = scan[to];
    function add(path: string, after: string | null, approval?: Change["approval"]) {
      const before = docs.get(path) ?? null;
      requireUniformLineEndings(before);
      requireUniformLineEndings(after);
      if ((kind === "prompt" || kind === "skill") && after !== null)
        after = preserveTextStyle(before, after);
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
        file: { path, before, after, expected: stamps.get(path) ?? null },
      });
      if (change.approval !== "hook") afterByPath.set(path, after);
    }
    if (kind === "server") {
      const path = paths.servers;
      const before = afterByPath.get(path) ?? docs.get(path) ?? null;
      if (serverRestricted(snapshot, from, to, name, !source)) {
        skips.push({
          id,
          provider: to,
          server: name,
          reason: "unsupported",
          detail: "The server has a native restriction that cannot be preserved by this change.",
        });
        continue;
      }
      try {
        add(path, adapter.renderServer(before, name, source));
      } catch (error) {
        const reason = refusal(error);
        if (reason === "format") rejectedPaths.add(path);
        skips.push({ id, provider: to, reason });
      }
    } else if (kind === "permission") {
      if (source?.kind !== "permission" || !permissionTranslatable(snapshot, from, to, id)) {
        skips.push({ id, provider: to, reason: "unsupported" });
        continue;
      }
      const path = to === "claudeCode" ? paths.hooks : paths.servers;
      const before = afterByPath.get(path) ?? docs.get(path) ?? null;
      try {
        add(path, adapter.renderPermission(before, source));
      } catch (error) {
        const reason = refusal(error);
        if (reason === "format") rejectedPaths.add(path);
        skips.push({ id, provider: to, reason });
      }
    } else if (source?.kind === "hook") {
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
        add(path, text);
      } catch (error) {
        skips.push({ id, provider: to, reason: refusal(error) });
      }
    } else if (kind === "skill") {
      const files = source?.kind === "skill" ? source.files : {};
      const previous = destination?.kind === "skill" ? destination.files : {};
      try {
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
        let approvals = false;
        for (const file of definition) {
          const prior = markdownFrontmatter(file, previous[file] ?? null, secrets);
          const next = markdownFrontmatter(file, files[file] ?? null, secrets);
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
        file: { ...write.file, after },
        change: { ...write.change, after: { path, text: after } },
      },
    ];
  });
  return { writes: finalWrites, hooks, conflicts, skips };
}

export function planProposal(snapshot: ScanResult, id: string, provider: Provider, raw: string) {
  const [sourceKind, name, extra] = id.split(":");
  if (snapshot.secrets.has(raw) || snapshot.secrets.has(name)) throw new Error("secret");
  if (!name || !safeName(name) || extra !== undefined || !safeText(raw)) throw new Error("unsafe");
  const adapter = adapters.find((entry) => entry.provider === provider)!;
  const target = snapshot.scan[provider];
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
      kind === "hook" ? "hook" : "confirm",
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
  if (kind === "skill" && Object.keys(item).length === 1 && typeof item.text === "string") {
    const path = NodePath.join(target.paths.skills, name, "SKILL.md");
    return [file(path, item.text, "skill")];
  }
  if (kind === "server" && !Object.hasOwn(item, "disabled_tools")) {
    if (
      !snapshot.inventory.includes(name) ||
      providers.some(
        (entry) =>
          snapshot.scan[entry].blocked.has("permission") ||
          serverRules(snapshot.scan[entry], name).length > 0,
      )
    )
      throw new Error("unsupported");
    const candidate = readServer(item, provider === "claudeCode");
    if (!("value" in candidate)) throw new Error("unsafe");
    const path = target.paths.servers;
    const after = adapter.renderServer(target.docs.get(path) ?? null, name, candidate.value);
    if (after === null) throw new Error("unsupported");
    return [file(path, after, "server")];
  }
  if (kind === "hook" && item.event === "SessionStart" && Object.keys(item).length === 2) {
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
