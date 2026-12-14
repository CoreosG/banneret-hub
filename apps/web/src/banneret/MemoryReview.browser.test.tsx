import type { ComponentProps } from "react";
import { MemoryContradictionCard } from "./MemoryContradictionCard";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../test/render";
import { MemoryNotes, useMemoryProposalReview } from "./MemoryReview";
import { expectInside, expectUnclipped, forEachViewport, windowRect } from "./test/viewports";
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

const feedback = vi.hoisted(() => ({ list: vi.fn(), send: vi.fn() }));
vi.mock("./chat/client", async (load) => ({
  ...(await load<typeof import("./chat/client")>()),
  conversations: feedback.list,
  chatRpc: { run: feedback.send },
}));
const note = {
  key: "Format",
  text: "Two spaces",
  source: "Style guide",
  why: "Keep indentation consistent",
  scope: "project",
  kind: "reference",
  trust: "proposed",
  flaggedBy: "",
  reason: "",
  version: "1",
};
const pending = Array.from({ length: 8 }, (_, i) => ({
  ...note,
  key: `proposal-${i + 1}`,
  text: i === 0 ? "Use [redacted] in release notes" : `Proposal ${i + 1}`,
  ...(i % 2 === 0 ? { captureBatch: "release-batch" } : { batch: "import-batch" }),
  ...(i === 0
    ? { file: "apps/web/rules.md", pathGlobs: ["apps/web/**"], providers: ["codex"] }
    : {}),
}));

function ReviewNotes({
  confirmProposals,
  ...props
}: Omit<ComponentProps<typeof MemoryNotes>, "proposals"> & {
  confirmProposals?: Parameters<typeof useMemoryProposalReview>[1];
}) {
  const proposals = useMemoryProposalReview(
    "test",
    confirmProposals ?? (() => Promise.resolve(null)),
  );
  return <MemoryNotes {...props} proposals={proposals} />;
}

it("reviews restrictions, expands in place and offers a quick dismissal", async () => {
  const apply = vi.fn().mockResolvedValue(undefined);
  await using screen = await render(
    <ReviewNotes
      expanded={false}
      notes={pending}
      apply={apply}
      confirmProposals={vi.fn()}
      writable
    />,
  );
  const card = screen.getByRole("region", { name: "Memory proposals" });
  await expect.element(card.getByText("Use [redacted] in release notes")).toBeVisible();
  await expect.element(card.getByText("apps/web/rules.md")).toBeVisible();
  await expect.element(card.getByText("apps/web/**")).toBeVisible();
  await expect.element(card.getByText("codex")).toBeVisible();
  expect(card.getByText("Proposal 8").query()).toBeNull();
  const more = card.getByRole("button", { name: "+3 more" });
  await expect.element(more).toHaveAttribute("aria-expanded", "false");
  await expect.element(more).toHaveAttribute("aria-controls", card.getByRole("list").element().id);
  (more.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  const fewer = card.getByRole("button", { name: "Show fewer" });
  await expect.element(fewer).toHaveAttribute("aria-expanded", "true");
  await expect.element(fewer).toHaveFocus();
  await expect.element(card.getByText("Proposal 8")).toBeVisible();
  await userEvent.keyboard(" ");
  await expect.element(more).toHaveAttribute("aria-expanded", "false");
  await expect.element(card.getByText("Proposal 8")).not.toBeInTheDocument();
  await more.click();
  await expect.element(card.getByText("Proposal 8")).toBeVisible();
  await card.getByRole("button", { name: "Dismiss proposal-8" }).click();
  expect(apply).toHaveBeenCalledWith(pending[7], { kind: "dismiss" });
  await expect.element(card.getByText("Proposal 8")).not.toBeInTheDocument();
});

it("opens only the selected proposal when two boxes share a key", async () => {
  const notes = [note, { ...note, scope: "personal", version: "2", text: "Four spaces" }];
  const confirm = vi.fn().mockResolvedValue({ id: "chosen", expiresAt: Date.now() + 5000 });
  await using screen = await render(
    <ReviewNotes
      expanded={false}
      notes={notes}
      apply={vi.fn()}
      writable
      confirmProposals={confirm}
    />,
  );
  await screen.getByRole("button", { name: "Review Format in personal" }).click();
  expect(screen.getByRole("button", { name: /Close review/ }).elements()).toHaveLength(1);
  await expect.element(screen.getByText("Two spaces")).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirm Format in personal" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Dismiss Format in personal" }).query()).toBeNull();
  await screen.getByRole("button", { name: "Confirm", exact: true }).click();
  expect(confirm).toHaveBeenCalledWith({ notes: [notes[1]] });
  await expect.element(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect.element(screen.getByText("Two spaces")).toBeVisible();
});

it("confirms hidden proposals too and undoes the entire batch", async () => {
  const confirm = vi
    .fn()
    .mockImplementationOnce(() =>
      Promise.resolve({ id: "first-confirmation", expiresAt: Date.now() + 5000 }),
    )
    .mockResolvedValue(null);
  await using screen = await render(
    <ReviewNotes
      expanded={false}
      notes={pending}
      apply={vi.fn()}
      confirmProposals={confirm}
      writable
    />,
  );
  await screen.getByRole("button", { name: "Confirm all 8" }).click();
  expect(confirm).toHaveBeenCalledWith({ notes: pending });
  await expect.element(screen.getByRole("status")).toHaveTextContent("Confirmed 8 notes");
  await screen.getByRole("button", { name: "Undo" }).click();
  expect(confirm).toHaveBeenLastCalledWith({ confirmationId: "first-confirmation" });
  await expect.element(screen.getByRole("button", { name: "Confirm all 8" })).toBeVisible();
});

it("uses the time remaining in the server deadline", async () => {
  await using screen = await render(
    <ReviewNotes
      expanded={false}
      notes={pending}
      apply={vi.fn()}
      confirmProposals={vi
        .fn()
        .mockImplementation(() =>
          Promise.resolve({ id: "confirmation", expiresAt: Date.now() + 1000 }),
        )}
      writable
    />,
  );
  await screen.getByRole("button", { name: "Confirm all 8" }).click();
  await expect.element(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  await vi.waitFor(() => expect(screen.getByRole("button", { name: "Undo" }).query()).toBeNull(), {
    timeout: 2500,
  });
});

it("does not offer Undo after an already expired receipt arrives", async () => {
  await using screen = await render(
    <ReviewNotes
      expanded={false}
      notes={pending}
      apply={vi.fn()}
      writable
      confirmProposals={vi
        .fn()
        .mockResolvedValue({ id: "expired-confirmation", expiresAt: Date.now() - 1 })}
    />,
  );
  await screen.getByRole("button", { name: "Confirm all 8" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Confirm all 8" }))
    .not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Undo" }).query()).toBeNull();
});

forEachViewport("memory proposal card and controls", async ({ screenshot }) => {
  await using screen = await render(
    <div className="chat-content-lane">
      <ReviewNotes
        expanded={false}
        notes={pending}
        apply={vi.fn()}
        confirmProposals={vi.fn()}
        writable
      />
    </div>,
  );
  const card = screen.getByRole("region", { name: "Memory proposals" });
  await card.getByRole("button", { name: "+3 more" }).click();
  await expect.element(card.getByText("Proposal 8")).toBeVisible();
  const html = document.documentElement;
  const original = html.classList.contains("dark");
  try {
    for (const dark of [false, true]) {
      html.classList.toggle("dark", dark);
      await expect.element(card.getByRole("button", { name: "Confirm all 8" })).toBeVisible();
      expectInside(card.element(), windowRect(), "proposal card");
      expectUnclipped(card.element(), "proposal card", "x");
      expectUnclipped(
        card.getByRole("button", { name: "Show fewer" }).element(),
        "collapse button",
        "both",
      );
    }
    await screenshot();
  } finally {
    html.classList.toggle("dark", original);
  }
});
it("reviews proposals and disputes directly in a collapsed conversation", async () => {
  const apply = vi.fn().mockResolvedValue(undefined);
  const show = (n: typeof note) => (
    <ReviewNotes key={n.version} expanded={false} notes={[n]} apply={apply} writable />
  );
  await using screen = await render(show(note));
  await screen.getByRole("button", { name: "Review", exact: true }).click();
  await expect.element(screen.getByText(/Style guide/)).toBeVisible();
  await expect.element(screen.getByText(/Keep indentation consistent/)).toBeVisible();
  await screen.getByRole("button", { name: "Edit then confirm" }).click();
  await screen.getByRole("textbox").fill("Four spaces");
  await screen.getByRole("button", { name: "Save and confirm" }).click();
  expect(apply).toHaveBeenCalledWith(note, { kind: "editConfirm", text: "Four spaces" });
  await screen.rerender(show({ ...note, version: "dismiss-version" }));
  await screen.getByRole("button", { name: "Review", exact: true }).click();
  await screen.getByRole("button", { name: "Dismiss", exact: true }).click();
  expect(apply).toHaveBeenCalledTimes(1);
  const dialog = page.getByRole("alertdialog", { name: "Dismiss this proposal?" });
  await dialog.getByRole("button", { name: "Dismiss proposal" }).click();
  expect(apply).toHaveBeenCalledWith({ ...note, version: "dismiss-version" }, { kind: "dismiss" });
  const disputed = {
    ...note,
    trust: "disputed",
    version: "2",
    flaggedBy: "chat-a",
    reason: "Guide changed",
  };
  await screen.rerender(show(disputed));
  await expect.element(screen.getByText(/Flagged by chat-a: Guide changed/)).toBeVisible();
  await screen.getByRole("button", { name: "Keep", exact: true }).click();
  expect(apply).toHaveBeenCalledWith(disputed, { kind: "keep" });
});

it("filters the expanded trust groups by kind and scope", async () => {
  const apply = vi.fn().mockResolvedValue(undefined);
  const pinned = { ...note, trust: "pinned" };
  const personal = {
    ...note,
    key: "Reviews",
    trust: "confirmed",
    kind: "feedback",
    scope: "personal",
  };
  await using screen = await render(
    <ReviewNotes expanded notes={[pinned, personal]} apply={apply} writable />,
  );
  await expect.element(screen.getByRole("heading", { name: "1 pinned" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "1 confirmed note" })).toBeVisible();
  await screen.getByLabelText("Scope").selectOptions("personal");
  expect(screen.getByText("Format").query()).toBeNull();
  await expect.element(screen.getByText("Reviews")).toBeVisible();
  await expect.element(screen.getByText("Personal 1")).toBeVisible();
  await screen.getByLabelText("Kind").selectOptions("reference");
  expect(screen.getByText("Reviews").query()).toBeNull();
  await expect.element(screen.getByText("No matching notes.")).toBeVisible();
  await screen.getByRole("button", { name: "Clear filters" }).click();
  await expect.element(screen.getByLabelText("Kind")).toHaveFocus();
  await expect.element(screen.getByText("Project 1 · Personal 1")).toBeVisible();
  await expect.element(screen.getByText("Reviews")).toBeVisible();
  await expect.element(screen.getByText("Format")).toBeVisible();
});

it("opens both citations and submits a scope decision only after Save", async () => {
  const apply = vi.fn().mockResolvedValue(undefined);
  await using screen = await render(
    <MemoryContradictionCard
      conflict={{ id: "123", a: note, b: { text: "Four spaces", source: "AGENTS.md:4" } }}
      writable
      apply={apply}
    />,
  );
  await screen.getByText("Possible contradiction").click();
  await expect
    .element(screen.getByText("To change the provider rule, edit AGENTS.md:4 yourself."))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Keep A" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Keep B" })).toBeVisible();
  await screen.getByRole("button", { name: "Both apply in different scopes" }).click();
  await screen.getByLabelText("A applies when").fill("editing JSON");
  expect(apply).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Save scopes" }).click();
  expect(apply).toHaveBeenCalledWith({
    kind: "scopeConflict",
    id: "123",
    scopeA: "editing JSON",
    scopeB: "running in CI",
  });
});

it("previews the exact public draft and only opens it on a click", async () => {
  const { WorkflowResult } = await import("./WorkflowReview");
  const { EnvironmentId } = await import("@t3tools/contracts");
  const target = {
    environmentId: EnvironmentId.make("local"),
    relayOrigin: "https://example.test",
  };
  feedback.list.mockResolvedValue([
    { kind: "channel", name: "feedback", id: "c1", archived: false, me: { can: { post: true } } },
  ]);
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  try {
    const act = vi.fn();
    await using screen = await render(
      <WorkflowResult
        act={act}
        target={target}
        report={{
          created: 1,
          judgment: {
            summary: "Retries are the main source of friction.",
            setup: "Review retry settings.",
            rule: "Inspect the failure before retrying.",
            draft: { title: "Explain each retry", body: "Show the reason next to the retry." },
          },
          topRule: null,
          topCount: 0,
          proposalKey: null,
          failures: 0,
          approvals: 0,
          disputed: 0,
          corrections: 0,
          pending: false,
          retries: 2,
          proposed: 0,
          stale: 0,
          contested: 0,
          fired: 0,
          acknowledged: 0,
        }}
      />,
    );
    await expect
      .element(screen.getByText("Memory notes · 0 proposed · 0 disputed · 0 stale"))
      .toBeVisible();
    await expect.element(screen.getByText("Explain each retry")).toBeVisible();
    await expect
      .element(screen.getByText("Retries are the main source of friction."))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /Review retry settings/ }))
      .toBeVisible();
    expect(feedback.list).not.toHaveBeenCalled();
    expect(feedback.send).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(act).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Open draft as a public issue" }).click();
    const url = new URL(String(open.mock.calls[0]?.[0]));
    expect(url.searchParams.get("title")).toBe("Explain each retry");
    await expect
      .element(screen.getByText(url.searchParams.get("body")!, { exact: true }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Find company feedback channel" }).click();
    expect(feedback.send).not.toHaveBeenCalled();
    feedback.send.mockRejectedValueOnce(
      Object.assign(new Error("Relay refused the content."), {
        code: "secret_patterns_unavailable",
      }),
    );
    await screen.getByRole("button", { name: /Send draft to #feedback/ }).click();
    await expect
      .element(
        screen.getByText("Could not check for secrets. Try again when the relay is available."),
      )
      .toBeVisible();
    expect(feedback.send).toHaveBeenCalledWith(
      target,
      expect.objectContaining({
        kind: "post",
        id: "c1",
        text: url.searchParams.get("title") + "\n\n" + url.searchParams.get("body"),
      }),
    );
  } finally {
    open.mockRestore();
  }
});
