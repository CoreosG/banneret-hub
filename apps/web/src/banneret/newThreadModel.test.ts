import {
  ProjectId,
  ProviderInstanceId,
  type ProviderDriverKind,
  type ServerProvider,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { resolveDefaultModelSettingsPresentation } from "../components/settings/ProjectDefaultsSettings.logic";
import { providerInstanceEntriesFor } from "../providerInstances";
import { resolveNewThreadModel } from "./newThreadModel";

const projectId = ProjectId.make("scratch");

function provider(
  instanceId: string,
  models: ReadonlyArray<string>,
  patch: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: instanceId as ProviderDriverKind,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-01T00:00:00.000Z",
    models: models.map((slug, index) => ({
      slug,
      name: slug,
      isCustom: false,
      isDefault: index === 0,
      capabilities: null,
    })),
    slashCommands: [],
    skills: [],
    ...patch,
  };
}

const codex = provider("codex", ["gpt-a", "gpt-b", "gpt-c"]);
const claude = provider("claudeAgent", ["claude-a", "claude-b"]);
const preferences = (
  hiddenModels: ReadonlyArray<string>,
  modelOrder: ReadonlyArray<string> = [],
): Partial<UnifiedSettings> => ({
  providerModelPreferences: {
    [ProviderInstanceId.make("codex")]: { hiddenModels, modelOrder },
  },
});

// With nothing saved, a new thread must get the very model Settings calls "selected automatically".
describe("resolveNewThreadModel with no saved default", () => {
  it.each<[string, Partial<UnifiedSettings>, ReadonlyArray<ServerProvider>, string]>([
    ["takes the first provider's default", {}, [codex, claude], "gpt-a"],
    [
      "skips a provider that cannot run",
      {},
      [provider("codex", ["gpt-a"], { status: "error" }), claude],
      "claude-a",
    ],
    [
      "skips a provider that is turned off",
      {
        providerInstances: {
          [ProviderInstanceId.make("codex")]: {
            driver: "codex" as ProviderDriverKind,
            enabled: false,
          },
        },
      },
      [codex, claude],
      "claude-a",
    ],
    ["moves off a hidden default", preferences(["gpt-a"]), [codex], "gpt-b"],
    ["follows the person's model order", preferences(["gpt-a"], ["gpt-c"]), [codex], "gpt-c"],
  ])("%s, as Settings shows", (_name, patch, providers, model) => {
    const settings = { ...DEFAULT_UNIFIED_SETTINGS, ...patch };
    const shown = resolveDefaultModelSettingsPresentation({
      entries: providerInstanceEntriesFor(providers, settings, null),
      providers,
      settings,
      projectId: null,
    }).selection;
    const launched = resolveNewThreadModel({ providers, settings, projectId, now: 0 });
    expect(launched?.model).toBe(model);
    expect(launched).toEqual(shown);
  });

  it("finds no model when there is no provider", () => {
    expect(
      resolveNewThreadModel({
        providers: [],
        settings: DEFAULT_UNIFIED_SETTINGS,
        projectId,
        now: 0,
      }),
    ).toBeNull();
  });
});
