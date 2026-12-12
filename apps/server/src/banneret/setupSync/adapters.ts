// @effect-diagnostics nodeBuiltinImport:off -- Provider paths are resolved before the asynchronous filesystem boundary.
import { editServerTable, parseToml } from "./tomlEdit.ts";
import { preserveTextStyle, stripBom } from "./textStyle.ts";
import type { SecretScanner } from "../safety/secretScan.ts";
import { scanMemory } from "../memory/files.ts";
import type { Portable, Provider } from "./model.ts";
import { agentsSetting, permissionFiles, setupPaths } from "./profilePaths.ts";

type Fields = Record<string, unknown>;
export type FileStamp = { hash: string; mtime: string; mode: number; uid: number; gid: number };
export type SetupFile = {
  path: string;
  before: string | null;
  after: string | null;
  expected: FileStamp | null;
  restore?: Pick<FileStamp, "mode" | "uid" | "gid">;
};
export type Refusal =
  | "unsafe"
  | "unsupported"
  | "protected"
  | "unreadable"
  | "unguarded"
  | "changed"
  | "secret"
  | "format"
  | "mixedLineEndings"
  | "ownership";
export type Item =
  | { value: Portable }
  | { reason: Refusal; source?: string; server?: string; detail?: string };

export interface SetupReader {
  read(
    path: string,
    options?: { allowTracked?: boolean },
  ): Promise<{ text: string; stamp: FileStamp } | null>;
  list(path: string): Promise<readonly string[]>;
}

export interface SetupAdapter {
  provider: Provider;
  paths(
    home: string,
    project: string | null,
  ): {
    skills: string | null;
    prompts: string | null;
    servers: string | null;
    hooks: string | null;
    /** Files that only limit the agent. Null: the provider has them, but its profile does not say where. */
    permissions?: readonly string[] | null;
  };
  readMcp(text: string): { servers: Map<string, Item>; permissions: Map<string, Item> };
  readHooks(text: string): Map<string, Item>;
  renderPermission(text: string | null, value: Extract<Portable, { kind: "permission" }>): string;
  renderServer(text: string | null, name: string, value: Portable | undefined): string | null;
  renderHook(text: string | null, value: Portable): string;
}

function record(value: unknown): Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : {};
}

export const safeName = (name: string) =>
  /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(name) && safeText(name);

export const unsupportedName = (label: string, index: number) =>
  `${label} with an unsupported name (${index})`;

const credential =
  /(?:bearer\s+|-----BEGIN |[a-z][a-z\d+.-]*:\/\/[^/\s]+@|(?:api[-_ ]?key|token|password|passwd|secret|authorization|credential|cookie|private[-_]?key)\s*["']?\s*(?:[:=]|\s)\s*["']?[^\s$]|\b(?:sk[-_]|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|eyJ)[\w.-]{8,})/i;

const opaqueToken =
  /\b(?=[A-Za-z0-9+_-]*[0-9])(?=[A-Za-z0-9+_-]*[A-Z])(?=[A-Za-z0-9+_-]*[a-z])[A-Za-z0-9+_-]{36,}\b/;

export function safeText(value: string) {
  if (
    value.length > 64 * 1024 ||
    value.includes("\0") ||
    credential.test(value) ||
    opaqueToken.test(value)
  )
    return false;
  try {
    scanMemory(value);
    return true;
  } catch {
    return false;
  }
}

export function json(text: string) {
  const value: unknown = JSON.parse(stripBom(text));
  if (!value || Array.isArray(value) || typeof value !== "object") throw new Error("unreadable");
  return record(value);
}

function credentialPath(path: string) {
  const suspicious =
    /(?:^|[/\\])(?:key|token|secret)(?=$|[/\\.:=])|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|[a-z\d+_=-]{20,}/i;
  if (suspicious.test(path)) return true;
  try {
    return suspicious.test(decodeURIComponent(path));
  } catch {
    return false;
  }
}

function endpointHasSecret(value: unknown) {
  if (typeof value !== "string") return false;
  // Check both spellings: URL parsing can normalize separators and remove path segments.
  const original = /^[a-z][a-z\d+.-]*:\/\/[^/\\?#]*([^?#]*)/i.exec(value.trim())?.[1];
  if (original && credentialPath(original)) return true;
  try {
    return credentialPath(new URL(value).pathname);
  } catch {
    return false;
  }
}

export function server(value: unknown, provider: Provider): Item {
  const fields = record(value);
  if (endpointHasSecret(fields.url)) return { reason: "secret" };
  const known =
    provider === "claudeCode"
      ? ["type", "url", "command", "args"]
      : provider === "codex"
        ? ["url", "command", "args", "disabled_tools"]
        : ["url", "command", "args"];
  if (
    Object.keys(fields).some((key) => !known.includes(key)) ||
    (fields.disabled_tools !== undefined && !names(fields.disabled_tools))
  )
    return { reason: "unsafe" };

  if (typeof fields.url === "string" && fields.command === undefined && fields.args === undefined) {
    try {
      const url = new URL(fields.url);
      if (
        (fields.type === undefined || fields.type === "http") &&
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        !url.pathname.includes("%") &&
        safeText(fields.url)
      )
        return { value: { kind: "server", endpoint: fields.url } };
    } catch {
      return { reason: "unsafe" };
    }
  }

  const args: unknown = fields.args ?? [];
  if (
    (fields.type === undefined || fields.type === "stdio") &&
    fields.url === undefined &&
    typeof fields.command === "string" &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(fields.command) &&
    safeText(fields.command) &&
    Array.isArray(args) &&
    args.every(
      (arg): arg is string =>
        typeof arg === "string" &&
        safeText(arg) &&
        /^(?:-y|--yes|--stdio|@?[a-zA-Z][a-zA-Z0-9_-]*(?:\/[a-zA-Z][a-zA-Z0-9_.-]*)?@[0-9]+\.[0-9]+\.[0-9]+)$/.test(
          arg,
        ),
    )
  )
    return { value: { kind: "server", command: fields.command, args } };

  return { reason: "unsafe" };
}

export function hooks(text: string) {
  const result = new Map<string, Item>();
  let unsupported = 0;
  for (const [event, value] of Object.entries(record(json(text).hooks))) {
    if (!safeName(event)) {
      result.set(unsupportedName("Hook", ++unsupported), { reason: "unsupported" });
      continue;
    }
    const group = Array.isArray(value) && value.length === 1 ? record(value[0]) : {};
    const handler =
      Array.isArray(group.hooks) && group.hooks.length === 1 ? record(group.hooks[0]) : {};
    const command = handler.command;
    // A literal built-in has no script dependency or provider-specific input.
    const literal =
      Object.keys(group).length === 1 &&
      Object.keys(handler).length === 2 &&
      handler.type === "command" &&
      literalHook(command);
    if (event === "SessionStart" && literal) {
      result.set(event, { value: { kind: "hook", command, event } });
    } else {
      result.set(event, {
        reason: "unsupported",
        ...(literal ? { source: JSON.stringify({ event, command }) } : {}),
      });
    }
  }
  return result;
}

function literalHook(command: unknown): command is string {
  return (
    typeof command === "string" &&
    /^echo '[A-Za-z0-9 .,!?_-]{1,120}'$/.test(command) &&
    safeText(command)
  );
}

function cursorHooks(text: string) {
  const config = json(text);
  const events = record(config.hooks);
  if (config.version !== 1 || events !== config.hooks) throw new Error("unsupported");
  const result = new Map<string, Item>();
  let unsupported = 0;
  for (const [event, handlers] of Object.entries(events)) {
    if (!safeName(event)) {
      result.set(unsupportedName("Hook", ++unsupported), { reason: "unsupported" });
      continue;
    }
    const handler = Array.isArray(handlers) && handlers.length === 1 ? record(handlers[0]) : {};
    const command = handler.command;
    if (event === "sessionStart" && Object.keys(handler).length === 1 && literalHook(command)) {
      result.set("SessionStart", { value: { kind: "hook", event: "SessionStart", command } });
    } else {
      result.set(event, { reason: "unsupported" });
    }
  }
  return result;
}

export function readCursorRestrictions(text: string) {
  const config = json(text);
  const items = new Map<string, Item>();
  if (Object.hasOwn(config, "mcpAllowlist") || Object.hasOwn(config, "terminalAllowlist"))
    items.set("allowlist", { reason: "unsupported" });
  if (Object.hasOwn(config, "approvalMode")) items.set("approval-mode", { reason: "unsupported" });
  if (!Object.hasOwn(config, "permissions")) return items;
  items.set("cli-permissions", { reason: "unsupported" });
  const permissions = record(config.permissions);
  if (
    permissions !== config.permissions ||
    Object.keys(permissions).some((mode) => mode !== "allow" && mode !== "deny")
  )
    throw new Error("unsupported");
  const denies = Object.hasOwn(permissions, "deny") ? permissions.deny : [];
  if (!Array.isArray(denies)) throw new Error("unsupported");
  for (const [index, rule] of denies.entries()) {
    const selector =
      typeof rule === "string" ? /^Mcp\(([\w.-]+|\*):(?:[\w.-]+|\*)\)$/.exec(rule) : null;
    if (!selector && !(typeof rule === "string" && /^(?:Shell|Read|Write)\([^()]+\)$/.test(rule)))
      throw new Error("unsupported");
    if (selector)
      items.set(`cli-deny-${index + 1}`, {
        reason: "unsupported",
        server: selector[1]!,
        detail: "Cursor CLI restrictions cannot be preserved across agent surfaces.",
      });
  }
  return items;
}

const literalName = (value: string) => safeName(value) && /^[a-zA-Z0-9_-]+$/.test(value);
const names = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((name) => typeof name === "string" && literalName(name));
const permissionName = (server: string, tool: string) => `mcp__${server}__${tool}`;

export function mcpCandidates(selector: string, inventory: readonly string[]) {
  const name = selector.slice("mcp__".length);
  return inventory.filter((server) => name === server || name.startsWith(server + "__"));
}

export function readClaudePermissions(text: string, inventory: readonly string[]) {
  const items = new Map<string, Item>();
  const config = json(text);
  const permissions = record(config.permissions);
  if (config.permissions !== undefined && config.permissions !== permissions)
    throw new Error("unsupported");
  for (const [mode, rules] of Object.entries(permissions)) {
    if (!safeName(mode)) continue;
    if (!Array.isArray(rules)) {
      items.set(mode, {
        reason: "unsupported",
        ...(mode === "deny" || mode === "ask" ? { server: "*" } : {}),
      });
      continue;
    }
    for (const [index, rule] of rules.entries()) {
      const selector = typeof rule === "string" ? rule.trim().split("(")[0]!.trimEnd() : "";
      const mcp = selector.startsWith("mcp__");
      const candidates = mcp ? mcpCandidates(selector, inventory) : [];
      const [server] = candidates;
      const tool = server ? selector.slice(`mcp__${server}__`.length) : "";
      const restriction = mode === "deny" || mode === "ask";
      if (
        mode === "deny" &&
        candidates.length === 1 &&
        server &&
        exactMcpName(server) &&
        exactMcpName(tool) &&
        rule === permissionName(server, tool)
      ) {
        items.set(rule, { value: { kind: "permission", server, tool } });
      } else {
        const scopes = !restriction
          ? []
          : !(mcp ? /^mcp__[\w.-]+$/ : /^[a-zA-Z][\w-]*$/).test(selector)
            ? ["*"]
            : candidates;
        for (const [offset, scope] of (scopes.length ? scopes : [undefined]).entries()) {
          items.set(`${mode}-rule-${index + 1}${offset ? `-${offset + 1}` : ""}`, {
            reason: "unsupported",
            ...(scope
              ? {
                  server: scope,
                  detail: "The server has a native restriction with no exact mapping.",
                }
              : {}),
          });
        }
      }
    }
  }
  return items;
}

// Both provider names must survive the MCP permission separator unchanged.
const exactMcpName = (name: string) =>
  literalName(name) && !name.includes("__") && !name.startsWith("_") && !name.endsWith("_");

function readMcp(text: string, provider: Provider) {
  const codex = provider === "codex";
  const config = codex ? record(parseToml(text)) : json(text);
  const servers = new Map<string, Item>();
  const permissions = new Map<string, Item>();
  const inventory = config[codex ? "mcp_servers" : "mcpServers"];
  if (inventory !== undefined && inventory !== record(inventory)) throw new Error("unsupported");
  let unsupported = 0;
  for (const [id, value] of Object.entries(record(inventory))) {
    if (!safeName(id)) {
      servers.set(unsupportedName("MCP server", ++unsupported), { reason: "unsupported" });
      continue;
    }
    servers.set(id, server(value, provider));
    if (!codex) continue;
    const fields = record(value);
    for (const [key, rules] of Object.entries(fields)) {
      if (key === "disabled_tools" && names(rules)) {
        if (rules.length === 0) continue;
        if (exactMcpName(id) && rules.every(exactMcpName)) {
          for (const tool of rules) {
            permissions.set(permissionName(id, tool), {
              value: { kind: "permission", server: id, tool },
            });
          }
          continue;
        }
      }
      if (!["url", "command", "args"].includes(key))
        permissions.set(`${id}#${key}`, { reason: "unsupported", server: id });
    }
  }
  if (codex) {
    for (const key of [
      "approval_policy",
      "sandbox_mode",
      "permissions",
      "default_permissions",
      "profiles",
    ]) {
      if (Object.hasOwn(config, key)) {
        permissions.set(key, {
          reason: "unsupported",
          ...(key === "profiles" ? { server: "*" } : {}),
        });
      }
    }
  }
  return { servers, permissions };
}

function renderPermission(
  text: string | null,
  value: Extract<Portable, { kind: "permission" }>,
  claude: boolean,
) {
  if (claude) {
    const config = text === null ? {} : json(text);
    const permissions = record(config.permissions);
    config.permissions = {
      ...permissions,
      deny: appendName(permissions.deny, permissionName(value.server, value.tool)),
    };
    return renderJson(text, config);
  }
  const config = record(parseToml(text ?? ""));
  const server = record(record(config.mcp_servers)[value.server]);
  // Creating a list could replace denials inherited from a lower Codex config layer.
  if (!names(server.disabled_tools)) throw new Error("unsupported");
  const previous = { ...server };
  server.disabled_tools = appendName(server.disabled_tools, value.tool);
  return editServerTable(text, value.server, previous, server, config);
}

function appendName(existing: unknown, name: string) {
  if (existing !== undefined && !names(existing)) throw new Error("unsafe");
  return [...new Set([...(existing ?? []), name])];
}

function renderServer(
  text: string | null,
  name: string,
  value: Portable | undefined,
  provider: Provider,
) {
  const codex = provider === "codex";
  const field = codex ? "mcp_servers" : "mcpServers";
  const config = text === null ? {} : codex ? record(parseToml(text)) : json(text);
  const servers = { ...record(config[field]) };
  if (value?.kind === "server") {
    servers[name] =
      "endpoint" in value
        ? { ...(provider === "claudeCode" ? { type: "http" } : {}), url: value.endpoint }
        : { command: value.command, args: value.args };
    const previous = record(record(config[field])[name]);
    if (codex && previous.disabled_tools !== undefined) {
      record(servers[name]).disabled_tools = previous.disabled_tools;
    }
  } else {
    delete servers[name];
  }
  const previous = record(config[field])[name];
  if (codex && Object.keys(servers).length === 0) delete config[field];
  else config[field] = servers;
  return !codex
    ? renderJson(text, config)
    : editServerTable(
        text,
        name,
        previous === undefined ? undefined : record(previous),
        Object.hasOwn(servers, name) ? record(servers[name]) : undefined,
        config,
      );
}

/** A kind of file content setup sync writes. `setting` is never carried between providers. */
export type DocumentKind = Portable["kind"] | "setting";

/** Whether `value` holds nothing but parts of `expected`. */
function onlyPartOf(value: unknown, expected: unknown): boolean {
  if (typeof value !== "object" || value === null) return value === expected;
  return (
    typeof expected === "object" &&
    expected !== null &&
    Object.entries(value).every(([key, part]) => onlyPartOf(part, record(expected)[key]))
  );
}

export function documentHasSecret(
  kind: DocumentKind,
  provider: Provider,
  text: string | null,
  secrets: Pick<SecretScanner, "has">,
) {
  if (text === null) return false;
  if (secrets.has(text)) return true;
  if (kind === "server" || kind === "permission" || kind === "hook" || kind === "setting") {
    const toml = provider === "codex" && kind !== "hook";
    const config = toml ? record(parseToml(text)) : json(text);
    return (
      secrets.has(config) ||
      ((kind === "server" || toml) &&
        Object.values(record(config[toml ? "mcp_servers" : "mcpServers"])).some((server) =>
          endpointHasSecret(record(server).url),
        ))
    );
  }
  return false;
}

export function portableDocument(kind: DocumentKind, provider: Provider, text: string | null) {
  if (text === null) return true;
  if (!safeText(text)) return false;
  // The rest of the file is the person's own; the write only adds or removes the setting.
  if (kind === "setting") return !!json(text);
  if (kind === "server" || (kind === "permission" && provider === "codex")) {
    const codex = provider === "codex";
    const field = codex ? "mcp_servers" : "mcpServers";
    const config = codex ? record(parseToml(text)) : json(text);
    const entries = Object.entries(record(config[field]));
    return (
      Object.keys(config).every((key) => key === field) &&
      (config[field] === undefined || config[field] === record(config[field])) &&
      entries.every(([name, value]) => safeName(name) && "value" in server(value, provider))
    );
  }
  if (kind === "hook" || kind === "permission") {
    const config = json(text);
    if (provider === "cursor") {
      return (
        kind === "hook" &&
        Object.keys(config).every((key) => key === "version" || key === "hooks") &&
        [...cursorHooks(text).values()].every((item) => "value" in item)
      );
    }
    const setting = record(agentsSetting(provider));
    return (
      Object.keys(config).every(
        (key) =>
          key === "hooks" ||
          (provider === "claudeCode" && key === "permissions") ||
          // The saved AGENTS.md setting must not stop hooks being synced into the same file.
          (Object.hasOwn(setting, key) && onlyPartOf(config[key], setting[key])),
      ) &&
      Object.entries(record(config.permissions)).every(
        ([mode, rules]) => ["deny", "allow", "ask"].includes(mode) && names(rules),
      ) &&
      [...hooks(text).values()].every((item) => "value" in item)
    );
  }
  return true;
}

export function renderJson(text: string | null, config: Fields) {
  return preserveTextStyle(text, JSON.stringify(config, null, 2) + "\n");
}

function renderHook(text: string | null, value: Portable) {
  if (value.kind !== "hook") throw new Error("unsupported");
  const config = text === null ? {} : json(text);
  config.hooks = {
    ...record(config.hooks),
    [value.event]: [{ hooks: [{ type: "command", command: value.command }] }],
  };
  return renderJson(text, config);
}

export const adapters: readonly SetupAdapter[] = [
  {
    provider: "claudeCode",
    paths: (home, project) => setupPaths("claudeCode", home, project),
    readMcp: (text) => readMcp(text, "claudeCode"),
    readHooks: hooks,
    renderPermission: (text, value) => renderPermission(text, value, true),
    renderServer: (text, name, value) => renderServer(text, name, value, "claudeCode"),
    renderHook,
  },
  {
    provider: "codex",
    paths: (home, project) => setupPaths("codex", home, project),
    readMcp: (text) => readMcp(text, "codex"),
    readHooks: hooks,
    renderPermission: (text, value) => renderPermission(text, value, false),
    renderServer: (text, name, value) => renderServer(text, name, value, "codex"),
    renderHook,
  },
  {
    provider: "cursor",
    paths: (home, project) => ({
      ...setupPaths("cursor", home, project),
      permissions: permissionFiles("cursor", home, project),
    }),
    readMcp: (text) => readMcp(text, "cursor"),
    readHooks: cursorHooks,
    renderPermission() {
      throw new Error("unsupported");
    },
    renderServer: (text, name, value) => renderServer(text, name, value, "cursor"),
    renderHook(text, value) {
      if (value.kind !== "hook") throw new Error("unsupported");
      const config = text === null ? { version: 1 } : json(text);
      config.hooks = { ...record(config.hooks), sessionStart: [{ command: value.command }] };
      return renderJson(text, config);
    },
  },
];
