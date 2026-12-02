import "../index.css";

import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ORCHESTRATION_V2_WS_METHODS, ProjectId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectUnclipped, forEachViewport } from "./test/viewports";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  const driver: FakeDriver = {
    ...fakeDriver,
    connect: (entry) =>
      Effect.map(fakeDriver.connect(entry), (lease) => ({
        ...lease,
        session: {
          ...lease.session,
          initialConfig: Effect.map(lease.session.initialConfig, (config) => ({
            ...config,
            scratchWorkspaceRoot: "/Users/test-user/.banneret/scratch",
          })),
          subscribeServerConfig: () =>
            Stream.map(lease.session.subscribeServerConfig(), (event) =>
              event.type === "snapshot"
                ? {
                    ...event,
                    config: {
                      ...event.config,
                      scratchWorkspaceRoot: "/Users/test-user/.banneret/scratch",
                    },
                  }
                : event,
            ),
        },
      })),
  };
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, driver) };
});

function openRoute(path: string) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  // AppRoot mounts this router itself.
  return router.load().then(() => render(<AppRoot router={router} />, { router: false }));
}

function openSavedNoProjectDraft(stack: DisposableStack) {
  stack.use(installFakeEnvironment([]));
  const projectId = ProjectId.make("old-scratch");
  const at = "2026-01-01T00:00:00.000Z";
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () =>
      Stream.fromIterable([
        {
          kind: "snapshot",
          snapshot: {
            schemaVersion: 1,
            snapshotSequence: 0,
            projects: [
              {
                id: projectId,
                title: "No project",
                legacyScratch: true,
                defaultModelSelection: null,
                workspaceRoot: "/Users/test-user/.t3/scratch",
                scripts: [],
                createdAt: at,
                updatedAt: at,
              },
            ],
            threads: [],
            archivedThreads: [],
          },
        },
        { kind: "synchronized" },
      ]),
    ),
  );
  const draftId = DraftId.make("saved-no-project-draft");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, projectId), draftId);
  return openRoute(`/draft/${draftId}`);
}

function openConversation(stack: DisposableStack) {
  const thread = threadWithHistory("Weekend", 2);
  stack.use(
    installFakeEnvironment([
      {
        ...thread,
        items: thread.items.map((item) =>
          item.type === "assistant_message"
            ? { ...item, text: item.text.split("\n", 1)[0]! }
            : item,
        ),
      },
    ]),
  );
  return openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
}

const question = () => page.getByRole("heading", { name: "What should we work on?" });
const reply = () => page.getByText("Answer 1 for Weekend.", { exact: true });

it("asks a plain question in a saved No project draft", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  await using _app = await openSavedNoProjectDraft(stack);
  await expect.element(question()).toBeVisible();
  await expect.element(page.getByText("or start without a project")).not.toBeInTheDocument();
});

it("does not show bare minimap strokes next to two visible turns", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  await using _app = await openConversation(stack);
  await expect.element(reply()).toBeVisible();
  await expect.element(page.getByTestId("timeline-minimap")).not.toBeVisible();
});

forEachViewport("a saved No project draft asks what to work on", async (at) => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  await using _app = await openSavedNoProjectDraft(stack);
  await expect.element(page.getByText("No project", { exact: true }).first()).toBeVisible();
  await at.screenshot();
  expectUnclipped(question().element(), "Draft heading");
});

forEachViewport("a short conversation leaves the reply gutter clear", async (at) => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  await using _app = await openConversation(stack);
  await expect.element(reply()).toBeVisible();
  await vi.waitFor(() => expectUnclipped(reply().element(), "Assistant reply"));
  await at.screenshot();
  await expect.element(page.getByTestId("timeline-minimap")).not.toBeVisible();
});
