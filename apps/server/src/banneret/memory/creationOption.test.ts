import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { McpSchema } from "effect/ai";
import { advertiseMemoryOption, withMemoryOption } from "./creationOption.ts";

type Registration = Parameters<typeof withMemoryOption>[0];

/** The request context a registered tool handler runs in. */
const request = McpSchema.McpRequestContext.of({
  clientId: 1,
  protocolVersion: "2026-07-28",
  clientCapabilities: new McpSchema.ClientCapabilities({}),
});
const call = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provideService(McpSchema.McpRequestContext, request));

const registration = (name: string, seen: unknown[], result: object): Registration =>
  ({
    tool: { name },
    handle: (args: unknown) =>
      Effect.sync(() => {
        seen.push(args);
        return new McpSchema.CallToolResult({
          structuredContent: result,
          content: [{ type: "text", text: JSON.stringify(result) }],
        });
      }),
  }) as unknown as Registration;

it("advertises `memory` on the three tools that make threads, and no others", () => {
  const flat = { type: "object", properties: { message: { type: "string" } } };
  for (const name of ["t3_thread_launch", "delegate_task"])
    expect(advertiseMemoryOption(name, flat)).toMatchObject({
      properties: {
        memory: { type: "array", items: { enum: ["chat", "project", "workspace", "personal"] } },
      },
    });
  const list = { type: "object", properties: { threads: { type: "array", items: flat } } };
  expect(advertiseMemoryOption("create_threads", list)).toMatchObject({
    properties: { threads: { items: { properties: { message: {}, memory: { type: "array" } } } } },
  });
  expect(advertiseMemoryOption("t3_thread_read", flat)).toBe(flat);
});

it.effect("takes `memory` out of the arguments the upstream tool sees", () =>
  Effect.gen(function* () {
    const seen: unknown[] = [];
    const wrapped = withMemoryOption(registration("t3_thread_launch", seen, { threadId: "t1" }));
    yield* call(wrapped.handle({ title: "x", memory: ["chat"] }));
    expect(seen).toEqual([{ title: "x" }]);
    const many: unknown[] = [];
    const creating = withMemoryOption(
      registration("create_threads", many, { threads: [{ threadId: "a" }, { threadId: "b" }] }),
    );
    yield* call(creating.handle({ threads: [{ prompt: "p", memory: [] }, { prompt: "q" }] }));
    expect(many).toEqual([{ threads: [{ prompt: "p" }, { prompt: "q" }] }]);
  }),
);

it.effect("refuses a memory option that is not a list of boxes, before anything is created", () =>
  Effect.gen(function* () {
    const seen: unknown[] = [];
    const wrapped = withMemoryOption(registration("delegate_task", seen, { childThreadId: "c" }));
    for (const memory of ["global", ["everything"], "off", null]) {
      const error = yield* Effect.flip(call(wrapped.handle({ task: "t", memory })));
      expect(error).toMatchObject({ message: expect.stringContaining("list of boxes") });
    }
    expect(seen).toEqual([]);
  }),
);

it.effect("leaves a tool without the option, and a call without it, untouched", () =>
  Effect.gen(function* () {
    const seen: unknown[] = [];
    const other = registration("t3_thread_read", seen, {});
    expect(withMemoryOption(other)).toBe(other);
    const wrapped = withMemoryOption(registration("t3_thread_launch", seen, { threadId: "t1" }));
    const result = yield* call(wrapped.handle({ title: "x" }));
    expect(result).toMatchObject({ structuredContent: { threadId: "t1" } });
    expect(result).not.toHaveProperty("structuredContent.memory");
  }),
);

it.effect("says nothing was granted when the grant cannot run, instead of claiming boxes", () =>
  Effect.gen(function* () {
    const wrapped = withMemoryOption(
      registration("delegate_task", [], { childThreadId: "c1", status: "starting" }),
    );
    const result = (yield* call(wrapped.handle({ task: "t", memory: ["project"] }))) as {
      structuredContent: { memory: unknown };
    };
    expect(result.structuredContent.memory).toEqual({ boxes: [], dropped: ["project"] });
  }),
);
