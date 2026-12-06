import appCss from "../../index.css?inline";
import { EnvironmentId, type ChatAsk, type Handoff } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, commands, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { taskRpc } from "../taskStore";
import { keepBrowserStorage } from "../test/browserStorage";
import { expectUnclipped, forEachViewport } from "../test/viewports";
import type { EnterpriseFeed } from "../useEnterpriseFeed";
import { AskCard, AskRoute, ROUTE_RULE, WaitingAsks } from "./AgentAskCards";
import { chatRpc } from "./client";
import { HandoffCards, OfferButton } from "./HandoffCards";
import { relayKey } from "../enrolmentStore";
import { useRelayFeedStore } from "../relayFeedStore";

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
    pr: { tracker: "github", host: "github.com", repo: "acme/platform", number: 17, headSha },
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
  // A screen's queries use the position of its container in <body>. The tooltip's portal sits
  // after this card until it closes, so wait for it to go before rendering the next cards.
  await expect.element(page.getByText(headSha, { exact: true })).not.toBeInTheDocument();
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
  // A known tracker gets the button (the server checks the login on its host); an unknown one does not.
  await using onGitLab = await render(
    <AskCard
      viewer={owner}
      ask={{ ...result, pr: { ...result.pr, tracker: "gitlab", host: "gitlab.example.com" } }}
      currentHead={headSha}
      postReview={postReview}
    />,
  );
  await expect.element(onGitLab.getByRole("button", { name: "Post as review" })).toBeVisible();
  await using elsewhere = await render(
    <AskCard
      viewer={owner}
      ask={{ ...result, pr: { ...result.pr, tracker: "unknown-tracker" } }}
      currentHead={headSha}
      postReview={postReview}
    />,
  );
  await expect.element(elsewhere.getByText("Review result: findings")).toBeVisible();
  expect(elsewhere.getByRole("button", { name: "Post as review" }).elements()).toHaveLength(0);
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
        pr: {
          tracker: "github",
          host: "github.com",
          repo: "acme/platform",
          number: 17,
          headSha: "a".repeat(40),
        },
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
          {
            target,
            environmentId,
            workspace: { id: "company" },
            enrolment: { me: { id: "ana" } },
            feed: {},
          } as EnterpriseFeed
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
    "This agent’s provider doesn’t support this review in Banneret Hub.",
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
    pr: {
      tracker: "github",
      host: "github.com",
      repo: "acme/platform",
      number: 17,
      headSha: "a".repeat(40),
    },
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

const EXPIRES = "2026-11-29T00:00:00Z";
// One row for every place a hand-off can stand (docs/banneret/agents.md, "Where a hand-off stands").
const HANDOFFS: ReadonlyArray<readonly [Partial<Handoff>, string, string]> = [
  [
    { state: "offered" },
    "offered",
    `Offered to ana. The lease stays with leo until acceptance. Expires ${new Date(EXPIRES).toLocaleString()}.`,
  ],
  [
    { state: "accepted", step: "waiting_release" },
    "accepted: waiting_release",
    "Accepted. Waiting for leo to release the task.",
  ],
  [
    { state: "accepted", step: "waiting_take" },
    "accepted: waiting_take",
    "Accepted. Waiting for ana to take the task.",
  ],
  [
    { state: "declined", reason: "Ask me after the release." },
    "declined",
    "ana declined the offer.",
  ],
  [{ state: "withdrawn" }, "withdrawn", "leo withdrew the offer."],
  [{ state: "expired" }, "expired", "The offer ran out of time."],
  [
    { state: "void" },
    "void",
    "The offer was called off. leo no longer holds the task, the task closed, or someone lost access to it.",
  ],
  [{ state: "closed", outcome: "done" }, "closed: done", "Done. ana took over the task."],
  [
    { state: "closed", outcome: "lost" },
    "closed: lost",
    "Another person claimed the task first and keeps it.",
  ],
];

forEachViewport("a hand-off card says in plain words where it stands", async (at) => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  const environmentId = EnvironmentId.make("local");
  const target = { environmentId, relayOrigin: "https://relay.test" };
  using _task = vi
    .spyOn(taskRpc, "read")
    .mockResolvedValue({ joined: true, fetchedAt: null, notFound: true, value: null });
  const offer: Handoff = {
    id: "h0",
    fromMachineId: "desk",
    receipts: [],
    taskId: "t_unlisted",
    state: "offered",
    from: { id: "leo", login: "leo" },
    to: { id: "ana", login: "ana" },
    note: { goal: "Fix invites", done: "Unit tests pass", next: "Integration test" },
    createdAt: "2026-11-28T00:00:00Z",
    expiresAt: EXPIRES,
  };
  const rows = HANDOFFS.map(([row], index): Handoff => ({ ...offer, ...row, id: "h" + index }));
  using _rpc = vi.spyOn(chatRpc, "run").mockResolvedValue({ items: rows, nextCursor: null });
  // The receiver's view.
  const enterprise = {
    target,
    environmentId,
    workspace: { id: "company" },
    enrolment: { me: { id: "ana" } },
    feed: {},
  } as EnterpriseFeed;
  await using screen = await render(
    <main className="grid items-start gap-3 p-4 min-[1900px]:grid-cols-2">
      <style>{appCss}</style>
      {rows.map((h) => (
        <div key={h.id} data-testid={h.id}>
          {/* The second row is also the one Needs you lists as stalled. */}
          <HandoffCards id={h.id} enterprise={enterprise} stalled={h.id === "h1"} />
        </div>
      ))}
    </main>,
  );
  for (const [index, [, code, words]] of HANDOFFS.entries()) {
    const line = screen.getByTestId("h" + index).getByText(words);
    await expect.element(line).toBeVisible();
    expectUnclipped(line.element(), words, "x");
    expect(line.element().getAttribute("aria-description")).toBe(code);
  }
  for (const raw of ["void", "waiting_release", "waiting_take", "handoff_stalled"])
    expect(screen.getByText(raw).elements()).toHaveLength(0);
  const stalled = screen.getByText("This hand-off has been waiting on this step for a while.");
  expect(stalled.elements()).toHaveLength(1);
  expect(stalled.element().getAttribute("aria-description")).toBe("handoff_stalled");
  // A reason is what a person typed.
  const typed = screen.getByText("Ask me after the release.");
  await expect.element(typed).toBeVisible();
  expect(typed.element().getAttribute("aria-description")).toBeNull();
  await at.screenshot();
  await userEvent.hover(screen.getByRole("button", { name: HANDOFFS[6]![2] }));
  await expect.element(page.getByText("void", { exact: true })).toBeVisible();
});

it("says in plain words why the relay refused to accept or decline a hand-off", async () => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  const environmentId = EnvironmentId.make("local");
  const target = { environmentId, relayOrigin: "https://relay.test" };
  using _task = vi
    .spyOn(taskRpc, "read")
    .mockResolvedValue({ joined: true, fetchedAt: null, notFound: true, value: null });
  let code = "";
  using _rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    if (action.kind !== "handoffs")
      throw Object.assign(new Error("Relay words for " + code), { code });
    return {
      items: [
        {
          id: "h1",
          fromMachineId: "desk",
          receipts: [],
          taskId: "t_unlisted",
          state: "offered",
          from: { id: "leo", login: "leo" },
          to: { id: "ana", login: "ana" },
          note: { goal: "Fix invites", done: "Unit tests pass", next: "Integration test" },
          createdAt: "2026-11-28T00:00:00Z",
          expiresAt: EXPIRES,
        },
      ],
      nextCursor: null,
    };
  });
  await using screen = await render(
    <>
      <style>{appCss}</style>
      <HandoffCards
        id="h1"
        enterprise={
          {
            target,
            environmentId,
            workspace: { id: "company" },
            enrolment: { me: { id: "ana" } },
            feed: {},
          } as EnterpriseFeed
        }
      />
    </>,
  );
  await screen.getByRole("button", { name: "Decline", exact: true }).click();
  await screen.getByRole("textbox").fill("Not this week.");
  const refusals: ReadonlyArray<readonly [string, string]> = [
    [
      "auto_accept_scope",
      "No current auto-accept rule covers this offer. You can still accept it yourself.",
    ],
    [
      "handoff_key_reused",
      "This offer was already sent with another task or receiver. Cancel, then start a new offer.",
    ],
    ["handoff_open", "This task already has an open hand-off."],
    ["handoff_closed", "This offer has already moved on."],
    ["handoff_not_holder", "Only the person who holds the task can offer it."],
    ["handoff_cannot_take", "That person can’t take this task."],
  ];
  for (const [refusal, words] of refusals) {
    code = refusal;
    await screen.getByRole("button", { name: "Decline offer" }).click();
    const line = screen.getByRole("alert").getByText(words);
    await expect.element(line).toBeVisible();
    expect(line.element().getAttribute("aria-description")).toBe(refusal);
  }
  // A code with no words here shows the relay's message, without an "Error:" prefix.
  code = "brand_new";
  await screen.getByRole("button", { name: "Decline offer" }).click();
  await expect
    .element(screen.getByText("Relay words for brand_new", { exact: true }))
    .toBeVisible();
});

it("starts a new offer key when the offer form is cancelled", async () => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  const target = { environmentId: EnvironmentId.make("local"), relayOrigin: "https://offer.test" };
  const feeds = useRelayFeedStore.getState().feeds;
  stack.defer(() => useRelayFeedStore.setState({ feeds }));
  useRelayFeedStore.setState({
    feeds: {
      [relayKey(target)]: {
        chatFlags: ["handoffs"],
        team: { value: { people: [{ id: "ana", login: "ana" }] } },
      } as never,
    },
  });
  const keys: string[] = [];
  using _rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    if (action.kind === "offerHandoff") keys.push(action.offer.key);
    throw Object.assign(new Error("Relay words"), { code: "handoff_key_reused" });
  });
  await using screen = await render(<OfferButton target={target} taskId="t1" />);
  const send = async () => {
    await screen.getByRole("button", { name: "Offer", exact: true }).click();
    await screen.getByRole("combobox").selectOptions("ana");
    for (const field of ["Goal", "Done", "Next", "Branch", "Full head SHA"])
      await screen.getByRole("textbox", { name: field }).fill("x");
    await screen.getByRole("button", { name: "Send offer" }).click();
    await expect
      .element(
        screen.getByText(
          "This offer was already sent with another task or receiver. Cancel, then start a new offer.",
        ),
      )
      .toBeVisible();
    await screen.getByRole("button", { name: "Cancel" }).click();
  };
  await send();
  await send();
  // One call each: the tooltip on the refusal never submits the form.
  expect(keys).toHaveLength(2);
  expect(keys[1]).not.toBe(keys[0]);
});

it("shows who will answer a question that names the owner, and lists only the owner's agents to change to", async () => {
  const chosen = vi.fn();
  const added = vi.fn();
  await using view = await render(
    <AskRoute
      busy={false}
      onChoose={chosen}
      onAdd={added}
      route={{
        channel: { name: "backend", admitsAgents: true },
        current: { handle: "h_main", label: "person-a/main", why: "main", needsAdding: true },
        changeable: true,
        candidates: [
          {
            handle: "h_main",
            label: "person-a/main",
            title: "Main",
            role: "main",
            needsAdding: true,
          },
          {
            handle: "h_chat",
            label: "person-a/api",
            title: "api work",
            role: "chat",
            needsAdding: false,
          },
          {
            handle: "h_paused",
            label: "person-a/old",
            title: "old",
            role: "chat",
            needsAdding: false,
            unavailable: "paused",
          },
        ],
      }}
    />,
  );
  await expect.element(view.getByText("person-a/main")).toBeVisible();
  await expect.element(view.getByText(ROUTE_RULE, { exact: false })).toBeVisible();
  await expect
    .element(
      view.getByText("It is not in #backend. Its answer is posted there for it, under its name."),
    )
    .toBeVisible();
  await view.getByRole("button", { name: "Add to #backend" }).click();
  expect(added).toHaveBeenCalledWith("h_main");
  await view.getByRole("button", { name: "Change" }).click();
  await expect.element(view.getByRole("button", { name: /person-a\/old/ })).toBeDisabled();
  await view.getByRole("button", { name: /person-a\/api/ }).click();
  expect(chosen).toHaveBeenCalledWith("h_chat");
});

it("shows no agent on a question that names a person until the agent answers", async () => {
  const asker = { id: "p_a", login: "person-a" };
  const owner = { id: "p_b", login: "person-b" };
  const routed: ChatAsk = {
    id: "a_routed",
    to: { kind: "routed", owner },
    choices: [],
    state: "waiting_owner",
    kind: "question",
    question: "Which file holds the retry code?",
    depth: 1,
    receipts: [],
    createdAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-01-02T00:00:00Z",
    onBehalfOf: asker,
    from: { handle: "h_from", owner: asker },
  };
  await using card = await render(<AskCard ask={routed} />);
  await expect.element(card.getByText("h_from asks person-b’s agent")).toBeVisible();
});

it("opens a picker of the owner's agents that says where each is and that picking adds no one", async () => {
  await using view = await render(
    <AskRoute
      busy={false}
      onChoose={vi.fn()}
      onAdd={vi.fn()}
      route={{
        channel: { name: "backend", admitsAgents: true },
        current: { handle: "h_main", label: "person-a/main", why: "main", needsAdding: true },
        changeable: true,
        candidates: [
          {
            handle: "h_main",
            label: "person-a/main",
            title: "Main",
            role: "main",
            needsAdding: true,
          },
          {
            handle: "h_chat",
            label: "person-a/api",
            title: "api work",
            role: "chat",
            needsAdding: false,
          },
          {
            handle: "h_old",
            label: "person-a/old",
            title: "old",
            role: "chat",
            needsAdding: false,
            unavailable: "paused",
          },
        ],
      }}
    />,
  );
  await view.getByRole("button", { name: "Change" }).click();
  await expect.element(view.getByText("Who answers this ask · your agents only")).toBeVisible();
  await expect.element(view.getByText(/Picking it does not add it/)).toBeVisible();
  await expect.element(view.getByText("Paused. A paused agent can't answer.")).toBeVisible();
  await expect
    .element(view.getByText(/Looked up from records, never matched on content\./))
    .toBeVisible();
  // The current agent is marked, and a paused one cannot be picked.
  await expect.element(view.getByText("Current")).toBeVisible();
  await expect.element(view.getByRole("button", { name: /person-a\/old/ })).toBeDisabled();
});

it("shows a rule's choice as fixed, and no agent found as a call to choose one", async () => {
  {
    await using fixed = await render(
      <AskRoute
        busy={false}
        onChoose={vi.fn()}
        onAdd={vi.fn()}
        route={{
          current: { handle: "h_p", label: "person-a/api", why: "project", needsAdding: false },
          changeable: false,
          candidates: [],
        }}
      />,
    );
    await expect.element(fixed.getByText(/It can't be changed now/)).toBeVisible();
    expect(fixed.getByRole("button", { name: "Change" }).elements()).toHaveLength(0);
  }
  await using none = await render(
    <AskRoute
      busy={false}
      onChoose={vi.fn()}
      onAdd={vi.fn()}
      route={{ current: null, changeable: true, candidates: [] }}
    />,
  );
  await expect.element(none.getByText("No agent found yet")).toBeVisible();
  await expect.element(none.getByRole("button", { name: "Choose an agent…" })).toBeVisible();
  await expect.element(none.getByText(/Choose an agent before you approve/)).toBeVisible();
});

it("shows the asker the person while the ask waits, and only the answering handle once it is answered", async () => {
  const asker = { id: "p_a", login: "person-a" };
  const owner = { id: "p_b", login: "person-b" };
  const base: ChatAsk = {
    id: "a_routed",
    to: { kind: "routed", owner },
    choices: [],
    state: "waiting_owner",
    kind: "question",
    question: "Which file holds the retry code?",
    depth: 1,
    receipts: [],
    createdAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-01-02T00:00:00Z",
    onBehalfOf: asker,
    from: { handle: "h_from", owner: asker },
  };
  {
    await using waiting = await render(<AskCard ask={base} />);
    await expect.element(waiting.getByText("person-b", { exact: true })).toBeVisible();
    await expect
      .element(
        waiting.getByText(/person-b decides whether to answer and which of their agents does\./),
      )
      .toBeVisible();
  }
  await using answered = await render(
    <AskCard
      // What the relay sends the asker: the person, no handle on the target, the answering handle in the answer.
      ask={{
        ...base,
        state: "answered",
        answer: { by: "h_ans", text: "upload.ts" },
      }}
      names={new Map([["h_ans", "agent-2@person-b"]])}
    />,
  );
  await expect.element(answered.getByText("agent-2@person-b")).toBeVisible();
  expect(answered.container.textContent).toMatch(/Answered by\s*agent-2@person-b/);
  expect(answered.container.textContent).not.toMatch(/decides whether to answer/);
});

it("never tells the asker that a rule let a question through, only the person it names", async () => {
  const asker = { id: "p_a", login: "person-a" };
  const owner = { id: "p_b", login: "person-b" };
  const ruled: ChatAsk = {
    id: "a_ruled",
    to: { kind: "routed", owner },
    choices: [],
    state: "open",
    kind: "question",
    question: "Which file holds the retry code?",
    depth: 1,
    byRule: true,
    receipts: [],
    createdAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-01-02T00:00:00Z",
    onBehalfOf: asker,
    from: { handle: "h_from", owner: asker },
  };
  await using asked = await render(<AskCard ask={ruled} viewer="person-a" />);
  await expect.element(asked.getByText("person-b", { exact: true })).toBeVisible();
  expect(asked.container.textContent).not.toMatch(/Auto-accepted/);
  await using owned = await render(<AskCard ask={ruled} viewer="person-b" />);
  await expect.element(owned.getByText("Auto-accepted by person-b’s rule")).toBeVisible();
});

it("shows the owner's route on a question a rule let through as a draft", async () => {
  const asker = { id: "p_a", login: "person-a" };
  const owner = { id: "p_b", login: "person-b" };
  const drafted: ChatAsk = {
    id: "a_draft",
    to: { kind: "routed", owner, handle: "h_main" },
    choices: [],
    state: "draft",
    kind: "question",
    question: "Which file holds the retry code?",
    depth: 1,
    byRule: true,
    receipts: [],
    createdAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-01-02T00:00:00Z",
    onBehalfOf: asker,
    from: { handle: "h_from", owner: asker },
  };
  const item = { kind: "question", id: "n1", count: 1, owner: asker } as never;
  const target = { environmentId: EnvironmentId.make("local"), relayOrigin: "https://relay.test" };
  const routed: unknown[] = [];
  using _rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    switch (action.kind) {
      case "ownerAsks":
        return { items: action.state === "draft" ? [drafted] : [], nextCursor: null };
      case "askRoute":
        routed.push(action.id);
        return {
          current: { handle: "h_main", label: "person-b/main", why: "main", needsAdding: false },
          changeable: false,
          candidates: [],
        };
      case "dmSettings":
        return {
          agentsReadMyDms: false,
          agentWakeDefault: "everyone",
          agentsPaused: false,
          preferencesEditable: true,
          agentAsks: {
            default: "approve",
            effectiveAnswerMode: { mode: "read_only", source: "owner" },
            auto: [],
            maxTokens: 1000,
            maxSeconds: 60,
            autoDecision: "relay",
          },
        };
      case "handles":
        return { items: [], nextCursor: null };
      default:
        return { items: [], nextCursor: null };
    }
  });
  await using needs = await render(<WaitingAsks item={item} target={target} />);
  await expect.element(needs.getByText("person-b/main")).toBeVisible();
  expect(routed).toEqual(["a_draft"]);
  await expect.element(needs.getByText("Auto-accepted by person-b’s rule")).toBeVisible();
});

forEachViewport("The owner's ask route and agent picker", async (at) => {
  using _storage = keepBrowserStorage();
  await using view = await render(
    <div style={{ width: "min(46rem, 100vw)", padding: "1rem" }}>
      <AskRoute
        busy={false}
        onChoose={vi.fn()}
        onAdd={vi.fn()}
        route={{
          channel: { name: "backend", admitsAgents: true },
          current: { handle: "h_main", label: "person-a/main", why: "main", needsAdding: true },
          changeable: true,
          candidates: [
            {
              handle: "h_main",
              label: "person-a/main",
              title: "Main",
              role: "main",
              needsAdding: true,
            },
            {
              handle: "h_p",
              label: "person-a/api-service",
              title: "api",
              role: "project",
              needsAdding: false,
            },
            {
              handle: "h_chat",
              label: "person-a/api",
              title: "Webhook retry work",
              role: "chat",
              needsAdding: false,
            },
            {
              handle: "h_old",
              label: "person-a/old",
              title: "old",
              role: "chat",
              needsAdding: false,
              unavailable: "paused",
            },
          ],
        }}
      />
    </div>,
  );
  await view.getByRole("button", { name: "Change" }).click();
  const picker = view.getByRole("group", { name: "Who answers this ask" }).element();
  expectUnclipped(picker, "the agent picker");
  expectUnclipped(
    view.getByRole("button", { name: /Add to #backend/ }).element(),
    "Add to #backend",
  );
  for (const row of picker.querySelectorAll("button")) expectUnclipped(row, "a picker row", "x");
  await at.screenshot();
});

it("never adds an agent to the channel by picking one: adding is its own button", async () => {
  const chosen = vi.fn();
  const added = vi.fn();
  await using view = await render(
    <AskRoute
      busy={false}
      onChoose={chosen}
      onAdd={added}
      route={{
        channel: { name: "backend", admitsAgents: true },
        current: { handle: "h_main", label: "person-a/main", why: "main", needsAdding: true },
        changeable: true,
        candidates: [
          {
            handle: "h_main",
            label: "person-a/main",
            title: "Main",
            role: "main",
            needsAdding: true,
          },
          {
            handle: "h_out",
            label: "person-a/out",
            title: "outside",
            role: "chat",
            needsAdding: true,
          },
        ],
      }}
    />,
  );
  await view.getByRole("button", { name: "Change" }).click();
  await view.getByRole("button", { name: /person-a\/out/ }).click();
  expect(chosen).toHaveBeenCalledWith("h_out");
  expect(added).not.toHaveBeenCalled();
  await view.getByRole("button", { name: "Add to #backend" }).click();
  expect(added).toHaveBeenCalledTimes(1);
});

it("says on the owner's card why a question a rule matched still waits for a click", async () => {
  const waiting = {
    id: "a_wait",
    to: { kind: "agent", handle: "h_recipe", owner: { id: "p_b", login: "person-b" } },
    choices: [],
    state: "waiting_owner",
    kind: "question",
    question: "Which file?",
    depth: 1,
    ruleMatch: true,
    receipts: [],
    createdAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-01-02T00:00:00Z",
    onBehalfOf: { id: "p_a", login: "person-a" },
    from: { handle: "h_from", owner: { id: "p_a", login: "person-a" } },
  } as unknown as ChatAsk;
  await using owner = await render(
    <AskCard ask={waiting} owner waitsFor="no allowed account is under its limit." />,
  );
  await expect
    .element(owner.getByText("Your rule matched, but no allowed account is under its limit."))
    .toBeVisible();
  // The asker's card never carries it.
  await using asker = await render(<AskCard ask={waiting} waitsFor="the daily cap is reached." />);
  expect(asker.getByText(/Your rule matched/).elements()).toHaveLength(0);
});
