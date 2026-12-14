import appCss from "../index.css?inline";
import {
  EnvironmentId,
  ThreadId,
  type KeptWorktree,
  type KeptWorktreeResult,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { Dialog, DialogPopup } from "../components/ui/dialog";
import { SidebarProvider } from "../components/ui/sidebar";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../state/environments";
import { MachinesPanel } from "./MachinesDialog";
import { NeedsPage } from "./NeedsPage";
import { keepBrowserStorage } from "./test/browserStorage";
import {
  type AtViewport,
  expectClickable,
  expectNoOverlap,
  expectReadableLines,
  expectUnclipped,
  forEachViewport,
  numbered,
} from "./test/viewports";
import { worktreeDiskRpc } from "./WorktreeDiskLine";
import { WorktreeNeedCard, worktreeRpc } from "./WorktreeNeeds";
import { useInboxSummary } from "./useInboxSummary";
import { useWorkspacesStore } from "./workspacesStore";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("../state/environments", { spy: true });

const LOCAL = EnvironmentId.make("local");
const ITEM: KeptWorktree = {
  path: "/home/ada/.banneret/worktrees/example-application-service/t3-fix-the-upload-retry-handling-for-very-large-files",
  threadId: ThreadId.make("thread-1"),
  threadTitle: "Fix the upload retry handling so very large files survive a dropped connection",
  branch: "t3/fix-the-upload-retry-handling-for-very-large-files",
  reason: "Has commits that no remote-tracking ref holds",
  idleDays: 12,
  fingerprint: "f1",
};
const PATCH =
  "/home/ada example/.banneret/archive/worktrees/t3-fix-the-upload-20261201T120000000Z.patch";

it("keeps, archives, and deletes only after a confirmation", async () => {
  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const resolve = vi.fn().mockResolvedValue({ archivePath: PATCH, deletedBranch: "t3/fix" });
  await using screen = await render(
    <WorktreeNeedCard item={ITEM} machine="Ada laptop" resolve={resolve} />,
  );
  await screen.getByRole("button", { name: "Delete", exact: true }).click();
  expect(resolve).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Cancel" }).click();
  await screen.getByRole("button", { name: "Delete", exact: true }).click();
  await screen.getByRole("button", { name: "Delete worktree" }).click();
  expect(resolve).toHaveBeenCalledExactlyOnceWith("delete");
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Removed the worktree. Deleted the local branch t3/fix.");
  await expect.element(screen.getByText(/new empty Git repository/)).toBeVisible();
  await screen.getByRole("button", { name: "Copy patch path" }).click();
  expect(clipboard).toHaveBeenCalledExactlyOnceWith(PATCH);
  await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(screen.getByRole("button").elements()).toHaveLength(1);
});

it.each([
  ["Keep", "keep", "Kept. You will be asked again if it changes."],
  ["Archive patch", "archive", "Removed the worktree."],
] as const)("sends %s and says what happened", async (button, action, said) => {
  const resolve = vi.fn().mockResolvedValue({ archivePath: PATCH, deletedBranch: null });
  await using screen = await render(
    <WorktreeNeedCard item={ITEM} machine={null} resolve={resolve} />,
  );
  await screen.getByRole("button", { name: button }).click();
  expect(resolve).toHaveBeenCalledExactlyOnceWith(action);
  await expect.element(screen.getByRole("status")).toHaveTextContent(said);
});

it("does not assume an unfamiliar patch starts from an empty repository", async () => {
  await using screen = await render(
    <WorktreeNeedCard
      item={ITEM}
      machine="Office"
      resolve={async () => ({ archivePath: "/work/old.patch", deletedBranch: null })}
    />,
  );
  await screen.getByRole("button", { name: "Archive patch" }).click();
  await expect.element(screen.getByText(/Check which commit/)).toBeVisible();
  await expect.element(screen.getByText(/new empty Git repository/)).not.toBeInTheDocument();
});

it("says before Archive patch that ignored files are not saved", async () => {
  await using screen = await render(
    <WorktreeNeedCard item={ITEM} machine={null} resolve={vi.fn()} />,
  );
  await expect.element(screen.getByRole("button", { name: "Archive patch" })).toBeVisible();
  await expect.element(screen.getByText(/Ignored files are not saved/)).toBeVisible();
});

it("turns the delete confirmation off while the delete runs", async () => {
  const running = Promise.withResolvers<KeptWorktreeResult>();
  const resolve = vi.fn(() => running.promise);
  await using screen = await render(
    <WorktreeNeedCard item={ITEM} machine={null} resolve={resolve} />,
  );
  await screen.getByRole("button", { name: "Delete", exact: true }).click();
  const confirm = screen.getByRole("button", { name: "Delete worktree" });
  await confirm.click();
  await expect.element(confirm).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  (confirm.element() as HTMLButtonElement).click();
  expect(resolve).toHaveBeenCalledExactlyOnceWith("delete");
  running.resolve({ archivePath: null, deletedBranch: null });
  await expect.element(screen.getByRole("status")).toBeVisible();
});

it("says there was nothing to save when a remote holds every commit", async () => {
  const resolve = vi.fn().mockResolvedValue({ archivePath: null, deletedBranch: null });
  await using screen = await render(
    <WorktreeNeedCard item={ITEM} machine={null} resolve={resolve} />,
  );
  await screen.getByRole("button", { name: "Archive patch" }).click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent(
      "Removed the worktree. A remote holds all its commits, so there was nothing to save.",
    );
});

it("shows why an action was refused and offers the actions again", async () => {
  const resolve = vi.fn().mockRejectedValue(new Error("A running process is inside it."));
  await using screen = await render(
    <WorktreeNeedCard item={ITEM} machine={null} resolve={resolve} />,
  );
  await screen.getByRole("button", { name: "Archive patch" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("A running process is inside it.");
  await expect.element(screen.getByRole("button", { name: "Archive patch" })).toBeEnabled();
});

function prepare(stack: DisposableStack) {
  stack.use(keepBrowserStorage());
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  useWorkspacesStore.setState({ byEnvironment: {}, local: [], activeId: null, dialog: null });
  const connected = [LOCAL];
  const identities = [{ environmentId: LOCAL, label: "Ada laptop" }] as never;
  stack.use(vi.mocked(useConnectedEnvironmentIds).mockReturnValue(connected));
  stack.use(vi.mocked(useEnvironmentIdentities).mockReturnValue(identities));
}

it("waits for the machine and retries a failed worktree check before showing an empty inbox", async () => {
  using stack = new DisposableStack();
  prepare(stack);
  const pending = Promise.withResolvers<null>();
  const needs = stack
    .use(vi.spyOn(worktreeRpc, "needs"))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce([]);
  await using screen = await render(
    <SidebarProvider>
      <NeedsPage />
    </SidebarProvider>,
  );
  const empty = screen.getByText("Nobody needs you right now.");
  await vi.waitFor(() => expect(needs).toHaveBeenCalled());
  expect(empty.element()).not.toBeVisible();
  pending.resolve(null);
  const retry = screen.getByRole("button", { name: "Retry worktree check on Ada laptop" });
  await expect.element(retry).toBeVisible();
  expect(empty.element()).not.toBeVisible();
  await retry.click();
  await expect.element(empty).toBeVisible();
  expect(needs).toHaveBeenCalledTimes(2);
});

function Count() {
  const { worktreeCount } = useInboxSummary(null);
  return <output>{worktreeCount} pending worktrees</output>;
}

it("checks for newly kept worktrees when returning to the sidebar without opening Needs you", async () => {
  using stack = new DisposableStack();
  prepare(stack);
  const pending = Promise.withResolvers<readonly KeptWorktree[]>();
  const needs = stack
    .use(vi.spyOn(worktreeRpc, "needs"))
    .mockResolvedValueOnce([])
    .mockReturnValue(pending.promise);
  await using screen = await render(
    <>
      <Count />
      <Count />
    </>,
  );
  await vi.waitFor(() => expect(needs).toHaveBeenCalledWith(LOCAL, "personal"));
  window.dispatchEvent(new Event("focus"));
  expect(needs).toHaveBeenCalledTimes(1);
  const now = Date.now;
  stack.use(vi.spyOn(Date, "now").mockImplementation(() => now() + 60_000));
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("focus"));
  pending.resolve([ITEM]);
  await expect.element(screen.getByText("1 pending worktrees").first()).toBeVisible();
  expect(needs).toHaveBeenCalledTimes(2);
});

it("does not count a late reply from the previous workspace", async () => {
  using stack = new DisposableStack();
  prepare(stack);
  const pending = Promise.withResolvers<readonly KeptWorktree[]>();
  const needs = stack
    .use(vi.spyOn(worktreeRpc, "needs"))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue([]);
  await using screen = await render(<Count />);
  await vi.waitFor(() => expect(needs).toHaveBeenCalledWith(LOCAL, "personal"));
  useWorkspacesStore.setState({
    local: [{ id: "solo", name: "Workshop", kind: "solo", projectKeys: [] }] as never,
    activeId: "solo",
  });
  await vi.waitFor(() => expect(needs).toHaveBeenCalledWith(LOCAL, "solo"));
  pending.resolve([ITEM]);
  await pending.promise;
  await expect.element(screen.getByText("0 pending worktrees")).toBeVisible();
});

it("retries only the unavailable machine without resetting a decision on another", async () => {
  using stack = new DisposableStack();
  prepare(stack);
  const remote = EnvironmentId.make("remote");
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([LOCAL, remote]);
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: LOCAL, label: "Ada laptop" },
    { environmentId: remote, label: "Office" },
  ] as never);
  const needs = stack
    .use(vi.spyOn(worktreeRpc, "needs"))
    .mockResolvedValueOnce([ITEM])
    .mockResolvedValueOnce(null)
    .mockResolvedValue([]);
  stack
    .use(vi.spyOn(worktreeRpc, "resolve"))
    .mockResolvedValue({ archivePath: null, deletedBranch: null });
  await using screen = await render(
    <SidebarProvider>
      <Count />
      <NeedsPage />
    </SidebarProvider>,
  );
  await expect.element(screen.getByText("1 pending worktrees")).toBeVisible();
  await screen.getByRole("button", { name: "Keep" }).click();
  const kept = screen.getByText("Kept. You will be asked again if it changes.");
  await expect.element(kept).toBeVisible();
  await expect.element(screen.getByText("0 pending worktrees")).toBeVisible();
  const retry = screen.getByRole("button", { name: "Retry worktree check on Office" });
  await retry.click();
  await expect.element(retry).not.toBeInTheDocument();
  expect(needs.mock.calls.map(([id]) => id)).toEqual([LOCAL, remote, LOCAL, remote]);
  await expect.element(kept).toBeVisible();
});

forEachViewport("Needs you shows a kept worktree with its three actions", async (at) => {
  using stack = new DisposableStack();
  prepare(stack);
  stack.use(vi.spyOn(worktreeRpc, "needs")).mockResolvedValue([ITEM]);
  await using screen = await render(
    <SidebarProvider>
      <NeedsPage />
    </SidebarProvider>,
  );
  const card = screen.getByRole("region", { name: `Worktree of ${ITEM.threadTitle}` });
  await expect.element(card).toBeVisible();
  await expect.element(screen.getByText("Nobody needs you right now.")).not.toBeVisible();
  const buttons = card.getByRole("button").elements();
  expect(buttons.map((button) => button.textContent)).toEqual(["Keep", "Archive patch", "Delete"]);
  for (const button of buttons) expectClickable(button, button.textContent!);
  expectNoOverlap(numbered("action", buttons));
  expectUnclipped(card.element().querySelector("code")!, "the worktree path", "x");
  expectUnclipped(card.element(), "the card", "x");
  expectReadableLines(card.element().querySelector("p")!, "the reason", 110);
  await at.screenshot();
});

it.each([
  ["the Default workspace", null, false],
  ["a Solo workspace", "solo", false],
  ["a company workspace this machine has not joined", "enterprise", true],
] as const)("Needs you words its empty state for %s", async (_, kind, company) => {
  using stack = new DisposableStack();
  prepare(stack);
  stack.use(vi.spyOn(worktreeRpc, "needs")).mockResolvedValue([]);
  if (kind !== null) {
    useWorkspacesStore.setState({
      local: [{ id: kind, name: "Workshop", kind, projectKeys: [] }] as never,
      activeId: kind,
    });
  }
  await using screen = await render(
    <SidebarProvider>
      <NeedsPage />
    </SidebarProvider>,
  );
  const [shown, hidden] = company
    ? ["No company here yet.", "Nobody needs you right now."]
    : ["Nobody needs you right now.", "No company here yet."];
  await expect.element(screen.getByText(shown!)).toBeVisible();
  await expect.element(screen.getByText(hidden!)).not.toBeInTheDocument();
});

forEachViewport("the Machines dialog shows each machine's worktree disk", async (at) => {
  using stack = new DisposableStack();
  prepare(stack);
  stack.use(vi.spyOn(worktreeDiskRpc, "disk")).mockResolvedValue({
    ok: true,
    value: { freeBytes: 41 * 2 ** 30, worktreesBytes: 3.2 * 2 ** 30, measuring: false },
  });
  await using _screen = await render(
    <Dialog open>
      <DialogPopup>
        <MachinesPanel origin="https://relay.example.com" onClose={() => {}} />
      </DialogPopup>
    </Dialog>,
  );
  const line = page.getByText("Worktrees: 3.2 GiB · 41.0 GiB free on their disk");
  await expect.element(line).toBeVisible();
  expectUnclipped(line.element(), "the disk line");
  await at.screenshot();
});

const receiptLayout = async (at: AtViewport) => {
  using stack = new DisposableStack();
  prepare(stack);
  const archivePath =
    "/home/ada/.banneret/archive/worktrees/fix-upload-retry-handling-for-large-files-20261201T120000000Z-on-abc123def456.patch";
  stack.use(vi.spyOn(worktreeRpc, "needs")).mockResolvedValueOnce([ITEM]).mockResolvedValue([]);
  stack
    .use(vi.spyOn(worktreeRpc, "resolve"))
    .mockResolvedValue({ archivePath, deletedBranch: null });
  await using screen = await render(
    <SidebarProvider>
      <NeedsPage />
    </SidebarProvider>,
  );
  const card = screen.getByRole("region", { name: `Worktree of ${ITEM.threadTitle}` });
  await card.getByRole("button", { name: "Archive patch" }).click();
  await expect.element(card.getByText("Saved patch on Ada laptop")).toBeVisible();
  await expect.element(card.getByText("abc123def456")).toBeVisible();
  await expect.element(card.getByText("git am --keep-cr --empty=keep")).toBeVisible();
  await expect.element(card.getByText(ITEM.path)).not.toBeInTheDocument();
  expectClickable(
    card.getByRole("button", { name: "Copy patch path" }).element(),
    "Copy patch path",
  );
  expectUnclipped(card.getByText(archivePath).element(), "patch path", "x");
  expectUnclipped(card.element(), "receipt", "x");
  await at.screenshot();
};
forEachViewport("Archived worktree receipt", receiptLayout);
forEachViewport("Archived worktree receipt phone", receiptLayout, [
  { width: 390, height: 844, id: "390x844", deviceScaleFactor: 1 },
]);
