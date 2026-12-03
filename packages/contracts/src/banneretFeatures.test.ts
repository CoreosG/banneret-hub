import { describe, expect, it } from "vite-plus/test";
import {
  banneretFeatureEnabled,
  banneretFeatureValue,
  readBanneretFeaturePolicy as readPolicy,
} from "./banneretFeatures.ts";

const now = Date.parse("2026-12-03T08:00:00Z");
const readBanneretFeaturePolicy = (body: unknown) => readPolicy(body, now);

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
    expect(
      readBanneretFeaturePolicy({ featureSwitchLocks: true, workflow: { featureLocks: {} } }),
    ).toEqual({});
    expect(readBanneretFeaturePolicy({ featureSwitchLocks: true })).toBeNull();
    expect(readBanneretFeaturePolicy({ featureSwitchLocks: true, workflow: {} })).toBeNull();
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

  it.each([{ pause: { enabled: false } }, {}])(
    "requires a valid future expiration when one is supplied (%j)",
    (featureLocks) => {
      const policy = { featureSwitchLocks: true, workflow: { featureLocks } };
      expect(readBanneretFeaturePolicy({ ...policy, expiresAt: "2026-12-03T08:00:01Z" })).toEqual(
        featureLocks,
      );
      expect(
        readBanneretFeaturePolicy({ ...policy, expiresAt: "2026-12-03T08:00:00Z" }),
      ).toBeNull();
      expect(readBanneretFeaturePolicy({ ...policy, expiresAt: "2099" })).toBeNull();
      expect(
        readBanneretFeaturePolicy({ ...policy, expiresAt: "2099-02-31T08:00:00Z" }),
      ).toBeNull();
    },
  );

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
