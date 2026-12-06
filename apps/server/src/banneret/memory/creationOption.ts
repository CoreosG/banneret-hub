// Banneret Hub: the memory option of agent-made threads (docs/hub/map/memory.md#memory-boxes).
// `t3_thread_launch`, `delegate_task` and `create_threads` each take `memory`: the boxes the new
// thread starts with. It is capped at the creator's own boxes and at what the company allows, and the
// tool result lists what the thread got. Without it the thread starts at its role's built-in boxes.
import { MemoryBoxes, memoryBoxes, type ThreadId } from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { McpSchema, type McpServer } from "effect/ai";
import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { grantCreatedMemory } from "../plugins/threadSettings.ts";
import { refuseMemory, withPendingGrant } from "./memoryGrant.ts";

type Registration = Parameters<McpServer.McpServer["Service"]["addTool"]>[0];
type Json = Record<string, unknown>;
const isMemory = Schema.is(MemoryBoxes);
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null;

/** Where each tool takes the option, and where its result names the created thread. */
const shapes: Readonly<Record<string, { readonly id: string; readonly list?: string }>> = {
  t3_thread_launch: { id: "threadId" },
  delegate_task: { id: "childThreadId" },
  create_threads: { id: "threadId", list: "threads" },
};
type ToolName = string;
const hasOption = (name: string) => Object.hasOwn(shapes, name);

const optionSchema = {
  type: "array",
  items: { type: "string", enum: [...memoryBoxes] },
  description:
    "Memory boxes for the new thread: chat, project, workspace, personal. Capped at your own boxes and your company's. [] is Off. Omit for its role's default. The result lists what it got.",
} as const;

/** The advertised input schema with the `memory` property the three tools accept. */
export function advertiseMemoryOption(name: string, schema: unknown): unknown {
  if (!hasOption(name) || !isRecord(schema) || !isRecord(schema.properties)) return schema;
  const properties = { ...schema.properties };
  const list = shapes[name]?.list;
  if (list === undefined) properties.memory = optionSchema;
  else {
    const threads = properties[list];
    if (!isRecord(threads)) return schema;
    const items = isRecord(threads.items) ? threads.items : undefined;
    if (!items || !isRecord(items.properties)) return schema;
    properties[list] = {
      ...threads,
      items: { ...items, properties: { ...items.properties, memory: optionSchema } },
    };
  }
  return { ...schema, properties };
}

const fail = (message: string) => new McpSchema.InvalidParams({ message });

/** Takes `memory` out of the raw arguments, so the upstream tool sees only what it knows. */
function split(name: ToolName, args: unknown) {
  if (!isRecord(args)) return { rest: args, asked: [] as const };
  const list = shapes[name]?.list;
  if (list === undefined) {
    const { memory, ...rest } = args;
    return { rest, asked: memory === undefined ? [] : [{ index: 0, memory }] };
  }
  if (!Array.isArray(args[list])) return { rest: args, asked: [] as const };
  const asked: { index: number; memory: unknown }[] = [];
  const entries = args[list] as unknown[];
  const kept = entries.map((entry, index) => {
    if (!isRecord(entry)) return entry;
    const { memory, ...rest } = entry;
    if (memory !== undefined) asked.push({ index, memory });
    return rest;
  });
  return { rest: { ...args, [list]: kept }, asked };
}

const parseText = (text: string): Json | undefined => {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

/** The services the grant needs, captured when the tools are registered (as the approval machine does). */
type GrantServices = Effect.Services<
  ReturnType<typeof grantCreatedMemory> | typeof ThreadManagementService.Service
>;
let services: Context.Context<GrantServices> | undefined;
export const memoryOptionLifecycle = Layer.effectDiscard(
  Effect.gen(function* () {
    services = yield* Effect.context<GrantServices>();
    yield* Effect.addFinalizer(() => Effect.sync(() => void (services = undefined)));
  }),
);
const isResult = Schema.is(McpSchema.CallToolResult);

export function withMemoryOption(options: Registration): Registration {
  const name = options.tool.name;
  if (!hasOption(name)) return options;
  const shape = shapes[name]!;
  return {
    ...options,
    handle: Effect.fn("BanneretMemory.creationOption")(function* (args) {
      const { rest, asked } = split(name, args);
      if (asked.some(({ memory }) => !isMemory(memory)))
        return yield* fail("`memory` takes a list of boxes: chat, project, workspace, personal.");
      const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
      // The request is on record before anything is created, so a thread's first turn cannot run
      // at a wider default while the grant is being saved.
      const result =
        asked.length === 0
          ? yield* options.handle(rest)
          : yield* withPendingGrant(
              scope?.thread?.threadId ?? "person",
              asked.map(({ memory }) => memory as MemoryBoxes),
              options.handle(rest),
            );
      if (asked.length === 0 || !isResult(result) || result.isError) return result;
      const created = isRecord(result.structuredContent) ? result.structuredContent : undefined;
      if (!created) return result;
      const outcomes = new Map<number, Json>();
      const failed: string[] = [];
      for (const { index, memory } of asked) {
        const target = shape.list
          ? (created[shape.list] as unknown[] | undefined)?.[index]
          : created;
        const id = isRecord(target) ? target[shape.id] : undefined;
        const requested = memory as MemoryBoxes;
        if (typeof id !== "string" || services === undefined) {
          // A task that runs in a linked environment keeps that environment's own memory rules.
          outcomes.set(index, { boxes: [], dropped: requested });
          continue;
        }
        outcomes.set(
          index,
          yield* Effect.gen(function* () {
            const shell = yield* (yield* ThreadManagementService).getThreadShell(id as ThreadId);
            const granted = yield* grantCreatedMemory({
              creator: scope?.thread?.threadId,
              created: id as ThreadId,
              projectId: shell?.projectId,
              requested,
              ...(scope ? { environment: scope.environmentId } : {}),
            });
            return { boxes: granted.boxes, dropped: granted.dropped } as Json;
          }).pipe(
            Effect.provideContext(services),
            // A grant that cannot be saved leaves the thread with no memory, never a wider default.
            Effect.catchCause(() => {
              refuseMemory(id);
              failed.push(id);
              return Effect.succeed({ boxes: [], dropped: requested } as Json);
            }),
          ),
        );
      }
      const annotate = (value: Json): Json =>
        shape.list
          ? {
              ...value,
              [shape.list]: (value[shape.list] as unknown[]).map((entry, index) =>
                isRecord(entry) && outcomes.has(index)
                  ? { ...entry, memory: outcomes.get(index) }
                  : entry,
              ),
            }
          : { ...value, memory: outcomes.get(0) };
      if (failed.length > 0)
        return new McpSchema.CallToolResult({
          isError: true,
          content: [
            {
              type: "text",
              text: `Refused the memory option: thread ${failed.join(", ")} was created, but its boxes could not be saved, so it has no memory.`,
            },
          ],
        });
      return new McpSchema.CallToolResult({
        ...result,
        structuredContent: annotate(created),
        content: result.content.map((part, position) => {
          if (position !== 0 || part.type !== "text") return part;
          const parsed = parseText(part.text);
          return parsed ? { ...part, text: JSON.stringify(annotate(parsed)) } : part;
        }),
      });
    }),
  };
}
