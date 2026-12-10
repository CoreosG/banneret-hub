import "../index.css";
// Warm the app's lazy chat route before its controls are exercised.
import "../components/ChatView";

import { createMemoryHistory } from "@tanstack/react-router";
import {
  AuthSessionId,
  CROSS_WORKSPACE_WS_METHODS,
  EnvironmentId,
  FIRST_DEVICE_CHANGES_WS_METHOD,
  PERSON_DEVICE_WS_METHOD,
  TASK_LEASE_WS_METHODS,
  WS_METHODS,
  type CallApproval,
  type MemoryReviewNote,
  type PersonDeviceStates,
  type ServerConfig,
  type UsageGuardSetInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { answerRpc, ENVIRONMENT_ID, type FakeDriver } from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { AppRoot } from "../AppRoot";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useRightPanelStore } from "../rightPanelStore";
import { getRouter } from "../router";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { callApprovalsFeed } from "./CallApprovals";
import { budget, budgetResult, models } from "./memoryChip/fixtures.testkit";
import { closeSetupCard } from "./orchestratorSetupStore";
import { useSurfaceState } from "./orchestratorSurface/surfaceState";
import { keepBrowserStorage } from "./test/browserStorage";
import { account, status } from "./usageGuard/fixtures.testkit";

// Discovery starts on app import. Only the transport and its data are fixtures.
const { chat, main } = await vi.hoisted(async () => {
  const { installFakeEnvironment, threadWithHistory } = await import("../../test/fakeEnvironment");
  const chat = threadWithHistory("reachability", 1);
  const main = { ...threadWithHistory("reachability-main", 1), title: "Personal coordinator" };
  installFakeEnvironment([chat, main], { settings: { linkedEnvironmentsEnabled: true } });
  return { chat, main };
});

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer, Effect, Stream] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
    import("effect/Effect"),
    import("effect/Stream"),
  ]);
  const withPeerLinks = (config: ServerConfig): ServerConfig => ({
    ...config,
    environment: {
      ...config.environment,
      capabilities: { ...config.environment.capabilities, peerLinks: true },
    },
  });
  const driver: FakeDriver = {
    ...fakeDriver,
    connect: (entry) =>
      Effect.map(fakeDriver.connect(entry), (lease) => ({
        ...lease,
        session: {
          ...lease.session,
          initialConfig: Effect.map(lease.session.initialConfig, withPeerLinks),
          subscribeServerConfig: () =>
            Stream.map(lease.session.subscribeServerConfig(), (event) =>
              event.type === "snapshot" ? { ...event, config: withPeerLinks(event.config) } : event,
            ),
        },
      })),
  };
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, driver) };
});

const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
const sidebarButton = (name: string | RegExp) =>
  page.getByRole("navigation", { name: "Threads" }).getByRole("button", { name, exact: true });
const menuItem = (name: string | RegExp) => page.getByRole("menuitem", { name, exact: true });
const settings = sidebarButton("Settings");
const orchestrator = sidebarButton("Orchestrator Waiting");
const chatRow = sidebarButton(/^Thread reachability(?:,|$)/);
const tabs = page.getByRole("tablist", { name: "Orchestrator tabs" });
const panel = (name: string | RegExp) => page.getByRole("tabpanel", { name });
const visible = (target: ReturnType<typeof button>) =>
  expect.element(target, { timeout: 3500 }).toBeVisible();
const clickTimeout = { timeout: 4000 };

// Each path lists at most three actual clicks. Assertions and readiness waits do not navigate.
async function follow(
  ...steps: [ReturnType<typeof button>, ReturnType<typeof button>?, ReturnType<typeof button>?]
) {
  for (const step of steps) await step?.click(clickTimeout);
}

const accountKey = "codex:person-a";
const guardLabel = "Codex · person-a";
const unreadableAccountKey = "codex:person-b";
const unreadableGuardLabel = "Codex · person-b";
const noteText = "Keep the test workspace tidy.";
const guardWrites = vi.fn<(input: UsageGuardSetInput) => void>();
const personalUsageWorkspace = {
  workspaceId: "personal",
  name: "Default",
  effective: { warn: 75, switch: 85, stop: 95 },
  companySet: [],
};
const personalUsage = status({
  accounts: [
    account(accountKey, guardLabel, {
      driver: "codex",
      workspaces: [{ ...personalUsageWorkspace, state: "normal" }],
    }),
    account(unreadableAccountKey, unreadableGuardLabel, {
      driver: "codex",
      reading: { kind: "unreadable" },
      workspaces: [{ ...personalUsageWorkspace, state: "unreadable" }],
    }),
  ],
});

async function mountPersonal({
  mainThread = false,
  heldCall = false,
  emptyBudget = false,
  pairedDevice = false,
} = {}) {
  await using resources = new AsyncDisposableStack();
  const viewport = [window.innerWidth, window.innerHeight] as const;
  resources.defer(() => page.viewport(...viewport));
  await page.viewport(1440, 900);
  resources.use(keepBrowserStorage());
  resources.defer(closeSetupCard);
  const rightPanel = useRightPanelStore.getState();
  const surface = useSurfaceState.getState();
  resources.defer(() => {
    useRightPanelStore.setState(rightPanel, true);
    useSurfaceState.setState(surface, true);
  });
  useRightPanelStore.setState(useRightPanelStore.getInitialState(), true);
  useSurfaceState.setState(useSurfaceState.getInitialState(), true);
  const previous = getClientSettings();
  resources.defer(() => __setClientSettingsForTests(previous));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  guardWrites.mockClear();
  const reply = (tag: string, value: unknown) =>
    resources.use(answerRpc(tag, () => Effect.succeed(value)));
  const feed = (tag: string, value: unknown) =>
    resources.use(answerRpc(tag, () => Stream.succeed(value)));
  reply(TASK_LEASE_WS_METHODS.orchestrator, { main: main.id, projects: {} });
  feed(TASK_LEASE_WS_METHODS.orchestratorChanges, 1);
  reply("memory.getSetting", true);
  reply("memory.summary", {
    place: "personal",
    person: true,
    main: true,
    total: 1,
    proposed: 0,
    disputed: 0,
  });
  const personalNote = {
    place: "personal",
    key: "tidy-workspace",
    text: noteText,
    kind: "preference",
    scope: "personal",
    trust: "confirmed",
    source: "person",
    why: "",
    flaggedBy: "",
    reason: "",
    version: "1",
  } satisfies MemoryReviewNote;
  reply("memory.list", [personalNote]);
  // Settings can read Personal notes without an orchestrator thread.
  reply("memory.personalNotes", { person: true, notes: [personalNote], deleted: null });
  reply("memory.chatSummary", null);
  reply(
    "server.banneretMemoryBudget",
    emptyBudget
      ? budgetResult({
          budget: budget({
            tokens: 0,
            percent: 0,
            parts: { rules: 0, index: 0, summary: 0, paths: 0 },
          }),
        })
      : budgetResult(),
  );
  reply("server.banneretMemoryModels", models());
  feed("server.banneretUsageGuardWatch", personalUsage);
  feed(
    "plugins.approvals",
    heldCall
      ? [
          {
            id: "reachability-held",
            threadId: chat.id,
            threadTitle: chat.title,
            turn: "run",
            sensitive: false,
            source: "banneret",
            name: "banneret_chat_post",
            args: "{}",
            allowAlways: false,
            created: Date.parse("2026-01-01T00:00:00.000Z"),
            state: "pending",
            actor: "",
            reason: "",
          } satisfies CallApproval,
        ]
      : [],
  );
  // The sidebar reuses this subscription when the app is remounted.
  appAtomRegistry.refresh(
    callApprovalsFeed({ environmentId: ENVIRONMENT_ID, input: { workspaceId: "personal" } }),
  );
  resources.use(
    answerRpc("server.banneretUsageGuardSet", (input: UsageGuardSetInput) =>
      Effect.sync(() => guardWrites(input)),
    ),
  );
  reply(WS_METHODS.peerLinksList, {
    links: [
      {
        environmentId: EnvironmentId.make("reachability-linked"),
        label: "Linked workstation",
        urls: ["https://linked.example.test"],
        access: "read-only",
        linkedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
        expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
        lastReachedAt: null,
        lastError: null,
        status: "reachable",
      },
    ],
  });
  reply(CROSS_WORKSPACE_WS_METHODS.list, {
    grantsEnabled: true,
    person: true,
    grants: [],
    requests: [],
    waiting: 0,
    incoming: [
      {
        linkId: "reachability-incoming",
        label: "Incoming laptop",
        environmentId: EnvironmentId.make("reachability-incoming-machine"),
        pairedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  });
  reply(PERSON_DEVICE_WS_METHOD, {
    canConfirm: true,
    firstDeviceAvailable: false,
    firstDeviceCode: null,
    unconfirmed: pairedDevice ? 1 : 0,
    unused: 0,
    devices: pairedDevice
      ? [
          {
            sessionId: AuthSessionId.make("reachability-device"),
            counts: false,
            confirmable: true,
            current: false,
            label: "Paired laptop",
            detail: "",
          },
        ]
      : [],
  } satisfies PersonDeviceStates);
  feed(FIRST_DEVICE_CHANGES_WS_METHOD, {
    firstDeviceAvailable: false,
    confirmedAt: 1,
    challenge: null,
  });

  const router = getRouter(
    createMemoryHistory({
      initialEntries: [mainThread ? `/${ENVIRONMENT_ID}/${main.id}` : "/"],
    }),
  );
  await router.load();
  resources.use(await render(<AppRoot router={router} />, { router: false }));
  await visible(settings);
  await expect
    .element(sidebarButton("Switch workspace"), { timeout: 3500 })
    .toHaveAttribute("aria-description", "Default");
  return resources.move();
}

it("opens Orchestrator Work and Memory from the Personal sidebar", async () => {
  await using _app = await mountPersonal();
  await visible(orchestrator);
  await follow(orchestrator);
  await visible(panel("Work"));
  await follow(tabs.getByRole("tab", { name: "Memory", exact: true }));
  await visible(panel("Memory"));
});

it("opens the standalone list from the Personal Needs you entry", async () => {
  await using _app = await mountPersonal({ heldCall: true });
  await visible(orchestrator);
  await follow(sidebarButton(/^Needs you/));
  await visible(page.getByRole("heading", { name: "Needs you", exact: true }));
  await visible(page.getByRole("link", { name: chat.title, exact: true }));
});

it("opens the Orchestrator surface from its chat header", async () => {
  await using _app = await mountPersonal({ mainThread: true });
  await visible(orchestrator);
  await follow(button("Open Orchestrator surface"));
  await visible(panel("Work"));
});

it("opens the Orchestrator Setup tab from the thread menu", async () => {
  await using _app = await mountPersonal({ mainThread: true });
  await visible(orchestrator);
  await follow(
    button(`Thread actions for ${main.title}`),
    menuItem("Orchestrator"),
    menuItem("Orchestrator setup…"),
  );
  await visible(panel("Setup"));
});

it("reaches saved notes from Settings › Memory", async () => {
  await using _app = await mountPersonal();
  await follow(settings, button("Memory"));
  await visible(page.getByText(noteText, { exact: true }));
});

it("reaches Memory models from Settings › Memory", async () => {
  await using _app = await mountPersonal();
  await follow(settings, button("Memory"));
  await visible(page.getByRole("heading", { name: "Memory models on Render scenarios" }));
});

it("opens the composer memory chip even with a zero-token budget", async () => {
  await using _app = await mountPersonal({ emptyBudget: true });
  await follow(chatRow, button("Memory: 0 tokens/turn (0% of 10% limit)"));
  await visible(page.getByRole("heading", { name: "What memory adds to each turn" }));
  await visible(page.getByText("0 of 200k tokens in this chat's context window."));
});

it("opens the composer chip and reads the measured budget", async () => {
  await using _app = await mountPersonal();
  await follow(chatRow, button(/^Memory: 7\.8k tokens\/turn/));
  await visible(page.getByText("7.8k of 200k tokens in this chat's context window."));
});

it("reaches usage guard cards and sends a change from the account control", async () => {
  await using _app = await mountPersonal();
  const guard = page.getByRole("region", { name: guardLabel });
  await follow(settings, button("Banneret"), guard.getByLabelText(`Guard on for ${guardLabel}`));
  await expect
    .poll(() => guardWrites.mock.calls)
    .toEqual([[{ accountKey, enabled: false, thresholds: { warn: 75, switch: 85, stop: 95 } }]]);
});

it("changes a guard threshold even when usage is temporarily unreadable", async () => {
  await using _app = await mountPersonal();
  await follow(settings, button("Banneret"));
  const stop = page
    .getByRole("region", { name: unreadableGuardLabel })
    .getByLabelText("Stop at · Codex");
  await expect.element(stop, { timeout: 3500 }).toBeEnabled();
  await stop.selectOptions("90");
  await expect
    .poll(() => guardWrites.mock.calls)
    .toEqual([
      [
        {
          accountKey: unreadableAccountKey,
          enabled: true,
          thresholds: { warn: 75, switch: 85, stop: 90 },
        },
      ],
    ]);
});

it("shows incoming and outgoing links from Environments", async () => {
  await using _app = await mountPersonal();
  await follow(settings, button("Environments"), button(/^Render scenarios,/));
  const details = page.getByRole("group", { name: "Details", exact: true });
  await visible(details.getByRole("heading", { name: "Incoming links", exact: true }));
  await visible(details.getByText("Incoming laptop", { exact: true }));
  await visible(details.getByRole("heading", { name: "Links to 1 machine", exact: true }));
  await visible(details.getByText("Linked workstation", { exact: true }));
});

it("reaches a paired device from Settings › Sharing & access", async () => {
  await using _app = await mountPersonal({ pairedDevice: true });
  await follow(settings, button("Sharing & access"));
  await visible(page.getByRole("heading", { name: "Paired devices to confirm" }));
  await visible(page.getByText("Paired laptop", { exact: true }));
  await expect.element(button("Confirm")).toBeEnabled();
});

it("opens the Personal Pool from the sidebar", async () => {
  await using _app = await mountPersonal();
  await follow(sidebarButton("Pool"));
  await visible(page.getByRole("heading", { name: "Pool", exact: true }));
});
