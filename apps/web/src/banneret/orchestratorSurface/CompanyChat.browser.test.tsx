// Banneret Hub: company chat inside the Orchestrator surface, over the same fake relay the Chats screen's tests
// use. The list shows the person's channels and direct messages, a conversation reads and replies in place,
// and none of it exists in Personal or where the relay offers no chat.
import "../../index.css";

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { expectInside, expectNoPageScroll, forEachViewport, windowRect } from "../test/viewports";
import * as recipes from "../chat/recipes";
import { chatRpc } from "../chat/client";
import { keepBrowserStorage } from "../test/browserStorage";
import { useEnterpriseFeed } from "../useEnterpriseFeed";
import { waitingCount } from "./companyChatModel";
import { CompanyChatSurface } from "./CompanyChat";
import { OrchestratorPanel } from "./OrchestratorPanel";
import { useOrchestratorRole } from "./role";
import { cleanUp, places, setUp, thread } from "./surface.testkit";

vi.mock("../chat/recipes", { spy: true });
vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", () => ({ useConnectedEnvironmentIds: () => ["desk"] }));
vi.mock("../useEnterpriseFeed", () => ({ useEnterpriseFeed: vi.fn(() => null) }));
vi.mock("../CallApprovals", async () => ({
  callApprovalsFeed: (await import("./surface.testkit")).heldAtom,
}));
vi.mock("./inWorkspace", async () => ({
  threadPlace: (await import("./surface.testkit")).placeOf,
}));
vi.mock("../threadMenu", () => ({
  scopeOf: () => ({
    workspaceId: "w1",
    name: "Company workspace",
    target: { environmentId: "desk", relayOrigin: "https://chat.test" },
  }),
}));
vi.mock("./role", async (original) => ({
  ...(await original<typeof import("./role")>()),
  useOrchestratorRole: vi.fn(),
}));

const ORIGIN = "https://chat.test";
const FLAGS = [
  "channels",
  "private_channels",
  "threads",
  "dms",
  "group_dms",
  "agents",
  "agent_dms",
  "others_agents",
];
const company = {
  role: "main",
  environmentId: "desk",
  relayOrigin: ORIGIN,
  projectId: null,
} as never;
const personal = { role: "main", environmentId: "desk", relayOrigin: "", projectId: null } as never;

const feed = (options: { flags?: string[]; sections?: string[]; needs?: unknown[] } = {}) =>
  ({
    environmentId: "desk",
    target: { environmentId: "desk", relayOrigin: ORIGIN },
    workspace: { id: "w1", name: "Company workspace" },
    enrolment: {
      me: {
        login: "ada",
        id: "p_me",
        permissions: ["dm.start:anyone", "dm.group", "agents.dm"],
        role: { id: "founder", name: "Founder" },
        admission: "member",
      },
    },
    feed: {
      sectionsKnown: true,
      sections: options.sections ?? ["chat", "needs"],
      chatFlags: options.flags ?? FLAGS,
      chatRevision: 1,
      needs: options.needs ?? [],
    },
  }) as never;

/** The fake relay with one channel ("platform", ada joined) and a direct message with leo. */
async function startRelay(resources: AsyncDisposableStack) {
  const { id, root, people } = await commands.companyChat("start");
  resources.defer(() => commands.companyChat("stop"));
  const leo = people.find((person) => person.login === "leo")!;
  const dm = await commands.companyChat("call", { kind: "dm", members: [leo.id] });
  if (!dm.ok) throw new Error(dm.message);
  resources.use(vi.spyOn(chatRpc, "run")).mockImplementation(async (_target, action) => {
    const result = await commands.companyChat("call", action);
    if (!result.ok) throw Object.assign(new Error(result.message), { code: result.code });
    return result.value;
  });
  return { channel: id, root };
}

const mountPanel = (inSidebar = false) => {
  const root = createRootRoute({
    component: () =>
      inSidebar ? (
        <aside className="ml-auto flex h-dvh w-[min(100%,28rem)] border-s">
          <OrchestratorPanel threadRef={thread} />
        </aside>
      ) : (
        <OrchestratorPanel threadRef={thread} />
      ),
  });
  return render(
    <RouterProvider
      router={
        createRouter({
          routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: "/" })]),
          history: createMemoryHistory({ initialEntries: ["/"] }),
        }) as never
      }
    />,
  );
};

it("lists channels and direct messages in the Work tab, reads one, replies in place and goes back", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  await using resources = new AsyncDisposableStack();
  const { channel } = await startRelay(resources);
  setUp({});
  vi.mocked(useOrchestratorRole).mockReturnValue(company);
  vi.mocked(useEnterpriseFeed).mockReturnValue(feed());
  await using screen = await mountPanel();
  const rows = screen.getByTestId("chat-row");
  await expect.poll(() => rows.elements().length).toBeGreaterThanOrEqual(2);
  const titles = rows.elements().map((row) => row.textContent);
  expect(titles.some((text) => text?.includes("#platform"))).toBe(true);
  expect(titles.some((text) => text?.includes("Direct message"))).toBe(true);

  await page.getByRole("button", { name: /#platform/ }).click();
  await expect.element(page.getByText("The release candidate is ready for review.")).toBeVisible();
  const input = page.getByRole("textbox", { name: "Channel message" });
  await input.fill("On it, checking the upload flow now.");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect.element(page.getByText("On it, checking the upload flow now.")).toBeVisible();
  // The reply is the relay's own: leo reads it in the channel.
  await expect
    .poll(async () => {
      const read = await commands.companyChat("leo", { kind: "messages", id: channel });
      return JSON.stringify(read.ok ? read.value : read);
    })
    .toContain("On it, checking the upload flow now.");

  await page.getByRole("button", { name: "Back to the list" }).click();
  await expect.element(screen.getByTestId("company-chat-list")).toBeVisible();
});

it("opens a Needs you mention inside the surface, not on the Chats page", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  await using resources = new AsyncDisposableStack();
  const { channel } = await startRelay(resources);
  setUp({});
  vi.mocked(useOrchestratorRole).mockReturnValue(company);
  vi.mocked(useEnterpriseFeed).mockReturnValue(
    feed({
      needs: [
        {
          id: "n1",
          kind: "mention",
          title: "leo mentioned you in #platform",
          createdAt: "2026-12-06T09:12:00.000Z",
          from: { login: "leo" },
          chatRead: { conversationId: channel, seq: 1 },
        },
      ],
    }),
  );
  await using screen = await mountPanel();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect.element(screen.getByTestId("company-chat-view")).toBeVisible();
  await expect.element(page.getByText("The release candidate is ready for review.")).toBeVisible();
  expect(screen.router?.state.location.pathname).toBe("/");
});

it("shows no company chat in Personal, where the relay offers none, or for what the relay's flags hide", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  await using resources = new AsyncDisposableStack();
  await startRelay(resources);
  setUp({});
  {
    vi.mocked(useOrchestratorRole).mockReturnValue(personal);
    vi.mocked(useEnterpriseFeed).mockReturnValue(feed());
    await using screen = await mountPanel();
    await expect.element(screen.getByTestId("work-empty")).toBeVisible();
    expect(screen.getByTestId("chat-row").elements()).toHaveLength(0);
  }
  {
    vi.mocked(useOrchestratorRole).mockReturnValue(company);
    vi.mocked(useEnterpriseFeed).mockReturnValue(feed({ sections: ["needs"] }));
    await using screen = await mountPanel();
    await expect.element(screen.getByTestId("work-empty")).toBeVisible();
    expect(screen.getByTestId("chat-row").elements()).toHaveLength(0);
  }
  // A reader the relay limits to channels (no direct messages) sees only channels.
  vi.mocked(useEnterpriseFeed).mockReturnValue(feed({ flags: ["channels", "threads"] }));
  await using screen = await mountPanel();
  const rows = screen.getByTestId("chat-row");
  await expect.poll(() => rows.elements().length).toBeGreaterThan(0);
  const texts = rows.elements().map((row) => row.textContent ?? "");
  expect(texts.some((text) => text.includes("#platform"))).toBe(true);
  expect(texts.some((text) => text.includes("Direct message"))).toBe(false);
});

it("is also a surface of its own: the list, then a conversation", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  await using resources = new AsyncDisposableStack();
  await startRelay(resources);
  setUp({});
  vi.mocked(useOrchestratorRole).mockReturnValue(company);
  vi.mocked(useEnterpriseFeed).mockReturnValue(feed());
  await using screen = await render(<CompanyChatSurface threadRef={thread} />);
  await expect.element(screen.getByTestId("company-chat-list")).toBeVisible();
  await page.getByRole("button", { name: /#platform/ }).click();
  await expect.element(page.getByRole("textbox", { name: "Channel message" })).toBeVisible();
  vi.mocked(useEnterpriseFeed).mockReturnValue(null);
  await screen.rerender(<CompanyChatSurface threadRef={thread} />);
  await expect.element(screen.getByTestId("company-chat-none")).toBeVisible();
});

it("shows no company chat in a thread that was moved out of the company's workspace", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  await using resources = new AsyncDisposableStack();
  await startRelay(resources);
  setUp({});
  // The saved designation still says this is the company's orchestrator; the thread's own record says it moved.
  places.set(thread.threadId, "other");
  vi.mocked(useOrchestratorRole).mockReturnValue(company);
  vi.mocked(useEnterpriseFeed).mockReturnValue(feed());
  {
    await using screen = await mountPanel();
    await expect.element(screen.getByTestId("work-empty")).toBeVisible();
    expect(screen.getByTestId("chat-row").elements()).toHaveLength(0);
  }
  await using surface = await render(<CompanyChatSurface threadRef={thread} />);
  await expect.element(surface.getByTestId("company-chat-none")).toBeVisible();
});

it("starts over when the surface moves to another company: no old list, conversation or draft", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  await using resources = new AsyncDisposableStack();
  await startRelay(resources);
  setUp({});
  vi.mocked(useOrchestratorRole).mockReturnValue(company);
  vi.mocked(useEnterpriseFeed).mockReturnValue(feed());
  await using screen = await render(<OrchestratorPanel threadRef={thread} />);
  await page.getByRole("button", { name: /#platform/ }).click();
  const input = page.getByRole("textbox", { name: "Channel message" });
  await input.fill("A half-written note for the first company");
  await expect.element(input).toHaveValue("A half-written note for the first company");

  const other = { ...(company as object), relayOrigin: "https://other.test" } as never;
  const otherFeed = feed();
  (otherFeed as { target: { relayOrigin: string } }).target.relayOrigin = "https://other.test";
  vi.mocked(useOrchestratorRole).mockReturnValue(other);
  vi.mocked(useEnterpriseFeed).mockReturnValue(otherFeed);
  await screen.rerender(<OrchestratorPanel threadRef={thread} />);
  // Back at the list of the new company, with nothing of the first one's conversation or draft.
  await expect.element(screen.getByTestId("company-chat-view")).not.toBeInTheDocument();
  await expect.element(screen.getByTestId("company-chat-list")).toBeVisible();
  await expect
    .poll(() => vi.mocked(chatRpc.run).mock.calls.at(-1)?.[0].relayOrigin)
    .toBe("https://other.test");
  await page.getByRole("button", { name: /#platform/ }).click();
  await expect.element(page.getByRole("textbox", { name: "Channel message" })).toHaveValue("");
});

it("opens a threaded mention in its thread, outlines the message and sends replies to that thread", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  await using resources = new AsyncDisposableStack();
  const { channel, root } = await startRelay(resources);
  const thread_ = await commands.companyChat("leo", { kind: "thread", id: root });
  if (!thread_.ok) throw new Error(thread_.message);
  const reply = (thread_.value as { items: { seq: number; text: string }[] }).items.find((m) =>
    m.text.includes("migration finished"),
  )!;
  setUp({});
  vi.mocked(useOrchestratorRole).mockReturnValue(company);
  vi.mocked(useEnterpriseFeed).mockReturnValue(
    feed({
      needs: [
        {
          id: "n1",
          kind: "mention",
          title: "leo mentioned you in a thread",
          createdAt: "2026-12-06T09:12:00.000Z",
          chatRead: { conversationId: channel, threadRootId: root, seq: reply.seq },
        },
      ],
    }),
  );
  await using screen = await mountPanel();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  const input = page.getByRole("textbox", { name: "Thread reply" });
  await expect.element(input).toBeVisible();
  await expect
    .poll(() => screen.getByTestId("company-chat-view").element().textContent)
    .toContain("Thread");
  // The message the item points at is outlined among the thread's.
  await expect
    .poll(() => screen.container.querySelector("[data-chat-focused]")?.textContent)
    .toContain("The migration finished on the test environment.");
  await input.fill("Confirmed in the thread.");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect
    .poll(async () => {
      const read = await commands.companyChat("leo", { kind: "thread", id: root });
      return JSON.stringify(read.ok ? read.value : read);
    })
    .toContain("Confirmed in the thread.");
  // The channel's own timeline did not get it.
  const channelRead = await commands.companyChat("leo", { kind: "messages", id: channel });
  const topLevel = (
    channelRead.ok
      ? (channelRead.value as { items: { text: string; threadRootId?: string }[] }).items
      : []
  ).filter((m) => m.text === "Confirmed in the thread.");
  expect(topLevel.every((m) => m.threadRootId !== undefined)).toBe(true);
  // Back goes to the channel, not the list.
  await page.getByRole("button", { name: "Back to the channel" }).click();
  await expect.element(page.getByRole("textbox", { name: "Channel message" })).toBeVisible();
});

it("counts every unread message in the folded summary, not only mentions", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  await using resources = new AsyncDisposableStack();
  const { channel } = await startRelay(resources);
  // Ordinary posts, no mention.
  for (const key of ["a", "b", "c"]) {
    const posted = await commands.companyChat("leo", {
      kind: "post",
      id: channel,
      key,
      text: `Plain post ${key}`,
    });
    if (!posted.ok) throw new Error(posted.message);
  }
  setUp({});
  vi.mocked(useOrchestratorRole).mockReturnValue(company);
  vi.mocked(useEnterpriseFeed).mockReturnValue(feed());
  const listed = await commands.companyChat("call", { kind: "list" });
  if (!listed.ok) throw new Error(listed.message);
  const raw = (
    listed.value as {
      items: { kind: "channel" | "dm"; me: { unread: number; mentions: number } }[];
    }
  ).items;
  const expected = waitingCount(raw as never);
  expect(expected).toBe(raw.reduce((sum, chat) => sum + chat.me.unread, 0));
  expect(expected).toBeGreaterThan(
    raw.reduce((sum, chat) => sum + (chat.kind === "channel" ? chat.me.mentions : 0), 0),
  );
  await using screen = await mountPanel();
  await page.getByRole("button", { name: /^Company chat/ }).click();
  await expect.element(screen.getByText(`${expected} unread`)).toBeVisible();
});

forEachViewport("Work opens the exact recipe draft in Company chat", async (at) => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  await using resources = new AsyncDisposableStack();
  const { channel } = await startRelay(resources);
  setUp({});
  vi.mocked(useOrchestratorRole).mockReturnValue(company);
  vi.mocked(useEnterpriseFeed).mockReturnValue(
    feed({ flags: [...FLAGS, "agent_lane", "recipes"] }),
  );
  const common = {
    recipeId: "release-check",
    recipeName: "release-check",
    state: "kept" as const,
    conversationId: channel,
    createdAt: "2026-12-06T09:12:00.000Z",
  };
  const runs = [
    {
      ...common,
      deliveryId: "delivery-first",
      invocation: { from: "teammate", text: "Review the release notes." },
      draft: "Release notes draft.",
    },
    {
      ...common,
      deliveryId: "delivery-second",
      createdAt: "2026-12-06T10:12:00.000Z",
      invocation: { from: "teammate", text: "Review the migration notes." },
      draft: "The migration needs a rollback step.",
    },
  ];
  resources.use(vi.spyOn(recipes, "recipeRuns")).mockResolvedValue(runs);
  const decide = resources.use(vi.spyOn(recipes, "decideKept")).mockResolvedValue(undefined);
  await using screen = await mountPanel(true);
  const row = screen.getByTestId("needs-row").filter({ hasText: "Review the migration notes." });
  await expect.element(row).toBeVisible();
  expect(row.element().querySelector("time")?.dateTime).toBe(runs[1]?.createdAt);
  await at.screenshot("Needs you");
  await row.getByRole("button", { name: "Open" }).click();
  const chat = screen.getByTestId("company-chat-view");
  await expect.element(chat.getByText(/#platform · Agents lane/)).toBeVisible();
  const review = chat.getByRole("region", { name: "Recipe draft review" });
  await expect.element(review.getByText("The migration needs a rollback step.")).toBeVisible();
  await expect.element(chat.getByText("Release notes draft.")).not.toBeInTheDocument();
  await expect.element(review.getByText("Not posted · only you see this draft")).toBeVisible();
  await vi.waitFor(() => {
    expectInside(review.element(), windowRect(), "the outlined draft");
    expectNoPageScroll();
  });
  await at.screenshot();
  await review.getByRole("button", { name: "Edit" }).click();
  await review
    .getByRole("textbox", { name: "Recipe draft" })
    .fill("Document the rollback command.");
  await review.getByRole("button", { name: "Post" }).click();
  expect(decide).toHaveBeenCalledWith(
    expect.anything(),
    "delivery-second",
    "post",
    "Document the rollback command.",
  );
  await chat.getByRole("button", { name: "Back to Work" }).click();
  await expect.element(row).toBeVisible();
});
