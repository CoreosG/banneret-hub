import "../index.css";
// Warm the app's lazy chat route before its controls are exercised.
import "../components/ChatView";

import { createMemoryHistory } from "@tanstack/react-router";
import { BANNERET_WORKSPACES_WS_METHODS, type BanneretWorkspace } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { answerRpc, type FakeDriver } from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { AppRoot } from "../AppRoot";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { getRouter } from "../router";
import { keepBrowserStorage } from "./test/browserStorage";
import { setActiveWorkspace } from "./workspacesStore";

// App imports start primary discovery, so its HTTP fixture must already be installed.
await vi.hoisted(async () => {
  const { installFakeEnvironment, threadWithHistory } = await import("../../test/fakeEnvironment");
  installFakeEnvironment([threadWithHistory("in-default", 1)]);
});

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Once for the file: the sidebar lists threads only at a desktop width.
await page.viewport(1280, 800);

const SOLO: BanneretWorkspace = {
  id: "solo",
  name: "Solo",
  kind: "solo",
  projectKeys: [],
  updatedAt: "2026-03-17T19:12:28.000Z",
};

it("Home in a saved Solo workspace waits for the workspace list before it opens a draft", async () => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  // The page loads with Solo saved as active, and the machine's workspace list answers late.
  const listed = Promise.withResolvers<void>();
  stack.use(
    answerRpc(BANNERET_WORKSPACES_WS_METHODS.list, () =>
      Effect.promise(() => listed.promise).pipe(Effect.as({ workspaces: [SOLO] })),
    ),
  );
  setActiveWorkspace(SOLO.id);
  stack.defer(() => setActiveWorkspace(null));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, { router: false });

  // The Default project's thread is listed while no workspace is known yet.
  await expect.element(page.getByText("Thread in-default").first()).toBeVisible();
  listed.resolve();

  // Solo has no project of its own, so Home offers to add one, and nothing asks to switch.
  await expect.element(page.getByText("What should we work on?"), { timeout: 5_000 }).toBeVisible();
  expect(router.state.location.pathname).toBe("/");
  await expect.element(page.getByText(/Switch workspace\?/)).not.toBeInTheDocument();
});
