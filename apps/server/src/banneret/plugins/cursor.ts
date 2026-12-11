import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as CursorAgentSdk from "@t3tools/provider-cursor/server/CursorAgentSdk";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AnswerTurnScope } from "../chat/turnPolicy.ts";
import { sentInstructions } from "../memory/sentInstructions.ts";
import { isPersonaSession } from "../personas/narrowing.ts";
import { hasCompanyEntry, recordLaunch } from "../sources/ownCopies.ts";
import { cursorOwnCopies } from "../sources/cursorOwnCopies.ts";

type OpenOptions = CursorAgentSdk.CursorAgentSdkOpenInput["options"];
type SessionMode = "normal" | "company" | "answer";

function modeFor(session: McpProviderSessionConfig | undefined, answering: boolean): SessionMode {
  if (answering) return "answer";
  return session?.soloPlugins?.companyWorkspace === false ? "normal" : "company";
}

function guardedOptions(options: OpenOptions, mode: SessionMode, persona: boolean): OpenOptions {
  if (mode === "normal" && !persona) return options;
  return {
    ...options,
    local: {
      ...options.local,
      // These SDK sources load MCP servers outside the Hub proxy. Keep managed policy active.
      // Without `project` the SDK reads no instruction file either; the Hub sends a company
      // chat's own (`instructions` below).
      settingSources:
        options.local?.settingSources?.filter((source) => source === "team" || source === "mdm") ??
        [],
    },
    // Cursor cannot ask the person before it acts, so a persona only reads, as an answer turn does.
    ...(mode === "answer" || persona ? { tools: ["read", "grep", "glob", "ls", "mcp"] } : {}),
  };
}

function servers(
  base: OpenOptions["mcpServers"],
  session: McpProviderSessionConfig | undefined,
  mode: SessionMode,
): NonNullable<OpenOptions["mcpServers"]> {
  const toolkit =
    session === undefined
      ? {}
      : {
          "t3-code": {
            type: "http" as const,
            url: session.endpoint,
            headers: { Authorization: session.authorizationHeader },
          },
        };
  return {
    ...(mode === "normal" ? base : toolkit),
    ...session?.soloPlugins?.pluginCursor,
  };
}

export const layer = Layer.effect(
  CursorAgentSdk.CursorAgentSdkRunner,
  Effect.gen(function* () {
    const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    const home = yield* HostProcess.HomeDirectory;
    const platform = yield* HostProcess.Platform;
    const open = Effect.fn("CursorPlugins.open")(function* (
      input: CursorAgentSdk.CursorAgentSdkOpenInput,
    ) {
      const sessionForThread = sessions.read(input.threadId);
      const initial = yield* sessionForThread;
      let mode = modeFor(initial, yield* AnswerTurnScope);
      const openWith = (
        session: McpProviderSessionConfig | undefined,
        next: SessionMode,
        resume?: string,
      ) =>
        runner.open({
          ...input,
          ...(resume === undefined ? {} : { operation: "resume", agentId: resume }),
          options: guardedOptions(
            {
              ...input.options,
              mcpServers: servers(input.options.mcpServers, session, next),
            },
            next,
            isPersonaSession(input.threadId),
          ),
        });
      let agent = yield* openWith(initial, mode);
      const send = Effect.fn("CursorPlugins.send")(function* <E>(
        turn: CursorAgentSdk.CursorAgentSdkSendInput<E>,
      ) {
        const session = yield* sessionForThread;
        const next = modeFor(session, yield* AnswerTurnScope);
        // Tool and settings-source restrictions live on the SDK agent, so resume with the new
        // restrictions before a turn changes mode. The agent id still names the same history.
        if (next !== mode || agent.isAlive?.() === false) {
          const agentId = agent.agentId;
          yield* agent.close;
          agent = yield* openWith(session, next, agentId);
          Object.assign(wrapped, agent, { send });
          mode = next;
        }
        const plugins = session?.soloPlugins?.pluginCursor;
        if (hasCompanyEntry(plugins)) {
          const own = yield* cursorOwnCopies(plugins, input.options.local?.cwd);
          recordLaunch(input.threadId, "Cursor", own);
        }
        if (
          mode === "normal" &&
          !Object.keys(plugins ?? {}).length &&
          !Object.keys(initial?.soloPlugins?.pluginCursor ?? {}).length
        ) {
          return yield* agent.send(turn);
        }
        return yield* agent.send({
          ...turn,
          options: {
            ...turn.options,
            mcpServers: servers(turn.options?.mcpServers, session, mode),
          },
        });
      });
      const startFolder = input.options.local?.cwd;
      // Only a company workspace's chat. A personal chat stays as upstream has it, and a chat run
      // outside the workspace sandbox (no workspace flag) loads no file from this machine.
      const instructions = Effect.gen(function* () {
        const session = yield* sessionForThread;
        if (!startFolder || session?.soloPlugins?.companyWorkspace !== true) return undefined;
        // A file that cannot be read must not stop the turn.
        return yield* Effect.promise(() =>
          sentInstructions({
            driver: "cursor",
            startFolder,
            home,
            platform,
            startFolderOnly: isPersonaSession(input.threadId),
          }).catch(() => undefined),
        );
      });
      const wrapped: CursorAgentSdk.CursorAgentSdkSession = { ...agent, instructions, send };
      return wrapped;
    });
    return { ...runner, open };
  }),
);
