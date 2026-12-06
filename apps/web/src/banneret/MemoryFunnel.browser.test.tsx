import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../test/render";
import { DroppedByOrchestrator, FunnelLine, SentToOrchestrator } from "./MemoryFunnel";
import { MemoryNotes, useMemoryProposalReview } from "./MemoryReview";
import { expectInside, expectUnclipped, forEachViewport, windowRect } from "./test/viewports";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

const rpc = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: rpc.run,
}));

/** A fixed moment, so days left and the kept time never depend on the machine's clock. */
const NOW = Date.UTC(2026, 11, 6, 12);
const base = {
  source: "chat",
  why: "",
  kind: "feedback",
  trust: "proposed",
  flaggedBy: "",
  reason: "",
  version: "1",
};
const chain = [
  { role: "subagent", threadId: "t1", title: "Review agent" },
  { role: "projectOrchestrator", threadId: "t2", title: "Web lead" },
  { role: "main", threadId: "t3", title: "Main" },
] as const;
const candidate = {
  ...base,
  key: "small-prs",
  text: "Keep pull requests small.",
  scope: "workspace",
  funnel: { kind: "candidate", chain, seen: 2, reason: "Came up in two reviews." },
} as const;
const personal = {
  ...base,
  key: "plain",
  text: "Answer in plain language.",
  scope: "personal",
  funnel: { kind: "candidate", chain: chain.slice(0, 1), seen: 1, reason: "A habit." },
} as const;
const correction = {
  ...base,
  key: "never-skip-tests",
  text: "Never skip the tests.",
  scope: "project",
  funnel: {
    kind: "correction",
    chain: [{ role: "chat", threadId: "t4", title: "Fix the build" }],
    seen: 2,
    reason: "You repeated this correction.",
  },
} as const;

function Queue({
  confirm,
  ...props
}: Omit<ComponentProps<typeof MemoryNotes>, "proposals"> & {
  confirm?: Parameters<typeof useMemoryProposalReview>[1];
}) {
  const proposals = useMemoryProposalReview("test", confirm ?? (() => Promise.resolve(null)));
  return <MemoryNotes {...props} proposals={proposals} />;
}

it("shows where a queued proposal came from, how often, why, and the layer it saves into", async () => {
  await using screen = await render(
    <Queue expanded={false} notes={[candidate, personal, correction]} apply={vi.fn()} writable />,
  );
  const card = screen.getByRole("region", { name: "Memory proposals" });
  await expect
    .element(
      card.getByText(
        "Subagent · Review agent › Project orchestrator · Web lead › Main orchestrator · Main · came up 2×",
      ),
    )
    .toBeVisible();
  await expect.element(card.getByText("Why it is here: Came up in two reviews.")).toBeVisible();
  await expect.element(card.getByText("Saves into Workspace")).toBeVisible();
  // A correction the person typed again reads in their own words and needs no orchestrator's reason.
  await expect.element(card.getByText(/you said it 2×/)).toBeVisible();
  expect(card.getByText(/Why it is here: You repeated/).query()).toBeNull();
  // A Personal note says how far it reaches before the person confirms it.
  await expect.element(card.getByText(/Applies in all your workspaces/)).toBeVisible();
  await expect.element(card.getByText(/Personal · all your workspaces/)).toBeVisible();
});

it("offers no bulk confirm for Personal or Workspace notes, and a confirm per item", async () => {
  const confirm = vi.fn().mockResolvedValue({ id: "c1", expiresAt: NOW + 5000 });
  await using screen = await render(
    <Queue
      expanded={false}
      notes={[candidate, personal, correction]}
      apply={vi.fn()}
      confirm={confirm}
      writable
    />,
  );
  const card = screen.getByRole("region", { name: "Memory proposals" });
  expect(card.getByRole("button", { name: /Confirm all/ }).query()).toBeNull();
  await userEvent.click(card.getByRole("button", { name: "Confirm plain" }));
  expect(confirm).toHaveBeenCalledWith({ notes: [expect.objectContaining({ key: "plain" })] });
});

it("keeps the bulk confirm for a group that is all project notes", async () => {
  await using screen = await render(
    <Queue
      expanded={false}
      notes={[correction, { ...correction, key: "second", text: "Second." }]}
      apply={vi.fn()}
      writable
    />,
  );
  await expect
    .element(
      screen
        .getByRole("region", { name: "Memory proposals" })
        .getByRole("button", { name: "Confirm all 2" }),
    )
    .toBeVisible();
});

it("lists how many notes each layer holds, above the notes", async () => {
  const confirmed = { ...base, trust: "confirmed" };
  await using screen = await render(
    <Queue
      expanded
      notes={[
        { ...confirmed, key: "a", text: "A", scope: "project" },
        { ...confirmed, key: "b", text: "B", scope: "project" },
        { ...confirmed, key: "c", text: "C", scope: "personal" },
      ]}
      apply={vi.fn()}
      writable
    />,
  );
  await expect.element(screen.getByText("Project 2 · Personal 1")).toBeVisible();
});

it("says only 'Sent to orchestrator' in a chat that sent proposals on, and nothing otherwise", async () => {
  await using sent = await render(<SentToOrchestrator sent={2} />);
  await expect.element(sent.getByText("Sent to orchestrator", { exact: true })).toBeVisible();
  await using none = await render(<SentToOrchestrator sent={0} />);
  expect(none.getByText("Sent to orchestrator").query()).toBeNull();
});

/** Holds the clock at NOW until the test ends. */
function fixedClock() {
  vi.setSystemTime(NOW);
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
}
const dropped = {
  place: "p",
  key: "idea",
  text: "Use pnpm.",
  kind: "feedback",
  scope: "workspace",
  why: "",
  reason: "Not a rule.",
  seen: 2,
  chain: chain.slice(0, 2),
  droppedAt: NOW - 86400000,
  expiresAt: NOW + 5.5 * 86400000,
};

it("lists dropped candidates collapsed with the reason and days left, and restores one", async () => {
  using _clock = fixedClock();
  rpc.run.mockResolvedValueOnce({ _tag: "Success", value: [dropped] });
  const refresh = vi.fn();
  await using screen = await render(
    <DroppedByOrchestrator
      environmentId={"environment-1" as never}
      threadId={"main" as never}
      place="p"
      revision={0}
      refresh={refresh}
      canRestore
    />,
  );
  const section = screen.getByText("Dropped by orchestrator (1)");
  await expect.element(section).toBeVisible();
  // Collapsed until opened: the wording is in the page but not shown.
  expect(screen.getByText("Not a rule.", { exact: false }).query()?.checkVisibility()).toBeFalsy();
  await userEvent.click(section);
  await expect.element(screen.getByText(/Dropped: Not a rule\. · Kept 6 more days/)).toBeVisible();
  rpc.run.mockResolvedValueOnce({ _tag: "Success", value: undefined });
  await userEvent.click(screen.getByRole("button", { name: "Restore idea" }));
  expect(rpc.run).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.anything(),
    expect.objectContaining({ input: { threadId: "main", key: "idea" } }),
  );
  expect(refresh).toHaveBeenCalled();
});

it("shows a project orchestrator what was dropped but offers no Restore", async () => {
  using _clock = fixedClock();
  rpc.run.mockResolvedValueOnce({ _tag: "Success", value: [dropped] });
  await using screen = await render(
    <DroppedByOrchestrator
      environmentId={"environment-1" as never}
      threadId={"project-orchestrator" as never}
      place="p"
      revision={0}
      refresh={vi.fn()}
      canRestore={false}
    />,
  );
  await userEvent.click(screen.getByText("Dropped by orchestrator (1)"));
  await expect.element(screen.getByText(/Dropped: Not a rule\./)).toBeVisible();
  expect(screen.getByRole("button", { name: "Restore idea" }).query()).toBeNull();
});

it("shows no dropped list when nothing was dropped", async () => {
  rpc.run.mockResolvedValueOnce({ _tag: "Success", value: [] });
  await using screen = await render(
    <DroppedByOrchestrator
      environmentId={"environment-1" as never}
      threadId={"main" as never}
      place="p"
      revision={0}
      refresh={vi.fn()}
      canRestore
    />,
  );
  expect(screen.getByText(/Dropped by orchestrator/).query()).toBeNull();
});

it("shows only dropped items read for this workspace and project, and nothing after a failed read", async () => {
  // Rows read for another workspace or project are not shown, and nothing is shown until the place is known.
  rpc.run.mockResolvedValue({ _tag: "Success", value: [{ ...dropped, place: "other" }] });
  await using other = await render(
    <DroppedByOrchestrator
      environmentId={"environment-1" as never}
      threadId={"main" as never}
      place="p"
      revision={0}
      refresh={vi.fn()}
      canRestore
    />,
  );
  await vi.waitFor(() => expect(rpc.run).toHaveBeenCalled());
  expect(other.getByText(/Dropped by orchestrator/).query()).toBeNull();
  rpc.run.mockResolvedValue({ _tag: "Success", value: [dropped] });
  await using unknown = await render(
    <DroppedByOrchestrator
      environmentId={"environment-1" as never}
      threadId={"main" as never}
      place={undefined}
      revision={0}
      refresh={vi.fn()}
      canRestore
    />,
  );
  await vi.waitFor(() => expect(rpc.run).toHaveBeenCalled());
  expect(unknown.getByText(/Dropped by orchestrator/).query()).toBeNull();
  // The thread moved: the next read fails, so the old list goes away rather than staying.
  rpc.run.mockResolvedValueOnce({ _tag: "Success", value: [dropped] });
  function Moved({ revision, place }: { revision: number; place: string }) {
    return (
      <DroppedByOrchestrator
        environmentId={"environment-1" as never}
        threadId={"main" as never}
        place={place}
        revision={revision}
        refresh={vi.fn()}
        canRestore
      />
    );
  }
  const view = await render(<Moved revision={0} place="p" />);
  await expect.element(view.getByText("Dropped by orchestrator (1)")).toBeVisible();
  rpc.run.mockResolvedValueOnce({ _tag: "Failure" });
  await view.rerender(<Moved revision={1} place="q" />);
  await vi.waitFor(() => expect(view.getByText(/Dropped by orchestrator/).query()).toBeNull());
  await view[Symbol.asyncDispose]();
});

forEachViewport("memory queue with origin chains and the dropped list", async ({ screenshot }) => {
  using _clock = fixedClock();
  // Long words with no break, in a reason and an origin title, must wrap and not widen the list.
  rpc.run.mockResolvedValue({
    _tag: "Success",
    value: [
      {
        ...dropped,
        reason: "r".repeat(190),
        chain: [{ role: "chat", threadId: "t", title: "origin".repeat(30) }],
      },
    ],
  });
  await using screen = await render(
    <div className="chat-content-lane grid gap-3">
      <Queue expanded={false} notes={[candidate, personal, correction]} apply={vi.fn()} writable />
      <DroppedByOrchestrator
        environmentId={"environment-1" as never}
        threadId={"main" as never}
        place="p"
        revision={0}
        refresh={vi.fn()}
        canRestore
      />
    </div>,
  );
  const card = screen.getByRole("region", { name: "Memory proposals" });
  await expect.element(card.getByText("Saves into Workspace")).toBeVisible();
  await userEvent.click(screen.getByText("Dropped by orchestrator (1)"));
  const html = document.documentElement;
  const original = html.classList.contains("dark");
  try {
    for (const dark of [false, true]) {
      html.classList.toggle("dark", dark);
      expectInside(card.element(), windowRect(), "memory queue");
      expectUnclipped(card.element(), "memory queue", "x");
      const list = screen.getByText(/Dropped: r{190}/).element();
      expectInside(list as HTMLElement, windowRect(), "dropped list");
      expectUnclipped(list as HTMLElement, "dropped list", "x");
      await screenshot();
    }
  } finally {
    html.classList.toggle("dark", original);
  }
});

it("offers Change only for the layers the server lists, and moves the proposal there", async () => {
  const change = vi.fn().mockResolvedValue(undefined);
  const note = {
    ...candidate,
    funnel: { ...candidate.funnel, changeTo: ["project"] },
  } as never;
  await using screen = await render(<FunnelLine note={note} change={change} />);
  await screen.getByText("Change").click();
  // Only the listed layer: not Personal, which the sending chat did not tick.
  expect(screen.getByRole("button", { name: "Personal · all your workspaces" }).query()).toBeNull();
  await screen.getByRole("button", { name: "Project" }).click();
  expect(change).toHaveBeenCalledWith("project");
  // With nothing listed, or no way to change, there is no Change link.
  await using none = await render(
    <FunnelLine
      note={{ ...candidate, funnel: { ...candidate.funnel, changeTo: [] } } as never}
      change={change}
    />,
  );
  expect(none.getByText("Change").query()).toBeNull();
});

it("says so when a change was refused, and leaves the proposal where it was", async () => {
  const change = vi.fn().mockRejectedValue(new Error("no"));
  const note = { ...candidate, funnel: { ...candidate.funnel, changeTo: ["project"] } } as never;
  await using screen = await render(<FunnelLine note={note} change={change} />);
  await screen.getByText("Change").click();
  await screen.getByRole("button", { name: "Project" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("It could not be moved. It may have changed, or that layer is not allowed.");
  await expect.element(screen.getByText(/Saves into Workspace/)).toBeVisible();
});
