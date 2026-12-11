// A thread the app cannot get, in the whole app: refused, broken or on a machine it is not
// connected to. With no project to choose a workspace by, the pane still says why.
import "../index.css";
// Warm the app's lazy chat route before its controls are exercised.
import "../components/ChatView";

import { createMemoryHistory } from "@tanstack/react-router";
import {
  BANNERET_WORKSPACES_WS_METHODS,
  EnvironmentAuthorizationError,
  FIRST_DEVICE_CHANGES_WS_METHOD,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  type BanneretEnrolmentView,
  type BanneretWorkspace,
  type ThreadId,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { AppRoot } from "../AppRoot";
import * as primaryAuth from "../environments/primary/auth";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { getRouter } from "../router";
import { storeEnrolmentView } from "./enrolmentStore";
import { keepBrowserStorage } from "./test/browserStorage";
import { useWorkspacesStore } from "./workspacesStore";

vi.mock("../environments/primary/auth", { spy: true });
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const ORIGIN = "https://relay.example.test";
const company: BanneretWorkspace = {
  id: "company",
  name: "Example Company",
  kind: "enterprise",
  projectKeys: [`path:${ENVIRONMENT_ID}:/workspace/held`],
  updatedAt: "2026-03-17T19:12:28.000Z",
  relay: { origin: ORIGIN, displayName: "Example Company" },
};
const enrolled: BanneretEnrolmentView = {
  state: "configured",
  workspaceId: company.id,
  relayOrigin: ORIGIN,
  displayName: "Example Company",
  machineId: "m_ada_server",
  label: "Ada server",
  safeguards: { deviceConfirmation: true } as never,
};
const device = { firstDeviceAvailable: false, confirmedAt: null, challenge: null };

/** Left out of the shell, with a project this device is not sent. */
const unlisted = (name: string) => ({
  ...threadWithHistory(name, 1),
  projectId: ProjectId.make("project-held"),
  olderSettled: true as const,
});

it("says why a thread cannot be shown, and opens a company one once the device is confirmed", async () => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  const held = unlisted("held-thread");
  const broken = unlisted("broken-thread");
  stack.use(installFakeEnvironment([held, broken]));
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  stack.use(
    answerRpc(BANNERET_WORKSPACES_WS_METHODS.list, () => Effect.succeed({ workspaces: [company] })),
  );
  // What the machine streams about this device; confirming it reaches every subscriber.
  let status: object = { ...device, unconfirmed: true };
  const listeners = new Set<(next: object) => void>();
  stack.use(
    answerRpc(FIRST_DEVICE_CHANGES_WS_METHOD, () =>
      Stream.callback<object>((queue) =>
        Effect.sync(() => {
          const send = (next: object) => void Queue.offerUnsafe(queue, next);
          listeners.add(send);
          send(status);
        }),
      ),
    ),
  );
  const refusal = new EnvironmentAuthorizationError({
    code: "device_unconfirmed",
    message: "Not confirmed",
    requiredScope: "orchestration:read",
  });
  let holdRetry = false;
  let hungRetries = 0;
  const refuseThread = stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, (input: { threadId: ThreadId }) => {
      if (input.threadId !== broken.id) return Stream.fail(refusal);
      if (!holdRetry) return Stream.fail(new Error("The thread file is damaged."));
      hungRetries += 1;
      return Stream.never;
    }),
  );
  const refuseFamily = stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, () => Effect.fail(refusal)),
  );

  await page.viewport(1280, 800);
  // Known before the first render, as after a reload.
  useWorkspacesStore.setState({ byEnvironment: {}, local: [company], activeId: company.id });
  storeEnrolmentView(ENVIRONMENT_ID, enrolled);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${broken.id}`] }),
  );
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  const main = page.getByRole("main");

  const failed = main.getByText("Could not load this thread");
  await expect.element(failed).toBeVisible();
  await expect.element(main.getByText("The thread file is damaged.")).toBeVisible();
  // A retry clears the error while it runs; the pane must not empty meanwhile.
  holdRetry = true;
  await expect.poll(() => hungRetries).toBeGreaterThan(0);
  await expect.element(failed).toBeVisible();

  await router.navigate({ href: `/environment-elsewhere/${held.id}` });
  await expect.element(main.getByText("Thread unavailable")).toBeVisible();

  await router.navigate({ href: `/${ENVIRONMENT_ID}/${held.id}` });
  const prompt = main.getByText("Confirm this device to open Example Company", { exact: true });
  await expect.element(prompt).toBeVisible();

  // Confirmed from another device: nothing is clicked or reloaded here.
  refuseThread[Symbol.dispose]();
  refuseFamily[Symbol.dispose]();
  status = { ...device, confirmedAt: 1 };
  for (const send of listeners) send(status);
  // The machine then sends the project list again, now with the company's project.
  stack.use(
    installFakeEnvironment([held], { extraProjects: [{ id: held.projectId, title: "held" }] }),
  );
  // Asked for again at once: the next timed retry is five seconds after the refusal.
  await expect.element(page.getByText("held-thread: question 0"), { timeout: 3_000 }).toBeVisible();
  await expect.element(prompt).not.toBeInTheDocument();
});
