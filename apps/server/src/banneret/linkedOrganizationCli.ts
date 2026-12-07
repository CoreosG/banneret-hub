import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";
import { UserError } from "effect/cli/CliError";

import { mcpToolSession } from "../mcp/AcpMcpStdioBridge.ts";
import { OrchestratorTool, ThreadMoveTool } from "./agents/threadTools.ts";

const missingCaller = () =>
  new UserError({
    userMessage: "Run this command with the active main orchestrator's MCP session.",
    cause: "An active main orchestrator's MCP credential is required.",
  });
const encodeResult = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const resultSchema = Schema.Struct({
  isError: Schema.optionalKey(Schema.Boolean),
  content: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        text: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  structuredContent: Schema.optionalKey(Schema.Unknown),
});

const callLinked = Effect.fn("BanneretCli.organizeLinkedEnvironment")(function* (
  tool: typeof ThreadMoveTool.name | typeof OrchestratorTool.name,
  args: Readonly<Record<string, unknown>>,
) {
  const endpoint = yield* Config.option(Config.String("T3_ACP_MCP_ENDPOINT"));
  const authorization = yield* Config.option(Config.Redacted("T3_ACP_MCP_AUTHORIZATION"));
  if (Option.isNone(endpoint) || Option.isNone(authorization)) return yield* missingCaller();
  const result = yield* Effect.scoped(
    Effect.gen(function* () {
      const session = yield* mcpToolSession({
        endpoint: endpoint.value,
        authorization: Redacted.value(authorization.value),
        clientName: "banneret-cli",
      });
      return yield* session.call(tool, args);
    }),
  ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(resultSchema)));
  if (result.isError || result.structuredContent === undefined) {
    return yield* new UserError({
      userMessage:
        result.content?.find((part) => part.type === "text")?.text ??
        "The Hub refused the request.",
      cause: "Linked organization refused.",
    });
  }
  yield* Console.log(yield* encodeResult(result.structuredContent));
});

const namedTarget = {
  threadId: Argument.String("thread"),
  environmentId: Flag.String("environment").pipe(Flag.withDescription("Linked environment id.")),
};

export const linkedMoveCommand = Command.make("move", {
  ...namedTarget,
  projectId: Flag.String("project").pipe(
    Flag.optional,
    Flag.withDescription("Project id. Omit for No project."),
  ),
}).pipe(
  Command.withDescription("Move a thread on a confirmed linked environment."),
  Command.withHandler(({ threadId, projectId, environmentId }) =>
    callLinked(ThreadMoveTool.name, {
      action: "move",
      threadId,
      projectId: Option.getOrNull(projectId),
      environmentId,
    }),
  ),
);

const projectTarget = {
  ...namedTarget,
  projectId: Flag.String("project").pipe(Flag.withDescription("Project id.")),
};

const setProject = Command.make("set", {
  ...projectTarget,
  replace: Flag.Literals("replace", ["keep"]).pipe(Flag.optional),
}).pipe(
  Command.withDescription("Designate the project orchestrator on a confirmed linked environment."),
  Command.withHandler(({ threadId, projectId, environmentId, replace }) =>
    callLinked(OrchestratorTool.name, {
      action: "set",
      threadId,
      projectId,
      environmentId,
      ...(Option.isSome(replace) ? { replace: replace.value } : {}),
    }),
  ),
);

const clearProject = Command.make("clear", projectTarget).pipe(
  Command.withDescription("Clear a project orchestrator on a confirmed linked environment."),
  Command.withHandler((target) =>
    callLinked(OrchestratorTool.name, { ...target, action: "clear" }),
  ),
);

export const linkedOrchestratorCommand = Command.make("orchestrator").pipe(
  Command.withSubcommands([setProject, clearProject]),
);
