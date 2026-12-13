import { knownDispatch, sensitiveAction } from "../sensitiveActions.ts";
import { toolAsksFirst } from "../workspacePolicy.ts";
import { usesOwnerAnswerPolicy } from "../chat/turnPolicy.ts";
import { Features, unavailableMessage } from "../Features.ts";
import { activeRun, answeringAsk } from "../chat/AnswerTurn.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { pluginOffer, pluginResourceAvailable, pluginToolAvailable } from "./features.ts";
import * as Sse from "effect/encoding/Sse";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { PreviewAgentActivity } from "../../preview/PreviewAgentActivity.ts";
import { approvalMachine } from "./approvals.ts";
import { forward, storedTransport } from "./transport.ts";
import { memoryEnabled, isPluginMemoryTool } from "../memory/settings.ts";
import { catalog, rpcResponse } from "./catalog.ts";
import { rememberPluginTools } from "./threadSettings.ts";
import {
  classify,
  levelFor,
  pluginSource,
  parkedMessage,
  denied,
  allows,
  type ListedTool,
} from "./levels.ts";
import { skillReply } from "./skills.ts";
import * as Layer from "effect/Layer";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { McpSessionRegistry } from "../../mcp/McpSessionRegistry.ts";
import { threadPlugins } from "./session.ts";
import { isPersonTool, offeredToThread } from "../sources/filters.ts";
import { sourceGate } from "../sources/proxyGate.ts";
import { signInRoute } from "../sources/oauth.ts";

const decodeEnvelope = Schema.decodeUnknownOption(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    id: Schema.optionalKey(Schema.Union([Schema.Finite, Schema.String])),
    method: Schema.String,
    params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  }),
);
const encodeEnvelope = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const initializeReply = Effect.fn("ThreadTools.initializeReply")(function* (
  response: Response,
  id: string | number | undefined,
) {
  if (!response.ok || !response.headers.get("content-type")?.startsWith("application/json"))
    return HttpServerResponse.fromWeb(response);
  const rpc = yield* Effect.tryPromise({
    try: () => rpcResponse(response.clone(), id),
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));
  if (!rpc?.result?.capabilities) return HttpServerResponse.fromWeb(response);
  const { capabilities } = rpc.result;
  const headers = new Headers(response.headers);
  headers.delete("content-type");
  yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve()).pipe(Effect.ignore);
  return HttpServerResponse.jsonUnsafe(
    {
      ...rpc,
      result: {
        ...rpc.result,
        capabilities: {
          ...capabilities,
          tools: { ...capabilities.tools, listChanged: true },
          ...(capabilities.resources && {
            resources: { ...capabilities.resources, listChanged: true },
          }),
        },
      },
    },
    { headers },
  );
});

const proxy = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = request.headers.authorization;
  if (request.headers.origin || !auth?.startsWith("Bearer "))
    return HttpServerResponse.empty({ status: 403 });
  const invocation = yield* (yield* McpSessionRegistry).resolve(auth.slice(7));
  if (!invocation) return HttpServerResponse.empty({ status: 401 });
  const source = (yield* HttpRouter.params).source;
  const workspace = yield* threadPlugins(invocation.thread.threadId, invocation.environmentId);
  if (workspace && !workspace.available) {
    if (request.method !== "POST")
      return HttpServerResponse.text(unavailableMessage, { status: 403 });
    const envelope = yield* request.json.pipe(
      Effect.map(decodeEnvelope),
      Effect.orElseSucceed(Option.none),
    );
    const rpc = Option.getOrUndefined(envelope);
    if (rpc?.id === undefined) return HttpServerResponse.empty({ status: 202 });
    return HttpServerResponse.jsonUnsafe({
      jsonrpc: "2.0",
      id: rpc.id,
      ...(rpc.method === "tools/list"
        ? { result: { tools: [] } }
        : { error: { code: -32602, message: unavailableMessage } }),
    });
  }
  const plugin = workspace?.plugins.find((p) => p.manifest.source === source);
  if (!workspace || !plugin) return HttpServerResponse.empty({ status: 404 });
  const company = plugin.company;
  if (request.headers["x-banneret-grant"] !== company?.revision)
    return HttpServerResponse.empty({ status: 404 });
  const lookupGate = plugin.company
    ? sourceGate(plugin, invocation.thread.threadId)
    : Effect.undefined;
  let gate: Effect.Success<typeof lookupGate>;
  const currentWorkspace = threadPlugins(invocation.thread.threadId, invocation.environmentId);
  const featureAvailable = Effect.fn("ThreadTools.featureAvailable")(function* (name: string) {
    const current = yield* currentWorkspace;
    const offered = current?.plugins.find(
      (entry) =>
        entry.manifest.source === source &&
        entry.endpoint === plugin.endpoint &&
        entry.company?.revision === company?.revision,
    );
    return offered !== undefined && (yield* pluginToolAvailable(name, offered, current?.owner));
  });
  const web = yield* HttpServerRequest.toWeb(request);
  let method: string | undefined;
  let requestId: string | number | undefined;
  /** A JSON-RPC error in words; a notification has no reply to carry it. */
  let unavailable = (_message: string) => HttpServerResponse.empty({ status: 405 });
  let body: string | undefined;
  if (request.method === "POST") {
    const data = yield* Effect.promise(() =>
      web
        .clone()
        .json()
        .catch(() => null),
    );
    body = encodeEnvelope(data);
    const rpc = Option.getOrUndefined(decodeEnvelope(data));
    const reply = (payload: object) =>
      HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id: rpc?.id ?? null, ...payload });
    const refuse = (message: string) => reply({ error: { code: -32602, message } });
    if (!rpc) return refuse("Expected one MCP request.");
    method = rpc.method;
    requestId = rpc.id;
    unavailable = (message) =>
      rpc.id === undefined ? HttpServerResponse.empty({ status: 202 }) : refuse(message);
    if (
      company?.managed &&
      !company.owns.length &&
      !["initialize", "notifications/initialized", "ping", "tools/list", "tools/call"].includes(
        method,
      )
    ) {
      if (method === "resources/list") return reply({ result: { resources: [] } });
      if (method === "resources/templates/list")
        return reply({ result: { resourceTemplates: [] } });
      if (method === "prompts/list") return reply({ result: { prompts: [] } });
      return refuse(unavailableMessage);
    }
    const target = rpc.params?.name;
    if (
      rpc.method === "tools/call" &&
      typeof target === "string" &&
      !(yield* featureAvailable(target))
    )
      return refuse(unavailableMessage);
    if (
      [
        "resources/list",
        "resources/templates/list",
        "resources/read",
        "resources/subscribe",
      ].includes(method) &&
      !(yield* pluginResourceAvailable(plugin, workspace.owner))
    ) {
      if (method === "resources/list") return reply({ result: { resources: [] } });
      if (method === "resources/templates/list")
        return reply({ result: { resourceTemplates: [] } });
      return refuse(unavailableMessage);
    }
    gate = yield* lookupGate;
    const notice = gate?.closed();
    if (notice) return unavailable(notice);
    const thread = invocation.thread.threadId;
    const key = pluginSource(plugin.manifest.source);
    const isAnswering = Effect.gen(function* () {
      const run = yield* activeRun(yield* ThreadManagementService, thread);
      return run && answeringAsk(run.userMessageId) ? run.userMessageId : undefined;
    });
    const level = () => levelFor(thread, key);
    // Only a Solo plugin's token is here. A company source's requests go through the gate.
    const soloToken = plugin.company ? "" : plugin.token;
    const listing = (id: string | number | undefined, params: object) =>
      Effect.tryPromise({
        try: async (signal) =>
          catalog(
            await forward(
              web,
              plugin.endpoint,
              soloToken,
              signal,
              encodeEnvelope({ jsonrpc: "2.0", id, method: "tools/list", params }),
            ),
            id,
          ),
        catch: () => "Plugin catalog unavailable" as const,
      });
    // The memory switch is for Banneret's memory. A company's own memory is not Banneret's.
    const isMemoryTool = (name: string) =>
      !company && isPluginMemoryTool(name, plugin.manifest.toolPrefix);
    const shows = (name: string) =>
      !isPersonTool(name) && (!company || offeredToThread(name, company));
    const fixedSensitive = (name: string, args: unknown) =>
      knownDispatch("mcp", name) && sensitiveAction({ surface: "mcp", name, args });
    if (rpc.method === "tools/list") {
      let page;
      if (gate) {
        const listed = yield* gate.list(web);
        if (!listed.tools) return unavailable(listed.message);
        page = listed;
      } else {
        page = yield* listing(rpc.id, rpc.params ?? {});
        if (!page.tools) return reply({ error: page.error });
      }
      const current = yield* level();
      const showMemory =
        !page.tools.some((tool) => isMemoryTool(tool.name)) || (yield* memoryEnabled);
      const answering = yield* isAnswering;
      const readOnly = answering && !(yield* usesOwnerAnswerPolicy(thread, answering));
      const availableTools = yield* Effect.filter(page.tools, (tool) =>
        pluginToolAvailable(tool.name, plugin, workspace.owner),
      );
      // The settings popover lists the write tools of each plugin it has seen.
      rememberPluginTools(
        key,
        availableTools.flatMap((tool) => {
          const kind = fixedSensitive(tool.name, {})
            ? "sensitive"
            : classify(tool, plugin.manifest.toolPrefix);
          return shows(tool.name) && kind !== "read"
            ? [{ name: tool.name, sensitive: kind === "sensitive" }]
            : [];
        }),
      );
      return reply({
        result: {
          ...page.result,
          tools: availableTools.filter(
            (tool) =>
              shows(tool.name) &&
              (showMemory || !isMemoryTool(tool.name)) &&
              (fixedSensitive(tool.name, {})
                ? current === "read_write" && !readOnly
                : allows(current, tool, plugin.manifest.toolPrefix) &&
                  (!readOnly ||
                    (tool.annotations?.readOnlyHint === true &&
                      !tool.annotations.destructiveHint))),
          ),
        },
      });
    }
    if (rpc.method === "tools/call") {
      const name = rpc.params?.name;
      if (typeof name !== "string") return refuse("Missing tool name.");
      const sensitive = fixedSensitive(name, rpc.params?.arguments);
      if (!(yield* featureAvailable(name))) return refuse(unavailableMessage);
      if (!shows(name))
        return refuse(
          isPersonTool(name)
            ? name + " is for a person only. An agent cannot call it."
            : name + " is not offered here. " + plugin.manifest.description + " does not own it.",
        );
      if (isMemoryTool(name) && !(yield* memoryEnabled))
        return refuse("Banneret memory is off on this machine.");
      const activity = yield* PreviewAgentActivity;
      if (!(yield* activity.active(thread))) return refuse(parkedMessage);
      const initial = yield* level();
      if (initial === "none" || (sensitive && initial !== "read_write"))
        return refuse(denied(name, plugin.manifest.source, initial));
      let listed: ListedTool | undefined;
      const seen = new Set<string>();
      let cursor: string | undefined;
      if (gate) {
        const all = yield* gate.list(web);
        if (!all.tools) return unavailable(all.message);
        const withheld = all.withheld(name);
        if (withheld) return refuse(withheld);
        listed = all.tools.find((t) => t.name === name);
      } else
        do {
          const id = yield* (yield* SecureRandom.SecureRandom).uuidV4();
          const page = yield* listing(id, cursor ? { cursor } : {});
          listed = page.tools?.find((t) => t.name === name);
          if (listed) break;
          cursor = page.cursor;
          if (!cursor || seen.has(cursor) || seen.size >= 100) break;
          seen.add(cursor);
        } while (true);
      if (!listed || !allows(initial, listed, plugin.manifest.toolPrefix))
        return refuse(denied(name, plugin.manifest.source, initial));
      const kind = sensitive ? "sensitive" : classify(listed, plugin.manifest.toolPrefix);
      const asksFirst = yield* toolAsksFirst(
        { server: plugin.manifest.source, tool: name, surface: "plugin" },
        { environmentId: invocation.environmentId, threadId: thread },
      );
      if (
        asksFirst ||
        kind !== "read" ||
        (listed.annotations?.readOnlyHint !== true && (yield* isAnswering))
      ) {
        const machine = yield* approvalMachine(invocation.environmentId);
        const result = yield* machine.submit(
          invocation,
          key,
          name,
          rpc.params?.arguments,
          kind === "sensitive",
          storedTransport(web, plugin.endpoint, body!, company?.revision),
          kind === "read",
        );
        return reply({ result });
      }
      const permission = Effect.fn("ThreadTools.readPermission")(function* (tool: ListedTool) {
        if (!(yield* featureAvailable(tool.name))) return unavailableMessage;
        const current = yield* level();
        if (!(yield* activity.active(thread))) return parkedMessage;
        if (current === "none" || classify(tool, plugin.manifest.toolPrefix) !== "read")
          return denied(tool.name, plugin.manifest.source, current);
      });
      // Local skills fill in for a Solo plugin only. A company's skills are what its server says.
      const result =
        !plugin.company && plugin.manifest.capabilities.includes("skills")
          ? yield* skillReply(web, plugin, invocation.thread, permission)
          : undefined;
      const reason = yield* permission(listed);
      if (reason) return refuse(reason);
      if (result) return result;
    }
  } else {
    gate = yield* lookupGate;
    if (gate?.closed()) return HttpServerResponse.empty({ status: 405 });
  }
  if (request.method === "GET" && request.headers.accept?.includes("text/event-stream")) {
    const features = yield* Features;
    const local = features.changes.pipe(
      Stream.mapEffect(() => pluginOffer(plugin, workspace.owner)),
      Stream.changes,
      Stream.zipWithIndex,
      Stream.flatMap(([, index]) =>
        index === 0
          ? Stream.make(": connected\n\n")
          : Stream.make("tools", "resources").pipe(
              Stream.map((kind) =>
                Sse.encoder.write({
                  _tag: "Event",
                  event: "message",
                  id: undefined,
                  data: JSON.stringify({
                    jsonrpc: "2.0",
                    method: `notifications/${kind}/list_changed`,
                  }),
                }),
              ),
            ),
      ),
    );
    const upstream = gate
      ? (yield* gate.send(web)).response
      : plugin.company
        ? undefined
        : yield* Effect.tryPromise({
            try: (signal) => forward(web, plugin.endpoint, plugin.token, signal),
            catch: () => undefined,
          }).pipe(Effect.orElseSucceed(() => undefined));
    const stream =
      upstream?.body && upstream.headers.get("content-type")?.startsWith("text/event-stream")
        ? Stream.merge(
            local,
            Stream.fromReadableStream({
              evaluate: () => upstream.body!,
              onError: () => undefined,
            }).pipe(
              Stream.decodeText,
              Stream.pipeThroughChannel(Sse.decode()),
              Stream.catch(() => Stream.empty),
              Stream.pipeThroughChannel(Sse.encode()),
            ),
          )
        : local;
    if (upstream?.body && !upstream.headers.get("content-type")?.startsWith("text/event-stream"))
      yield* Effect.promise(() => upstream.body!.cancel()).pipe(Effect.ignore);
    return HttpServerResponse.stream(stream.pipe(Stream.encodeText), {
      contentType: "text/event-stream",
      headers: { "cache-control": "no-cache" },
    });
  }
  if (gate) {
    const sent =
      method === "initialize" ? yield* gate.initialize(web, body!) : yield* gate.send(web, body);
    if (!sent.response) return unavailable(sent.message);
    return method === "initialize"
      ? yield* initializeReply(sent.response, requestId)
      : HttpServerResponse.fromWeb(sent.response);
  }
  const token = plugin.company ? "" : plugin.token;
  const response = yield* Effect.tryPromise({
    try: (signal) => forward(web, plugin.endpoint, token, signal, body),
    catch: () => "Plugin unavailable" as const,
  });
  return method === "initialize"
    ? yield* initializeReply(response, requestId)
    : HttpServerResponse.fromWeb(response);
}).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 502 })));

const proxyRoute = HttpRouter.add("*", "/banneret/plugins/:source", proxy).pipe(
  HttpRouter.provideRequest(
    Layer.mergeAll(
      Layer.effect(ProjectionStore.ProjectionStoreV2, ProjectionStore.ProjectionStoreV2),
      Layer.effect(ThreadManagementService, ThreadManagementService),
      Layer.effect(PreviewAgentActivity, PreviewAgentActivity),
    ),
  ),
);
export const pluginRoute = Layer.merge(proxyRoute, signInRoute);
