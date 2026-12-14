import { type ChatSettingsView, EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { forEachViewport } from "../test/viewports";
import { ThreadWakeSettings, AgentWakeSetting } from "./AgentSettings";
import { AskSettings } from "./AskSettings";
import { chatRpc } from "./client";
const { useEnterpriseFeed } = vi.hoisted(() => ({ useEnterpriseFeed: vi.fn() }));
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("../useEnterpriseFeed", () => ({ useEnterpriseFeed }));
const caps = vi.hoisted(() => ({ saved: [] as Array<number | null> }));
vi.mock("./autoBudgets", async (original) => ({
  ...(await original<typeof import("./autoBudgets")>()),
  autoBudgets: async () => ({ dailyCap: 5, today: { overall: 2, overrides: {} }, recipes: [] }),
  saveDailyCap: async (_target: unknown, cap: number | null) => {
    caps.saved.push(cap);
    return { today: { overall: 2, overrides: {} }, recipes: [] };
  },
}));

it("shows waiting deliveries and saves the agent's wake choice", async () => {
  await commands.companyChat("wake:start");
  await using resources = new AsyncDisposableStack();
  resources.defer(() => commands.companyChat("wake:stop"));
  const env = EnvironmentId.make("desk");
  useEnterpriseFeed.mockReturnValue({
    environmentId: env,
    target: { environmentId: env, relayOrigin: "https://relay.test" },
    feed: {
      chatFlags: ["agents", "agent_inbox"],
      needs: [{ kind: "agent_inbox", handleId: "h_review", count: 3 }],
    },
  });
  using _rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    const r = await commands.companyChat("wake:leo", action);
    if (!r.ok) throw new Error(r.message);
    return r.value;
  });
  await using screen = await render(
    <ThreadWakeSettings enterprise={useEnterpriseFeed()} thread="review1" onClose={() => {}} />,
  );
  await expect.element(screen.getByText("3 waiting")).toBeVisible();
  await screen.getByLabelText("Who can wake this agent").selectOptions("owner");
  await screen.getByRole("button", { name: "Save" }).click();
  await vi.waitFor(async () =>
    expect(
      await commands.companyChat("wake:leo", { kind: "threadChat", thread: "review1" }),
    ).toMatchObject({ value: { wake: "owner" } }),
  );
});

it("sets the wake default in Settings when the relay has no agent handles", async () => {
  await commands.companyChat("wake:start");
  await using resources = new AsyncDisposableStack();
  resources.defer(() => commands.companyChat("wake:stop"));
  const env = EnvironmentId.make("desk");
  useEnterpriseFeed.mockReturnValue({
    environmentId: env,
    target: { environmentId: env, relayOrigin: "https://relay.test" },
    workspace: { name: "Engineering" },
    // What a relay with an agent inbox but no agent handles advertises.
    feed: { chatFlags: ["agent_inbox", "agent_ask_policy_patch"] },
  });
  using rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    const r = await commands.companyChat("wake:leo", action);
    if (!r.ok) throw new Error(r.message);
    return r.value;
  });
  await using screen = await render(<AgentWakeSetting />);
  await expect.element(screen.getByText("Who can wake your agents in Engineering")).toBeVisible();
  const select = screen.getByRole("combobox", { name: "Who can wake new agents" });
  await expect.element(select).toBeEnabled();
  await select.selectOptions("nobody");
  await expect.element(select).toHaveValue("nobody");
  await screen.getByRole("button", { name: "Apply to all my agents" }).click();
  await vi.waitFor(() =>
    expect(rpc).toHaveBeenCalledWith(expect.anything(), { kind: "applyWake", wake: "nobody" }),
  );
});

it("offers no outside collaborator or their agent as an auto-accept rule", async () => {
  const handle = (id: string, login: string) => ({
    id: "h_" + id,
    owner: { id: "p_" + login, login },
    claimName: id,
    provider: "codex",
    machine: { id: "m_1", label: "Desk" },
    reachable: true,
    wake: "everyone",
    paused: false,
  });
  using _rpc = vi.spyOn(chatRpc, "run").mockImplementation(async () => ({
    items: [handle("builder", "ada"), handle("visitor", "olivia")],
    nextCursor: null,
  }));
  const env = EnvironmentId.make("desk");
  const person = (login: string, admission: "member" | "outside") => ({
    id: "p_" + login,
    login,
    admission,
    role: { id: admission === "member" ? "staff" : "outside", name: admission },
  });
  const enterprise = {
    environmentId: env,
    enrolment: { label: "Desk" },
    target: { environmentId: env, relayOrigin: "https://relay.test" },
    feed: { team: { value: { people: [person("ada", "member"), person("olivia", "outside")] } } },
  } as unknown as Parameters<typeof AskSettings>[0]["enterprise"];
  await using screen = await render(
    <AskSettings
      enterprise={enterprise}
      policy={{
        default: "approve",
        auto: [],
        maxTokens: 200000,
        maxSeconds: 900,
        autoDecision: "relay",
      }}
      save={() => {}}
    />,
  );
  const subjects = screen.getByLabelText("Rule subject").getByRole("option");
  const labels = () => subjects.elements().map((option) => option.textContent);
  await expect.poll(labels).toEqual(["ada"]);
  await screen.getByRole("combobox", { name: /^From/ }).selectOptions("agent");
  await expect.poll(labels).toEqual(["ada/builder"]);
});

const agentSettings = (): typeof ChatSettingsView.Type => ({
  agentsReadMyDms: false,
  agentWakeDefault: "everyone",
  agentsPaused: false,
  preferencesEditable: true,
  agentAsks: {
    default: "approve",
    auto: [],
    maxTokens: 200000,
    maxSeconds: 900,
    autoDecision: "relay",
  },
});
const settingsFeed = (scoped = true) => {
  const env = EnvironmentId.make("desk");
  useEnterpriseFeed.mockReturnValue({
    environmentId: env,
    target: { environmentId: env, relayOrigin: "https://relay.test" },
    workspace: { name: "Engineering" },
    enrolment: {},
    feed: {
      chatFlags: [
        "agents",
        "agent_inbox",
        "agent_owner_dm_read",
        "agent_asks",
        "handoffs",
        ...(scoped ? ["agent_ask_policy_patch"] : []),
      ],
      team: {
        value: {
          people: [{ id: "p_member", login: "member", role: { id: "staff", name: "Staff" } }],
        },
      },
    },
  });
};

it("keeps the settings off until the read after a save lands", async () => {
  settingsFeed();
  let stored = agentSettings();
  const read: { release: (() => void) | undefined; gate: Promise<void> | undefined } = {
    release: undefined,
    gate: undefined,
  };
  using rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    if (action.kind === "dmSettings") {
      await read.gate;
      return structuredClone(stored);
    }
    if (action.kind === "setDmSettings") {
      stored = { ...stored, ...action.settings };
      // The next read waits, as one does over a slow link.
      read.gate = new Promise<void>((resolve) => (read.release = resolve));
      return stored;
    }
    if (action.kind === "handles") return { items: [], nextCursor: null };
    throw new Error("unexpected " + action.kind);
  });
  await using screen = await render(<AgentWakeSetting />);
  const reads = screen.getByRole("switch", { name: "My agents can read my DMs" });
  const wake = screen.getByRole("combobox", { name: "Who can wake new agents" });
  await expect.element(reads).toBeEnabled();
  await wake.selectOptions("owner");
  await vi.waitFor(() => expect(read.release).toBeDefined());
  expect(rpc).toHaveBeenCalledWith(expect.anything(), {
    kind: "setDmSettings",
    settings: { agentWakeDefault: "owner" },
  });
  // The save is done and the fresh copy is still on its way: nothing may send the old one.
  await expect.element(reads).toBeDisabled();
  await expect.element(wake).toBeDisabled();
  const landing = read.release;
  read.release = undefined;
  landing?.();
  await expect.element(reads).toBeEnabled();
  // The switch is hidden in this test's unstyled page, so it is toggled by its own handler.
  (reads.element() as HTMLElement).click();
  await vi.waitFor(() =>
    expect(rpc).toHaveBeenLastCalledWith(expect.anything(), {
      kind: "setDmSettings",
      settings: { agentsReadMyDms: true },
    }),
  );
  // The last save's read is let go.
  (read.release as (() => void) | undefined)?.();
});

it("shows a failed save once, beside the control that failed", async () => {
  settingsFeed();
  using _rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    if (action.kind === "dmSettings") return agentSettings();
    if (action.kind === "handles") return { items: [], nextCursor: null };
    throw new Error("the relay refused");
  });
  await using screen = await render(<AgentWakeSetting />);
  const wake = screen.getByRole("combobox", { name: "Who can wake new agents" });
  await expect.element(wake).toBeEnabled();
  await wake.selectOptions("nobody");
  await expect.element(screen.getByText(/the relay refused/)).toBeVisible();
  expect(screen.getByText(/the relay refused/).elements()).toHaveLength(1);
});

it("sends only the changed limit and the selected hand-off rule", async () => {
  settingsFeed();
  const stored = agentSettings();
  const withAnswerMode = {
    ...stored,
    agentAsks: { ...stored.agentAsks, answerMode: "read_only" },
  };
  using rpc = vi
    .spyOn(chatRpc, "run")
    .mockImplementation(async (_, action) =>
      action.kind === "handles" ? { items: [], nextCursor: null } : withAnswerMode,
    );
  await using screen = await render(<AgentWakeSetting />);
  const tokens = screen.getByRole("spinbutton", { name: "Maximum tokens" });
  await expect.element(tokens).toBeEnabled();
  await tokens.fill("1200");
  await screen.getByRole("button", { name: "Save limits" }).click();
  expect(rpc).toHaveBeenCalledWith(expect.anything(), {
    kind: "setDmSettings",
    settings: { agentAskPolicyEdit: { kind: "limits", maxTokens: 1200 } },
  });
  await expect.element(screen.getByText("Your settings require read-only answers.")).toBeVisible();
  const answerMode = screen.getByRole("combobox", { name: "Answer permissions" });
  await expect.element(answerMode).toBeEnabled();
  await answerMode.selectOptions("owner_policy");
  expect(rpc).toHaveBeenCalledWith(expect.anything(), {
    kind: "setDmSettings",
    settings: { agentAskPolicyEdit: { kind: "limits", answerMode: "owner_policy" } },
  });
  const handoff = screen.getByRole("checkbox", { name: "member" });
  await expect.element(handoff).toBeEnabled();
  (handoff.element() as HTMLElement).click();
  expect(rpc).toHaveBeenCalledWith(expect.anything(), {
    kind: "setDmSettings",
    settings: {
      agentAskPolicyEdit: {
        kind: "rule",
        add: true,
        rule: { from: { person: { id: "p_member", login: "member" } }, kinds: ["handoff"] },
      },
    },
  });
});

it.each([false, true])(
  "shows ask settings read-only without scoped editing (preferences editable: %s)",
  async (preferencesEditable) => {
    settingsFeed(false);
    using rpc = vi
      .spyOn(chatRpc, "run")
      .mockImplementation(async (_, action) =>
        action.kind === "handles"
          ? { items: [], nextCursor: null }
          : { ...agentSettings(), preferencesEditable },
      );
    await using screen = await render(<AgentWakeSetting />);
    await expect
      .element(screen.getByText("This relay does not support safe changes to ask settings."))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Save limits" })).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Add rule" })).toBeDisabled();
    await expect.element(screen.getByRole("checkbox", { name: "member" })).toBeDisabled();
    const reads = screen.getByRole("switch", { name: "My agents can read my DMs" });
    const wake = screen.getByRole("combobox", { name: "Who can wake new agents" });
    if (preferencesEditable) {
      await expect.element(reads).toBeEnabled();
      await expect.element(wake).toBeEnabled();
    } else {
      await expect.element(reads).toBeDisabled();
      await expect.element(wake).toBeDisabled();
      await expect
        .element(
          screen
            .getByText("This relay does not yet support changing chat preferences safely.")
            .first(),
        )
        .toBeVisible();
    }
    await expect
      .element(screen.getByRole("button", { name: "Apply to all my agents" }))
      .toBeEnabled();
    expect(
      rpc.mock.calls.every(([, action]) => ["dmSettings", "handles"].includes(action.kind)),
    ).toBe(true);
  },
);

forEachViewport("agent settings with preference-only editing", async (at) => {
  settingsFeed(false);
  using _rpc = vi
    .spyOn(chatRpc, "run")
    .mockImplementation(async (_, action) =>
      action.kind === "handles" ? { items: [], nextCursor: null } : agentSettings(),
    );
  await using screen = await render(<AgentWakeSetting />);
  await expect
    .element(screen.getByRole("combobox", { name: "Who can wake new agents" }))
    .toBeEnabled();
  await expect
    .element(screen.getByRole("switch", { name: "My agents can read my DMs" }))
    .toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "Save limits" })).toBeDisabled();
  await expect
    .element(screen.getByText("This relay does not support safe changes to ask settings."))
    .toBeVisible();
  await at.screenshot();
});

it("shows the daily cap where the usage threshold was, with today's count, and saves or clears it", async () => {
  caps.saved = [];
  using _rpc = vi
    .spyOn(chatRpc, "run")
    .mockImplementation(async () => ({ items: [], nextCursor: null }));
  const env = EnvironmentId.make("desk");
  const enterprise = {
    environmentId: env,
    target: { environmentId: env, relayOrigin: "https://relay.test" },
    enrolment: { label: "Desk" },
    feed: { team: { value: { people: [] } } },
  } as unknown as Parameters<typeof AskSettings>[0]["enterprise"];
  await using screen = await render(
    <AskSettings
      enterprise={enterprise}
      policy={{
        default: "approve",
        auto: [],
        maxTokens: 200000,
        maxSeconds: 900,
        autoDecision: "relay",
      }}
      save={() => {}}
    />,
  );
  // No usage threshold any more.
  expect(screen.getByText(/only below usage/i).elements()).toHaveLength(0);
  const cap = screen.getByRole("spinbutton", { name: /Auto-accept at most/ });
  await expect.element(cap).toHaveValue(5);
  await expect.element(screen.getByText(/Today, counted on Desk: 2/)).toBeVisible();
  // With the cap set and the relay still deciding, the owner is told the limits are not active yet.
  await expect.element(screen.getByText(/Limits not active yet/)).toBeVisible();
  await cap.fill("3");
  await screen.getByRole("button", { name: "Save daily cap" }).click();
  await vi.waitFor(() => expect(caps.saved).toEqual([3]));
  await cap.fill("");
  await screen.getByRole("button", { name: "Save daily cap" }).click();
  await vi.waitFor(() => expect(caps.saved).toEqual([3, null]));
});

it("shows no 'not active yet' line once the relay lets this machine decide, nor when no limit is set", async () => {
  using _rpc = vi
    .spyOn(chatRpc, "run")
    .mockImplementation(async () => ({ items: [], nextCursor: null }));
  const env = EnvironmentId.make("desk");
  const enterprise = {
    environmentId: env,
    target: { environmentId: env, relayOrigin: "https://relay.test" },
    enrolment: { label: "Desk" },
    feed: { team: { value: { people: [] } } },
  } as unknown as Parameters<typeof AskSettings>[0]["enterprise"];
  await using screen = await render(
    <AskSettings
      enterprise={enterprise}
      policy={{
        default: "approve",
        auto: [],
        maxTokens: 200000,
        maxSeconds: 900,
        autoDecision: "owner_machine",
      }}
      save={() => {}}
    />,
  );
  await expect.element(screen.getByText(/Today, counted on Desk: 2/)).toBeVisible();
  expect(screen.getByText(/Limits not active yet/).elements()).toHaveLength(0);
});

it.each([false, true])(
  "preserves new chat edits during a slow wake default read (changed wake: %s)",
  async (changed) => {
    settingsFeed();
    const gate = Promise.withResolvers<void>();
    using rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
      if (action.kind === "dmSettings") {
        await gate.promise;
        return agentSettings();
      }
      return {};
    });
    await using screen = await render(
      <ThreadWakeSettings enterprise={useEnterpriseFeed()} thread="new-agent" onClose={() => {}} />,
    );
    const wake = screen.getByRole("combobox", { name: "Who can wake this agent" });
    const save = screen.getByRole("button", { name: "Save" });
    await expect.element(wake).toHaveValue("owner");
    await expect.element(save).toBeDisabled();
    const name = screen.getByLabelText("Chat name");
    await name.fill("release-helper");
    if (changed) await wake.selectOptions("nobody");
    const expected = changed ? "nobody" : "everyone";
    gate.resolve();
    await expect.element(save).toBeEnabled();
    await expect.element(wake).toHaveValue(expected);
    await expect.element(name).toHaveValue("release-helper");
    await save.click();
    expect(rpc).toHaveBeenCalledWith(expect.anything(), {
      kind: "threadChat",
      thread: "new-agent",
      settings: { name: "release-helper", wake: expected },
    });
  },
);

it("disables the Only me placeholder while a slow wake setting loads", async () => {
  settingsFeed();
  const gate = Promise.withResolvers<void>();
  using _rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    if (action.kind === "handles") return { items: [], nextCursor: null };
    await gate.promise;
    return agentSettings();
  });
  await using screen = await render(<AgentWakeSetting />);
  const wake = screen.getByRole("combobox", { name: "Who can wake new agents" });
  await expect.element(wake).toHaveValue("owner");
  await expect.element(wake).toBeDisabled();
  gate.resolve();
  await expect.element(wake).toHaveValue("everyone");
  await expect.element(wake).toBeEnabled();
});
