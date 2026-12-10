// Banneret Hub: what Antigravity sessions get from the Hub's plugins and company sources.
import { ThreadId } from "@t3tools/contracts";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import { AgentScopeThreadId } from "@t3tools/shared/AgentScope";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

import profile from "../../../../../packages/banneret-plugin-kit/src/providerProfile/profiles/antigravity.json" with { type: "json" };
import type { AntigravityAdapterV2Options } from "../../orchestration-v2/Adapters/AntigravityAdapterV2.ts";
import {
  decodeAntigravityMcpServers,
  readAntigravityProfileMcpServers,
} from "../../provider/acp/AntigravityAcpSupport.ts";

type MakeRuntime = AntigravityAdapterV2Options["makeRuntime"];
type HubServers = NonNullable<
  NonNullable<McpProviderSessionConfig["soloPlugins"]>["pluginAntigravity"]
>;

interface Plan {
  readonly servers: HubServers;
  readonly leaveOut: ReadonlyArray<string>;
  readonly refuse: ReadonlyArray<string>;
  readonly companyOwned: boolean;
}

const mcpFile = (level: "user" | "project") =>
  profile.mcp.configs.value.find((config) => config.level === level)!.path;

type Servers = ReadonlyArray<EffectAcpSchema.McpServer>;

function withPlan<T extends AcpSessionRuntime.AcpSessionActivationOptions>(
  options: T,
  { servers, leaveOut }: Plan,
): T {
  const hub = Object.entries(servers).map(([name, { url, headers }]) => ({
    type: "http" as const,
    name,
    url,
    headers: Object.entries(headers).map(([header, value]) => ({ name: header, value })),
  }));
  if (!hub.length && !leaveOut.length) return options;
  const add = (list: Servers): Servers => [
    ...list.filter(
      (server) =>
        !("name" in server) ||
        (!leaveOut.includes(String(server.name)) && !Object.hasOwn(servers, String(server.name))),
    ),
    ...hub,
  ];
  return {
    ...options,
    ...(options.mcpServers && { mcpServers: add(options.mcpServers) }),
    ...(options.acpMcpServers && { acpMcpServers: add(options.acpMcpServers) }),
    ...(options.httpMcpServers && { httpMcpServers: add(options.httpMcpServers) }),
  };
}

/** Whether agy asks to reach one of `servers`: lazily through `call_mcp_tool`, or by the tool's name. */
function reaches(
  request: EffectAcpSchema.RequestPermissionRequest,
  servers: ReadonlyArray<string>,
) {
  const input = request.toolCall.rawInput as Record<string, unknown> | null | undefined;
  if (typeof input?.CommandLine === "string") return false;
  const title = request.toolCall.title?.trim() ?? "";
  return servers.some((name) => input?.ServerName === name || title.startsWith(`Run mcp_${name}_`));
}

const refusal = (request: EffectAcpSchema.RequestPermissionRequest) => {
  const reject = request.options.find((option) => option.kind === "reject_once");
  return {
    outcome: reject
      ? { outcome: "selected" as const, optionId: reject.optionId }
      : { outcome: "cancelled" as const },
  };
};

/**
 * agy remembers an "always" answer and stops asking, in a read-only turn too. So the request loses
 * that choice. `interaction_` requests are the agent's questions, whose options are answers.
 */
function onceOnly(
  request: EffectAcpSchema.RequestPermissionRequest,
): EffectAcpSchema.RequestPermissionRequest {
  if (
    request.toolCall.toolCallId.startsWith("interaction_") ||
    !request.options.some((option) => option.kind === "allow_once")
  )
    return request;
  return { ...request, options: request.options.filter((o) => o.kind !== "allow_always") };
}

/**
 * Wraps the driver's runtime so every session of a thread gets the Hub's servers and leaves out a
 * person's copy of a company server. A thread with neither gets the runtime unchanged.
 */
export const make = Effect.fn("AntigravityPlugins.make")(function* (
  profileDirectory: string | undefined,
) {
  const sessions = yield* McpProviderSessions.McpProviderSessions;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  // A config that cannot be read fails the launch, so no copy goes unlooked for.
  const readConfig = (file: string) =>
    fileSystem.readFileString(file).pipe(
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("")),
      // The CLI writes an empty file before the person adds a server.
      Effect.flatMap((text) =>
        text.trim() ? decodeAntigravityMcpServers(text) : Effect.succeed([]),
      ),
    );

  const ownServers = Effect.fnUntraced(function* (cwd: string) {
    const workspace = yield* readConfig(path.join(cwd, mcpFile("project")));
    if (profileDirectory === undefined) return workspace;
    // The person's file, linked into the instance's own home. Read here first because the
    // reader below skips a file it cannot parse.
    yield* readConfig(path.join(profileDirectory, mcpFile("user").replace("~/.gemini/", "")));
    return [
      ...workspace,
      ...(yield* readAntigravityProfileMcpServers(profileDirectory).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      )),
    ];
  });

  const planFor = Effect.fnUntraced(function* (threadId: string, cwd: string) {
    const session = yield* sessions.read(ThreadId.make(threadId));
    const plugins = session?.soloPlugins;
    const base = {
      servers: plugins?.pluginAntigravity ?? {},
      leaveOut: [],
      refuse: [],
      companyOwned: plugins?.companyOwned === true,
    } satisfies Plan;
    if (!plugins?.switchOffInAntigravity) return base;
    const loaded = yield* ownServers(cwd).pipe(
      Effect.mapError(
        (cause) =>
          new EffectAcpErrors.AcpTransportError({
            detail:
              "Antigravity's MCP settings could not be read, so the chat did not start. Fix mcp_config.json and try again.",
            cause,
          }),
      ),
    );
    const declared = (session?.tools?.servers ?? []).map(
      ({ name, transport }) => [name, transport] as const,
    );
    return { ...base, ...plugins.switchOffInAntigravity(declared, loaded) } satisfies Plan;
  });

  return (makeRuntime: MakeRuntime): MakeRuntime =>
    (input) =>
      Effect.gen(function* () {
        const threadId = yield* AgentScopeThreadId;
        if (threadId === undefined) return yield* makeRuntime(input);
        const first = yield* planFor(threadId, input.cwd);
        const hubTouches =
          Object.keys(first.servers).length > 0 ||
          first.leaveOut.length > 0 ||
          first.refuse.length > 0 ||
          first.companyOwned;
        if (!hubTouches) return yield* makeRuntime(input);
        let plan: Plan = first;
        const runtime = yield* makeRuntime(withPlan(input, first));
        const activate = <T extends AcpSessionRuntime.AcpSessionActivationOptions, A, E>(
          options: T | undefined,
          open: (options: T | undefined) => Effect.Effect<A, E>,
        ) =>
          planFor(threadId, input.cwd).pipe(
            Effect.flatMap((next) => {
              plan = next;
              return open(options && withPlan(options, next));
            }),
          );
        return {
          ...runtime,
          newSession: (options) => activate(options, runtime.newSession),
          loadSession: (id, options) => activate(options, (next) => runtime.loadSession(id, next)),
          resumeSession: (id, options) =>
            activate(options, (next) => runtime.resumeSession(id, next)),
          forkSession: (id, options, meta) =>
            activate(options, (next) => runtime.forkSession(id, next, meta)),
          handleRequestPermission: (handler) =>
            runtime.handleRequestPermission((request, ...rest) =>
              reaches(request, plan.refuse)
                ? Effect.succeed(refusal(request))
                : handler(plan.companyOwned ? onceOnly(request) : request, ...rest),
            ),
        } satisfies AcpSessionRuntime.AcpSessionRuntime["Service"];
      });
});
