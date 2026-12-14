import { TaskLeaseError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { expectInside, expectUnclipped, forEachViewport, windowRect } from "../test/viewports";
import { memoryChanged } from "../memoryView";
import { MemoryTab } from "./MemoryTab";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

const shell = vi.hoisted(() => vi.fn());
vi.mock("../../state/entities", async (load) => ({
  ...(await load<typeof import("../../state/entities")>()),
  useQuietThreadShell: shell,
}));

const respond = vi.hoisted(() => vi.fn());
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...original,
    createEnvironmentRpcCommand: (
      ...args: Parameters<typeof original.createEnvironmentRpcCommand>
    ) =>
      args[1].tag.startsWith("memory.")
        ? { tag: args[1].tag, permissionAtom: () => Atom.make(true) }
        : original.createEnvironmentRpcCommand(...args),
    runAtomCommand: respond,
  };
});

const base = {
  source: "chat",
  why: "",
  flaggedBy: "",
  reason: "",
  version: "1",
  kind: "feedback",
};
const queued = {
  ...base,
  key: "small-prs",
  text: "Keep pull requests small.",
  scope: "workspace",
  trust: "proposed",
  place: "p",
  funnel: {
    kind: "candidate",
    chain: [{ role: "chat", threadId: "t1", title: "Fix the build" }],
    seen: 2,
    reason: "Came up in two reviews.",
    changeTo: ["project"],
  },
};
const settled = [
  { ...base, key: "a", text: "Note A.", scope: "project", trust: "confirmed", place: "p" },
  { ...base, key: "b", text: "Note B.", scope: "personal", trust: "confirmed", place: "p" },
];

const droppedItem = {
  key: "idea",
  text: "Maybe prefer tabs.",
  kind: "feedback",
  scope: "workspace",
  place: "p",
  chain: [{ role: "chat", threadId: "t1", title: "Fix the build" }],
  seen: 1,
  reason: "Not a rule.",
  droppedAt: 1,
  expiresAt: 5 * 86400000,
};

function serve(person: boolean, dropped: object[] = [], held: object[] = []) {
  respond.mockReset().mockImplementation(async (_registry, { tag }) => ({
    _tag: "Success",
    value:
      tag === "memory.summary"
        ? { main: true, total: 3, proposed: 1, disputed: 0, place: "p", person }
        : tag === "memory.list"
          ? [queued, ...settled]
          : tag === "memory.confirmProposals"
            ? { id: "receipt", expiresAt: Date.now() + 5000 }
            : tag === "memory.dropped"
              ? dropped
              : tag === "memory.held"
                ? held
                : null,
  }));
}
const ref = { environmentId: "machine" as never, threadId: "main" as never };
const noop = () => {};

it("holds the review queue at the main orchestrator, with a quiet count and the layers' counts", async () => {
  serve(true);
  await using screen = await render(<MemoryTab threadRef={ref} main folded={[]} toggle={noop} />);
  const queue = screen.getByRole("region", { name: "Memory proposals" });
  await expect.element(queue.getByText("Keep pull requests small.")).toBeVisible();
  await expect.element(queue.getByText(/came up 2×/)).toBeVisible();
  await expect.element(queue.getByRole("button", { name: "Confirm small-prs" })).toBeVisible();
  await expect.element(queue.getByText("Change")).toBeVisible();
  // The count beside To review is a plain number, and the tab says nothing pings.
  await expect.element(screen.getByText(/Memory never sends a notification/)).toBeVisible();
  await expect.element(screen.getByText("Project 1 · Personal 1")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open the Memory page" })).toBeVisible();
  await screen.rerender(<MemoryTab threadRef={ref} main folded={["memory-notes"]} toggle={noop} />);
  await expect.element(screen.getByText("Project 1 · Personal 1")).toBeVisible();
});

it("shows the controls only when the server verified a person", async () => {
  serve(false);
  await using screen = await render(<MemoryTab threadRef={ref} main folded={[]} toggle={noop} />);
  await expect.element(screen.getByText("Keep pull requests small.")).toBeVisible();
  expect(screen.getByRole("button", { name: /^Confirm / }).query()).toBeNull();
  expect(screen.getByText("Change").query()).toBeNull();
});

it("opens the Memory page from the main orchestrator's tab and comes back", async () => {
  serve(true);
  await using screen = await render(<MemoryTab threadRef={ref} main folded={[]} toggle={noop} />);
  await screen.getByRole("button", { name: "Open the Memory page" }).click();
  await expect.element(screen.getByText("Memory page")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "New note" })).toBeVisible();
  await screen.getByRole("button", { name: "Back" }).click();
  await expect.element(screen.getByRole("region", { name: "Memory proposals" })).toBeVisible();
});

it("gives a project orchestrator a pointer to the queue, and no review or Memory page", async () => {
  serve(true);
  await using screen = await render(
    <MemoryTab threadRef={ref} main={false} folded={[]} toggle={noop} />,
  );
  await expect.element(screen.getByText(/reviewed at the main orchestrator/)).toBeVisible();
  expect(screen.getByRole("region", { name: "To review" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Open the Memory page" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: /^Confirm / }).query()).toBeNull();
});

it("lets only the main orchestrator restore a dropped item; a project orchestrator reads the list", async () => {
  serve(true, [droppedItem]);
  await using project = await render(
    <MemoryTab threadRef={ref} main={false} folded={[]} toggle={noop} />,
  );
  await userEvent.click(project.getByText("Dropped by orchestrator (1)"));
  await expect.element(project.getByText(/Maybe prefer tabs\./)).toBeVisible();
  expect(project.getByRole("button", { name: "Restore idea" }).query()).toBeNull();
  await using main = await render(<MemoryTab threadRef={ref} main folded={[]} toggle={noop} />);
  await userEvent.click(main.getByText("Dropped by orchestrator (1)"));
  await expect.element(main.getByRole("button", { name: "Restore idea" })).toBeVisible();
  // A session that is not a verified person's cannot restore either, at the main orchestrator.
  serve(false, [droppedItem]);
  await using agent = await render(<MemoryTab threadRef={ref} main folded={[]} toggle={noop} />);
  await userEvent.click(agent.getByText("Dropped by orchestrator (1)"));
  expect(agent.getByRole("button", { name: "Restore idea" }).query()).toBeNull();
});

it("lists what a project orchestrator still holds, read-only, for its own project only", async () => {
  const heldItem = { ...droppedItem, key: "maybe", text: "Prefer small commits." };
  const elsewhere = { ...heldItem, key: "else", text: "Another project's rule.", place: "other" };
  serve(true, [], [heldItem, elsewhere]);
  await using project = await render(
    <MemoryTab threadRef={ref} main={false} folded={[]} toggle={noop} />,
  );
  await userEvent.click(project.getByText("Held by this orchestrator (1)"));
  await expect.element(project.getByText("Prefer small commits.")).toBeVisible();
  await expect.element(project.getByText(/Why it is here: Not a rule\./)).toBeVisible();
  expect(project.getByText("Another project's rule.").query()).toBeNull();
  // Nothing to act on: the person reviews what it forwards, at the main orchestrator.
  const held = project.getByText("Held by this orchestrator (1)").element().closest("details")!;
  expect(held.querySelectorAll("button")).toHaveLength(0);
  // The main orchestrator's tab does not list it.
  await using main = await render(<MemoryTab threadRef={ref} main folded={[]} toggle={noop} />);
  expect(main.getByText(/Held by this orchestrator/).query()).toBeNull();
});

it("shows nothing from another place or after a failed read", async () => {
  respond.mockReset().mockImplementation(async (_registry, { tag }) => {
    if (tag === "memory.list") return { _tag: "Failure" };
    return {
      _tag: "Success",
      value:
        tag === "memory.summary"
          ? { main: true, total: 1, proposed: 1, disputed: 0, place: "p", person: true }
          : null,
    };
  });
  await using screen = await render(<MemoryTab threadRef={ref} main folded={[]} toggle={noop} />);
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Could not load memory.");
  expect(screen.getByText("Keep pull requests small.").query()).toBeNull();
});

it("says which switch is off when memory is off", async () => {
  const reason =
    'Memory is off on this computer. Turn on "Use Banneret memory" in Settings → Memory.';
  respond.mockReset().mockImplementation(async (_registry, { tag }) =>
    tag === "memory.summary"
      ? {
          _tag: "Failure",
          cause: Cause.fail(new TaskLeaseError({ reason: "feature_unavailable", detail: reason })),
        }
      : { _tag: "Success", value: null },
  );
  await using screen = await render(
    <MemoryTab threadRef={ref} main={false} folded={[]} toggle={noop} />,
  );
  await expect.element(screen.getByRole("alert")).toHaveTextContent(reason);
});

forEachViewport("Orchestrator surface Memory tab", async ({ screenshot }) => {
  serve(true);
  const long = "w".repeat(200);
  respond.mockImplementation(async (_registry, { tag }) => ({
    _tag: "Success",
    value:
      tag === "memory.summary"
        ? { main: true, total: 3, proposed: 1, disputed: 0, place: "p", person: true }
        : tag === "memory.list"
          ? [
              { ...queued, text: `${queued.text} ${long}` },
              ...settled,
              { ...settled[0], key: "c", text: long },
            ]
          : tag === "memory.dropped"
            ? []
            : null,
  }));
  await using screen = await render(
    <div className="h-screen w-full overflow-hidden" data-testid="surface">
      <MemoryTab threadRef={ref} main folded={[]} toggle={noop} />
    </div>,
  );
  const frame = screen.getByTestId("surface").element();
  await expect.element(screen.getByRole("region", { name: "Memory proposals" })).toBeVisible();
  await screenshot();
  expectInside(frame, windowRect(), "the Memory tab");
  expect(frame.scrollWidth, "the Memory tab does not scroll sideways").toBeLessThanOrEqual(
    frame.clientWidth + 1,
  );
  expectUnclipped(
    screen.getByText("Keep pull requests small.", { exact: false }).first().element(),
    "Proposal text",
  );
});

forEachViewport("Memory tab at a project orchestrator", async ({ screenshot }) => {
  const long = "h".repeat(200);
  serve(true, [], [{ ...droppedItem, key: "maybe", text: long }]);
  await using screen = await render(
    <div className="h-screen w-full overflow-hidden" data-testid="surface">
      <MemoryTab threadRef={ref} main={false} folded={[]} toggle={noop} />
    </div>,
  );
  const frame = screen.getByTestId("surface").element();
  await userEvent.click(screen.getByText("Held by this orchestrator (1)"));
  await expect.element(screen.getByText(long)).toBeVisible();
  await screenshot();
  expectInside(frame, windowRect(), "the Memory tab");
  expect(frame.scrollWidth, "the Memory tab does not scroll sideways").toBeLessThanOrEqual(
    frame.clientWidth + 1,
  );
  expectUnclipped(screen.getByText(long).element(), "the held note", "x");
});

it("reads To review again when memory changes elsewhere or the window comes back", async () => {
  let proposals: object[] = [];
  respond.mockReset().mockImplementation(async (_registry, { tag }) => ({
    _tag: "Success",
    value:
      tag === "memory.summary"
        ? { main: true, total: 0, proposed: 0, disputed: 0, place: "p", person: true }
        : tag === "memory.list"
          ? proposals
          : tag === "memory.dropped" || tag === "memory.held"
            ? []
            : null,
  }));
  await using screen = await render(<MemoryTab threadRef={ref} main folded={[]} toggle={noop} />);
  await expect.element(screen.getByText("Nothing is waiting for you.")).toBeVisible();

  // Starting work does not read again. Once the orchestrator finishes, its decision is visible
  // without a tab change, a local memory action or the periodic refresh.
  proposals = [{ ...queued, key: "review", text: "Ask for review." }];
  const reads = () =>
    respond.mock.calls.filter(([, command]) => command.tag === "memory.list").length;
  const initial = reads();
  shell.mockReturnValue({ latestRun: { runId: "triage", completedAt: null } });
  await screen.rerender(<MemoryTab threadRef={ref} main folded={[]} toggle={noop} />);
  expect(reads()).toBe(initial);
  shell.mockReturnValue({ latestRun: { runId: "triage", completedAt: "2026-01-02T00:00:00Z" } });
  await screen.rerender(<MemoryTab threadRef={ref} main folded={[]} toggle={noop} />);
  await expect.element(screen.getByText("Ask for review.")).toBeVisible();
  expect(reads()).toBe(initial + 1);
  shell.mockReset();

  // The chat's memory card confirmed or received something: the open panel follows.
  proposals = [queued];
  memoryChanged();
  await expect.element(screen.getByText("Keep pull requests small.")).toBeVisible();

  // A proposal from another chat shows when the person comes back to the window.
  proposals = [{ ...queued, key: "tabs", text: "Use tabs for indentation." }];
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.element(screen.getByText("Use tabs for indentation.")).toBeVisible();
});

it("keeps confirmation and Undo in the original review queue", async () => {
  serve(true);
  const tab = (id: string) => (
    <MemoryTab threadRef={{ ...ref, threadId: id as never }} main folded={[]} toggle={noop} />
  );
  await using screen = await render(tab("mcp:one"));
  const confirm = screen.getByRole("button", { name: "Confirm small-prs" });
  const undo = screen.getByRole("button", { name: "Undo" });
  await confirm.click();
  await expect.element(undo).toBeVisible();
  await screen.rerender(tab("mcp:two"));
  expect(undo.all()).toHaveLength(0);
  await expect.element(confirm).toBeVisible();
  await screen.rerender(tab("mcp:one"));
  expect(undo.all()).toHaveLength(1);
  await undo.click();
  await expect.element(confirm).toBeVisible();
  expect(undo.all()).toHaveLength(0);
});
