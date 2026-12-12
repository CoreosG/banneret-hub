// Banneret Hub: saving the setting that makes an agent read AGENTS.md into the agent's own settings
// file, so it also holds in sessions the person starts outside the Hub
// (docs/hub/map/skills-and-instructions.md#saving-the-setting-for-your-own-sessions). Nothing here
// writes: it plans a change that setup sync previews, backs up and can undo.
import type { SetupSyncView } from "@t3tools/contracts";
import type { SecretScanner } from "../safety/secretScan.ts";
import { documentHasSecret, json, portableDocument, renderJson } from "./adapters.ts";
import type { SetupFiles } from "./files.ts";
import { providers, type Provider } from "./model.ts";
import { refusal, type Write } from "./plan.ts";
import { agentsSetting, agentsSettingFile } from "./profilePaths.ts";
import { requireUniformLineEndings } from "./textStyle.ts";

export const agentsSettingId = "setting:AGENTS.md";

export const isAgentsSetting = (items: ReadonlyArray<{ readonly id: string }>) =>
  items.length > 0 && items.every(({ id }) => id === agentsSettingId);

/** For each provider, the values in its file that were saved from here. */
export type Saved = Readonly<Record<string, ReadonlyArray<string>>>;

type Fields = Record<string, unknown>;
type Value = { readonly keys: ReadonlyArray<string>; readonly value: unknown };

const isRecord = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Every single value in the setting, with the keys that lead to it. */
function values(value: unknown, keys: ReadonlyArray<string> = []): Value[] {
  return isRecord(value)
    ? Object.entries(value).flatMap(([key, part]) => values(part, [...keys, key]))
    : [{ keys, value }];
}

const at = (config: unknown, keys: ReadonlyArray<string>) =>
  keys.reduce<unknown>(
    (part, key) => (isRecord(part) && Object.hasOwn(part, key) ? part[key] : undefined),
    config,
  );

const name = ({ keys }: Value) => JSON.stringify(keys);
const holds = (config: unknown, { keys, value }: Value) => at(config, keys) === value;

/** Adds what is missing. A different value anywhere means the person decided, so nothing is added. */
function add(config: Fields, wanted: ReadonlyArray<Value>) {
  if (wanted.some((each) => at(config, each.keys) !== undefined && !holds(config, each)))
    return false;
  let changed = false;
  for (const { keys, value } of wanted) {
    if (at(config, keys) !== undefined) continue;
    let part = config;
    for (const key of keys.slice(0, -1)) {
      const next = Object.hasOwn(part, key) ? part[key] : (part[key] = {});
      if (!isRecord(next)) throw new Error("format");
      part = next;
    }
    part[keys.at(-1)!] = value;
    changed = true;
  }
  return changed;
}

/** Deletes `keys`, and the objects that held nothing else. */
function drop(part: Fields, [key, ...rest]: ReadonlyArray<string>) {
  if (rest.length) {
    const next = part[key!] as Fields;
    drop(next, rest);
    if (Object.keys(next).length) return;
  }
  delete part[key!];
}

/** Removes only what was saved from here and still says the same. */
function remove(config: Fields, wanted: ReadonlyArray<Value>, saved: ReadonlyArray<string>) {
  const ours = wanted.filter((each) => saved.includes(name(each)) && holds(config, each));
  for (const { keys } of ours) drop(config, keys);
  return ours.length > 0;
}

function targets(home: string) {
  return providers.flatMap((provider) => {
    const path = agentsSettingFile(provider, home);
    return path ? [{ provider, path, wanted: values(agentsSetting(provider)) }] : [];
  });
}

const parse = (text: string | null) => (text === null ? {} : json(text));

export async function agentsSettingState(
  files: SetupFiles,
  home: string,
  saved: Saved,
): Promise<SetupSyncView["agentsSetting"]> {
  const found: Array<{ provider: Provider; state: "off" | "saved" | "own" }> = [];
  for (const { provider, path, wanted } of targets(home)) {
    // A file that cannot be read says nothing; the preview says why it cannot be changed.
    const config = await files
      .read(path)
      .then((file) => parse(file?.text ?? null))
      .catch(() => ({}));
    const ours = wanted.some(
      (each) => saved[provider]?.includes(name(each)) && holds(config, each),
    );
    const decided =
      wanted.every((each) => holds(config, each)) ||
      wanted.some((each) => at(config, each.keys) !== undefined && !holds(config, each));
    found.push({ provider, state: ours ? "saved" : decided ? "own" : "off" });
  }
  if (!found.length) return undefined;
  const state = (["saved", "off", "own"] as const).find((each) =>
    found.some((entry) => entry.state === each),
  )!;
  return { state, providers: found.map(({ provider }) => provider) };
}

/** The changes that would save the setting, or remove it. Always for the person to confirm. */
export async function planAgentsSetting(
  files: SetupFiles,
  home: string,
  on: boolean,
  saved: Saved,
  secrets: Pick<SecretScanner, "has">,
) {
  const writes: Write[] = [];
  const skips: Array<SetupSyncView["skips"][number]> = [];
  for (const { provider, path, wanted } of targets(home)) {
    try {
      const file = await files.read(path);
      const before = file?.text ?? null;
      requireUniformLineEndings(before);
      const config = parse(before);
      if (!(on ? add(config, wanted) : remove(config, wanted, saved[provider] ?? []))) continue;
      const after = renderJson(before, config);
      // The preview shows the whole file, so one that holds a secret is left alone.
      if (
        [before, after].some(
          (text) =>
            documentHasSecret("setting", provider, text, secrets) ||
            !portableDocument("setting", provider, text),
        )
      )
        throw new Error("secret");
      writes.push({
        file: { path, before, after, expected: file?.stamp ?? null },
        change: {
          id: agentsSettingId,
          provider,
          before: { path, text: before },
          after: { path, text: after },
          approval: "confirm",
        },
      });
    } catch (error) {
      skips.push({ id: agentsSettingId, provider, reason: refusal(error) });
    }
  }
  return { writes, skips };
}

/** What is saved from here after a write, whether it added, removed or undid. */
export function savedAfter(saved: Saved, home: string, write: Write): Saved {
  const { provider } = write.change;
  const wanted = targets(home).find((target) => target.provider === provider)?.wanted ?? [];
  const before = parse(write.file.before);
  const after = parse(write.file.after);
  const kept = new Set(saved[provider]);
  for (const each of wanted) {
    if (!holds(after, each)) kept.delete(name(each));
    else if (at(before, each.keys) === undefined) kept.add(name(each));
  }
  return { ...saved, [provider]: [...kept] };
}
