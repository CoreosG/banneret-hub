import { createMemoryHistory } from "@tanstack/react-router";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  type ServerConfig,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectNoPageScroll, expectUnclipped, forEachViewport } from "./test/viewports";
import { workspaceProjectKey } from "./workspaces.logic";
import { useWorkspacesStore } from "./workspacesStore";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  const configureProviders = (config: ServerConfig): ServerConfig => ({
    ...config,
    settings: {
      ...config.settings,
      providerInstances: {
        ...config.settings.providerInstances,
        [ProviderInstanceId.make("kiro-work")]: {
          driver: ProviderDriverKind.make("kiro"),
          enabled: true,
        },
        [ProviderInstanceId.make("cursor-work")]: {
          driver: ProviderDriverKind.make("cursor"),
          enabled: true,
        },
        [ProviderInstanceId.make("antigravity")]: {
          driver: ProviderDriverKind.make("antigravity"),
          enabled: true,
        },
      },
    },
  });
  const driver: FakeDriver = {
    ...fakeDriver,
    connect: (entry) =>
      Effect.map(fakeDriver.connect(entry), (lease) => ({
        ...lease,
        session: {
          ...lease.session,
          initialConfig: Effect.map(lease.session.initialConfig, configureProviders),
          subscribeServerConfig: () =>
            Stream.map(lease.session.subscribeServerConfig(), (event) =>
              event.type === "snapshot"
                ? { ...event, config: configureProviders(event.config) }
                : event,
            ),
        },
      })),
  };
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, driver) };
});

const cursor = threadWithHistory("cursor", 0, {
  instanceId: ProviderInstanceId.make("cursor-work"),
  model: "cursor-model",
});
const kiroSelection = { instanceId: ProviderInstanceId.make("kiro-work"), model: "kiro-model" };
const kiro = threadWithHistory("kiro", 0, kiroSelection);
const otherKiro = threadWithHistory("other-kiro", 0, kiroSelection);
const storageFailureKiro = threadWithHistory("storage-failure-kiro", 0, kiroSelection);
const kiroHistory = threadWithHistory("started-kiro", 1, kiroSelection);
const startedKiro: typeof kiroHistory = {
  ...kiroHistory,
  providerThreads: [
    {
      id: ProviderThreadId.make("provider-thread-kiro"),
      driver: ProviderDriverKind.make("kiro"),
      providerInstanceId: kiroSelection.instanceId,
      providerSessionId: null,
      appThreadId: kiroHistory.id,
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      pendingBackgroundTasks: [],
      contextUsage: null,
      nativeMetadata: null,
      goal: null,
      createdAt: kiroHistory.runs[0]!.requestedAt,
      updatedAt: kiroHistory.runs[0]!.requestedAt,
    },
  ],
};
const codex = threadWithHistory("codex", 0);
const url = (thread: typeof kiro) => "/" + ENVIRONMENT_ID + "/" + thread.id;

function setup(resources: DisposableStack) {
  resources.use(keepBrowserStorage());
  const settings = getClientSettings();
  const drafts = useComposerDraftStore.getState();
  const workspaces = useWorkspacesStore.getState();
  resources.defer(() => {
    __setClientSettingsForTests(settings);
    useComposerDraftStore.setState(drafts, true);
    useWorkspacesStore.setState(workspaces, true);
  });
  const provider = (instanceId: string, driver: string, slug: string, name: string) => ({
    ...CODEX_PROVIDER,
    instanceId,
    driver,
    models: [{ slug, name, isCustom: false, capabilities: null }],
  });
  resources.use(
    installFakeEnvironment([kiro, otherKiro, storageFailureKiro, startedKiro, codex, cursor], {
      acceptCommands: true,
      providers: [
        CODEX_PROVIDER,
        provider("kiro-work", "kiro", "kiro-model", "Kiro model"),
        provider("cursor-work", "cursor", "cursor-model", "Cursor model"),
        provider("antigravity", "antigravity", "antigravity-model", "Antigravity model"),
      ],
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useWorkspacesStore.setState({
    activeId: "company",
    byEnvironment: {},
    dialog: null,
    local: [
      {
        id: "company",
        name: "Company workspace",
        kind: "enterprise",
        relay: { origin: "https://relay.test", displayName: "Company workspace" },
        updatedAt: "2026-11-27T00:00:00.000Z",
        projectKeys: [
          workspaceProjectKey({
            environmentId: ENVIRONMENT_ID,
            workspaceRoot: "/workspace/render",
            repositoryIdentity: null,
          }),
        ],
      },
    ],
  });
}

async function start(thread = kiro) {
  const router = getRouter(createMemoryHistory({ initialEntries: [url(thread)] }));
  await router.load();
  return { router, app: await render(<AppRoot router={router} />, { router: false }) };
}

const title = (provider: string) =>
  page.getByText(provider + " isn’t integrated with Banneret Hub", { exact: true });
const copy = (provider = "Kiro") =>
  page.getByRole("button", { name: `Copy integration prompt for ${provider}`, exact: true });
const dismiss = (provider = "Kiro") =>
  page.getByRole("button", { name: `Dismiss ${provider} provider notice`, exact: true });

it("shows the notice on an unstarted company thread and copies a prompt for the driver", async () => {
  using resources = new DisposableStack();
  setup(resources);
  const started = await start();
  await using _app = started.app;
  await expect.element(title("Kiro")).toBeVisible();
  for (const feature of [
    "Company servers",
    "Protection from duplicate company servers",
    "Answering questions and review requests from other agents",
    "Showing this agent's activity in the team view",
    "Hub guards for provider tools",
  ]) {
    await expect.element(page.getByText(feature, { exact: true })).toBeVisible();
  }
  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await copy().click();
  expect(clipboard).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining(
      "node packages/banneret-plugin-kit/checker/cli.mjs --print-profile kiro",
    ),
  );
  const prompt = clipboard.mock.calls[0]?.[0];
  expect(prompt).toContain("docs/banneret/provider-profiles.md");
  expect(prompt).toContain("--profile profile.json");
  expect(prompt).not.toContain("kiro-work");

  await dismiss().click();
  await expect.element(copy()).not.toBeInTheDocument();
  expect(
    localStorage.getItem(`banneret.provider-notice.${JSON.stringify([ENVIRONMENT_ID, kiro.id])}`),
  ).toBe('["kiro"]');
  await started.router.navigate({ href: url(codex) });
  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
  await expect.element(copy("Codex")).not.toBeInTheDocument();
  await started.router.navigate({ href: url(otherKiro) });
  await expect.element(title("Kiro")).toBeVisible();
  await started.router.navigate({ href: url(startedKiro) });
  await expect.element(page.getByText("Answer 0 for started-kiro.")).toBeVisible();
  await expect.element(copy()).not.toBeInTheDocument();
  await started.router.navigate({ href: url(kiro) });
  await expect.element(page.getByRole("button", { name: "Kiro model", exact: true })).toBeVisible();
  await expect.element(copy()).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Kiro model", exact: true }).click();
  await page.getByRole("button", { name: "Antigravity", exact: true }).click();
  await page.getByRole("option", { name: /Antigravity model/ }).click();
  await expect.element(title("Antigravity")).toBeVisible();
  await expect.element(copy("Antigravity")).toBeVisible();
  await expect.element(dismiss("Antigravity")).toBeVisible();
});

it("dismisses the notice for the thread when storage writes fail", async () => {
  using resources = new DisposableStack();
  setup(resources);
  const started = await start(storageFailureKiro);
  await using _app = started.app;
  await expect.element(title("Kiro")).toBeVisible();

  const storageKey = `banneret.provider-notice.${JSON.stringify([ENVIRONMENT_ID, storageFailureKiro.id])}`;
  const setItem = Storage.prototype.setItem;
  using storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key === storageKey) throw new DOMException("Storage is full", "QuotaExceededError");
    setItem.call(this, key, value);
  });

  await dismiss().click();
  await expect.element(title("Kiro")).not.toBeInTheDocument();
  expect(storage).toHaveBeenCalledWith(storageKey, '["kiro"]');
  expect(localStorage.getItem(storageKey)).toBeNull();

  await started.router.navigate({ href: url(otherKiro) });
  await expect.element(title("Kiro")).toBeVisible();
  await started.router.navigate({ href: url(storageFailureKiro) });
  await expect.element(page.getByRole("button", { name: "Kiro model", exact: true })).toBeVisible();
  await expect.element(title("Kiro")).not.toBeInTheDocument();
});

it("shows the notice for the handoff destination on a started thread", async () => {
  using resources = new DisposableStack();
  setup(resources);
  const started = await start(startedKiro);
  await using _app = started.app;
  await expect.element(page.getByText("Answer 0 for started-kiro.")).toBeVisible();
  await expect.element(title("Kiro")).not.toBeInTheDocument();

  await page.getByRole("button", { name: "Kiro model", exact: true }).click();
  await page.getByRole("button", { name: "Antigravity", exact: true }).click();
  await page.getByRole("option", { name: /Antigravity model/ }).click();
  await expect
    .element(page.getByRole("button", { name: "Antigravity model", exact: true }))
    .toBeVisible();
  await expect.element(title("Antigravity")).toBeVisible();
});

it("skips the unsupported provider notice for Cursor", async () => {
  using resources = new DisposableStack();
  setup(resources);
  await using _app = (await start(cursor)).app;
  await expect
    .element(page.getByRole("button", { name: "Cursor model", exact: true }))
    .toBeVisible();
  await expect.element(title("Cursor")).not.toBeInTheDocument();
  await expect.element(copy("Cursor")).not.toBeInTheDocument();
});

forEachViewport("unsupported provider notice", async (at) => {
  using resources = new DisposableStack();
  setup(resources);
  const started = await start(otherKiro);
  await using _app = started.app;
  await expect.element(title("Kiro")).toBeVisible();
  const notice = copy().element().closest('[data-slot="composer-banner"]')!;
  expectUnclipped(notice, "provider notice");
  expectUnclipped(copy().element(), "copy button");
  expectUnclipped(dismiss().element(), "dismiss button");
  for (const feature of notice.querySelectorAll("li")) {
    expectUnclipped(feature, "missing feature");
  }
  expectNoPageScroll();
  await at.screenshot();
});
