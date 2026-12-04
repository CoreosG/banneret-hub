import { describe, expect, it } from "vite-plus/test";
import { readBanneretFeaturePolicy } from "./banneretFeatures.ts";
import {
  resolveSetting,
  settingChoices,
  threadChanges,
  type SettingRow,
} from "./banneretThreadSettings.ts";

const tool = { kind: "tool" as const, company: undefined, takesDefaults: true };

describe("resolveSetting", () => {
  it("falls back to Ask first, and a tool row follows the Relay row", () => {
    expect(resolveSetting({ kind: "relay", company: undefined, takesDefaults: true })).toEqual({
      value: "ask",
      source: "builtin",
    });
    expect(resolveSetting({ ...tool, relay: "ask" })).toEqual({ value: "ask", source: "relay" });
    expect(resolveSetting({ ...tool, relay: "auto" })).toEqual({ value: "auto", source: "relay" });
  });

  it("takes each layer in order: lock, thread, personal, company default, built-in", () => {
    const all = {
      ...tool,
      relay: "ask" as const,
      company: { value: "off" as const, locked: false },
      personal: "auto" as const,
      thread: "ask" as const,
    };
    expect(resolveSetting(all)).toEqual({ value: "ask", source: "thread" });
    expect(resolveSetting({ ...all, thread: undefined })).toEqual({
      value: "auto",
      source: "personal",
    });
    expect(resolveSetting({ ...all, thread: undefined, personal: undefined })).toEqual({
      value: "off",
      source: "company",
    });
    expect(resolveSetting({ ...all, company: { value: "auto", locked: true } })).toEqual({
      value: "auto",
      source: "lock",
    });
  });

  it("lets a row's company default beat a thread-level Allow on the Relay row", () => {
    expect(
      resolveSetting({ ...tool, relay: "auto", company: { value: "ask", locked: false } }),
    ).toEqual({ value: "ask", source: "company" });
  });

  it("fails closed on an unreadable policy or an unknown workspace", () => {
    expect(resolveSetting({ ...tool, company: null, thread: "auto", relay: "auto" })).toEqual({
      value: "ask",
      source: "unavailable",
    });
  });

  it("skips both defaults in a delegated or linked thread", () => {
    const delegated = {
      ...tool,
      takesDefaults: false,
      personal: "auto" as const,
      company: { value: "auto" as const, locked: false },
      relay: "ask" as const,
    };
    expect(resolveSetting(delegated)).toEqual({ value: "ask", source: "relay" });
    expect(resolveSetting({ ...delegated, thread: "auto" })).toEqual({
      value: "auto",
      source: "thread",
    });
    expect(resolveSetting({ ...delegated, company: { value: "auto", locked: true } })).toEqual({
      value: "auto",
      source: "lock",
    });
  });

  it("always asks for a sensitive tool unless the company locks it off", () => {
    const sensitive = { ...tool, sensitive: true, thread: "auto" as const, relay: "auto" as const };
    expect(resolveSetting(sensitive)).toEqual({ value: "ask", source: "sensitive" });
    expect(resolveSetting({ ...sensitive, company: { value: "auto", locked: true } })).toEqual({
      value: "ask",
      source: "sensitive",
    });
    expect(resolveSetting({ ...sensitive, company: { value: "off", locked: true } })).toEqual({
      value: "off",
      source: "lock",
    });
    expect(settingChoices("tool", true)).toEqual([]);
  });

  it("never lets a plugin tool run on Auto", () => {
    const plugin = { kind: "plugin" as const, company: undefined, takesDefaults: true };
    expect(resolveSetting({ ...plugin, thread: "auto" })).toEqual({
      value: "ask",
      source: "thread",
    });
    expect(resolveSetting({ ...plugin, company: { value: "auto", locked: true } })).toEqual({
      value: "ask",
      source: "lock",
    });
    expect(resolveSetting({ ...plugin, thread: "off" })).toEqual({
      value: "off",
      source: "thread",
    });
    expect(settingChoices("plugin")).toEqual(["ask", "off"]);
  });

  it("keeps the Relay row to Ask first or Allow", () => {
    expect(
      resolveSetting({
        kind: "relay",
        company: { value: "off", locked: true },
        takesDefaults: true,
      }),
    ).toEqual({ value: "ask", source: "lock" });
  });
});

describe("threadChanges", () => {
  const row = (over: Partial<SettingRow>): SettingRow => ({
    id: "relay",
    name: "Relay",
    group: "relay",
    value: "ask",
    source: "builtin",
    choices: ["ask", "auto"],
    ...over,
  });
  it("counts only thread settings that differ from what the row would be without them", () => {
    expect(
      threadChanges([
        row({ value: "auto", source: "thread", resetTo: "ask" }),
        row({ id: "a", value: "ask", source: "thread", resetTo: "ask" }),
        row({ id: "b", value: "off", source: "lock" }),
        row({ id: "c", value: "auto", source: "company" }),
      ]).map((r) => r.id),
    ).toEqual(["relay"]);
  });
});

describe("readBanneretFeaturePolicy", () => {
  const body = (workflow: unknown) => ({ featureSwitchLocks: true, workflow });
  it("carries the company's tool rules with the locks", () => {
    expect(
      readBanneretFeaturePolicy(
        body({ featureLocks: {}, toolPolicy: { relay: { value: "ask", locked: true } } }),
        0,
      ),
    ).toEqual({ tools: { relay: { value: "ask", locked: true } } });
  });
  it("treats a malformed tool rule as an unreadable policy", () => {
    expect(
      readBanneretFeaturePolicy(body({ featureLocks: {}, toolPolicy: { x: { value: "yes" } } }), 0),
    ).toBeNull();
  });
  it("reads the deprecated workspaceRelayAllow off as a Relay row locked to Ask first", () => {
    const policy = readBanneretFeaturePolicy(
      body({
        featureLocks: { workspaceRelayAllow: { enabled: false } },
        toolPolicy: { relay: { value: "auto", locked: false }, x: { value: "off", locked: true } },
      }),
      0,
    );
    expect(policy?.tools).toEqual({
      relay: { value: "ask", locked: true },
      x: { value: "off", locked: true },
    });
    expect(
      readBanneretFeaturePolicy(
        body({ featureLocks: { workspaceRelayAllow: { enabled: false } } }),
        0,
      )?.tools,
    ).toEqual({ relay: { value: "ask", locked: true } });
    expect(
      readBanneretFeaturePolicy(
        body({ featureLocks: { workspaceRelayAllow: { enabled: true } } }),
        0,
      )?.tools,
    ).toBeUndefined();
  });
});
