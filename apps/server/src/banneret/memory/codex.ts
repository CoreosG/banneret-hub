import type { ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import type { CodexAppServerClient } from "effect-codex-app-server/client";
import * as Effect from "effect/Effect";
import { plan } from "./modeLaunch.ts";

export { replayContextEntries } from "./promptHook.ts";

type CodexClient = Pick<CodexAppServerClient["Service"], "request" | "raw">;
type Config = Record<string, string | number | boolean>;

export type CodexResumeParams = Record<string, unknown> & {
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

export function codexMemoryRequests(
  client: CodexClient,
  input: { providerSessionId: ProviderSessionId },
  instanceId: ProviderInstanceId,
) {
  const withMode = Effect.fnUntraced(function* <A, E, R>(
    threadId: ThreadId | null | undefined,
    request: (config: Config) => Effect.Effect<A, E, R>,
  ) {
    if (threadId == null) return yield* request({});
    const { switches, record } = yield* plan({
      threadId,
      instanceId,
      sessionId: input.providerSessionId,
      driver: "codex",
    });
    const config = Object.fromEntries(
      (switches ?? []).flatMap((entry) =>
        entry.kind === "setting" ? [[entry.key, entry.value] as const] : [],
      ),
    );
    return yield* request(config).pipe(Effect.tap(() => record));
  });

  // thread/resume can reattach to a live native thread in the shared app-server.
  const loaded = new Set<string>();
  const remember = (nativeId: string) => Effect.sync(() => loaded.add(nativeId));
  return {
    close: (nativeId: string) => loaded.delete(nativeId),
    start: (thread: ThreadId, params: Parameters<typeof client.request<"thread/start">>[1]) =>
      withMode(thread, (config) => client.request("thread/start", withConfig(params, config))).pipe(
        Effect.tap(({ thread }) => remember(thread.id)),
      ),
    fork: (thread: ThreadId, params: Parameters<typeof client.request<"thread/fork">>[1]) =>
      withMode(thread, (config) => client.request("thread/fork", withConfig(params, config))).pipe(
        Effect.tap(({ thread }) => remember(thread.id)),
      ),
    resume: (
      threadId: string,
      { memoryThread, ...params }: CodexResumeParams,
      appThreadByNativeThread?: ReadonlyMap<string, ThreadId>,
    ) => {
      const fallback = appThreadByNativeThread?.get(threadId);
      return Effect.suspend(() => {
        const request = { threadId, ...params };
        if (loaded.has(request.threadId)) return client.raw.request("thread/resume", request);
        return withMode(memoryThread === undefined ? fallback : memoryThread, (config) =>
          client.raw.request("thread/resume", withConfig(request, config)),
        ).pipe(Effect.tap(() => remember(request.threadId)));
      });
    },
  };
}
