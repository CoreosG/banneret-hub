import {
  banneretTaskFeatures,
  type BanneretFeature,
  type BanneretWorkspace,
  type RelayCapability,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { featureEnabled, toolFeatures } from "../Features.ts";
import { capabilityOfTool, contractName } from "../sources/filters.ts";
import type { ThreadPlugin } from "./session.ts";

const capabilityFeatures: Partial<Record<RelayCapability, readonly BanneretFeature[]>> = {
  tasks: ["tasksAndLeases"],
  skills: ["skills"],
  memory: ["memory"],
  chat: ["teamChat"],
  search: ["knowledgeSearch"],
  health: ["health"],
  changes: ["providerIntegrations"],
  identity: ["providerIntegrations"],
  repoAccess: ["providerIntegrations"],
};

const pluginFeature = (key: BanneretFeature, owner?: BanneretWorkspace) =>
  featureEnabled(key, owner?.relay?.origin, owner?.id);

export const pluginToolAvailable = (
  name: string,
  plugin: ThreadPlugin,
  owner?: BanneretWorkspace,
) => {
  const prefix = plugin.company?.prefix ?? plugin.manifest.toolPrefix ?? "";
  const contract = contractName(name, prefix) ?? name;
  const capability = capabilityOfTool(name, prefix);
  const keys =
    capability === "tasks"
      ? banneretTaskFeatures(
          contract === "tasks_list_boards" ? "boards" : "lease",
          plugin.company ? "external" : undefined,
        )
      : [...toolFeatures(contract), ...(capability ? (capabilityFeatures[capability] ?? []) : [])];
  return Effect.forEach(new Set(keys), (key) => pluginFeature(key, owner)).pipe(
    Effect.map((choices) => choices.every(Boolean)),
  );
};

export const pluginResourceAvailable = (plugin: ThreadPlugin, owner?: BanneretWorkspace) =>
  Effect.forEach(plugin.manifest.capabilities, (capability) =>
    Effect.forEach(capabilityFeatures[capability] ?? [], (key) => pluginFeature(key, owner)),
  ).pipe(Effect.map((choices) => choices.flat().every(Boolean)));

export const pluginOffer = (plugin: ThreadPlugin, owner?: BanneretWorkspace) => {
  const keys = new Set<BanneretFeature>(["plugins"]);
  if (plugin.company) keys.add("providerIntegrations");
  for (const capability of plugin.manifest.capabilities) {
    for (const key of capabilityFeatures[capability] ?? []) keys.add(key);
    if (capability === "tasks") keys.add("boards");
    if (capability === "chat") {
      keys.add("asks");
      keys.add("companySearch");
    }
  }
  return Effect.forEach(keys, (key) => pluginFeature(key, owner)).pipe(
    Effect.map((choices) => JSON.stringify(choices)),
  );
};
