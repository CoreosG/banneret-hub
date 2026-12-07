import { OUTSIDE_READ_TOOL, OUTSIDE_SANDBOX_POLICY } from "./OutsideThread.ts";
import type { ClaudeAgentSdkQueryOptions } from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import {
  EMPTY_MCP_PROVIDER_SESSION_TOOLS,
  type McpProviderSessionConfig,
} from "@t3tools/provider-core/server/mcpSession";

function outsideMcpSession(session: McpProviderSessionConfig | undefined, outside: boolean) {
  return outside && session
    ? {
        ...session,
        soloPlugins: {},
        tools: EMPTY_MCP_PROVIDER_SESSION_TOOLS,
        browserToolsAvailable: false,
      }
    : session;
}

export function outsideClaude(sandboxPolicy: unknown) {
  const outside = sandboxPolicy === OUTSIDE_SANDBOX_POLICY;
  return {
    session: (session: McpProviderSessionConfig | undefined) => outsideMcpSession(session, outside),
    options: (options: ClaudeAgentSdkQueryOptions) => restrictOutsideClaude(options, outside),
  };
}

export function restrictOutsideClaude(
  options: ClaudeAgentSdkQueryOptions,
  outside: boolean,
): ClaudeAgentSdkQueryOptions {
  if (!outside) return options;
  const hubName = "t3-code";
  const hub = options.mcpServers?.[hubName];
  const canUseTool: NonNullable<ClaudeAgentSdkQueryOptions["canUseTool"]> = async (...args) => {
    const decision = await options.canUseTool?.(...args);
    if (!decision) return { behavior: "deny", message: "Outside changes require approval." };
    if (decision.behavior !== "allow") return decision;
    // Keep an approval for this invocation only.
    const { updatedPermissions: _permissions, ...once } = decision;
    return once;
  };
  // Build from the provider's selected model, transport and local sign-in.
  // Leave native tools, user settings, MCP plugins, hooks, and CLI flags out.
  return {
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    model: options.model,
    ...(options.resume === undefined
      ? { sessionId: options.sessionId }
      : { resume: options.resume }),
    ...(options.resumeSessionAt === undefined ? {} : { resumeSessionAt: options.resumeSessionAt }),
    ...(options.pathToClaudeCodeExecutable === undefined
      ? {}
      : { pathToClaudeCodeExecutable: options.pathToClaudeCodeExecutable }),
    ...(hub === undefined ? {} : { mcpServers: { [hubName]: hub } }),
    allowedTools: [
      `mcp__${hubName}__${OUTSIDE_READ_TOOL}`,
      `mcp__${hubName}__banneret_lease_check`,
    ],
    canUseTool,
    ...(options.onUserDialog === undefined ? {} : { onUserDialog: options.onUserDialog }),
    tools: [],
    permissionMode: "default",
    settingSources: [],
    strictMcpConfig: true,
    systemPrompt:
      "Use the Banneret sandbox tools to work in the sandbox. The local working folder is empty.",
  };
}
