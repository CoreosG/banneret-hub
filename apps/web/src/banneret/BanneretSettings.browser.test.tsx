// Banneret Hub: the composer's Banneret chip and its settings popover, and Settings → Banneret.
import { createMemoryHistory } from "@tanstack/react-router";
import {
  resolveSetting,
  settingChoices,
  type BanneretSettingsState,
  type CompanyToolRule,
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
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { answerRpc, ENVIRONMENT_ID, type FakeDriver } from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { banneretSettingsFeed } from "./BanneretSettings";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectNoOverlap, expectUnclipped, forEachViewport } from "./test/viewports";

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
  company?: { name: string; rules: Record<string, CompanyToolRule> };
  thread: Record<string, ToolSettingValue>;
  personal: Record<string, ToolSettingValue>;
}

/** The server's rows, built with the same resolver the server uses. */
function stateOf(world: World, forThread: boolean): BanneretSettingsState {
  const company = forThread ? world.company : undefined;
  const layers = (id: string) => ({
    company: company?.rules[id],
    thread: forThread ? world.thread[id] : undefined,
    personal: world.personal[id],
    takesDefaults: true,
  });
  const row = (
    id: string,
    name: string,
    group: string,
    kind: "relay" | "tool" | "plugin",
    sensitive = false,
    relay?: ToolSettingValue,
  ): SettingRow => {
    const all = { ...layers(id), kind, sensitive, relay };
    const resolved = resolveSetting(all);
    return {
      id,
      name,
      group,
      choices: settingChoices(kind, sensitive),
      ...resolved,
      ...(resolved.source === "thread" && {
        resetTo: resolveSetting({ ...all, thread: undefined }).value,
      }),
    };
  };
  const relay = row("relay", "Relay", "relay", "relay");
  return {
    rows: [
      relay,
      ...TOOLS.map(([id, name]) => row(id, name, "banneret", "tool", false, relay.value)),
      row("banneret_skill_delete", "Delete a skill", "banneret", "tool", true, relay.value),
      row("tracker_issue_create", "Issue create", "plugin:tracker", "plugin"),
    ],
    groups: forThread
      ? [
          { id: "banneret", name: "Banneret tools", on: true },
          { id: "plugin:tracker", name: "Tracker", on: true },
        ]
      : [],
    ...(company && { company: company.name }),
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
      (input: { target: unknown; id: string; value: ToolSettingValue | null }) =>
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
      banneret_task: { value: "ask", locked: true },
      banneret_chat_post: { value: "auto", locked: false },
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
  const allow = page.getByRole("radio", { name: /^Allow/ });
  await expect
    .element(page.getByRole("radio", { name: /^Ask first/ }))
    .toHaveAttribute("aria-checked", "true");
  await expect
    .element(page.getByText("Ask before an agent writes to the company relay."))
    .toBeVisible();
  await expect.element(page.getByText("Agents write to the relay without asking.")).toBeVisible();
  await expect.element(page.getByText("Built-in default")).toBeVisible();
  await userEvent.click(allow);
  expect(saved).toEqual([{ thread: true, id: "relay", value: "auto" }]);
  await expect.element(chip()).toHaveAccessibleName("Banneret settings, Allow");
  await expect.element(page.getByRole("button", { name: "Reset to Ask first" })).toBeVisible();

  // A second change turns the suffix into a count; the lock and the company default do not count.
  await userEvent.click(page.getByRole("button", { name: "Tools" }));
  const reply = page.getByRole("radiogroup", { name: "Reply in a channel thread" });
  await userEvent.click(reply.getByRole("radio", { name: "Off" }));
  await expect.element(chip()).toHaveAccessibleName("Banneret settings, 2 changes");
  expect(row("banneret_chat_reply")?.textContent).toContain("Reset to Auto");
  await userEvent.click(page.getByRole("button", { name: "Reset to Auto" }));
  await expect.element(chip()).toHaveAccessibleName("Banneret settings, Allow");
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
  // A sensitive tool always asks, with no choice; a plugin tool offers Ask and Off only.
  expect(row("banneret_skill_delete")?.textContent).toContain("Always ask");
  expect(row("banneret_skill_delete")?.querySelector('[role="radio"]')).toBeNull();
  const plugin = page.getByRole("radiogroup", { name: "Issue create" });
  await expect.element(plugin.getByRole("radio", { name: "Auto" })).not.toBeInTheDocument();
  await expect.element(plugin.getByRole("radio", { name: "Off" })).toBeVisible();
  await expect.element(page.getByRole("switch", { name: "Tracker in this thread" })).toBeChecked();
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
  expectUnclipped(panel, "Banneret settings popover");
  expect(panel.getBoundingClientRect().width).toBe(416);
  await at.screenshot();
});

forEachViewport("Banneret chip after the code chip", async (at) => {
  using resources = new DisposableStack();
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  useComposerDraftStore.getState().setRuntimeMode(ref, "auto-accept-edits");
  resources.defer(() => useComposerDraftStore.getState().setRuntimeMode(ref, null));
  const world = companyWorld();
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
