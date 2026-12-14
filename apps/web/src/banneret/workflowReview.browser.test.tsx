import { EnvironmentId, ThreadId, type BanneretWorkspace } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import type { ChatComposerProps } from "../components/chat/ChatComposer";
import { toastManager } from "../components/ui/toast";
import { usePrimaryEnvironmentId } from "../state/environments";
import { ChatComposer } from "./MemoryComposer";
import { useMemoryAvailability, memoryThreadKey } from "./memoryCommand";
import { useBanneretPaletteItems } from "./workspacePaletteItems";
import { feedRpc, useRelayFeedStore } from "./relayFeedStore";
import { relayKey } from "./enrolmentStore";
import { useWorkspacesStore } from "./workspacesStore";
import { WorkflowReview, WorkflowNeeds, usePendingWorkflow, WORKFLOW_HINT } from "./WorkflowReview";

const respond = vi.hoisted(() => vi.fn());
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("../state/environments", { spy: true });
vi.mock("../components/ports/showPortsCommand", () => ({
  useCommandPaletteShowPortsItem: () => null,
}));
vi.mock("../components/chat/ChatComposer", () => ({
  ChatComposer: (props: ChatComposerProps) => <button onClick={() => props.onSend()}>Send</button>,
}));
vi.mock("../components/chat/ThreadTimeline", () => ({ ThreadTimeline: () => null }));
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => ({
  ...(await load<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: respond,
}));

const environmentId = EnvironmentId.make("machine");
const company: BanneretWorkspace = {
  id: "company",
  name: "Company",
  kind: "enterprise",
  projectKeys: [],
  updatedAt: "2026-11-27T00:00:00Z",
  relay: { origin: "https://relay.test", displayName: "Company" },
};
const show = (activeId: string | null) =>
  useWorkspacesStore.setState({ activeId, local: [company], byEnvironment: {} });
const runs = () => respond.mock.calls.filter((call) => call[2].input.action === "run");

function composer(threadId: ThreadId, onSend: () => void) {
  const ref = { environmentId, threadId };
  const props = {
    routeThreadRef: ref,
    composerDraftTarget: ref,
    activeThreadRuns: [],
    composerRef: { current: null },
    promptRef: { current: "Review my workflow" },
    providerStatuses: [],
    bannerItems: [],
    onSend,
  } as unknown as ChatComposerProps;
  return (
    <ChatComposer
      {...props}
      providerNotice={{ selectedProviderEntry: undefined, providerInstanceEntries: [] }}
    />
  );
}

it("sends the phrase from a new chat as usual and points to the main orchestrator chat", async () => {
  respond.mockReset();
  show(company.id);
  using toast = vi.spyOn(toastManager, "add");
  const onSend = vi.fn();
  await using screen = await render(composer(ThreadId.make("new-chat"), onSend));
  await screen.getByRole("button", { name: "Send" }).click();
  expect(onSend).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenCalledWith({ type: "info", ...WORKFLOW_HINT });
  expect(runs()).toHaveLength(0);
});

it("points a regular Default chat to the main orchestrator without swallowing the message", async () => {
  respond.mockReset();
  show(null);
  using toast = vi.spyOn(toastManager, "add");
  const onSend = vi.fn();
  await using screen = await render(composer(ThreadId.make("personal-chat"), onSend));
  await screen.getByRole("button", { name: "Send" }).click();
  expect(onSend).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenCalledWith({ type: "info", ...WORKFLOW_HINT });
});

it("runs the review instead of sending the phrase in the main orchestrator chat", async () => {
  respond.mockReset();
  respond.mockResolvedValue({ _tag: "Success", value: { weekly: false, report: null } });
  show(company.id);
  const threadId = ThreadId.make("main-chat");
  const key = memoryThreadKey({ environmentId, threadId });
  useMemoryAvailability.setState({ threads: { [key]: true }, mains: { [key]: true } });
  const onSend = vi.fn();
  await using screen = await render(composer(threadId, onSend));
  await screen.getByRole("button", { name: "Send" }).click();
  await vi.waitFor(() => expect(runs()).toHaveLength(1));
  expect(onSend).not.toHaveBeenCalled();
});

function PaletteItem() {
  const item = useBanneretPaletteItems(null).find((i) => i.value === "action:review-my-workflow");
  return item?.kind === "action" ? (
    <button onClick={() => void item.run()}>{String(item.title)}</button>
  ) : null;
}

it("opens the main orchestrator chat from the command palette and runs the review there", async () => {
  respond.mockReset();
  respond.mockImplementation(async (_registry, _command, { input }) => ({
    _tag: "Success",
    value:
      input.action === "get"
        ? { main: "main-chat", projects: {} }
        : { weekly: false, report: null },
  }));
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  show(company.id);
  await using screen = await render(<PaletteItem />);
  await screen.getByRole("button", { name: "Review my workflow" }).click();
  await vi.waitFor(() => expect(runs()).toHaveLength(1));
  expect(runs()[0]![2]).toMatchObject({ input: { threadId: "main-chat" } });
  expect(screen.router?.state.location.pathname).toBe("/machine/main-chat");
});

it("runs Review my workflow in Default without addressing a company", async () => {
  respond.mockReset();
  respond.mockImplementation(async (_registry, _command, { input }) => ({
    _tag: "Success",
    value:
      input.action === "get"
        ? { main: "default-main", projects: {} }
        : { weekly: false, report: null },
  }));
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  show(null);
  await using screen = await render(<PaletteItem />);
  await screen.getByRole("button", { name: "Review my workflow" }).click();
  await vi.waitFor(() => expect(runs()).toHaveLength(1));
  expect(
    respond.mock.calls.find((call) => call[2].input.action === "get")?.[2].input,
  ).toStrictEqual({ action: "get" });
  expect(runs()[0]![2]).toMatchObject({ input: { threadId: "default-main" } });
  expect(screen.router?.state.location.pathname).toBe("/machine/default-main");
});

it("explains the machine memory setting when the Default review cannot run", async () => {
  show(null);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  respond
    .mockReset()
    .mockImplementation(async (_, __, { input }) =>
      input.action === "get"
        ? { _tag: "Success", value: { main: "local-main", projects: {} } }
        : { _tag: "Failure" },
    );
  using toast = vi.spyOn(toastManager, "add");
  await using screen = await render(<PaletteItem />);
  await screen.getByRole("button", { name: "Review my workflow" }).click();
  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        description: expect.stringMatching(/memory.*machine.*Settings/),
      }),
    ),
  );
  expect(runs()).toHaveLength(1);
});

it("explains how to choose a main orchestrator and offers nothing in a Solo workspace", async () => {
  respond.mockReset();
  respond.mockResolvedValue({ _tag: "Success", value: { main: null, projects: {} } });
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  using toast = vi.spyOn(toastManager, "add");
  show(company.id);
  {
    await using screen = await render(<PaletteItem />);
    await screen.getByRole("button", { name: "Review my workflow" }).click();
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Choose a main orchestrator first" }),
      ),
    );
    expect(runs()).toHaveLength(0);
  }
  useWorkspacesStore.setState({
    activeId: "solo",
    local: [
      { id: "solo", name: "Solo", kind: "solo", projectKeys: [], updatedAt: company.updatedAt },
    ],
    byEnvironment: {},
  });
  await using solo = await render(<PaletteItem />);
  expect(solo.getByRole("button").elements()).toHaveLength(0);
});

it("neither hints nor offers the command when the company's memory belongs elsewhere", async () => {
  respond.mockReset();
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  using toast = vi.spyOn(toastManager, "add");
  show(company.id);
  const key = relayKey({ environmentId, relayOrigin: "https://relay.test" });
  useRelayFeedStore.setState({
    feeds: { [key]: { elsewhere: { memory: { owner: "off" } } } },
  } as unknown as ReturnType<typeof useRelayFeedStore.getState>);
  using stack = new DisposableStack();
  stack.defer(() => useRelayFeedStore.setState({ feeds: {} }));
  const onSend = vi.fn();
  await using screen = await render(
    <>
      {composer(ThreadId.make("elsewhere-chat"), onSend)}
      <PaletteItem />
    </>,
  );
  expect(screen.getByRole("button").elements()).toHaveLength(1);
  await screen.getByRole("button", { name: "Send" }).click();
  expect(onSend).toHaveBeenCalledOnce();
  expect(toast).not.toHaveBeenCalled();
});

function ReviewBadge() {
  return <output>{usePendingWorkflow(true).ref ? "Review waiting" : "All reviewed"}</output>;
}

it("shares one weekly review with the badge and clears it after Mark reviewed", async () => {
  show(company.id);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  const threadId = ThreadId.make("weekly-main");
  let pending = true;
  let checks = 0;
  respond.mockReset().mockImplementation(async (_, __, { input }) => {
    if (input.workspaceId) {
      checks++;
      return { _tag: "Success", value: pending ? threadId : null };
    }
    if (input.action === "dismiss") pending = false;
    return {
      _tag: "Success",
      value: {
        weekly: true,
        report: {
          pending,
          created: 33,
          topRule: null,
          topCount: 0,
          retries: 0,
          failures: 0,
          proposed: 0,
          stale: 0,
          contested: 0,
          disputed: 0,
          corrections: 0,
          approvals: 0,
          fired: 0,
          acknowledged: 0,
        },
      },
    };
  });
  await using screen = await render(
    <>
      <ReviewBadge />
      <WorkflowNeeds />
    </>,
  );
  await expect.element(screen.getByText("Review waiting")).toBeVisible();
  const done = screen.getByRole("button", { name: "Mark reviewed" });
  await expect.element(done).toBeVisible();
  expect(checks).toBe(1);
  await done.click();
  await expect.element(screen.getByText("All reviewed")).toBeVisible();
  await expect.element(done).not.toBeInTheDocument();
  await vi.waitFor(() => expect(checks).toBe(2));
  expect(pending).toBe(false);
});

it("never shows the previous workspace's weekly review while switching", async () => {
  show(company.id);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  const reply = Promise.withResolvers<{ _tag: string; value: null }>();
  respond
    .mockReset()
    .mockResolvedValueOnce({ _tag: "Success", value: ThreadId.make("weekly-company") })
    .mockReturnValueOnce(reply.promise);
  await using screen = await render(<ReviewBadge />);
  await expect.element(screen.getByText("Review waiting")).toBeVisible();
  show(null);
  await vi.waitFor(() => expect(respond).toHaveBeenCalledTimes(2));
  await expect.element(screen.getByText("All reviewed")).toBeVisible();
  reply.resolve({ _tag: "Success", value: null });
});

it("distinguishes an unavailable review from an empty inbox and retries", async () => {
  show(company.id);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  respond
    .mockReset()
    .mockResolvedValueOnce({ _tag: "Failure" })
    .mockResolvedValueOnce({ _tag: "Success", value: null });
  await using screen = await render(<WorkflowNeeds />);
  const retry = screen.getByRole("button", { name: "Retry workflow review" });
  await expect.element(retry).toBeVisible();
  await retry.click();
  await vi.waitFor(() => expect(respond).toHaveBeenCalledTimes(2));
  await expect.element(retry).not.toBeInTheDocument();
});

it("keeps a known weekly review visible when its details fail and reloads it on retry", async () => {
  show(company.id);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  const threadId = ThreadId.make("pending-main");
  let reads = 0;
  respond.mockReset().mockImplementation(async (_, __, { input }) => {
    if (input.workspaceId) return { _tag: "Success", value: threadId };
    if (++reads === 1) return { _tag: "Failure" };
    return {
      _tag: "Success",
      value: {
        weekly: true,
        report: {
          created: 42,
          pending: true,
          topRule: null,
          topCount: 0,
          retries: 0,
          failures: 0,
          proposed: 0,
          stale: 0,
          contested: 0,
          disputed: 0,
          corrections: 0,
          approvals: 0,
          fired: 0,
          acknowledged: 0,
        },
      },
    };
  });
  await using screen = await render(
    <>
      <ReviewBadge />
      <WorkflowNeeds />
    </>,
  );
  await expect.element(screen.getByText("Review waiting")).toBeVisible();
  await vi.waitFor(() => expect(reads).toBe(1));
  const retry = screen.getByRole("button", { name: "Retry workflow review" });
  await expect.element(retry).toBeVisible();
  await retry.click();
  await expect.element(screen.getByRole("button", { name: "Mark reviewed" })).toBeVisible();
  expect(reads).toBe(2);
  expect(runs()).toHaveLength(0);
});

it("waits for company feedback settings and opens only the selected destination on click", async () => {
  show(company.id);
  const relayOrigin = "https://relay.test";
  const key = relayKey({ environmentId, relayOrigin });
  const feeds = useRelayFeedStore.getState().feeds;
  using stack = new DisposableStack();
  stack.defer(() => useRelayFeedStore.setState({ feeds }));
  using _subscribe = vi.spyOn(feedRpc, "subscribe").mockReturnValue(() => {});
  using _needs = vi.spyOn(feedRpc, "needs").mockResolvedValue(null);
  using _today = vi.spyOn(feedRpc, "today").mockResolvedValue(null);
  using open = vi.spyOn(window, "open").mockReturnValue(null);
  respond.mockReset().mockResolvedValue({
    _tag: "Success",
    value: {
      relayOrigin,
      weekly: false,
      report: { created: 34, retries: 1, failures: 0, approvals: 0, corrections: 0 },
    },
  });
  const update = (sectionsKnown: boolean, feedbackUrl?: string) =>
    useRelayFeedStore.setState({
      feeds: { [key]: { sectionsKnown, feedbackUrl } },
    } as unknown as ReturnType<typeof useRelayFeedStore.getState>);
  update(false);
  await using screen = await render(
    <WorkflowReview environmentId={environmentId} threadId={ThreadId.make("review-main")} />,
  );
  await expect.element(screen.getByRole("button", { name: "Copy draft" })).toBeVisible();
  const issue = screen.getByRole("button", { name: /Open draft as/ });
  await expect.element(issue).not.toBeInTheDocument();
  update(true, "https://feedback.example.test/form?team=one");
  await expect.element(issue).toHaveAccessibleName("Open draft as an issue");
  expect(open).not.toHaveBeenCalled();
  await issue.click();
  expect(open).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledWith(expect.any(String), "_blank", "noopener,noreferrer");
  const url = new URL(String(open.mock.calls[0]![0]));
  expect(url.origin + url.pathname).toBe("https://feedback.example.test/form");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    team: "one",
    title: "Explain agent retries",
    body: expect.stringContaining("retry work"),
  });
  update(true, "");
  await expect.element(issue).not.toBeInTheDocument();
  update(true);
  await expect.element(issue).toHaveAccessibleName("Open draft as a public issue");
  expect(open).toHaveBeenCalledOnce();
});
