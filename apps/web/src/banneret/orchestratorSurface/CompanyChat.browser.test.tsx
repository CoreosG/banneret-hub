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
import { chatRpc } from "../chat/client";
import { keepBrowserStorage } from "../test/browserStorage";
import { useEnterpriseFeed } from "../useEnterpriseFeed";
import { CompanyChatSurface } from "./CompanyChat";
import { OrchestratorPanel } from "./OrchestratorPanel";
import { useOrchestratorRole } from "./role";
import { cleanUp, setUp, thread } from "./surface.testkit";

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
  const { id, people } = await commands.companyChat("start");
  resources.defer(() => commands.companyChat("stop"));
  const leo = people.find((person) => person.login === "leo")!;
  const dm = await commands.companyChat("call", { kind: "dm", members: [leo.id] });
  if (!dm.ok) throw new Error(dm.message);
  resources.use(vi.spyOn(chatRpc, "run")).mockImplementation(async (_target, action) => {
    const result = await commands.companyChat("call", action);
    if (!result.ok) throw Object.assign(new Error(result.message), { code: result.code });
    return result.value;
  });
  return { channel: id };
}

const mountPanel = () => {
  const root = createRootRoute({ component: () => <OrchestratorPanel threadRef={thread} /> });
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
