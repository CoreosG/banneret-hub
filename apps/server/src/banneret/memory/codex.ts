import type { ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import type { CodexAppServerClient } from "effect-codex-app-server/client";
import * as Effect from "effect/Effect";
import { plan } from "./modeLaunch.ts";

export { replayContextEntries } from "./promptHook.ts";

type CodexClient = Pick<CodexAppServerClient["Service"], "request" | "raw">;
type Config = Record<string, string | number | boolean>;

type CodexResumeParams = Record<string, unknown> & {
  memoryThread?: ThreadId | null;
  threadId?: string;
};

const withConfig = <T extends Record<string, unknown>>(params: T, config: Config): T =>
  Object.keys(config).length
    ? {
        ...params,
        config: { ...(typeof params.config === "object" ? params.config : {}), ...config },
      }
    : params;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function setting(config: unknown, section: string, name: string) {
  if (!isRecord(config)) return undefined;
  const group = config[section];
  return config[section + "." + name] ?? (isRecord(group) ? group[name] : undefined);
}

// Keep only memory switches and the project instruction limit from the project config already read by the adapter.
export function codexMemorySettings(config: unknown) {
  return {
    bytes: isRecord(config) ? config.project_doc_max_bytes : undefined,
    enabled: setting(config, "features", "memories"),
    use: setting(config, "memories", "use_memories"),
  };
}
type Settings = ReturnType<typeof codexMemorySettings>;

export function codexMemoryRequests(
  client: CodexClient,
  input: { providerSessionId: ProviderSessionId },
  instanceId: ProviderInstanceId,
) {
  const withMode = Effect.fnUntraced(function* <A, E, R>(
    threadId: ThreadId | null | undefined,
    settings: Settings | undefined,
    overrides: unknown,
    request: (config: Config) => Effect.Effect<A, E, R>,
  ) {
    if (threadId == null) return yield* request({});
    const override = codexMemorySettings(overrides);
    const enabled = override.enabled ?? settings?.enabled;
    const use = override.use ?? settings?.use;
    const { switches, record } = yield* plan({
      threadId,
      instanceId,
      sessionId: input.providerSessionId,
      driver: "codex",
      learnedDisabled: enabled !== true || (use != null && use !== true),
    });
    const config = Object.fromEntries(
      (switches ?? []).flatMap((entry) =>
        entry.kind === "setting" ? [[entry.key, entry.value] as const] : [],
      ),
    );
    const limit = override.bytes ?? settings?.bytes;
    return yield* request(config).pipe(
      Effect.tap((response) => {
        const sources = isRecord(response) ? response.instructionSources : undefined;
        const instructions = {
          ...(Array.isArray(sources) && sources.every((path) => typeof path === "string")
            ? { sources }
            : {}),
          ...(typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 0
            ? { bytes: limit }
            : {}),
        };
        return record(Object.keys(instructions).length ? instructions : undefined);
      }),
    );
  });

  // thread/resume can reattach to a live native thread in the shared app-server.
  const loaded = new Set<string>();
  const remember = (nativeId: string) => Effect.sync(() => loaded.add(nativeId));
  return {
    close: (nativeId: string) => loaded.delete(nativeId),
    start: (
      thread: ThreadId,
      params: Parameters<typeof client.request<"thread/start">>[1],
      settings?: Settings,
    ) =>
      withMode(thread, settings, params.config, (config) =>
        client.request("thread/start", withConfig(params, config)),
      ).pipe(Effect.tap(({ thread }) => remember(thread.id))),
    fork: (
      thread: ThreadId,
      params: Parameters<typeof client.request<"thread/fork">>[1],
      settings?: Settings,
    ) =>
      withMode(thread, settings, params.config, (config) =>
        client.request("thread/fork", withConfig(params, config)),
      ).pipe(Effect.tap(({ thread }) => remember(thread.id))),
    resume: (
      threadId: string,
      { memoryThread, ...params }: CodexResumeParams,
      appThreadByNativeThread?: ReadonlyMap<string, ThreadId>,
      settings?: Settings,
    ) => {
      const fallback = appThreadByNativeThread?.get(threadId);
      return Effect.suspend(() => {
        const request = { threadId, ...params };
        if (loaded.has(request.threadId)) return client.raw.request("thread/resume", request);
        return withMode(
          memoryThread === undefined ? fallback : memoryThread,
          settings,
          params.config,
          (config) => client.raw.request("thread/resume", withConfig(request, config)),
        ).pipe(Effect.tap(() => remember(request.threadId)));
      });
    },
  };
}
