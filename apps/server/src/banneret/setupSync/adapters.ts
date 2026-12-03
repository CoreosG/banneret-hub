import * as NodePath from "node:path";
import { parse, stringify } from "smol-toml";
import type { Portable, Provider } from "./model.ts";

type Fields = Record<string, unknown>;
export type SetupFile = { path: string; before: string | null; after: string | null };
export type Refusal =
  | "unsafe"
  | "unsupported"
  | "protected"
  | "unreadable"
  | "unguarded"
  | "changed";
export type Item = { value: Portable } | { reason: Refusal };

export interface SetupReader {
  read(path: string): Promise<string | null>;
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
  /(?:bearer\s+|-----BEGIN |[a-z][a-z\d+.-]*:\/\/[^/\s]+@|(?:api[-_ ]?key|token|password|passwd|secret|authorization|credential|cookie|private[-_]?key)\s*["']?\s*(?:[:=]|\s)\s*["']?[^\s$]|\b(?:sk[-_]|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|eyJ)[\w.-]{8,}|\b[A-Za-z0-9_+/=-]{36,}\b)/i;

export function safeText(value: string) {
  return value.length <= 64 * 1024 && !value.includes("\0") && !credential.test(value);
}

function json(text: string) {
  const value: unknown = JSON.parse(text);
  if (!value || Array.isArray(value) || typeof value !== "object") throw new Error("unreadable");
  return record(value);
}

function server(value: unknown, claude: boolean): Item {
  const fields = record(value);
  const known = claude ? ["type", "url", "command", "args"] : ["url", "command", "args"];
  if (Object.keys(fields).some((key) => !known.includes(key))) return { reason: "unsafe" };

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

function hooks(text: string) {
  const result = new Map<string, Item>();
  for (const [event, value] of Object.entries(record(json(text).hooks))) {
    if (!safeName(event)) continue;
    const group = Array.isArray(value) && value.length === 1 ? record(value[0]) : {};
    const handler =
      Array.isArray(group.hooks) && group.hooks.length === 1 ? record(group.hooks[0]) : {};
    const command = handler.command;
    // These literal built-ins neither reference scripts nor consume provider-specific input.
    if (
      event === "SessionStart" &&
      Object.keys(group).length === 1 &&
      Object.keys(handler).length === 2 &&
      handler.type === "command" &&
      typeof command === "string" &&
      /^echo '[A-Za-z0-9 .,!?_-]{1,120}'$/.test(command) &&
      safeText(command)
    ) {
      result.set(event, { value: { kind: "hook", command, event } });
    } else {
      result.set(event, { reason: "unsupported" });
    }
  }
  return result;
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
  } else {
    delete servers[name];
  }
  config[field] = servers;
  return claude ? JSON.stringify(config, null, 2) + "\n" : stringify(config);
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
    renderServer: (text, name, value) => renderServer(text, name, value, false),
    renderHook,
  },
];
