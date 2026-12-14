import { codexMemoryRequests, codexMemorySettings } from "./codex.ts";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import type { CodexAppServerClient } from "effect-codex-app-server/client";
import * as Effect from "effect/Effect";
import {
  claudeMemoryLaunch,
  installMemoryMode,
  allowsLearnedRules,
  memoryLaunchSwitch,
  observedMemoryMode,
  sessionInstructions,
} from "./modeLaunch.ts";

const thread = ThreadId.make("builder");
const otherThread = ThreadId.make("other-workspace");
const session = ProviderSessionId.make("first");
const instance = ProviderInstanceId.make("provider");

it.effect("only changes Claude's child launch settings for an eligible workspace", () =>
  Effect.gen(function* () {
    let banneretOnly = false;
    yield* installMemoryMode(({ threadId }) =>
      Effect.succeed(banneretOnly && thread === threadId ? "banneret_only" : "layered"),
    );
    const options = {
      env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0", CLAUDE_CONFIG_DIR: "/fake/claude" },
      settings: {
        autoMemoryEnabled: true,
        env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0", KEEP: "1" },
      },
      settingSources: ["user", "project", "local"],
    };
    const adapter = { instanceId: instance };
    const first = yield* claudeMemoryLaunch(thread, adapter, { providerSessionId: session });
    yield* first.record;
    banneretOnly = true;
    expect(first.options(options)).toBe(options);
    expect(observedMemoryMode(thread, instance)?.mode).toBe("layered");

    const next = yield* claudeMemoryLaunch(thread, adapter, {
      providerSessionId: ProviderSessionId.make("next"),
    });
    expect(next.options(options)).toEqual({
      ...options,
      env: { ...options.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
      settings: {
        autoMemoryEnabled: false,
        env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", KEEP: "1" },
      },
    });
    expect(options.settings.autoMemoryEnabled).toBe(true);
    yield* next.record;
    expect(observedMemoryMode(thread, instance)?.mode).toBe("unconfirmed");
    const layered = yield* claudeMemoryLaunch(otherThread, adapter, { providerSessionId: session });
    expect(layered.options(options)).toBe(options);
  }),
);

it.effect(
  "overrides Codex read and write settings at start, resume and fork on one shared client",
  () =>
    Effect.gen(function* () {
      yield* installMemoryMode(({ threadId }) =>
        Effect.succeed(threadId === thread ? "banneret_only" : "layered"),
      );
      const requests: { method: string; args: Record<string, unknown> }[] = [];
      const request = (method: string, args: Record<string, unknown>) =>
        Effect.sync(() => {
          requests.push({ method, args });
          return { thread: { id: `test-${requests.length}` } };
        });
      const client = {
        request,
        raw: { request },
      } as unknown as CodexAppServerClient["Service"];
      const memory = codexMemoryRequests(client, { providerSessionId: session }, instance);
      const config = { "memories.use_memories": true, "unrelated.setting": true };
      yield* memory.start(thread, { config });
      yield* memory.start(otherThread, { config });
      yield* memory.resume("native", { memoryThread: thread, config });
      yield* memory.fork(thread, { threadId: "native", config });
      expect(requests.map(({ method, args }) => [method, args.config])).toEqual([
        [
          "thread/start",
          { ...config, "memories.use_memories": false, "memories.generate_memories": false },
        ],
        ["thread/start", config],
        [
          "thread/resume",
          { ...config, "memories.use_memories": false, "memories.generate_memories": false },
        ],
        [
          "thread/fork",
          { ...config, "memories.use_memories": false, "memories.generate_memories": false },
        ],
      ]);
      expect(requests[2]?.args).not.toHaveProperty("memoryThread");
      expect(observedMemoryMode(thread, instance)).toEqual({
        sessionId: session,
        mode: "unconfirmed",
        reason: null,
      });
      expect(observedMemoryMode(otherThread, instance)?.mode).toBe("layered");
      yield* memory.resume("test-2", { memoryThread: thread, config });
      expect(requests.at(-1)?.args.config).toEqual(config);
      memory.close("test-2");
      yield* memory.resume("test-2", { memoryThread: thread, config });
      expect(requests.at(-1)?.args.config).toMatchObject({ "memories.use_memories": false });
    }),
);

it.effect("Layered Codex only holds learned notes when the session configuration uses them", () =>
  Effect.gen(function* () {
    yield* installMemoryMode(() => Effect.succeed("layered"));
    const read = () => Effect.succeed({ thread: { id: "native" } });
    const client = {
      request: read,
      raw: { request: read },
    } as unknown as CodexAppServerClient["Service"];
    const memory = codexMemoryRequests(client, { providerSessionId: session }, instance);
    const allowed = () => allowsLearnedRules(thread, instance, session);
    const on = codexMemorySettings({ features: { memories: true } });
    yield* memory.start(
      thread,
      {},
      codexMemorySettings({ features: { memories: false }, memories: { use_memories: true } }),
    );
    expect(allowed()).toBe(false);
    yield* memory.fork(thread, { threadId: "old" }, on);
    expect(allowed()).toBe(true);
    yield* memory.resume(
      "other",
      { memoryThread: thread },
      undefined,
      codexMemorySettings({ features: { memories: true }, memories: { use_memories: false } }),
    );
    expect(allowed()).toBe(false);
    yield* memory.start(thread, { config: { "memories.use_memories": false } }, on);
    expect(allowed()).toBe(false);
    yield* memory.start(thread, {});
    expect(allowed()).toBe(false);
    expect(observedMemoryMode(thread, instance)?.mode).toBe("layered");
  }),
);

it("uses no provider memory override where the adapter has no verified switch", () => {
  for (const driver of [
    "cursor",
    "opencode",
    "antigravity",
    "grok",
    "kiro",
    "pi",
    "muse",
    "fx",
    "acp",
    "acpRegistry",
    "replay",
  ])
    expect(memoryLaunchSwitch(driver)).toBeUndefined();
});

it.effect("requires a matching Layered launch to read learned rules after receipt eviction", () =>
  Effect.gen(function* () {
    yield* installMemoryMode(() => Effect.succeed("layered"));
    const start = (threadId: ThreadId) =>
      claudeMemoryLaunch(
        threadId,
        { instanceId: instance },
        {
          providerSessionId: session,
        },
      );
    expect(allowsLearnedRules(thread, instance, session)).toBe(false);
    yield* (yield* start(thread)).record;
    expect(allowsLearnedRules(thread, instance, session)).toBe(true);
    expect(allowsLearnedRules(thread, instance, ProviderSessionId.make("other"))).toBe(false);
    for (let n = 0; n < 4096; n++) yield* (yield* start(ThreadId.make(`thread-${n}`))).record;
    expect(allowsLearnedRules(thread, instance, session)).toBe(false);
  }),
);

it.effect("keeps notes when a layered Claude launch has learned memory off", () =>
  Effect.gen(function* () {
    yield* installMemoryMode(() => Effect.succeed("layered"));
    for (const disabled of [true, false]) {
      const launch = yield* claudeMemoryLaunch(
        thread,
        { instanceId: instance },
        { providerSessionId: session },
        Effect.succeed(disabled),
      );
      yield* launch.record;
      expect(observedMemoryMode(thread, instance)?.mode).toBe("layered");
      expect(allowsLearnedRules(thread, instance, session)).toBe(!disabled);
    }
  }),
);

it.effect("records only the active Codex session's sources and byte limit after launch", () =>
  Effect.gen(function* () {
    yield* installMemoryMode(() => Effect.succeed("layered"));
    const read = () =>
      Effect.succeed({ thread: { id: "n" }, instructionSources: ["/project/AGENTS.md"] });
    const memory = codexMemoryRequests(
      { request: read, raw: { request: read } } as unknown as CodexAppServerClient["Service"],
      { providerSessionId: session },
      instance,
    );
    const settings = codexMemorySettings({ project_doc_max_bytes: 60 });
    yield* memory.start(thread, {}, settings);
    expect(sessionInstructions(thread, instance, session)).toEqual({
      bytes: 60,
      sources: ["/project/AGENTS.md"],
    });
    expect(sessionInstructions(thread, instance, ProviderSessionId.make("old"))).toBeUndefined();
    yield* memory.fork(thread, { threadId: "old", config: { project_doc_max_bytes: 0 } }, settings);
    expect(sessionInstructions(thread, instance, session)?.bytes).toBe(0);
    yield* memory.resume("another", { memoryThread: thread }, undefined, settings);
    expect(sessionInstructions(thread, instance, session)?.bytes).toBe(60);
  }),
);
