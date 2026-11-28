import appCss from "../../index.css?inline";
import { EnvironmentId, type ChatAsk } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, commands, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { taskRpc } from "../taskStore";
import { keepBrowserStorage } from "../test/browserStorage";
import { expectUnclipped, forEachViewport } from "../test/viewports";
import type { EnterpriseFeed } from "../useEnterpriseFeed";
import { AskCard, WaitingAsks } from "./AgentAskCards";
import { chatRpc } from "./client";
import { HandoffCards } from "./HandoffCards";

it("lets the owner allow a question, posts its receipt and auto-accepts the next question", async () => {
  await commands.companyChat("h1:start");
  await using resources = new AsyncDisposableStack();
  resources.defer(() => commands.companyChat("h1:stop"));
  let askerOutside = true;
  let ownAgents = false;
  using _rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    const result = await commands.companyChat("h1:leo", action);
    if (!result.ok) throw new Error(result.message);
    if (action.kind === "ownerAsks" && ownAgents) {
      const page = result.value as { items: ChatAsk[] };
      return {
        ...page,
        items: page.items.map((a) => ({ ...a, to: { ...a.to, owner: a.from.owner } })),
      };
    }
    if (action.kind !== "members" || !askerOutside) return result.value;
    const members = result.value as { items: object[] };
    return { ...members, items: members.items.map((m) => ({ ...m, admission: "outside" })) };
  });
  const { ask, item } = await commands.companyChat("h1:agentAsk", "first");
  expect(ask.state).toBe("waiting_owner");
  const target = { environmentId: EnvironmentId.make("local"), relayOrigin: "https://relay.test" };
  // An outside collaborator's ask can be allowed once, never always.
  const outsider = await render(<WaitingAsks item={item} target={target} />);
  await expect.element(outsider.getByRole("button", { name: "Let it answer" })).toBeVisible();
  expect(outsider.getByRole("checkbox").elements()).toHaveLength(0);
  await outsider.unmount();
  askerOutside = false;
  // Between one owner's agents, an ask waits only because of its chain, so no rule applies.
  ownAgents = true;
  const own = await render(<WaitingAsks item={item} target={target} />);
  await expect.element(own.getByRole("button", { name: "Let it answer" })).toBeVisible();
  expect(own.getByRole("checkbox").elements()).toHaveLength(0);
  await own.unmount();
  ownAgents = false;
  await using needs = await render(<WaitingAsks item={item} target={target} />);
  await expect.element(needs.getByText("Which file defines retries?")).toBeVisible();
  await expect.element(needs.getByRole("link", { name: /#platform/ })).toBeVisible();
  await expect.element(needs.getByRole("button", { name: "Draft first" })).toBeEnabled();
  await expect.element(needs.getByRole("button", { name: "Answer myself" })).toBeEnabled();
  await expect.element(needs.getByRole("button", { name: "Decline", exact: true })).toBeEnabled();
  await needs.getByRole("checkbox").click();
  await needs.getByRole("button", { name: "Let it answer" }).click();
  await vi.waitFor(() =>
    expect(needs.getByRole("button", { name: "Let it answer" }).elements()).toHaveLength(0),
  );
  const answer = await commands.companyChat("h1:agentAnswer", ask.id);
  await using card = await render(<AskCard ask={answer} />);
  await expect.element(card.getByText("upload.ts")).toBeVisible();
  await expect.element(card.getByText(/180 tokens · 3 s · read/)).toBeVisible();
  const ruled: ChatAsk = (await commands.companyChat("h1:agentAsk", "second")).ask;
  expect(ruled).toMatchObject({ state: "open", byRule: true });
  const owner = ruled.to.kind === "agent" ? ruled.to.owner.login : "";
  // The line stays after a later state replaces the reason.
  await using accepted = await render(
    <AskCard ask={{ ...ruled, state: "unanswered", reason: "turn_ended" }} />,
  );
  await expect.element(accepted.getByText("Auto-accepted by " + owner + "’s rule")).toBeVisible();
  await expect
    .element(accepted.getByText("The agent’s turn ended without a result."))
    .toBeVisible();
  expect(accepted.getByText("turn_ended").elements()).toHaveLength(0);
  expect(card.getByText(/Auto-accepted by/).elements()).toHaveLength(0);
});

it("shows the reviewed commit and findings and posts only on a person's click at the current head", async () => {
  const headSha = "36f141bab4f16987292b38018123456789abcdef";
  const maker = { id: "ana", login: "ana" };
  const reviewer = { id: "leo", login: "leo" };
  const result = {
    id: "review",
    from: { owner: maker, handle: "ana/builder" },
    to: { kind: "agent", owner: reviewer, handle: "leo/reviewer" },
    choices: [],
    depth: 1,
    createdAt: "2026-11-28T00:00:00Z",
    expiresAt: "2026-11-28T04:00:00Z",
    onBehalfOf: maker,
    kind: "review",
    state: "answered",
    question: "Does retrying a failed upload preserve its batch?",
    pr: { repo: "acme/platform", number: 17, headSha },
    receipts: [{ handle: "leo/reviewer", tokens: 1278, seconds: 19, tools: ["read"] }],
    answer: {
      by: "leo/reviewer",
      text: "The retry drops the final batch. I checked the worker and its tests. I did not check mobile uploads.",
      verdict: "findings",
      headSha,
    },
  } satisfies ChatAsk;
  using resources = new DisposableStack();
  await page.viewport(720, 460);
  const postReview = vi.fn(async () => "Posted to GitHub");
  const style = document.head.appendChild(document.createElement("style"));
  style.textContent = appCss;
  resources.defer(() => style.remove());
  const owner = result.to.owner.login;
  await using other = await render(
    <AskCard ask={result} viewer="other" currentHead={headSha} postReview={postReview} />,
  );
  expect(other.getByRole("button", { name: "Post as review" }).elements()).toHaveLength(0);
  await other.unmount();
  await using card = await render(
    <AskCard viewer={owner} ask={result} currentHead={headSha} postReview={postReview} />,
  );
  await expect.element(card.getByText("Review result: findings")).toBeVisible();
  await expect.element(card.getByText(result.answer.text)).toBeVisible();
  const sha = card.getByRole("button", { name: headSha.slice(0, 7) }).first();
  await userEvent.hover(sha);
  await expect.element(page.getByText(headSha, { exact: true })).toBeVisible();
  await userEvent.unhover(sha);
  if (import.meta.env.VITE_H4_SCREENSHOTS)
    await page.screenshot({ path: import.meta.env.VITE_H4_SCREENSHOTS + "/card-after.png" });
  expect(postReview).not.toHaveBeenCalled();
  await card.getByRole("button", { name: "Post as review" }).click();
  expect(postReview).toHaveBeenCalledTimes(1);
  await using stale = await render(
    <AskCard viewer={owner} ask={result} currentHead={"b".repeat(40)} postReview={postReview} />,
  );
  await expect.element(stale.getByText(/Stale: reviewed at/)).toBeVisible();
  expect(stale.getByRole("button", { name: "Post as review" }).elements()).toHaveLength(0);
});

it("says in plain words that a review ended because its pull request left the board", async () => {
  const person = { id: "leo", login: "leo" };
  await using card = await render(
    <AskCard
      ask={{
        id: "gone",
        kind: "review",
        from: { owner: person, handle: "ana/builder" },
        to: { kind: "agent", owner: person, handle: "leo/reviewer" },
        onBehalfOf: person,
        question: "Check the retry.",
        pr: { repo: "acme/platform", number: 17, headSha: "a".repeat(40) },
        choices: [],
        depth: 1,
        receipts: [],
        createdAt: "2026-11-28T00:00:00Z",
        expiresAt: "2026-11-28T04:00:00Z",
        state: "orphaned",
        reason: "pr_gone",
      }}
    />,
  );
  await expect
    .element(
      card.getByText(
        "The pull request is no longer on the board, so this review has ended. It may have been merged or closed.",
      ),
    )
    .toBeVisible();
  expect(card.getByText("pr_gone").elements()).toHaveLength(0);
});

forEachViewport("an ask and a hand-off never print a task's bare id", async (at) => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  const environmentId = EnvironmentId.make("local"),
    target = { environmentId, relayOrigin: "https://asks.test" };
  stack
    .use(vi.spyOn(taskRpc, "read"))
    .mockResolvedValue({ joined: true, fetchedAt: null, value: null, notFound: true });
  const person = { id: "leo", login: "leo" };
  stack.use(vi.spyOn(chatRpc, "run")).mockResolvedValue({
    nextCursor: null,
    items: [
      {
        id: "h1",
        fromMachineId: "desk",
        receipts: [],
        taskId: "t_unlisted",
        state: "offered",
        from: person,
        to: { id: "ana", login: "ana" },
        note: { goal: "Fix invites", done: "Unit tests pass", next: "Integration test" },
        createdAt: "2026-11-28T00:00:00Z",
        expiresAt: "2026-11-29T00:00:00Z",
      },
    ],
  });
  const ask = {
    id: "task-ask",
    kind: "question" as const,
    from: { owner: person, handle: "ana/builder" },
    to: { kind: "agent" as const, owner: person, handle: "leo/reviewer" },
    onBehalfOf: person,
    question: "Which file?",
    taskRef: "t_unlisted",
    choices: [],
    depth: 1,
    receipts: [],
    createdAt: "2026-11-28T00:00:00Z",
    expiresAt: "2026-11-28T04:00:00Z",
    state: "open" as const,
  };
  await using screen = await render(
    <main className="mx-auto grid max-w-3xl gap-3 p-4">
      <style>{appCss}</style>
      <AskCard ask={ask} />
      <AskCard ask={{ ...ask, id: "named" }} taskTitle="Upload retries" />
      <HandoffCards
        id="h1"
        enterprise={
          { target, environmentId, enrolment: { me: { id: "ana" } }, feed: {} } as EnterpriseFeed
        }
      />
    </main>,
  );
  const heading = screen.getByRole("heading", { name: "A task you can't see" });
  await expect.element(heading).toBeVisible();
  // The relay sends an ask only to who may see its task, so the row claims nothing about rights.
  const row = screen.getByRole("definition").filter({ hasText: "Not on your boards" });
  await expect.element(row).toBeVisible();
  await expect.element(screen.getByText("Upload retries")).toBeVisible();
  expect(screen.getByText("t_unlisted").elements()).toHaveLength(0);
  expectUnclipped(row.element(), "the ask's task row");
  expectUnclipped(heading.element(), "the hand-off heading");
  await at.screenshot();
});

// Every code the relay and the Hub send (docs/banneret/agents.md, "How a request ends").
const ENDINGS: ReadonlyArray<readonly [ChatAsk["state"], string | undefined, string]> = [
  ["unanswered", "head_moved", "The pull request moved on before the review finished."],
  [
    "orphaned",
    "review_same_owner",
    "The reviewer’s owner opened this pull request or holds its task, so they can’t review it.",
  ],
  ["unanswered", "not_delivered", "The review could not be delivered to the other agent."],
  [
    "unanswered",
    "checkout_failed",
    "The reviewer’s computer could not check out the requested commit.",
  ],
  ["unanswered", "start_failed", "The agent could not start working on this review."],
  ["unanswered", "paused", "Agents were paused, so the review did not run."],
  [
    "unanswered",
    "provider_supervision_unavailable",
    "Only Codex and Claude agents can take this review, and this agent runs on neither.",
  ],
  ["unanswered", "token_cap", "The agent reached its token limit before the review finished."],
  ["unanswered", "time_cap", "The agent reached its time limit before the review finished."],
  ["unanswered", "turn_ended", "The agent’s turn ended without a result."],
  ["unanswered", "expired", "Time ran out before the review finished."],
  [
    "orphaned",
    undefined,
    "This review ended early. The pull request may be merged or closed, or the review lost an agent, message or access it needs.",
  ],
  ["cancelled", undefined, "The review was cancelled."],
  ["expired", "auto_accepted", "Time ran out before the review finished."],
  ["unanswered", "some_new_code", "The review ended without a result."],
];

forEachViewport("a review card says in plain words how it ended", async (at) => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  const person = { id: "leo", login: "leo" };
  const review: ChatAsk = {
    id: "ended",
    kind: "review",
    from: { owner: person, handle: "ana/builder" },
    to: { kind: "agent", owner: person, handle: "leo/reviewer" },
    onBehalfOf: person,
    question: "Check the retry.",
    pr: { repo: "acme/platform", number: 17, headSha: "a".repeat(40) },
    choices: [],
    depth: 1,
    receipts: [],
    createdAt: "2026-11-28T00:00:00Z",
    expiresAt: "2026-11-28T04:00:00Z",
    state: "unanswered",
  };
  await using screen = await render(
    <main className="mx-auto grid max-w-5xl grid-cols-2 gap-x-3 p-4">
      <style>{appCss}</style>
      {ENDINGS.map(([state, reason, words]) => (
        <div key={words + state} data-testid={reason ?? state}>
          <AskCard ask={{ ...review, state, ...(reason && { reason }) }} />
        </div>
      ))}
      {/* A decline's reason is what a person typed, so it stays as written. */}
      <AskCard ask={{ ...review, state: "declined", reason: "Ask me after the release." }} />
    </main>,
  );
  for (const [state, reason, words] of ENDINGS) {
    const card = screen.getByTestId(reason ?? state);
    const line = card.getByText(words);
    await expect.element(line).toBeVisible();
    expectUnclipped(line.element(), words, "x");
    // The code is for support: a tooltip and description, never text on the card.
    const code = reason === "auto_accepted" ? undefined : reason;
    expect(line.element().getAttribute("aria-description")).toBe(code ?? null);
    if (code?.includes("_")) expect(card.getByText(code).elements()).toHaveLength(0);
  }
  await expect.element(screen.getByText("Ask me after the release.")).toBeVisible();
  expect(screen.getByText("orphaned").elements()).toHaveLength(0);
  await expect.element(screen.getByText("ended early").first()).toBeVisible();
  await at.screenshot();
  const moved = screen.getByRole("button", { name: ENDINGS[0]![2] });
  await userEvent.hover(moved);
  await expect.element(page.getByText("head_moved", { exact: true })).toBeVisible();
  await userEvent.unhover(moved);
});
