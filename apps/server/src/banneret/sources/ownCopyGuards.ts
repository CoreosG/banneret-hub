// Banneret Hub: puts ownCopies.ts in front of the two places a Hub chat starts its agent, Codex's
// app-server requests and Claude's query. It wraps the services themselves, so no adapter changes.
import { ProviderDriverKind } from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as CodexClient from "effect-codex-app-server/client";
import * as CodexErrors from "effect-codex-app-server/errors";

import claude from "../../../../../packages/banneret-plugin-kit/src/providerProfile/profiles/claudeAgent.json" with { type: "json" };
import * as ClaudeAdapterV2 from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as CodexAdapterV2 from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as SessionSettings from "../instructions/sessionSettings.ts";
import { hasClaudeManagedMcpConfig } from "../../provider/Drivers/ClaudeHome.ts";
import { ServerConfig } from "../../config.ts";
import { resolveCodexLaunchArgs } from "../../provider/codexLaunchArgs.ts";
import {
  hasOwnSettings,
  isPersonaSession,
  narrowClaude,
  personaCodexConfig,
  personaCodexLaunchArgs,
} from "../personas/narrowing.ts";
import {
  hasCompanyEntry,
  isT3Server,
  isUnchecked,
  recordLaunch,
  switchOffAllInCodex,
  switchOffInClaude,
  switchOffInCodex,
  type OwnServer,
} from "./ownCopies.ts";

type CodexAppServer = CodexClient.CodexAppServerClient["Service"];

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? (value as Readonly<Record<string, unknown>>) : {};

interface CodexLaunch {
  /** The thread being resumed or forked. A start has none. */
  readonly threadId?: string;
  readonly cwd?: string | null;
  readonly config?: Readonly<Record<string, Schema.Json>> | null;
}

/**
 * Every Codex thread start, resume and fork. Codex's own config read says what the person has for that
 * folder, so the Hub never opens Codex's files. A read that fails also fails the launch: a company chat
 * must not start with a copy that was never looked for. When the company's servers could not be looked
 * up, all of the person's are switched off.
 */
const guardCodexClient = (client: CodexAppServer, personsSettings: boolean): CodexAppServer => {
  /** A resume can name no folder. Codex then loads the servers of the thread's own saved folder. */
  const savedFolder = (threadId: string) =>
    client.raw.request("thread/read", { threadId, includeTurns: false }).pipe(
      Effect.map((read) => {
        const { cwd } = record(record(read).thread);
        return typeof cwd === "string" ? cwd : undefined;
      }),
    );
  const launch = <A, E>(params: unknown, send: (params: never) => Effect.Effect<A, E>) =>
    Effect.suspend(() => {
      const { threadId, cwd, config } = params as CodexLaunch;
      const company = hasCompanyEntry(config);
      // One app-server serves many threads; the config names the one this launch is for.
      const hubThread = config?.[`shell_environment_policy.set.${PortScanner.AGENT_THREAD_ENV}`];
      const persona = typeof hubThread === "string" && isPersonaSession(hubThread);
      const unchecked = persona || isUnchecked(hubThread);
      // Only a persona chat that was given the shared process before personas had their own.
      if (persona && personsSettings)
        return Effect.fail(
          CodexErrors.CodexAppServerRequestError.internalError(
            "This persona chat did not start: it is tied to a Codex process that runs with your own settings. Start a new persona chat.",
          ),
        );
      if (!config || (!company && !unchecked)) return send(params as never);
      return Effect.gen(function* () {
        const folder = cwd || (threadId ? yield* savedFolder(threadId) : undefined);
        const read = yield* client.request("config/read", {
          ...(folder === undefined ? {} : { cwd: folder }),
          includeLayers: false,
        });
        if (!company) {
          const off = switchOffAllInCodex(config, read.config.mcp_servers);
          if (off.stillOn.length)
            return yield* CodexErrors.CodexAppServerRequestError.internalError(
              `This chat did not start: the Hub could not check your company's servers, and cannot switch off these MCP servers of yours: ${off.stillOn.join(", ")}. Try again, or rename them.`,
            );
          return yield* send({
            ...(params as object),
            config: persona ? { ...off.config, ...personaCodexConfig } : off.config,
          } as never);
        }
        const plan = switchOffInCodex(config, read.config.mcp_servers);
        const response = yield* send({ ...(params as object), config: plan.config } as never);
        recordLaunch(company.threadId, "Codex", plan.copies, plan.renamed);
        return response;
      });
    });
  return {
    ...client,
    request: ((method, payload) =>
      method === "thread/start" || method === "thread/fork"
        ? launch(payload, (params) => client.request(method, params))
        : client.request(method, payload)) as CodexAppServer["request"],
    raw: {
      ...client.raw,
      // The adapter resumes through the raw request.
      request: ((method, payload) =>
        method === "thread/resume"
          ? launch(payload, (params) => client.raw.request(method, params))
          : client.raw.request(method, payload)) as CodexAppServer["raw"]["request"],
    },
  };
};

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const claudeMcpFile = (level: "user" | "project") =>
  claude.mcp.configs.value.find((config) => config.level === level)!.path.replace(/^~\//, "");

/** A folder and every folder over it. */
const foldersUp = (path: Path.Path, from: string) => {
  const folders = [from];
  for (let folder = from; path.dirname(folder) !== folder;) {
    folder = path.dirname(folder);
    folders.push(folder);
  }
  return folders;
};

/**
 * The MCP servers in the person's Claude settings for one folder: their own and per-project ones in
 * `.claude.json`, and each `.mcp.json` from the folder up. Read only. A file that cannot be read or
 * parsed counts as empty, and its content is never logged.
 */
const readClaudeServers = Effect.fn("BanneretOwnCopies.readClaudeServers")(function* (
  environment: NodeJS.ProcessEnv | Readonly<Record<string, string | undefined>>,
  cwd: string | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configDir = environment.CLAUDE_CONFIG_DIR?.trim();
  const home = environment.HOME || (yield* HostProcess.HomeDirectory);
  const read = (file: string) =>
    fs.readFileString(file).pipe(
      Effect.flatMap(decodeJson),
      Effect.map(record),
      Effect.orElseSucceed(() => record(undefined)),
    );
  const folders = cwd ? foldersUp(path, cwd) : [];
  const user = yield* read(path.join(configDir || home, claudeMcpFile("user")));
  const shared = yield* Effect.forEach(folders, (folder) =>
    read(path.join(folder, claudeMcpFile("project"))),
  );
  return [
    user,
    ...folders.map((folder) => record(record(user.projects)[folder])),
    ...shared,
  ].flatMap((file): ReadonlyArray<OwnServer> => Object.entries(record(file.mcpServers)));
});

/**
 * A persona's session, with the person's settings file read only for how they sign in. A file that
 * cannot be read carries nothing over.
 */
const narrowedForPersona = Effect.fn("BanneretPersona.narrowClaude")(function* (
  options: Parameters<typeof narrowClaude>[0],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home =
    options.env?.CLAUDE_CONFIG_DIR?.trim() ||
    path.join(options.env?.HOME || (yield* HostProcess.HomeDirectory), ".claude");
  const own = yield* fs.readFileString(path.join(home, "settings.json")).pipe(
    Effect.flatMap(decodeJson),
    Effect.orElseSucceed(() => undefined),
  );
  const above = options.cwd ? foldersUp(path, path.dirname(options.cwd)) : [];
  return narrowClaude(options, own, home, above);
});

/** Exported for its test, which puts a stand-in runner under it. */
export const claudeGuard = Layer.effect(
  ClaudeAdapterV2.ClaudeAgentSdkQueryRunner,
  Effect.gen(function* () {
    const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner;
    const hostEnvironment = yield* HostProcess.Environment;
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const open = Effect.fn("BanneretOwnCopies.openClaude")(function* (
      input: Parameters<typeof runner.open>[0],
    ) {
      const { options } = input;
      const persona = isPersonaSession(input.threadId);
      // The company's servers could not be looked up: only T3's own server, and none from a
      // settings file, plugin or claude.ai connector. managed-mcp.json already shuts those out,
      // and Claude refuses the flag beside it.
      if (persona || isUnchecked(input.threadId)) {
        const managed = yield* hasClaudeManagedMcpConfig().pipe(Effect.provideContext(services));
        const env: NodeJS.ProcessEnv = {
          ...(options.env ?? hostEnvironment),
          ENABLE_CLAUDEAI_MCP_SERVERS: "false",
        };
        const ownOnly = {
          ...options,
          mcpServers: Object.fromEntries(
            Object.entries(options.mcpServers ?? {}).filter(([name]) => isT3Server(name)),
          ),
          ...(managed ? {} : { strictMcpConfig: true }),
          env,
        };
        return yield* runner.open({
          ...input,
          options: persona
            ? yield* narrowedForPersona(ownOnly).pipe(Effect.provideContext(services))
            : ownOnly,
        });
      }
      if (!hasCompanyEntry(options.mcpServers)) return yield* runner.open(input);
      const own = yield* readClaudeServers(options.env ?? hostEnvironment, options.cwd).pipe(
        Effect.provideContext(services),
      );
      const plan = switchOffInClaude(options, own);
      const session = yield* runner.open({
        ...input,
        options: {
          ...options,
          ...(plan.settings === undefined
            ? {}
            : { settings: plan.settings as NonNullable<typeof options.settings> }),
        },
      });
      recordLaunch(input.threadId, "Claude", plan.copies);
      return session;
    });
    return { ...runner, open };
  }),
);

/** What would configure Codex, were it written into a persona's own home. Its sessions stay. */
const HOME_SETTINGS = [
  "AGENTS.md",
  "AGENTS.override.md",
  "config.toml",
  "hooks.json",
  "memories",
  "memories_v2",
  "rules",
  "skills",
];

type CodexOpen = Parameters<CodexAdapterV2.CodexAppServerClientFactory["Service"]["open"]>[0];

/**
 * A persona's own app-server. With the sign-in held by the Hub, its CODEX_HOME is a folder of the
 * Hub's, emptied of settings before each start, so the person's `~/.codex` is never opened.
 */
const personaAppServer = Effect.fn("BanneretPersona.codexHome")(function* (
  input: CodexOpen,
  stateDir: string,
) {
  const settings = {
    ...input.settings,
    launchArgs: personaCodexLaunchArgs(
      resolveCodexLaunchArgs(input.settings.launchArgs, input.environment),
    ),
  };
  // Left in, this variable would replace those arguments.
  const { T3CODE_CODEX_LAUNCH_ARGS: _launchArgs, ...environment } = input.environment;
  if (!hasOwnSettings("codex", settings)) return { ...input, settings, environment };
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = path.join(stateDir, "providers", "codex", input.instanceId, "persona-home");
  yield* fs.makeDirectory(home, { recursive: true, mode: 0o700 });
  yield* Effect.forEach(HOME_SETTINGS, (name) =>
    fs.remove(path.join(home, name), { recursive: true, force: true }),
  );
  return {
    ...input,
    settings: { ...settings, homePath: home },
    environment: { ...environment, CODEX_HOME: home },
  };
});

/** Exported for its test, which puts a stand-in factory under it. */
export const codexGuard = Layer.effect(
  CodexAdapterV2.CodexAppServerClientFactory,
  Effect.gen(function* () {
    const factory = yield* CodexAdapterV2.CodexAppServerClientFactory;
    const { stateDir } = yield* ServerConfig;
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const open = Effect.fn("BanneretOwnCopies.openCodex")(function* (input: CodexOpen) {
      const persona = isPersonaSession(input.threadId);
      const opened = persona
        ? yield* personaAppServer(input, stateDir).pipe(
            Effect.provideContext(services),
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterOpenSessionError({
                  driver: ProviderDriverKind.make("codex"),
                  providerSessionId: input.providerSessionId,
                  cause,
                }),
            ),
          )
        : input;
      return guardCodexClient(
        yield* factory.open(opened),
        !persona && hasOwnSettings("codex", input.settings),
      );
    });
    return { open };
  }),
);

export const layer = Layer.merge(
  claudeGuard.pipe(
    Layer.provide(
      SessionSettings.claudeLayer.pipe(Layer.provide(ClaudeAdapterV2.layerQueryRunner)),
    ),
  ),
  codexGuard.pipe(Layer.provide(CodexAdapterV2.layerAppServerClientFactory)),
);
