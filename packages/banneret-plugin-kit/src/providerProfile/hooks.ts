// The hook translator. A Hub guard is written once against the shared event, tool and input names,
// and a profile's maps turn it into one provider's hooks. The Hub server bundles this file, so it
// takes types only from the schema (zod cannot load there).
import type { ProviderProfile } from "./schema.ts";

type Value<F> = F extends { value: infer T } ? T : never;
type Hooks = ProviderProfile["hooks"];

export type CommonEvent = NonNullable<Value<Hooks["events"]>[number]["common"]>;
export type ToolKind = Value<Hooks["tools"]>[number]["kind"];
export type GuardDecision = "allow" | "ask" | "deny";

/** A tool call as a guard sees it, in shared names. */
export interface GuardInput {
  /** Absent for a tool the profile does not map. */
  readonly tool: ToolKind | undefined;
  readonly paths: ReadonlyArray<string>;
  readonly command: string | undefined;
}

export interface GuardVerdict {
  readonly decision: GuardDecision;
  readonly reason?: string;
}

export interface HubGuard {
  readonly id: string;
  readonly event: CommonEvent;
  /** The tool kinds the guard needs to see. */
  readonly tools: ReadonlyArray<ToolKind>;
  readonly check: (input: GuardInput) => GuardVerdict;
}

const WRITING_TOOLS: ReadonlyArray<ToolKind> = ["shell", "patch", "fileWrite", "fileEdit"];

/** A turn that answers another agent's question reads and does not change anything. */
const readOnlyTurn: HubGuard = {
  id: "read-only-turn",
  event: "toolBefore",
  tools: WRITING_TOOLS,
  check: ({ tool }) =>
    tool !== undefined && WRITING_TOOLS.includes(tool)
      ? { decision: "deny", reason: "This turn is read only." }
      : { decision: "allow" },
};

export const shippedGuards: ReadonlyArray<HubGuard> = [readOnlyTurn];

export type HookTranslation =
  | {
      readonly carried: true;
      /** The provider's names for the guard's event. */
      readonly events: ReadonlyArray<string>;
      /** The tool names to match. */
      readonly toolNames: ReadonlyArray<string>;
      /** Tool kinds of the guard this provider's hooks never see. Native permissions cover them. */
      readonly nativeTools: ReadonlyArray<ToolKind>;
    }
  | {
      /** The provider's own permission flow applies instead, and the thread has to say so. */
      readonly carried: false;
      readonly why: string;
    };

const known = <T>(fact: { value: T } | { unknown: string }): T | undefined =>
  "value" in fact ? fact.value : undefined;

export function translateGuard(profile: ProviderProfile, guard: HubGuard): HookTranslation {
  const { hooks } = profile;
  const lost = known(hooks.cannotCarry) ?? [];
  const dropped = lost.find((entry) => entry.kind === "event" && entry.name === guard.event);
  if (dropped) return { carried: false, why: dropped.why };
  const model = known(hooks.model);
  if (model === undefined || model === "none") {
    return { carried: false, why: "No hooks are known for this provider." };
  }
  const events = (known(hooks.events) ?? [])
    .filter((event) => event.common === guard.event)
    .map((event) => event.native);
  const fields = known(hooks.inputFields);
  const tools = known(hooks.tools) ?? [];
  const mapped = tools.filter((tool) => guard.tools.includes(tool.kind));
  if (events.length === 0 || !fields?.toolName || mapped.length === 0) {
    return { carried: false, why: "The profile does not map this event, its tools or its input." };
  }
  if (!known(hooks.blocks)) {
    return { carried: false, why: "The profile does not say how a hook blocks a call." };
  }
  return {
    carried: true,
    events,
    toolNames: mapped.flatMap((tool) => tool.names),
    nativeTools: guard.tools.filter((kind) => !mapped.some((tool) => tool.kind === kind)),
  };
}

function field(input: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (value, key) =>
        typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined,
      input,
    );
}

const PATCH_FILE = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;

/** The files an apply_patch body names. */
const applyPatchPaths = (patch: string) =>
  [...patch.matchAll(PATCH_FILE)].map((match) => match[1]!.trim());

/** A provider's own hook input, in shared names. */
export function commonHookInput(profile: ProviderProfile, native: unknown): GuardInput {
  const fields = known(profile.hooks.inputFields) ?? {};
  const name = fields.toolName ? field(native, fields.toolName) : undefined;
  const tool = (known(profile.hooks.tools) ?? []).find(
    (row) => typeof name === "string" && row.names.includes(name),
  );
  const target = tool?.paths ? field(native, tool.paths.field) : undefined;
  const command = fields.shellCommand ? field(native, fields.shellCommand) : undefined;
  return {
    tool: tool?.kind,
    paths:
      typeof target !== "string"
        ? []
        : tool?.paths?.helper === "applyPatchPaths"
          ? applyPatchPaths(target)
          : [target],
    command: tool?.kind === "shell" && typeof command === "string" ? command : undefined,
  };
}

/**
 * Runs a guard on a provider's hook input and returns the decision to hand back. A provider that
 * cannot ask gets a refusal, because it would otherwise run the tool.
 */
export function runThroughAdapter(
  profile: ProviderProfile,
  guard: HubGuard,
  native: unknown,
): GuardVerdict {
  const verdict = guard.check(commonHookInput(profile, native));
  return verdict.decision === "ask" && known(profile.hooks.ask) !== "supported"
    ? { ...verdict, decision: "deny" }
    : verdict;
}

function put(target: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split(".");
  let at = target;
  for (const key of keys.slice(0, -1)) {
    at[key] = typeof at[key] === "object" ? at[key] : {};
    at = at[key] as Record<string, unknown>;
  }
  at[keys.at(-1)!] = value;
}

const SAMPLE_PATH = "src/ledger.ts";
const SAMPLE_COMMAND = "rm -rf build";
const SAMPLE_PATCH = `*** Begin Patch\n*** Update File: ${SAMPLE_PATH}\n*** End Patch`;

/**
 * Runs every carried guard on one call of every tool the profile maps, directly and through the
 * adapter, and returns the differences. `null` when this provider carries no guard.
 */
export function adapterDisagreements(
  profile: ProviderProfile,
  guards: ReadonlyArray<HubGuard> = shippedGuards,
): ReadonlyArray<string> | null {
  const carried = guards.filter((guard) => translateGuard(profile, guard).carried);
  if (carried.length === 0) return null;
  const fields = known(profile.hooks.inputFields) ?? {};
  const problems: string[] = [];
  for (const guard of carried) {
    for (const row of known(profile.hooks.tools) ?? []) {
      for (const name of row.names) {
        const native: Record<string, unknown> = {};
        put(native, fields.toolName!, name);
        const command = row.kind === "shell" && fields.shellCommand ? SAMPLE_COMMAND : undefined;
        if (command) put(native, fields.shellCommand!, command);
        if (row.paths) {
          put(native, row.paths.field, row.paths.helper ? SAMPLE_PATCH : SAMPLE_PATH);
        }
        const shared: GuardInput = {
          tool: row.kind,
          paths: row.paths ? [SAMPLE_PATH] : [],
          command,
        };
        const direct = guard.check(shared);
        const adapted = runThroughAdapter(profile, guard, native);
        const translated = commonHookInput(profile, native);
        if (
          direct.decision !== adapted.decision ||
          translated.command !== shared.command ||
          translated.paths.join("\n") !== shared.paths.join("\n")
        ) {
          problems.push(
            `Guard "${guard.id}" on "${name}": ${direct.decision} directly, ${adapted.decision} through the adapter, input ${JSON.stringify(translated)}.`,
          );
        }
      }
    }
  }
  return problems;
}
