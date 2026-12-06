import { describe, expect, it } from "vite-plus/test";
import { readBanneretFeaturePolicy } from "./banneretFeatures.ts";
import {
  capMemoryBoxes,
  memoryChoices,
  resolveMemoryBoxes,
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
        body({ featureLocks: {}, memoryPolicy: { ordinary: { allowed: ["chat", "project"] } } }),
        0,
      ),
    ).toEqual({ memoryScopes: { ordinary: { allowed: ["chat", "project"] } } });
    expect(
      readBanneretFeaturePolicy(
        body({ featureLocks: {}, memoryPolicy: { ordinary: { allowed: ["everything"] } } }),
        0,
      ),
    ).toBeNull();
    // The retired ladder ceiling is never read as no limit: the policy is unreadable and fails closed.
    expect(
      readBanneretFeaturePolicy(
        body({ featureLocks: {}, memoryPolicy: { ordinary: { ceiling: "chat" } } }),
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

describe("resolveMemoryBoxes", () => {
  const ordinary = {
    role: "ordinary" as const,
    company: undefined,
    takesDefaults: true,
    hasProject: true,
  };

  it("starts each role at its built-in boxes", () => {
    expect(resolveMemoryBoxes(ordinary)).toEqual({ boxes: ["chat"], source: "builtin" });
    expect(resolveMemoryBoxes({ ...ordinary, role: "projectOrchestrator" })).toEqual({
      boxes: ["chat", "project", "personal"],
      source: "builtin",
    });
    expect(resolveMemoryBoxes({ ...ordinary, role: "globalOrchestrator" })).toEqual({
      boxes: ["chat", "workspace", "personal"],
      source: "builtin",
    });
  });

  it("takes the thread, then the personal default, then the company default", () => {
    const company = { default: ["chat" as const, "project" as const] };
    expect(resolveMemoryBoxes({ ...ordinary, company })).toEqual({
      boxes: ["chat", "project"],
      source: "company",
    });
    expect(resolveMemoryBoxes({ ...ordinary, company, personal: [] })).toEqual({
      boxes: [],
      source: "personal",
    });
    expect(
      resolveMemoryBoxes({ ...ordinary, company, personal: [], thread: ["personal", "chat"] }),
    ).toEqual({ boxes: ["chat", "personal"], source: "thread" });
    // Delegated, linked and agent-made threads skip both defaults.
    expect(
      resolveMemoryBoxes({ ...ordinary, company, personal: [], takesDefaults: false }),
    ).toEqual({ boxes: ["chat"], source: "builtin" });
  });

  it("keeps Off (no boxes) distinct from no value", () => {
    expect(resolveMemoryBoxes({ ...ordinary, thread: [] })).toEqual({
      boxes: [],
      source: "thread",
    });
  });

  it("drops every box a company does not allow, and allows any combination inside", () => {
    const company = { allowed: ["chat" as const, "project" as const] };
    expect(
      resolveMemoryBoxes({ ...ordinary, company, thread: ["chat", "workspace", "personal"] }),
    ).toEqual({ boxes: ["chat"], source: "lock" });
    expect(resolveMemoryBoxes({ ...ordinary, role: "globalOrchestrator", company })).toEqual({
      boxes: ["chat"],
      source: "lock",
    });
    expect(resolveMemoryBoxes({ ...ordinary, company, thread: ["project"] })).toEqual({
      boxes: ["project"],
      source: "thread",
    });
    expect(memoryChoices({ company, hasProject: true })).toEqual(["chat", "project"]);
  });

  it("lets a company leave Personal out of its own chats", () => {
    const company = { allowed: ["chat" as const, "project" as const, "workspace" as const] };
    expect(resolveMemoryBoxes({ ...ordinary, role: "projectOrchestrator", company })).toEqual({
      boxes: ["chat", "project"],
      source: "lock",
    });
    expect(memoryChoices({ company, hasProject: true })).not.toContain("personal");
  });

  it("applies the allowed boxes before project availability", () => {
    const noProject = {
      ...ordinary,
      hasProject: false,
      company: { allowed: ["project" as const] },
    };
    expect(resolveMemoryBoxes({ ...noProject, thread: ["project"] })).toEqual({
      boxes: [],
      source: "thread",
    });
  });

  it("fails closed to This chat only when the company policy is unreadable", () => {
    expect(resolveMemoryBoxes({ ...ordinary, company: null, personal: ["personal"] })).toEqual({
      boxes: [],
      source: "unavailable",
    });
    expect(resolveMemoryBoxes({ ...ordinary, company: null })).toEqual({
      boxes: ["chat"],
      source: "builtin",
    });
    expect(memoryChoices({ company: null, hasProject: true })).toEqual(["chat"]);
  });

  it("never offers or keeps project in a chat with no project", () => {
    expect(
      resolveMemoryBoxes({ ...ordinary, hasProject: false, thread: ["chat", "project"] }),
    ).toEqual({ boxes: ["chat"], source: "thread" });
    expect(memoryChoices({ company: undefined, hasProject: false })).toEqual([
      "chat",
      "workspace",
      "personal",
    ]);
  });
});

describe("capMemoryBoxes", () => {
  it("caps a request at every limit and names what was dropped", () => {
    expect(
      capMemoryBoxes(
        ["workspace", "project", "chat"],
        ["chat", "project", "personal"],
        ["chat", "project", "workspace"],
      ),
    ).toEqual({ boxes: ["chat", "project"], dropped: ["workspace"] });
    expect(capMemoryBoxes([], ["chat"])).toEqual({ boxes: [], dropped: [] });
  });
});
