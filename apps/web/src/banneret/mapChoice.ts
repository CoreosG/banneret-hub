import type { BanneretFeedMapRead, BanneretMap, BanneretMapEntry } from "@t3tools/contracts";

const STORAGE_KEY = "banneret.map-choice.v1";

function readChoices(): Map<string, string> {
  try {
    const raw: unknown = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "null");
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return new Map();
    return new Map(
      Object.entries(raw).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return new Map();
  }
}

export function rememberMap(workspaceId: string, planId: string) {
  try {
    const choices = readChoices();
    choices.set(workspaceId, planId);
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(choices)));
  } catch {
    // The address still names the plan when storage is unavailable.
  }
}

export function chooseMap(
  plans: ReadonlyArray<BanneretMapEntry>,
  workspaceId: string,
  inUrl: unknown,
) {
  const id = typeof inUrl === "number" || typeof inUrl === "boolean" ? String(inUrl) : inUrl;
  const remembered = readChoices().get(workspaceId);
  return (
    plans.find((plan) => plan.id === id) ?? plans.find((plan) => plan.id === remembered) ?? plans[0]
  );
}

export function readableMaps(read: BanneretFeedMapRead | null) {
  const maps: { id?: string; title?: string; map: BanneretMap }[] = [];
  if (read?.value) maps.push({ map: read.value });
  for (const { id, title, map } of read?.maps ?? []) {
    if (map !== null && map.state !== "not_measured") maps.push({ id, title, map });
  }
  return maps;
}

export function mapTargetForTask(plans: ReturnType<typeof readableMaps>, taskId: string) {
  for (const plan of plans) {
    const item = plan.map.items.find((candidate) => candidate.task?.id === taskId);
    if (item !== undefined) return { plan, item };
  }
  return null;
}

export function crossPlanTarget(
  plans: ReadonlyArray<BanneretMapEntry>,
  current: BanneretMapEntry | undefined,
  reference: string,
) {
  const separator = reference.indexOf(":");
  if (
    current === undefined ||
    separator === -1 ||
    current.map?.items.some((item) => item.id === reference)
  )
    return undefined;
  const plan = plans.find(({ id }) => id === reference.slice(0, separator));
  if (plan === undefined || plan.id === current.id || plan.map?.state === "not_measured")
    return undefined;
  const item = plan.map?.items.find(({ id }) => id === reference.slice(separator + 1));
  return item === undefined ? undefined : { plan, item };
}
