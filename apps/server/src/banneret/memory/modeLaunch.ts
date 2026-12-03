import type { ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import type { CodexAppServerClient } from "effect-codex-app-server/client";
import * as Effect from "effect/Effect";
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";

export function memoryLaunchSwitch(driver: string) {
  if (driver !== "claudeAgent" && driver !== "codex") return undefined;
  const setting = builtInProfileData.find(({ id }) => id === driver)?.memory.offAtLaunch;
  return setting && "value" in setting && setting.value.possible ? setting.value.apply : undefined;
}

export type LaunchMode = "layered" | "unconfirmed" | "unavailable";
type Choice = "layered" | "banneret_only" | { unavailable: string };
type Target = {
  threadId: ThreadId;
  driver: string;
  instanceId: ProviderInstanceId;
  sessionId: ProviderSessionId;
};

type Resolve = (target: Target) => Effect.Effect<Choice>;
let resolve: Resolve | undefined;
const launches = new Map<
  string,
  { sessionId: ProviderSessionId; mode: LaunchMode; reason: string | null }
>();
const key = (thread: ThreadId, instance: ProviderInstanceId) => JSON.stringify([thread, instance]);

export const installMemoryMode = (choose: Resolve) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      launches.clear();
      resolve = choose;
    }),
    () =>
      Effect.sync(() => {
        if (resolve !== choose) return;
        launches.clear();
        resolve = undefined;
      }),
  );

export const observedMemoryMode = (thread: ThreadId, instance: ProviderInstanceId) =>
  launches.get(key(thread, instance));

export function allowsLearnedRules(
  thread: ThreadId,
  instance: ProviderInstanceId,
  session: ProviderSessionId | null,
) {
  const receipt = observedMemoryMode(thread, instance);
  return receipt?.sessionId === session && receipt.mode === "layered";
}

const plan = Effect.fn("MemoryMode.launch")(function* (target: Target) {
  if (!resolve) return { switches: undefined, record: Effect.void };
  const choice = yield* resolve(target);
  const switches = choice === "banneret_only" ? memoryLaunchSwitch(target.driver) : undefined;
  const mode = switches ? "unconfirmed" : choice === "layered" ? "layered" : "unavailable";
  // A launch receipt records the override, not the provider's effective settings.
  const record = Effect.sync(() => {
    const id = key(target.threadId, target.instanceId);
    launches.delete(id);
    launches.set(id, {
      sessionId: target.sessionId,
      mode,
      reason: typeof choice === "object" ? choice.unavailable : null,
    });
    if (launches.size > 4096) launches.delete(launches.keys().next().value!);
  });
  return { switches, record };
});

export const claudeMemoryLaunch = Effect.fn("MemoryMode.claude")(function* (
  threadId: ThreadId,
  adapter: { instanceId: ProviderInstanceId },
  input: { providerSessionId: ProviderSessionId },
) {
  const { switches, record } = yield* plan({
    threadId,
    instanceId: adapter.instanceId,
    sessionId: input.providerSessionId,
    driver: "claudeAgent",
  });
  return {
    record,
    options: <T extends { env?: NodeJS.ProcessEnv; settings?: unknown }>(options: T): T => {
      if (!switches) return options;
      const settings = options.settings;
      const inline = settings && typeof settings === "object" ? settings : undefined;
      const settingsEnv = inline && "env" in inline ? inline.env : undefined;
      const env = Object.fromEntries(
        switches.flatMap((entry) =>
          entry.kind === "env" ? [[entry.name, entry.value] as const] : [],
        ),
      );
      const flags = Object.fromEntries(
        switches.flatMap((entry) =>
          entry.kind === "setting" ? [[entry.key, entry.value] as const] : [],
        ),
      );
      return {
        ...options,
        env: { ...options.env, ...env },
        settings:
          typeof settings === "string"
            ? settings
            : {
                ...inline,
                ...flags,
                env: { ...(typeof settingsEnv === "object" ? settingsEnv : undefined), ...env },
              },
      };
    },
  };
});

type CodexClient = Pick<CodexAppServerClient["Service"], "request" | "raw">;
type Config = Record<string, string | number | boolean>;

type CodexResumeParams = Record<string, unknown> & { memoryThread?: ThreadId | null };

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
      fallback: ThreadId | undefined,
      { memoryThread = fallback, ...params }: CodexResumeParams & { threadId: string },
    ) =>
      Effect.suspend(() => {
        if (loaded.has(params.threadId)) return client.raw.request("thread/resume", params);
        return withMode(memoryThread, (config) =>
          client.raw.request("thread/resume", withConfig(params, config)),
        ).pipe(Effect.tap(() => remember(params.threadId)));
      }),
  };
}
