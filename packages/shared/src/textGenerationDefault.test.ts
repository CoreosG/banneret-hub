import { DEFAULT_SERVER_SETTINGS, ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { textGenerationRuns, textGenerationFallback } from "./textGenerationDefault.ts";

describe("the text generation model's runnable check", () => {
  const builtIn = DEFAULT_SERVER_SETTINGS.textGenerationModelSelection;
  const noCodex = (driver: ProviderDriverKind) => driver !== "codex";

  it("runs the built-in model while its provider is enabled and its driver is allowed", () => {
    expect(textGenerationRuns(DEFAULT_SERVER_SETTINGS, builtIn)).toBe(true);
    expect(textGenerationRuns(DEFAULT_SERVER_SETTINGS, builtIn, noCodex)).toBe(false);
    const codexOff = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        codex: { driver: ProviderDriverKind.make("codex"), enabled: false, config: {} },
      },
    };
    expect(textGenerationRuns(codexOff, builtIn)).toBe(false);
  });

  it("falls back to an allowed, enabled driver, and to none when no driver is", () => {
    expect(textGenerationFallback(DEFAULT_SERVER_SETTINGS, noCodex)?.instanceId).not.toBe("codex");
    expect(textGenerationFallback(DEFAULT_SERVER_SETTINGS, () => false)).toBeNull();
  });
});
