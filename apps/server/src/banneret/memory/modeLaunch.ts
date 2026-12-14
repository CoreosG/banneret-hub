import type { ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";

export function memoryLaunchSwitch(driver: string) {
  if (driver !== "claudeAgent" && driver !== "codex") return undefined;
  const setting = builtInProfileData.find(({ id }) => id === driver)?.memory.offAtLaunch;
  return setting && "value" in setting && setting.value.possible ? setting.value.apply : undefined;
}

export type LaunchMode = "layered" | "unconfirmed" | "unavailable";
export type CodexInstructions = { sources?: readonly string[]; bytes?: number };
type Choice = "layered" | "banneret_only" | { unavailable: string };
type Target = {
  threadId: ThreadId;
  driver: string;
  learnedDisabled?: boolean;
  instanceId: ProviderInstanceId;
  sessionId: ProviderSessionId;
};

type Resolve = (target: Target) => Effect.Effect<Choice>;
let resolve: Resolve | undefined;
const launches = new Map<
  string,
  {
    sessionId: ProviderSessionId;
    instructions?: CodexInstructions;
    mode: LaunchMode;
    reason: string | null;
    learnedDisabled?: boolean;
  }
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

export function sessionInstructions(
  thread: ThreadId,
  instance: ProviderInstanceId,
  session: ProviderSessionId | null,
) {
  const receipt = observedMemoryMode(thread, instance);
  return receipt?.sessionId === session ? receipt?.instructions : undefined;
}

export function allowsLearnedRules(
  thread: ThreadId,
  instance: ProviderInstanceId,
  session: ProviderSessionId | null,
) {
  const receipt = observedMemoryMode(thread, instance);
  return (
    !!receipt &&
    receipt.sessionId === session &&
    receipt.mode === "layered" &&
    !receipt.learnedDisabled
  );
}

export const plan = Effect.fn("MemoryMode.launch")(function* (
  target: Target,
  checkDisabled?: Effect.Effect<boolean>,
) {
  if (!resolve) return { switches: undefined, record: () => Effect.void };
  const choice = yield* resolve(target);
  const switches = choice === "banneret_only" ? memoryLaunchSwitch(target.driver) : undefined;
  const mode = switches ? "unconfirmed" : choice === "layered" ? "layered" : "unavailable";
  const learnedDisabled =
    mode === "layered" && (checkDisabled ? yield* checkDisabled : target.learnedDisabled);
  // A launch receipt records the override, not the provider's effective settings.
  const record = (instructions?: CodexInstructions) =>
    Effect.sync(() => {
      const id = key(target.threadId, target.instanceId);
      launches.delete(id);
      launches.set(id, {
        sessionId: target.sessionId,
        ...(instructions ? { instructions } : {}),
        ...(learnedDisabled ? { learnedDisabled: true } : {}),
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
  checkDisabled?: Effect.Effect<boolean>,
) {
  const { switches, record } = yield* plan(
    {
      threadId,
      instanceId: adapter.instanceId,
      sessionId: input.providerSessionId,
      driver: "claudeAgent",
    },
    checkDisabled,
  );
  return {
    record: record(),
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
