import { describe, expect, it } from "vite-plus/test";
import { readBanneretFeaturePolicy } from "./banneretFeatures.ts";
import {
  memoryChoices,
  resolveMemoryScope,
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
  it("carries the company's Memory rules, and a malformed one makes the policy unreadable", () => {
    expect(
      readBanneretFeaturePolicy(
        body({ featureLocks: {}, memoryPolicy: { ordinary: { ceiling: "chat" } } }),
        0,
      ),
    ).toEqual({ memoryScopes: { ordinary: { ceiling: "chat" } } });
    expect(
      readBanneretFeaturePolicy(
        body({ featureLocks: {}, memoryPolicy: { ordinary: { ceiling: "everything" } } }),
        0,
      ),
    ).toBeNull();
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

describe("resolveMemoryScope", () => {
  const ordinary = {
    role: "ordinary" as const,
    company: undefined,
    takesDefaults: true,
    hasProject: true,
  };

  it("starts each role at its built-in", () => {
    expect(resolveMemoryScope(ordinary)).toEqual({ value: "chat", source: "builtin" });
    expect(resolveMemoryScope({ ...ordinary, role: "projectOrchestrator" })).toEqual({
      value: "project",
      source: "builtin",
    });
    expect(resolveMemoryScope({ ...ordinary, role: "globalOrchestrator" })).toEqual({
      value: "global",
      source: "builtin",
    });
  });

  it("takes the thread, then the personal default, then the company default", () => {
    const company = { default: "project" as const };
    expect(resolveMemoryScope({ ...ordinary, company })).toEqual({
      value: "project",
      source: "company",
    });
    expect(resolveMemoryScope({ ...ordinary, company, personal: "off" })).toEqual({
      value: "off",
      source: "personal",
    });
    expect(resolveMemoryScope({ ...ordinary, company, personal: "off", thread: "global" })).toEqual(
      { value: "global", source: "thread" },
    );
    // Delegated, linked and agent-made threads skip both defaults.
    expect(
      resolveMemoryScope({ ...ordinary, company, personal: "off", takesDefaults: false }),
    ).toEqual({ value: "chat", source: "builtin" });
  });

  it("caps every layer at the company ceiling, and anything at or below it stays", () => {
    const company = { ceiling: "chat" as const };
    expect(resolveMemoryScope({ ...ordinary, company, thread: "global" })).toEqual({
      value: "chat",
      source: "lock",
    });
    expect(
      resolveMemoryScope({
        ...ordinary,
        role: "globalOrchestrator",
        company: { ceiling: "project" },
      }),
    ).toEqual({ value: "project", source: "lock" });
    expect(resolveMemoryScope({ ...ordinary, company, thread: "off" })).toEqual({
      value: "off",
      source: "thread",
    });
    expect(memoryChoices({ company, hasProject: true })).toEqual(["off", "chat"]);
  });

  it("applies the ceiling before project availability: no project never resolves to project", () => {
    const noProject = { ...ordinary, hasProject: false, company: { ceiling: "project" as const } };
    expect(resolveMemoryScope({ ...noProject, thread: "global" })).toEqual({
      value: "chat",
      source: "lock",
    });
    expect(resolveMemoryScope({ ...noProject, role: "globalOrchestrator" })).toEqual({
      value: "chat",
      source: "lock",
    });
  });

  it("fails closed to This chat only when the company policy is unreadable", () => {
    expect(resolveMemoryScope({ ...ordinary, company: null, personal: "global" })).toEqual({
      value: "chat",
      source: "unavailable",
    });
    expect(memoryChoices({ company: null, hasProject: true })).toEqual(["off", "chat"]);
  });

  it("never offers or falls back to project in a chat with no project", () => {
    expect(resolveMemoryScope({ ...ordinary, hasProject: false, thread: "project" })).toEqual({
      value: "chat",
      source: "thread",
    });
    expect(memoryChoices({ company: undefined, hasProject: false })).toEqual([
      "off",
      "chat",
      "global",
    ]);
  });
});
