// @effect-diagnostics nodeBuiltinImport:off -- Provider paths are resolved before the asynchronous filesystem boundary.
import * as NodePath from "node:path";
import { parse } from "smol-toml";
import { editServerTable } from "./tomlEdit.ts";
import type { SecretScanner } from "../safety/secretScan.ts";
import { scanMemory } from "../memory/files.ts";
import type { Portable, Provider } from "./model.ts";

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
    skills: string;
    prompts: string | null;
    servers: string;
    hooks: string;
  };
  readServers(text: string): Map<string, Item>;
  readHooks(text: string): Map<string, Item>;
  readPermissions(text: string): Map<string, Item>;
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

function json(text: string) {
  const value: unknown = JSON.parse(text);
  if (!value || Array.isArray(value) || typeof value !== "object") throw new Error("unreadable");
  return record(value);
}

export function server(value: unknown, claude: boolean): Item {
  const fields = record(value);
  const known = claude
    ? ["type", "url", "command", "args"]
    : ["url", "command", "args", "disabled_tools"];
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
  for (const [event, value] of Object.entries(record(json(text).hooks))) {
    if (!safeName(event)) continue;
    const group = Array.isArray(value) && value.length === 1 ? record(value[0]) : {};
    const handler =
      Array.isArray(group.hooks) && group.hooks.length === 1 ? record(group.hooks[0]) : {};
    const command = handler.command;
    // A literal built-in has no script dependency or provider-specific input.
    const literal =
      Object.keys(group).length === 1 &&
      Object.keys(handler).length === 2 &&
      handler.type === "command" &&
      typeof command === "string" &&
      /^echo '[A-Za-z0-9 .,!?_-]{1,120}'$/.test(command) &&
      safeText(command);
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

const literalName = (value: string) => safeName(value) && /^[a-zA-Z0-9_-]+$/.test(value);
const names = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((name) => typeof name === "string" && literalName(name));
const permissionName = (server: string, tool: string) => `mcp__${server}__${tool}`;

function readPermissions(text: string, claude: boolean) {
  const items = new Map<string, Item>();
  if (claude) {
    const permissions = record(json(text).permissions);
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
        const match =
          typeof rule === "string" && /^mcp__([a-zA-Z0-9_-]+?)__([a-zA-Z0-9_-]+)$/.exec(rule);
        if (mode === "deny" && match && literalName(match[1]!) && literalName(match[2]!)) {
          items.set(rule as string, {
            value: { kind: "permission", server: match[1]!, tool: match[2]! },
          });
        } else {
          const restriction =
            typeof rule === "string" &&
            /^mcp__([a-zA-Z0-9_-]+?)(?:__|\s*\(|\s*$)/.exec(rule.trim());
          const server =
            restriction && literalName(restriction[1]!)
              ? restriction[1]
              : typeof rule === "string" && /^(?:mcp__|\*)/.test(rule.trim())
                ? "*"
                : undefined;
          items.set(`${mode}-rule-${index + 1}`, {
            reason: "unsupported",
            ...(mode !== "allow" && server
              ? { server, detail: "The server has a native restriction with no exact mapping." }
              : {}),
          });
        }
      }
    }
  } else {
    for (const [id, value] of Object.entries(record(parse(text).mcp_servers))) {
      if (!literalName(id) || id.includes("__")) continue;
      const fields = record(value);
      for (const [key, rules] of Object.entries(fields)) {
        if (key === "disabled_tools" && names(rules)) {
          for (const tool of rules) {
            items.set(permissionName(id, tool), {
              value: { kind: "permission", server: id, tool },
            });
          }
        } else if (
          [
            "disabled_tools",
            "enabled_tools",
            "tools",
            "default_tools_approval_mode",
            "enabled",
          ].includes(key)
        ) {
          items.set(`${id}-${key}`, { reason: "unsupported", server: id });
        }
      }
    }
    const config = parse(text);
    for (const key of [
      "approval_policy",
      "sandbox_mode",
      "permissions",
      "default_permissions",
      "profiles",
    ]) {
      if (Object.hasOwn(config, key)) items.set(key, { reason: "unsupported" });
    }
  }
  return items;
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
    return JSON.stringify(config, null, 2) + "\n";
  }
  const config = record(parse(text ?? ""));
  const server = record(record(config.mcp_servers)[value.server]);
  // Creating a list could replace denials inherited from a lower Codex config layer.
  if (!names(server.disabled_tools)) throw new Error("unsupported");
  const previous = { ...server };
  server.disabled_tools = appendName(server.disabled_tools, value.tool);
  return editServerTable(text ?? "", value.server, previous, server, config);
}

function appendName(existing: unknown, name: string) {
  if (existing !== undefined && !names(existing)) throw new Error("unsafe");
  return [...new Set([...(existing ?? []), name])];
}

function readServers(text: string, claude: boolean) {
  const field = claude ? "mcpServers" : "mcp_servers";
  const config = claude ? json(text) : record(parse(text));
  return new Map(
    Object.entries(record(config[field])).flatMap(([name, value]) =>
      safeName(name) ? [[name, server(value, claude)]] : [],
    ),
  );
}

function renderServer(
  text: string | null,
  name: string,
  value: Portable | undefined,
  claude: boolean,
) {
  const field = claude ? "mcpServers" : "mcp_servers";
  const config = text === null ? {} : claude ? json(text) : record(parse(text));
  const servers = { ...record(config[field]) };
  if (value?.kind === "server") {
    servers[name] =
      "endpoint" in value
        ? { ...(claude ? { type: "http" } : {}), url: value.endpoint }
        : { command: value.command, args: value.args };
    const previous = record(record(config[field])[name]);
    if (!claude && previous.disabled_tools !== undefined) {
      record(servers[name]).disabled_tools = previous.disabled_tools;
    }
  } else {
    delete servers[name];
  }
  const previous = record(config[field])[name];
  if (!claude && Object.keys(servers).length === 0) delete config[field];
  else config[field] = servers;
  return claude
    ? JSON.stringify(config, null, 2) + "\n"
    : editServerTable(
        text ?? "",
        name,
        previous === undefined ? undefined : record(previous),
        Object.hasOwn(servers, name) ? record(servers[name]) : undefined,
        config,
      );
}

export function documentHasSecret(
  kind: Portable["kind"],
  provider: Provider,
  text: string | null,
  secrets: Pick<SecretScanner, "has">,
) {
  if (text === null) return false;
  if (secrets.has(text)) return true;
  if (kind === "server" || kind === "permission" || kind === "hook") {
    const toml = provider === "codex" && kind !== "hook";
    return secrets.has(toml ? parse(text) : json(text));
  }
  return false;
}

export function portableDocument(kind: Portable["kind"], provider: Provider, text: string | null) {
  if (text === null) return true;
  if (!safeText(text)) return false;
  if (kind === "server" || (kind === "permission" && provider === "codex")) {
    const claude = provider === "claudeCode";
    const field = claude ? "mcpServers" : "mcp_servers";
    const config = claude ? json(text) : record(parse(text));
    const entries = Object.entries(record(config[field]));
    return (
      Object.keys(config).every((key) => key === field) &&
      entries.every(([name, value]) => safeName(name) && "value" in server(value, claude))
    );
  }
  if (kind === "hook" || kind === "permission") {
    const config = json(text);
    return (
      Object.keys(config).every(
        (key) => key === "hooks" || (provider === "claudeCode" && key === "permissions"),
      ) &&
      Object.entries(record(config.permissions)).every(
        ([mode, rules]) => ["deny", "allow", "ask"].includes(mode) && names(rules),
      ) &&
      [...hooks(text).values()].every((item) => "value" in item)
    );
  }
  return true;
}

function renderHook(text: string | null, value: Portable) {
  if (value.kind !== "hook") throw new Error("unsupported");
  const config = text === null ? {} : json(text);
  config.hooks = {
    ...record(config.hooks),
    [value.event]: [{ hooks: [{ type: "command", command: value.command }] }],
  };
  return JSON.stringify(config, null, 2) + "\n";
}

export const adapters: readonly SetupAdapter[] = [
  {
    provider: "claudeCode",
    paths(home, project) {
      const root = NodePath.join(project ?? home, ".claude");
      return {
        skills: NodePath.join(root, "skills"),
        prompts: NodePath.join(root, "commands"),
        servers: project
          ? NodePath.join(project, ".mcp.json")
          : NodePath.join(home, ".claude.json"),
        hooks: NodePath.join(root, project ? "settings.local.json" : "settings.json"),
      };
    },
    readServers: (text) => readServers(text, true),
    readHooks: hooks,
    readPermissions: (text) => readPermissions(text, true),
    renderPermission: (text, value) => renderPermission(text, value, true),
    renderServer: (text, name, value) => renderServer(text, name, value, true),
    renderHook,
  },
  {
    provider: "codex",
    paths(home, project) {
      const root = NodePath.join(project ?? home, ".codex");
      return {
        skills: NodePath.join(project ?? home, ".agents", "skills"),
        prompts: project ? null : NodePath.join(root, "prompts"),
        servers: NodePath.join(root, "config.toml"),
        hooks: NodePath.join(root, "hooks.json"),
      };
    },
    readServers: (text) => readServers(text, false),
    readHooks: hooks,
    readPermissions: (text) => readPermissions(text, false),
    renderPermission: (text, value) => renderPermission(text, value, false),
    renderServer: (text, name, value) => renderServer(text, name, value, false),
    renderHook,
  },
];
