import {
  banneretTaskFeatures,
  type BanneretFeature,
  type BanneretWorkspace,
  type RelayCapability,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { featureEnabled, toolFeatureKeys, toolFeatures } from "../Features.ts";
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

const taskFeatures = (plugin: ThreadPlugin, operation: "boards" | "lease") =>
  banneretTaskFeatures(operation, plugin.company ? "external" : undefined);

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
      ? taskFeatures(plugin, contract === "tasks_list_boards" ? "boards" : "lease")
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
  // A plugin can return tools beyond its declared capabilities. Their names use these same rules
  // during discovery, so the subscriber tracks their switches without querying the upstream catalog.
  const keys = new Set<BanneretFeature>(["plugins", ...toolFeatureKeys]);
  if (plugin.company) keys.add("providerIntegrations");
  for (const capability of plugin.manifest.capabilities) {
    for (const key of capabilityFeatures[capability] ?? []) keys.add(key);
    if (capability === "tasks") {
      for (const key of [...taskFeatures(plugin, "boards"), ...taskFeatures(plugin, "lease")])
        keys.add(key);
    }
  }
  return Effect.forEach(keys, (key) => pluginFeature(key, owner)).pipe(
    Effect.map((choices) => JSON.stringify(choices)),
  );
};
