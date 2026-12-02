import { createMemoryHistory } from "@tanstack/react-router";
import { ProviderDriverKind, ProviderInstanceId, type ServerConfig } from "@t3tools/contracts";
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
        [ProviderInstanceId.make("grok")]: {
          driver: ProviderDriverKind.make("grok"),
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

const kiroSelection = { instanceId: ProviderInstanceId.make("kiro-work"), model: "kiro-model" };
const kiro = threadWithHistory("kiro", 0, kiroSelection);
const otherKiro = threadWithHistory("other-kiro", 0, kiroSelection);
const startedKiro = threadWithHistory("started-kiro", 1, kiroSelection);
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
    installFakeEnvironment([kiro, otherKiro, startedKiro, codex], {
      acceptCommands: true,
      providers: [
        CODEX_PROVIDER,
        provider("kiro-work", "kiro", "kiro-model", "Kiro model"),
        provider("grok", "grok", "grok-model", "Grok model"),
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

async function start() {
  const router = getRouter(createMemoryHistory({ initialEntries: [url(kiro)] }));
  await router.load();
  return { router, app: await render(<AppRoot router={router} />, { router: false }) };
}

const title = (provider: string) =>
  page.getByText(provider + " isn’t integrated with Banneret Hub", { exact: true });
const copy = () => page.getByRole("button", { name: "Copy integration prompt" });
const dismiss = () => page.getByRole("button", { name: "Dismiss provider notice" });

it("shows the notice on an unstarted company thread and copies a prompt for the driver", async () => {
  using resources = new DisposableStack();
  setup(resources);
  const started = await start();
  await using _app = started.app;
  await expect.element(title("Kiro")).toBeVisible();
  for (const feature of [
    "Company servers",
    "Protection from duplicate company servers",
    "Answer turns for asks and reviews",
    "Activity in the team view",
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
  await started.router.navigate({ href: url(codex) });
  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
  await expect.element(copy()).not.toBeInTheDocument();
  await started.router.navigate({ href: url(otherKiro) });
  await expect.element(title("Kiro")).toBeVisible();
  await started.router.navigate({ href: url(startedKiro) });
  await expect.element(page.getByText("Answer 0 for started-kiro.")).toBeVisible();
  await expect.element(copy()).not.toBeInTheDocument();
  await started.router.navigate({ href: url(kiro) });
  await expect.element(page.getByRole("button", { name: "Kiro model", exact: true })).toBeVisible();
  await expect.element(copy()).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Kiro model", exact: true }).click();
  await page.getByRole("button", { name: "Grok", exact: true }).click();
  await page.getByRole("option", { name: /Grok model/ }).click();
  await expect.element(title("Grok")).toBeVisible();
});

forEachViewport("unsupported provider notice", async (at) => {
  using resources = new DisposableStack();
  setup(resources);
  const started = await start();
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
