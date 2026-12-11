// The composer line in a company thread whose provider keeps its own permission prompts.
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import type { ChatComposerProps } from "../components/chat/ChatComposer";
import { ComposerBannerStack } from "../components/chat/ComposerBannerStack";
import { useQuietThreadProjection, useQuietThreadShell } from "../state/entities";
import { useProviderGuardBanner } from "./ProviderGuardNotice";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectUnclipped, forEachViewport } from "./test/viewports";
import { useWorkspacesStore } from "./workspacesStore";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("../state/entities", { spy: true });

const routeThreadRef = {
  environmentId: EnvironmentId.make("guard-notice"),
  threadId: ThreadId.make("work"),
};

/** A started thread in the given workspace, whose provider session reports `enforcement`. */
function thread(
  driver: string,
  enforcement: "native" | "client-boundary",
  kind: "enterprise" | "personal" = "enterprise",
) {
  const workspaces = useWorkspacesStore.getState();
  useWorkspacesStore.setState({
    byEnvironment: {},
    activeId: "company",
    local: [
      {
        id: "company",
        name: "Example Company",
        kind,
        projectKeys: [],
        updatedAt: "2026-12-01T00:00:00Z",
      },
    ],
  });
  vi.mocked(useQuietThreadShell).mockReturnValue({
    id: routeThreadRef.threadId,
    environmentId: routeThreadRef.environmentId,
  } as never);
  vi.mocked(useQuietThreadProjection).mockReturnValue({
    projection: {
      providerSessions: [
        {
          providerInstanceId: ProviderInstanceId.make(driver),
          capabilities: { runtimePolicy: { enforcement } },
        },
      ],
    },
  } as never);
  return {
    provider: {
      instanceId: ProviderInstanceId.make(driver),
      driverKind: ProviderDriverKind.make(driver),
      displayName: driver,
    } as never,
    [Symbol.dispose]: () => {
      useWorkspacesStore.setState(workspaces, true);
      vi.mocked(useQuietThreadShell).mockRestore();
      vi.mocked(useQuietThreadProjection).mockRestore();
    },
  };
}

function Composer({ provider }: { readonly provider: never }) {
  const banner = useProviderGuardBanner({ routeThreadRef } as ChatComposerProps, provider);
  return (
    <div className="p-3">
      <ComposerBannerStack items={banner ? [banner] : []} detached />
      <textarea aria-label="Message" className="w-full border" />
    </div>
  );
}

const line = (name: string) =>
  `${name} uses its own permission prompts here. Hub guards apply only when it asks.`;

it.each([
  ["opencode", "OpenCode"],
  ["antigravity", "Antigravity"],
])("says that %s keeps its own permission prompts", async (driver, name) => {
  using _storage = keepBrowserStorage();
  using shown = thread(driver, "client-boundary");
  await using _screen = await render(<Composer provider={shown.provider} />);
  await expect.element(page.getByText(line(name), { exact: true })).toBeVisible();
});

it.each([
  ["a provider that holds the policy itself", "native", "enterprise"],
  ["a thread outside a company", "client-boundary", "personal"],
] as const)("says nothing for %s", async (_name, enforcement, kind) => {
  using _storage = keepBrowserStorage();
  using shown = thread("opencode", enforcement, kind);
  await using _screen = await render(<Composer provider={shown.provider} />);
  await expect.element(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  await expect.element(page.getByText(/permission prompts/)).not.toBeInTheDocument();
});

forEachViewport("the permission prompts notice", async (at) => {
  using _storage = keepBrowserStorage();
  using shown = thread("antigravity", "client-boundary");
  await using _screen = await render(<Composer provider={shown.provider} />);
  const notice = page.getByText(line("Antigravity"), { exact: true });
  await expect.element(notice).toBeVisible();
  expectUnclipped(notice.element(), "permission notice", "x");
  await at.screenshot();
});
