// Banneret Hub: the composer's Banneret chip and its settings popover, and Settings → Banneret.
import { createMemoryHistory } from "@tanstack/react-router";
import {
  memoryAllowed,
  memoryBoxes,
  memoryChoices,
  resolveMemoryBoxes,
  resolveSetting,
  settingChoices,
  type BanneretSettingsState,
  type CompanyMemoryRule,
  type CompanyToolRule,
  type MemoryRole,
  type MemoryBoxes,
  type MemorySetting,
  type SettingRow,
  type ToolSettingValue,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import "~/index.css";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { answerRpc, ENVIRONMENT_ID, type FakeDriver } from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { banneretSettingsFeed, forgetPopoverViewForTests } from "./BanneretSettings";
import { budgetResult } from "./memoryChip/fixtures.testkit";
import { keepBrowserStorage } from "./test/browserStorage";
import {
  expectClickable,
  expectInside,
  expectNoOverlap,
  expectUnclipped,
  forEachViewport,
  numbered,
} from "./test/viewports";

// App imports start primary discovery, so its HTTP fixture must already be installed.
const { thread } = await vi.hoisted(async () => {
  const { installFakeEnvironment, threadWithHistory } = await import("../../test/fakeEnvironment");
  const thread = threadWithHistory("banneret-settings", 1);
  installFakeEnvironment([thread]);
  return { thread };
});

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const TOOLS = [
  ["banneret_chat_post", "Post to a channel"],
  ["banneret_chat_reply", "Reply in a channel thread"],
  ["banneret_chat_ask", "Ask a person in chat"],
  ["banneret_chat_progress", "Post a progress update"],
  ["banneret_task", "Change a task"],
  ["banneret_lease_take", "Take a task lease"],
  ["banneret_lease_release", "Release a task lease"],
  ["banneret_lease_withdraw", "Withdraw a lease request"],
] as const;

interface World {
  company?: {
    name: string;
    rules: Record<string, CompanyToolRule>;
    memory?: CompanyMemoryRule | null;
  };
  thread: Record<string, ToolSettingValue | MemoryBoxes>;
  personal: Record<string, ToolSettingValue | MemoryBoxes>;
  /** The thread's role; an ordinary chat unless a test says otherwise. */
  role?: MemoryRole;
  /** The server could not read the local settings file. */
  warning?: string;
  noApprovals?: boolean;
  /** The built-in tool rows the server sends for the thread; unset, every one. */
  threadTools?: ReadonlyArray<string>;
}

const roles: ReadonlyArray<MemoryRole> = ["ordinary", "projectOrchestrator", "globalOrchestrator"];

/** The Memory rows, built with the same resolver the server uses. */
function memoryOf(world: World, forThread: boolean): MemorySetting[] {
  const company = forThread ? world.company?.memory : undefined;
  return (forThread ? [world.role ?? "ordinary"] : roles).map((role) => {
    const layers = {
      role,
      company,
      thread: forThread ? (world.thread.memory as MemoryBoxes | undefined) : undefined,
      personal: world.personal[`memory:${role}`] as MemoryBoxes | undefined,
      takesDefaults: true,
      hasProject: true,
    };
    const own = forThread ? layers.thread : layers.personal;
    const allowed = memoryAllowed(company);
    return {
      role,
      ...resolveMemoryBoxes(layers),
      choices: memoryChoices(layers),
      ...(allowed.length < memoryBoxes.length && { allowed }),
      ...(own !== undefined && {
        resetTo: resolveMemoryBoxes(
          forThread ? { ...layers, thread: undefined } : { ...layers, personal: undefined },
        ).boxes,
      }),
    };
  });
}

/** The server's rows, built with the same resolver the server uses. */
function stateOf(world: World, forThread: boolean): BanneretSettingsState {
  const company = forThread ? world.company : undefined;
  const layers = (id: string) => ({
    company: company?.rules[id],
    thread: forThread ? (world.thread[id] as ToolSettingValue | undefined) : undefined,
    personal: world.personal[id] as ToolSettingValue | undefined,
    takesDefaults: true,
  });
  const row = (
    id: string,
    name: string,
    group: string,
    kind: "relay" | "tool" | "plugin",
    relay?: ToolSettingValue,
  ): SettingRow => {
    const all = { ...layers(id), kind, relay };
    const resolved = resolveSetting(all);
    return {
      id,
      name,
      group,
      choices: settingChoices(kind),
      ...resolved,
      ...(resolved.source === "thread" && {
        resetTo: resolveSetting({ ...all, thread: undefined }).value,
      }),
    };
  };
  const relay = row("relay", "Relay", "relay", "relay");
  const sent = (id: string) => !forThread || !world.threadTools || world.threadTools.includes(id);
  return {
    rows: world.noApprovals
      ? []
      : [
          relay,
          ...TOOLS.filter(([id]) => sent(id)).map(([id, name]) =>
            row(id, name, "banneret", "tool", relay.value),
          ),
          ...(sent("banneret_skill_delete")
            ? [row("banneret_skill_delete", "Delete a skill", "banneret", "tool", relay.value)]
            : []),
          row("tracker_issue_create", "Issue create", "plugin:tracker", "plugin"),
        ],
    groups: forThread
      ? [
          { id: "banneret", name: "Banneret tools", on: true },
          { id: "plugin:tracker", name: "Tracker", on: true },
        ]
      : [],
    ...(company && { company: company.name }),
    memory: memoryOf(world, forThread),
    ...(world.warning && { warning: world.warning }),
  };
}

/** Serves the settings for the thread and for Settings, and records what is saved. */
function serve(resources: DisposableStack, world: World) {
  const watchers = new Set<{ queue: Queue.Enqueue<BanneretSettingsState>; thread: boolean }>();
  const saved: unknown[] = [];
  const push = () => {
    for (const watcher of watchers)
      Queue.offerUnsafe(watcher.queue, stateOf(world, watcher.thread));
  };
  resources.use(
    answerRpc("server.banneretSettingsWatch", (input: { target: unknown }) =>
      Stream.callback<BanneretSettingsState>((queue) =>
        Effect.sync(() => {
          const watcher = { queue, thread: input.target !== null };
          watchers.add(watcher);
          Queue.offerUnsafe(queue, stateOf(world, watcher.thread));
        }),
      ),
    ),
  );
  resources.use(
    answerRpc(
      "server.banneretSettingsSet",
      (input: { target: unknown; id: string; value: ToolSettingValue | MemoryBoxes | null }) =>
        Effect.sync(() => {
          saved.push({ thread: input.target !== null, id: input.id, value: input.value });
          const values = input.target === null ? world.personal : world.thread;
          if (input.value === null) delete values[input.id];
          else values[input.id] = input.value;
          push();
          return stateOf(world, input.target !== null);
        }),
    ),
  );
  return saved;
}

async function start(resources: DisposableStack, world: World, path?: string) {
  resources.use(keepBrowserStorage());
  forgetPopoverViewForTests();
  const settings = getClientSettings();
  resources.defer(() => __setClientSettingsForTests(settings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const saved = serve(resources, world);
  // A feed another test left mounted would answer from its own fake server.
  for (const target of [{ threadId: thread.id }, null])
    appAtomRegistry.refresh(
      banneretSettingsFeed({ environmentId: ENVIRONMENT_ID, input: { target } }),
    );
  const router = getRouter(
    createMemoryHistory({ initialEntries: [path ?? "/" + ENVIRONMENT_ID + "/" + thread.id] }),
  );
  await router.load();
  return { saved, router, app: await render(<AppRoot router={router} />, { router: false }) };
}

const companyWorld = (): World => ({
  company: {
    name: "Example Company",
    rules: {
      banneret_task: { value: "off", locked: true },
      banneret_chat_post: { value: "off", locked: false },
    },
  },
  thread: {},
  personal: {},
});

const chip = () => page.getByRole("button", { name: /^Banneret settings/ });
const popover = () => page.getByRole("dialog").filter({ has: page.getByLabelText("Sections") });
const row = (id: string) => document.querySelector<HTMLElement>(`[data-banneret-setting="${id}"]`);

it("sits after the model picker and names only what this thread changed", async () => {
  using resources = new DisposableStack();
  const { saved, app } = await start(resources, companyWorld());
  await using _app = app;
  await expect.element(chip()).toHaveAccessibleName("Banneret settings");
  const picker = document.querySelector("[data-chat-provider-model-picker]")!;
  expect(picker.getBoundingClientRect().right).toBeLessThanOrEqual(
    chip().element().getBoundingClientRect().left,
  );
  // Full access is the default code mode, so the upstream code chip stays hidden.
  await expect.element(page.getByRole("button", { name: /^Permissions:/ })).not.toBeInTheDocument();

  await userEvent.click(chip());
  const askFirst = page.getByRole("radio", { name: /^Ask first/ });
  await expect
    .element(page.getByRole("radio", { name: /^Allow/ }))
    .toHaveAttribute("aria-checked", "true");
  await expect
    .element(page.getByText("Ask before an agent writes to the company relay."))
    .toBeVisible();
  await expect.element(page.getByText("Agents write to the relay without asking.")).toBeVisible();
  await expect.element(page.getByText("Built-in default")).toBeVisible();
  await userEvent.click(askFirst);
  expect(saved).toEqual([{ thread: true, id: "relay", value: "ask" }]);
  await expect.element(chip()).toHaveAccessibleName("Banneret settings, 1 change");
  await expect.element(page.getByRole("button", { name: "Reset to Allow" })).toBeVisible();

  // A second change adds to the count; the lock and the company default do not count.
  await userEvent.click(page.getByRole("button", { name: "Tools" }));
  const reply = page.getByRole("radiogroup", { name: "Reply in a channel thread" });
  await userEvent.click(reply.getByRole("radio", { name: "Off" }));
  await expect.element(chip()).toHaveAccessibleName("Banneret settings, 2 changes");
  expect(row("banneret_chat_reply")?.textContent).toContain("Reset to Ask");
  await userEvent.click(page.getByRole("button", { name: "Reset to Ask" }));
  await expect.element(chip()).toHaveAccessibleName("Banneret settings, 1 change");
});

it("switches sections from the rail, with a dot on a section this thread changed", async () => {
  using resources = new DisposableStack();
  const world = companyWorld();
  world.thread.banneret_lease_take = "off";
  const { app } = await start(resources, world);
  await using _app = app;
  await userEvent.click(chip());
  const relay = page.getByRole("button", { name: "Relay", exact: true });
  const tools = page.getByRole("button", { name: "Tools", exact: true });
  await expect.element(relay).toHaveAttribute("aria-pressed", "true");
  expect(tools.element().querySelector("[data-banneret-changed]")).not.toBeNull();
  expect(relay.element().querySelector("[data-banneret-changed]")).toBeNull();
  await userEvent.click(tools);
  await expect.element(tools).toHaveAttribute("aria-pressed", "true");
  await expect
    .element(page.getByText("Tools that write · Auto runs, Ask shows a card, Off blocks"))
    .toBeVisible();
  // Plain name first, the tool id below it.
  expect(row("banneret_chat_reply")?.textContent).toContain("Reply in a channel thread");
  expect(row("banneret_chat_reply")?.textContent).toContain("banneret_chat_reply");
  expect(row("banneret_chat_reply")?.textContent).toContain("Follows Relay");
  // Every tool row, a plugin's included, offers the same choices.
  const plugin = page.getByRole("radiogroup", { name: "Issue create" });
  await expect.element(plugin.getByRole("radio", { name: "Auto" })).toBeVisible();
  await expect.element(plugin.getByRole("radio", { name: "Off" })).toBeVisible();
  await expect.element(page.getByRole("switch", { name: "Tracker in this thread" })).toBeChecked();
});

it("explains a chat without approval rows and keeps group controls available", async () => {
  using resources = new DisposableStack();
  resources.defer(() => void page.viewport(1280, 800));
  await page.viewport(390, 844);
  const { saved, app } = await start(resources, { thread: {}, personal: {}, noApprovals: true });
  await using _app = app;
  await userEvent.click(chip());
  await expect.element(popover().getByText(/Relay settings appear when/)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Tools", exact: true }));
  await expect
    .element(popover().getByText("No tools in this chat have individual approval settings."))
    .toBeVisible();
  await expect
    .element(popover().getByRole("switch", { name: "Banneret tools in this thread" }))
    .toBeEnabled();
  await expect.element(popover().getByText(/once an agent has used them/)).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Memory", exact: true }));
  await expect.element(popover().getByText(/With no box ticked/)).toBeVisible();
  expect(saved).toEqual([]);
});

it("explains settings without tool defaults", async () => {
  using resources = new DisposableStack();
  const { saved, app } = await start(
    resources,
    { ...companyWorld(), noApprovals: true },
    "/settings/banneret",
  );
  await using _app = app;
  await expect.element(page.getByText(/Relay defaults appear when/)).toBeVisible();
  await expect
    .element(page.getByText("No tools have approval defaults you can change."))
    .toBeVisible();
  expect(saved).toEqual([]);
});

it("lists only the tool rows the server sends for the thread", async () => {
  using resources = new DisposableStack();
  // A Personal No project chat whose agent is offered one built-in write tool.
  const { app } = await start(resources, {
    thread: {},
    personal: {},
    threadTools: ["banneret_lease_take"],
  });
  await using _app = app;
  await userEvent.click(chip());
  await userEvent.click(page.getByRole("button", { name: "Tools", exact: true }));
  await expect.element(page.getByRole("radiogroup", { name: "Take a task lease" })).toBeVisible();
  const shown = [
    ...document.querySelectorAll<HTMLElement>(
      '[data-banneret-group="banneret"] [data-banneret-setting]',
    ),
  ].map((element) => element.dataset.banneretSetting);
  expect(shown).toEqual(["banneret_lease_take"]);
  for (const [id] of TOOLS) if (id !== "banneret_lease_take") expect(row(id)).toBeNull();
  expect(row("banneret_skill_delete")).toBeNull();
});

it("reopens on the section and scroll position the person left", async () => {
  using resources = new DisposableStack();
  const { app } = await start(resources, companyWorld());
  await using _app = app;
  await userEvent.click(chip());
  await userEvent.click(page.getByRole("button", { name: "Tools", exact: true }));
  const scroller = () => row("banneret_task")!.closest<HTMLElement>(".overflow-y-auto")!;
  await expect.poll(() => scroller().scrollHeight > scroller().clientHeight).toBe(true);
  scroller().scrollTop = 120;
  await expect.poll(() => scroller().scrollTop).toBe(120);
  await userEvent.keyboard("{Escape}");
  await expect.element(popover()).not.toBeInTheDocument();
  await userEvent.click(chip());
  await expect
    .element(page.getByRole("button", { name: "Tools", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => scroller().scrollTop).toBe(120);
  // Another section starts at its top, and is what the next reopen shows.
  await userEvent.click(page.getByRole("button", { name: "Relay", exact: true }));
  await userEvent.keyboard("{Escape}");
  await userEvent.click(chip());
  await expect
    .element(page.getByRole("button", { name: "Relay", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
});

it("finds settings by name or tool id across sections", async () => {
  using resources = new DisposableStack();
  const { app } = await start(resources, companyWorld());
  await using _app = app;
  await userEvent.click(chip());
  await userEvent.fill(page.getByRole("searchbox", { name: "Search Banneret settings" }), "lease");
  await expect.element(page.getByText(`Tools · 3 of ${TOOLS.length + 2}`)).toBeVisible();
  for (const id of ["banneret_lease_take", "banneret_lease_release", "banneret_lease_withdraw"])
    expect(row(id)).not.toBeNull();
  expect(row("banneret_chat_post")).toBeNull();
  for (const name of ["Relay", "Tools"])
    await expect
      .element(page.getByRole("button", { name, exact: true }))
      .toHaveAttribute("aria-pressed", "false");
  await userEvent.fill(
    page.getByRole("searchbox", { name: "Search Banneret settings" }),
    "absent-tool",
  );
  await expect.element(popover().getByText("No tools match your search.")).toBeVisible();
});

it("shows a company lock as set by the company, and its default as a value to change", async () => {
  using resources = new DisposableStack();
  const { saved, app } = await start(resources, companyWorld());
  await using _app = app;
  await userEvent.click(chip());
  await userEvent.click(page.getByRole("button", { name: "Tools", exact: true }));
  const locked = page.getByRole("radiogroup", { name: "Change a task" });
  await expect.element(locked).toHaveAttribute("aria-disabled", "true");
  await expect.element(locked.getByRole("radio", { name: "Auto" })).toBeDisabled();
  expect(row("banneret_task")?.textContent).toContain("Set by Example Company");
  await page.getByText("Set by Example Company").hover();
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(
      "Ask a workspace admin to change it.",
    ),
  );
  expect(row("banneret_chat_post")?.textContent).toContain("Company default");
  await expect.element(chip()).toHaveAccessibleName("Banneret settings");
  expect(saved).toEqual([]);
});

it("shows no company rows in Personal", async () => {
  using resources = new DisposableStack();
  const { app } = await start(resources, {
    thread: {},
    personal: { banneret_chat_post: "auto" },
  });
  await using _app = app;
  await userEvent.click(chip());
  await userEvent.click(page.getByRole("button", { name: "Tools", exact: true }));
  expect(row("banneret_chat_post")?.textContent).toContain("Your default");
  expect(popover().element().textContent).not.toMatch(/Company default|Set by/);
  await expect.element(chip()).toHaveAccessibleName("Banneret settings");
});

it("opens Settings → Banneret from the footer, with the same sections and no thread level", async () => {
  using resources = new DisposableStack();
  const { saved, router, app } = await start(resources, {
    thread: {},
    personal: { banneret_lease_take: "off" },
  });
  await using _app = app;
  await userEvent.click(chip());
  await userEvent.click(page.getByRole("link", { name: "Defaults in Settings → Banneret" }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/settings/banneret"));
  await expect.element(page.getByRole("heading", { name: "Relay" })).toBeVisible();
  await expect.element(page.getByRole("heading", { name: "Tools" })).toBeVisible();
  expect(row("banneret_lease_take")?.textContent).toContain("Your default");
  expect(document.body.textContent).not.toContain("This thread");
  await expect
    .element(page.getByRole("switch", { name: /in this thread/ }))
    .not.toBeInTheDocument();
  await userEvent.click(
    page.getByRole("radiogroup", { name: "Post to a channel" }).getByRole("radio", { name: "Off" }),
  );
  expect(saved).toEqual([{ thread: false, id: "banneret_chat_post", value: "off" }]);
});

forEachViewport("Banneret chip and settings popover", async (at) => {
  using resources = new DisposableStack();
  const world = companyWorld();
  world.thread.banneret_chat_reply = "auto";
  const { app } = await start(resources, world);
  await using _app = app;
  await expect.element(chip()).toBeVisible();
  const send = document.querySelector('[data-chat-composer-footer] button[type="submit"]');
  expectUnclipped(chip().element(), "Banneret chip");
  expectNoOverlap({
    picker: document.querySelector("[data-chat-provider-model-picker]")!,
    chip: chip().element(),
    ...(send ? { send } : {}),
  });
  await userEvent.click(chip());
  await userEvent.click(page.getByRole("button", { name: "Tools", exact: true }));
  await expect.element(page.getByRole("radiogroup", { name: "Change a task" })).toBeVisible();
  const panel = document.querySelector<HTMLElement>("[data-banneret-settings]")!;
  // The popup scales in from 98%, so its rect is short until that transition ends.
  await Promise.all(
    document
      .getAnimations()
      .filter((animation) => (animation.effect as KeyframeEffect | null)?.target?.contains(panel))
      .map((animation) => animation.finished),
  );
  expectUnclipped(panel, "Banneret settings popover");
  expect(panel.offsetWidth).toBe(416);
  await at.screenshot();
});

forEachViewport("Banneret chip after the code chip", async (at) => {
  using resources = new DisposableStack();
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  useComposerDraftStore.getState().setRuntimeMode(ref, "auto-accept-edits");
  resources.defer(() => useComposerDraftStore.getState().setRuntimeMode(ref, null));
  const world = companyWorld();
  // Allow shows on the chip where it changes the person's own Ask first.
  world.personal.relay = "ask";
  world.thread.relay = "auto";
  const { app } = await start(resources, world);
  await using _app = app;
  const code = page.getByRole("button", { name: /^Permissions:/ });
  await expect.element(chip()).toHaveAccessibleName("Banneret settings, Allow");
  const send = document.querySelector('[data-chat-composer-footer] button[type="submit"]');
  const controls = {
    picker: document.querySelector("[data-chat-provider-model-picker]")!,
    chip: chip().element(),
    ...(code.query() ? { code: code.element() } : {}),
    ...(send ? { send } : {}),
  };
  expectUnclipped(chip().element(), "Banneret chip");
  expectNoOverlap(controls);
  if (controls.code)
    expect(controls.code.getBoundingClientRect().right).toBeLessThanOrEqual(
      chip().element().getBoundingClientRect().left,
    );
  await at.screenshot();
});

// At 1280 px the right panel leaves the message box under 400 px, so the row of controls has to count
// the Banneret and Memory chips when it decides what fits.
forEachViewport(
  "message box controls beside the right panel",
  async (at) => {
    using resources = new DisposableStack();
    resources.use(answerRpc("server.banneretMemoryBudget", () => Effect.succeed(budgetResult())));
    const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
    useRightPanelStore.getState().open(ref, "files");
    resources.defer(() => useRightPanelStore.getState().close(ref));
    // A permissions chip and a changed setting, so the row is as full as a real thread's.
    useComposerDraftStore.getState().setRuntimeMode(ref, "auto-accept-edits");
    resources.defer(() => useComposerDraftStore.getState().setRuntimeMode(ref, null));
    const world = companyWorld();
    world.thread.banneret_chat_reply = "auto";
    const { app } = await start(resources, world);
    await using _app = app;
    const memory = page.getByRole("button", { name: /^Memory:/ });
    await expect.element(chip()).toBeVisible();
    await expect.element(memory).toBeVisible();
    const footer = document.querySelector("[data-chat-composer-footer]")!;
    const box = footer.closest("form")!;
    expect(box.getBoundingClientRect().width).toBeLessThan(500);
    // The row measures itself again after each chip arrives.
    await vi.waitFor(() => {
      const controls = [...footer.querySelectorAll("button")].filter((button) =>
        button.checkVisibility({ visibilityProperty: true }),
      );
      for (const control of controls)
        expectInside(control, box.getBoundingClientRect(), control.ariaLabel ?? "control");
      expectNoOverlap(numbered("control", controls));
    });
    expectClickable(chip().element(), "Banneret chip");
    expectClickable(memory.element(), "Memory chip");
    await at.screenshot();
  },
  [{ id: "1280x800", width: 1280, height: 800, deviceScaleFactor: 1 }],
);

const memorySection = () => document.querySelector<HTMLElement>('[data-banneret-section="memory"]');

it("sets this chat's Memory from the rail, counting it as a change", async () => {
  using resources = new DisposableStack();
  const { saved, app } = await start(resources, { thread: {}, personal: {} });
  await using _app = app;
  await userEvent.click(chip());
  const memory = page.getByRole("button", { name: "Memory", exact: true });
  await userEvent.click(memory);
  await expect
    .element(page.getByRole("checkbox", { name: /^This chat/ }))
    .toHaveAttribute("aria-checked", "true");
  for (const label of ["This chat", "Project", "Workspace", "Personal"])
    await expect
      .element(page.getByRole("checkbox", { name: new RegExp(`^${label}`) }))
      .toBeEnabled();
  expect(memorySection()?.textContent).toContain("Built-in for an ordinary chat");
  expect(memorySection()?.textContent).toContain("With no box ticked, memory is off.");
  await userEvent.click(page.getByRole("checkbox", { name: /^Project/ }));
  expect(saved).toEqual([{ thread: true, id: "memory", value: ["chat", "project"] }]);
  await expect.element(chip()).toHaveAccessibleName("Banneret settings, 1 change");
  expect(memory.element().querySelector("[data-banneret-changed]")).not.toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Reset to This chat" }));
  await expect.element(chip()).toHaveAccessibleName("Banneret settings");
});

it("shows the boxes a company allows as a lock row, with the others blocked", async () => {
  using resources = new DisposableStack();
  const world = companyWorld();
  world.company!.memory = { allowed: ["chat", "project"] };
  world.personal["memory:ordinary"] = ["chat", "personal"];
  const { saved, app } = await start(resources, world);
  await using _app = app;
  await userEvent.click(chip());
  await userEvent.click(page.getByRole("button", { name: "Memory", exact: true }));
  await expect
    .element(page.getByRole("checkbox", { name: /^This chat/ }))
    .toHaveAttribute("aria-checked", "true");
  expect(memorySection()?.dataset.source).toBe("lock");
  expect(memorySection()?.textContent).toContain("Capped by Example Company");
  for (const label of ["Workspace", "Personal"])
    await expect
      .element(page.getByRole("checkbox", { name: new RegExp(`^${label}`) }))
      .toBeDisabled();
  expect(memorySection()?.textContent).toContain("Not allowed by Example Company");
  await expect.element(page.getByRole("checkbox", { name: /^Project/ })).toBeEnabled();
  expect(saved).toEqual([]);
});

it("warns when the settings cannot be read, and blocks every change", async () => {
  using resources = new DisposableStack();
  const warning = "Your Banneret settings could not be read.";
  const { saved, app } = await start(resources, { thread: {}, personal: {}, warning });
  await using _app = app;
  await userEvent.click(chip());
  await expect.element(popover().getByRole("alert")).toHaveTextContent(warning);
  await userEvent.click(page.getByRole("button", { name: "Memory", exact: true }));
  for (const label of ["This chat", "Project", "Workspace", "Personal"])
    await expect
      .element(page.getByRole("checkbox", { name: new RegExp(`^${label}`) }))
      .toBeDisabled();
  expect(saved).toEqual([]);
});

it("shows a read failure instead of explaining missing approvals as workspace policy", async () => {
  using resources = new DisposableStack();
  const warning = "Your Banneret settings could not be read.";
  const { app } = await start(resources, { thread: {}, personal: {}, warning, noApprovals: true });
  await using _app = app;
  await userEvent.click(chip());
  await expect.element(popover().getByRole("alert")).toHaveTextContent(warning);
  expect(popover().element().textContent).not.toContain("Relay settings appear");
  await userEvent.click(page.getByRole("button", { name: "Tools", exact: true }));
  await expect
    .element(popover().getByRole("switch", { name: "Banneret tools in this thread" }))
    .toBeDisabled();
  expect(popover().element().textContent).not.toContain("No tools in this chat");
});

it("sets each role's Memory default in Settings → Banneret", async () => {
  using resources = new DisposableStack();
  const { saved, app } = await start(resources, { thread: {}, personal: {} }, "/settings/banneret");
  await using _app = app;
  await expect.element(page.getByRole("heading", { name: "Memory per thread" })).toBeVisible();
  const ordinary = page.getByRole("group", { name: "Memory for ordinary chats" });
  await expect
    .element(ordinary.getByRole("checkbox", { name: "Chat" }))
    .toHaveAttribute("aria-checked", "true");
  const main = page.getByRole("group", { name: "Memory for main orchestrators" });
  for (const label of ["Chat", "Workspace", "Personal"])
    await expect
      .element(main.getByRole("checkbox", { name: label }))
      .toHaveAttribute("aria-checked", "true");
  await userEvent.click(ordinary.getByRole("checkbox", { name: "Project" }));
  expect(saved).toEqual([{ thread: false, id: "memory:ordinary", value: ["chat", "project"] }]);
  await expect
    .element(ordinary.getByRole("checkbox", { name: "Project" }))
    .toHaveAttribute("aria-checked", "true");
});

forEachViewport("Banneret settings Memory section", async (at) => {
  using resources = new DisposableStack();
  const world = companyWorld();
  world.company!.memory = { allowed: ["chat", "project"] };
  world.thread.memory = ["chat", "project"];
  const { app } = await start(resources, world);
  await using _app = app;
  await userEvent.click(chip());
  await userEvent.click(page.getByRole("button", { name: "Memory", exact: true }));
  await expect.element(page.getByRole("group", { name: "Memory" })).toBeVisible();
  const panel = document.querySelector<HTMLElement>("[data-banneret-settings]")!;
  expectUnclipped(panel, "Banneret settings popover");
  expectUnclipped(memorySection()!, "Memory section");
  await at.screenshot();
});

it("fits the popover and its footer inside a phone-width window", async () => {
  using resources = new DisposableStack();
  resources.defer(() => void page.viewport(1280, 800));
  await page.viewport(390, 844);
  const { app } = await start(resources, companyWorld());
  await using _app = app;
  await userEvent.click(chip());
  await userEvent.click(page.getByRole("button", { name: "Tools", exact: true }));
  const box = popover().element().querySelector("[data-banneret-settings]")!;
  await vi.waitFor(() => expectUnclipped(box, "the Banneret popover", "x"));
  expectClickable(
    page.getByRole("link", { name: "Defaults in Settings → Banneret" }).element(),
    "the footer link",
  );
  const reply = page.getByRole("radiogroup", { name: "Reply in a channel thread" });
  expectClickable(reply.getByRole("radio", { name: "Off" }).element(), "the Off button");
  for (const setting of box.querySelectorAll("[data-banneret-setting]"))
    expect(setting.scrollWidth, "a setting's row is not cut off").toBeLessThanOrEqual(
      setting.clientWidth + 1,
    );
});

it("keeps Settings → Memory's button inside a phone-width window", async () => {
  using resources = new DisposableStack();
  resources.defer(() => void page.viewport(1280, 800));
  await page.viewport(390, 844);
  resources.use(answerRpc("memory.getSetting", () => Effect.succeed(false)));
  resources.use(
    answerRpc("memory.setSetting", ({ enabled }: { enabled: boolean }) => Effect.succeed(enabled)),
  );
  const { app } = await start(resources, { thread: {}, personal: {} }, "/settings/memory");
  await using _app = app;
  const open = page.getByRole("button", { name: "Manage memory and workflow reviews" }).first();
  const toggle = page.getByRole("switch", { name: /Use Banneret memory on/ }).first();
  await expect.element(toggle).toBeEnabled();
  await expect.element(open).not.toBeInTheDocument();
  await toggle.click();
  await expect.element(open).toBeVisible();
  expectUnclipped(open.element(), "the memory button", "x");
  await toggle.click();
  await expect.element(open).not.toBeInTheDocument();
});
