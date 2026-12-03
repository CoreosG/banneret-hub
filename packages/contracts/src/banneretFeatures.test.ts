import { describe, expect, it } from "vite-plus/test";
import {
  banneretFeatureEnabled,
  banneretFeatureValue,
  readBanneretFeaturePolicy,
} from "./banneretFeatures.ts";

describe("relay feature locks", () => {
  it.each([undefined, false])("ignores lock fields without support (%s)", (supported) => {
    expect(
      readBanneretFeaturePolicy({
        ...(supported !== undefined && { featureSwitchLocks: supported }),
        workflow: { featureLocks: { pause: { enabled: false } } },
      }),
    ).toBeUndefined();
  });

  it("accepts an empty policy and ignores unknown keys", () => {
    expect(readBanneretFeaturePolicy({ featureSwitchLocks: true })).toEqual({});
    expect(
      readBanneretFeaturePolicy({
        featureSwitchLocks: true,
        workflow: { featureLocks: { futureFeature: "unknown", pause: { enabled: false } } },
      }),
    ).toEqual({ pause: { enabled: false } });
  });

  it("rejects malformed lock data for a known switch", () => {
    expect(
      readBanneretFeaturePolicy({
        featureSwitchLocks: true,
        workflow: { featureLocks: { pause: { enabled: "false" } } },
      }),
    ).toBeNull();
    expect(banneretFeatureValue("pause", null, true)).toBe(false);
  });

  it("resolves locks before choices and applies prerequisites", () => {
    const policy = {
      orchestrators: { enabled: true },
      teamChat: { enabled: false },
      asks: { enabled: true },
    };
    expect(
      banneretFeatureEnabled("orchestrators", (key) => banneretFeatureValue(key, policy, false)),
    ).toBe(true);
    expect(banneretFeatureEnabled("asks", (key) => banneretFeatureValue(key, policy, true))).toBe(
      false,
    );
  });
});
