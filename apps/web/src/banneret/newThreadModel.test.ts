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
    [
      // Settings hides built-in models only.
      "keeps a custom model that is listed as hidden",
      {
        ...preferences(["gpt-a", "my-model"]),
        providerInstances: {
          [ProviderInstanceId.make("codex")]: {
            driver: "codex" as ProviderDriverKind,
            config: { customModels: ["my-model"] },
          },
        },
      },
      [provider("codex", ["gpt-a"])],
      "my-model",
    ],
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

const saved = (instanceId: string, model: string) => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});
const signedOut: Partial<ServerProvider> = { auth: { status: "unauthenticated" } };

describe("resolveNewThreadModel with a saved default", () => {
  const resolve = (patch: Partial<UnifiedSettings>, providers: ReadonlyArray<ServerProvider>) =>
    resolveNewThreadModel({
      providers,
      settings: {
        ...DEFAULT_UNIFIED_SETTINGS,
        defaultModelSelection: saved("codex", "gpt-b"),
        ...patch,
      },
      projectId,
      now: 0,
    });

  it("refuses a saved Claude model when no provider can run", () => {
    const patch = { defaultModelSelection: saved("claudeAgent", "claude-a") };
    expect(resolve(patch, [])).toBeNull();
    expect(resolve(patch, [{ ...claude, ...signedOut }])).toBeNull();
  });

  it("preserves Claude intent for workspace account resolution instead of switching drivers", () => {
    const selection = saved("claudeAgent", "claude-a");
    expect(resolve({ defaultModelSelection: selection }, [codex])).toEqual(selection);
  });

  it.each<[string, Partial<UnifiedSettings>, Partial<ServerProvider>]>([
    ["is signed out", {}, { ...signedOut, status: "error" }],
    ["is signed out and reports only a warning", {}, { ...signedOut, status: "warning" }],
    ["is not installed", {}, { installed: false, status: "error", auth: { status: "unknown" } }],
    [
      "is turned off",
      {
        providerInstances: {
          [ProviderInstanceId.make("codex")]: {
            driver: "codex" as ProviderDriverKind,
            enabled: false,
          },
        },
      },
      {},
    ],
  ])("takes the automatic pick when its provider %s", (_name, patch, state) => {
    const unusable = provider("codex", ["gpt-a", "gpt-b"], state);
    expect(resolve(patch, [unusable, claude])).toEqual(saved("claudeAgent", "claude-a"));
    expect(resolve(patch, [unusable])).toBeNull();
  });

  it("takes the automatic pick when its provider is gone", () => {
    expect(resolve({}, [claude])).toEqual(saved("claudeAgent", "claude-a"));
  });

  it("keeps it while the provider has not been checked yet", () => {
    const unchecked = provider("codex", ["gpt-a", "gpt-b"], {
      installed: false,
      status: "warning",
      auth: { status: "unknown" },
    });
    expect(resolve({}, [unchecked, claude])).toEqual(saved("codex", "gpt-b"));
  });

  const usedUp = provider("codex", ["gpt-a", "gpt-b"], {
    usageLimits: {
      checkedAt: "2026-12-01T00:00:00.000Z",
      windows: [{ id: "primary", kind: "weekly", label: "Weekly", usedPercent: 100 }],
    },
  });
  const fallbackToClaude = { fallbackModelSelection: saved("claudeAgent", "claude-b") };

  it("takes the usage fallback once its usage is used up", () => {
    expect(resolve(fallbackToClaude, [usedUp, claude])).toEqual(saved("claudeAgent", "claude-b"));
  });

  it.each<[string, Partial<ServerProvider>]>([
    ["is signed out", { ...signedOut, status: "warning" }],
    ["is not installed", { installed: false, status: "error" }],
    ["cannot run", { status: "error" }],
    ["is turned off", { enabled: false, status: "disabled" }],
  ])("stays on it when the usage fallback's provider %s", (_name, state) => {
    const fallback = provider("claudeAgent", ["claude-a", "claude-b"], state);
    expect(resolve(fallbackToClaude, [usedUp, fallback])).toEqual(saved("codex", "gpt-b"));
  });
});
