// Banneret Hub: the composer's Workspace & relay chip, its menu, and how it collapses with the
// code Permissions chip (labels, then icons, then the ⋯ menu).
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { CallApproval, WorkspaceRelayState } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { answerRpc, ENVIRONMENT_ID, type FakeDriver } from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { CompactComposerControlsMenu } from "~/components/chat/CompactComposerControlsMenu";
import { resolveRuntimeModeOption, runtimeModeOptions } from "~/components/chat/runtimeModeConfig";
import {
  RelayAccess,
  resolveComposerControlsOwnership,
  workspaceRelayFeed,
} from "./composerAccess";
import { callApprovalsFeed } from "./CallApprovals";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectNoOverlap, expectUnclipped, forEachViewport } from "./test/viewports";

// App imports start primary discovery, so its HTTP fixture must already be installed.
const { thread } = await vi.hoisted(async () => {
  const { installFakeEnvironment, threadWithHistory } = await import("../../test/fakeEnvironment");
  const thread = threadWithHistory("relay-access", 1);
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

const ask: WorkspaceRelayState = { value: "ask", chosen: "ask", defaultValue: "ask" };
const LOCKED = "Your company keeps Workspace & relay on Ask first in this workspace.";

/** Serves Workspace & relay for the thread and records what the composer saves. */
function serve(resources: DisposableStack, initial: WorkspaceRelayState) {
  let current = initial;
  const watchers = new Set<Queue.Enqueue<WorkspaceRelayState, never>>();
  const saved: unknown[] = [];
  resources.use(
    answerRpc("server.banneretWorkspaceRelayWatch", () =>
      Stream.callback<WorkspaceRelayState>((queue) =>
        Effect.sync(() => {
          watchers.add(queue);
          Queue.offerUnsafe(queue, current);
        }),
      ),
    ),
  );
  resources.use(
    answerRpc("server.banneretWorkspaceRelaySet", (input: { value: "ask" | "allow" }) =>
      Effect.sync(() => {
        saved.push(input);
        current = { ...initial, value: input.value, chosen: input.value };
        for (const queue of watchers) Queue.offerUnsafe(queue, current);
        return current;
      }),
    ),
  );
  return saved;
}

async function start(resources: DisposableStack, initial: WorkspaceRelayState = ask) {
  resources.use(keepBrowserStorage());
  const settings = getClientSettings();
  resources.defer(() => __setClientSettingsForTests(settings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const saved = serve(resources, initial);
  appAtomRegistry.refresh(
    callApprovalsFeed({ environmentId: ENVIRONMENT_ID, input: { threadId: thread.id } }),
  );
  // A feed another test left mounted would answer from its own fake server.
  appAtomRegistry.refresh(
    workspaceRelayFeed({
      environmentId: ENVIRONMENT_ID,
      input: { target: { threadId: thread.id } },
    }),
  );
  const router = getRouter(
    createMemoryHistory({ initialEntries: ["/" + ENVIRONMENT_ID + "/" + thread.id] }),
  );
  await router.load();
  return { saved, app: await render(<AppRoot router={router} />, { router: false }) };
}

const chip = (value: string) =>
  page.getByRole("button", { name: `Workspace & relay: ${value}`, exact: true });

it("sits after the model picker at Ask first, and saves Allow from its menu", async () => {
  using resources = new DisposableStack();
  const { saved, app } = await start(resources);
  await using _app = app;
  await expect.element(chip("Ask first")).toBeVisible();
  const picker = document.querySelector("[data-chat-provider-model-picker]")!;
  expect(picker.getBoundingClientRect().right).toBeLessThanOrEqual(
    chip("Ask first").element().getBoundingClientRect().left,
  );
  // Full access is the default code mode, so its chip stays hidden; this one does not.
  await expect.element(page.getByRole("button", { name: /^Permissions:/ })).not.toBeInTheDocument();

  await userEvent.click(chip("Ask first"));
  const askRow = page.getByRole("menuitemradio", { name: "Ask first" });
  await expect.element(askRow).toHaveAttribute("aria-checked", "true");
  await expect
    .element(askRow)
    .toHaveAccessibleDescription(
      "Ask before moving threads between workspaces or writing to the relay.",
    );
  await expect
    .element(page.getByRole("menuitemradio", { name: "Allow" }))
    .toHaveAccessibleDescription("Move threads and write to the relay without asking.");
  await expect
    .element(
      page.getByText("Reads and move checks never ask. Code access is set under Permissions."),
    )
    .toBeVisible();

  await userEvent.click(page.getByRole("menuitemradio", { name: "Allow" }));
  await expect.element(chip("Allow")).toBeVisible();
  expect(saved).toEqual([{ target: { threadId: thread.id }, value: "allow" }]);
});

it("keeps Allow off and says why when the company locks it", async () => {
  using resources = new DisposableStack();
  const { saved, app } = await start(resources, { ...ask, lockedReason: LOCKED });
  await using _app = app;
  const tooltip = () => document.querySelector('[data-slot="tooltip-popup"]');
  await chip("Ask first").hover();
  await vi.waitFor(
    () => expect(tooltip()?.textContent).toBe(`Workspace & relay: Ask first. ${LOCKED}`),
    { timeout: 3_000 },
  );
  await userEvent.click(chip("Ask first"));
  await expect
    .element(page.getByRole("menuitemradio", { name: "Allow" }))
    .toHaveAttribute("aria-disabled", "true");
  await expect.element(page.getByText(LOCKED)).toBeVisible();
  expect(saved).toEqual([]);
});

it("collapses with the code chip: labels, then icons, then both in the ⋯ menu", () => {
  const at = (measuredHiddenBlockCount: number, matchesDefault = true) =>
    resolveComposerControlsOwnership({
      matchesDefault,
      collapsed: false,
      measuredHiddenBlockCount,
    });
  // At the default code mode the block still shows, for this chip, and the picker owns composer.mode.
  expect(at(0)).toMatchObject({
    accessDisplay: "hidden",
    showModeBlock: true,
    hiddenBlockIds: [],
    overflowShowsPermissions: false,
    pickerOwnsModeShortcut: true,
  });
  // When the block no longer fits, ⋯ holds Permissions and Workspace & relay, and owns composer.mode.
  expect(at(1)).toMatchObject({
    hiddenBlockIds: ["mode"],
    overflowShowsPermissions: true,
    pickerOwnsModeShortcut: false,
  });
  expect(at(0, false)).toMatchObject({ accessDisplay: "label", pickerOwnsModeShortcut: false });
});

/** The stage the access block is in: its labels, icons only, or inside the ⋯ menu. */
function accessStage() {
  const block = document.querySelector<HTMLElement>('[data-resting-block="mode"]');
  if (!block) return "missing";
  if (block.getAttribute("aria-hidden") === "true") return "overflow";
  return block.dataset.composerBlockIconOnly === "true" ? "icons" : "labels";
}

it("drops its label with the code chip's as the window narrows", async () => {
  using resources = new DisposableStack();
  const before = { width: window.innerWidth, height: window.innerHeight };
  await using _size = { [Symbol.asyncDispose]: () => page.viewport(before.width, before.height) };
  await page.viewport(900, 700);
  const { app } = await start(resources, { ...ask, value: "allow", chosen: "allow" });
  await using _app = app;
  await expect.element(chip("Allow")).toBeVisible();
  const stages: string[] = [];
  for (let width = 900; width >= 300 && stages.at(-1) !== "icons"; width -= 20) {
    await page.viewport(width, 700);
    await vi.waitFor(() => expect(window.innerWidth).toBe(width));
    // Let the resize observers run before reading, or a loaded machine reads the stage before it moves.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const stage = accessStage();
    if (stage !== stages.at(-1)) stages.push(stage);
  }
  expect(stages).toEqual(["labels", "icons"]);
  // The tooltip keeps the name and value, and a dot marks Allow without its label.
  await expect.element(chip("Allow")).toBeVisible();
  expect(getComputedStyle(document.querySelector("[data-workspace-relay-dot]")!).visibility).toBe(
    "visible",
  );
});

it("shows both sections in the ⋯ menu once the access block moves there", async () => {
  using resources = new DisposableStack();
  const { app } = await start(resources, { ...ask, value: "allow", chosen: "allow" });
  await using _app = app;
  await expect.element(chip("Allow")).toBeVisible();
  // The overflow menu as the composer renders it once the block no longer fits.
  await using menu = await render(
    <AppAtomRegistryProvider>
      <CompactComposerControlsMenu
        runtimeMode="full-access"
        runtimeModeOptions={runtimeModeOptions.map((mode) => resolveRuntimeModeOption(mode))}
        showPermissions
        onRuntimeModeChange={() => {}}
        extra={<RelayAccess.Section thread={scopeThreadRef(ENVIRONMENT_ID, thread.id)} />}
      />
    </AppAtomRegistryProvider>,
    { router: false },
  );
  await userEvent.click(menu.getByRole("button", { name: "More composer controls" }));
  await expect.element(page.getByText("Permissions", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("menuitemradio", { name: "Full access" })).toBeVisible();
  await expect
    .element(page.getByRole("menuitemradio", { name: "Allow" }))
    .toHaveAttribute("aria-checked", "true");
});

forEachViewport("Workspace & relay chip and menu", async (at) => {
  using resources = new DisposableStack();
  const { app } = await start(resources);
  await using _app = app;
  await expect.element(chip("Ask first")).toBeVisible();
  const send = document.querySelector('[data-chat-composer-footer] button[type="submit"]');
  expectUnclipped(chip("Ask first").element(), "Workspace & relay chip");
  expectNoOverlap({
    picker: document.querySelector("[data-chat-provider-model-picker]")!,
    chip: chip("Ask first").element(),
    ...(send ? { send } : {}),
  });
  await userEvent.click(chip("Ask first"));
  const menu = page.getByRole("menuitemradio", { name: "Allow" });
  await expect.element(menu).toBeVisible();
  expectUnclipped(menu.element().closest('[role="menu"]')!, "Workspace & relay menu");
  await at.screenshot();
});

const heldMove: CallApproval = {
  id: "held-move",
  threadId: thread.id,
  threadTitle: thread.title,
  turn: "run",
  sensitive: false,
  source: "banneret",
  name: "banneret_thread_move",
  args: '{"action":"move","projectId":null}',
  allowAlways: true,
  expiresAt: Date.parse("2100-01-01T00:00:00.000Z"),
  state: "pending",
  actor: "",
  reason: "",
};

forEachViewport("held workspace move card", async (at) => {
  using resources = new DisposableStack();
  resources.use(
    answerRpc("plugins.approvals", () =>
      Stream.concat(Stream.succeed<readonly CallApproval[]>([heldMove]), Stream.never),
    ),
  );
  const { app } = await start(resources);
  await using _app = app;
  await userEvent.click(page.getByRole("button", { name: "Review decisions" }));
  const title = page.getByText("Move this thread to another workspace?");
  await expect.element(title).toBeVisible();
  const card = title.element().closest("[data-banneret-call-approval]")!;
  expectUnclipped(page.getByRole("button", { name: "Approve once" }).element(), "Approve once");
  expectUnclipped(page.getByRole("button", { name: "Deny" }).element(), "Deny");
  expect(card.querySelector("pre"), "no raw arguments").toBeNull();
  await at.screenshot();
});
