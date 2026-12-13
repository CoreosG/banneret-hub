import { singleBoard } from "../boards.testkit";
import { useFeatureChoices } from "../featuresStore";
import { JoinRequests } from "./JoinRequests";
import appCss from "../../index.css?inline";
import {
  CHAT_SECRET_NOTICE,
  EnvironmentId,
  ThreadId,
  type BanneretFeedState,
  type BanneretFeedNeedsItem,
  type BanneretTeamPerson,
  type ChatAsk,
  type ChannelAction,
  type ChannelResult,
} from "@t3tools/contracts";
import {
  createRootRoute,
  createRoute,
  createRouter,
  createMemoryHistory,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { SidebarProvider } from "../../components/ui/sidebar";
import {
  useConnectedEnvironmentIds,
  useEnvironmentProviders,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { relayKey, storeEnrolmentView, useEnrolmentStore } from "../enrolmentStore";
import { ChatsPage } from "./ChatsPage";
import { AgentWakeSetting } from "./AgentSettings";
import { useRelayFeedStore, feedRpc } from "../relayFeedStore";
import { useWorkspacesStore } from "../workspacesStore";
import { useOrchestrators } from "../orchestratorStore";
import { EnterpriseSidebarRows } from "../EnterpriseSidebarRows";
import { TabsFrame } from "../tabs/TabsFrame";
import { useTabsStore } from "../tabs/tabsStore";
import * as Schema from "effect/Schema";
import { ChatConversations, ChatConversation, ChatMessages } from "@t3tools/contracts";
import { DmPrivacy, ChannelPage } from "./ChannelPage";
import { NeedsRow } from "../TodayRows";
import { RecipeSetupNotice } from "./RecipeSetupNotice";
import { chatRpc } from "./client";
import { keepBrowserStorage } from "../test/browserStorage";
import systemLines from "../../../../../docs/banneret/relay-v1/examples/chat-system-lines.json";
import {
  expectCentred,
  expectClickable,
  expectInside,
  expectNoOverlap,
  expectNoPageScroll,
  expectReadableLines,
  expectUnclipped,
  forEachViewport,
  numbered,
  windowRect,
} from "../test/viewports";
const decodeConversation = Schema.decodeUnknownSync(ChatConversation);
const decodeMessages = Schema.decodeUnknownSync(ChatMessages);
const decodeConversations = Schema.decodeUnknownSync(ChatConversations);
type ChatScenario = "messages" | "membership" | "direct" | "chats" | "lane";
declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    companyChat: {
      (op: "outsideStart"): Promise<typeof import("@t3tools/contracts").RelayMe.Type>;
      (op: "start" | `${ChatScenario | "roles" | "wake" | "h1"}:start`): Promise<{
        id: string;
        root: string;
        people: BanneretTeamPerson[];
        /** The machine the scenario's agents are registered on (the lane scenario names it). */
        machineId?: string;
      }>;
      (
        op:
          | "call"
          | `${ChatScenario | "roles"}:call`
          | "leo"
          | `${ChatScenario | "wake" | "h1"}:leo`,
        arg: ChannelAction,
      ): Promise<ChannelResult>;
      (op: "h1:agentAsk", key: string): Promise<{ ask: ChatAsk; item: BanneretFeedNeedsItem }>;
      (op: "h1:agentAnswer", id: string): Promise<ChatAsk>;
      (op: "ask"): Promise<BanneretFeedNeedsItem>;
      (op: "chats:needs"): Promise<{ items: ReadonlyArray<BanneretFeedNeedsItem> }>;
      (op: "membership:myAgents"): Promise<void>;
      (op: "lane:recipe", arg: { handleId: string; name: string }): Promise<void>;
      (op: "stop" | `${ChatScenario | "roles" | "wake" | "h1"}:stop`): Promise<void>;
    };
  }
}
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("../../state/environments", { spy: true });
/** The briefs this person wrote, which live on the machine and never come from the relay. */
const briefs = vi.hoisted(() => ({
  saved: [] as { conversationId: string; handleId: string; brief: string }[],
  /** The Hub refuses to keep the next brief, as it does for a secret or an agent of another machine. */
  refuse: "",
  /** Every brief written, in order, so a write that was taken back shows. */
  writes: [] as string[],
}));
/** The recipes this person saved on the machine, and what their runs did. */
const recipeStore = vi.hoisted(() => ({
  items: [] as Array<Record<string, any>>,
  runs: [] as Array<Record<string, any>>,
  saves: [] as Array<Record<string, any>>,
  decisions: [] as Array<[string, string]>,
  person: true,
  started: undefined as
    | Omit<typeof import("@t3tools/contracts").RecipeSetupStart.Type, "relayOrigin">
    | undefined,
  proposed: undefined as import("@t3tools/contracts").RecipeSetupForm | undefined,
}));
const budgets = vi.hoisted(() => ({ saved: [] as Array<Record<string, any>> }));
vi.mock("./autoBudgets", async (original) => ({
  ...(await original<typeof import("./autoBudgets")>()),
  autoBudgets: async () => ({ today: { overall: 0, overrides: {} }, recipes: [] }),
  saveRecipeBudget: async (_target: unknown, budget: Record<string, any>) => {
    budgets.saved.push(budget);
    return { today: { overall: 0, overrides: {} }, recipes: [] };
  },
}));
vi.mock("../usageGuard/store", async (original) => ({
  ...(await original<typeof import("../usageGuard/store")>()),
  useUsageGuard: () => ({
    accounts: [
      { accountKey: "codex:a@example.test", label: "Codex (a)", driver: "codex" },
      { accountKey: "claude:b@example.test", label: "Claude (b)", driver: "claude" },
    ],
    workspaces: [],
    events: [],
    person: true,
  }),
}));
vi.mock("./recipeProjects", () => ({
  useRecipeProjects: () => [{ id: "project-export", title: "export-api" }],
}));
vi.mock("./recipes", async (original) => ({
  ...(await original<typeof import("./recipes")>()),
  recipes: async () => {
    if (!recipeStore.person) throw new Error("Only a person can manage recipes.");
    return recipeStore.items;
  },
  useRecipeSavePermission: () => recipeStore.person,
  startRecipeSetup: async (_target: unknown, input: NonNullable<typeof recipeStore.started>) => {
    recipeStore.started = input;
  },
  readRecipeSetup: async (_environmentId: unknown, threadId: string) => {
    const started = recipeStore.started;
    if (!recipeStore.person || started?.threadId !== threadId) return null;
    return {
      ...started,
      relayOrigin: "https://chat.test",
      form: { ...started.form, ...recipeStore.proposed },
      proposed: recipeStore.proposed !== undefined,
    };
  },
  saveRecipe: async (_target: unknown, input: Record<string, any>) => {
    recipeStore.saves.push(input);
    const id = input.id ?? "r_" + input.name;
    const recipe = { ...input, id, handleId: "h_recipe_" + input.name };
    recipeStore.items = [...recipeStore.items.filter((r) => r.id !== id), recipe];
    await commands.companyChat("lane:recipe", { handleId: recipe.handleId, name: input.name });
    return recipe;
  },
  deleteRecipe: async (_target: unknown, id: string) => {
    recipeStore.items = recipeStore.items.filter((r) => r.id !== id);
  },
  recipeRuns: async () => recipeStore.runs,
  decideKept: async (_target: unknown, deliveryId: string, decision: string) => {
    recipeStore.decisions.push([deliveryId, decision]);
    recipeStore.runs = recipeStore.runs.map((r) =>
      r.deliveryId === deliveryId
        ? { ...r, state: decision === "post" ? "posted" : "discarded" }
        : r,
    );
  },
}));
vi.mock("./lane", async (original) => ({
  ...(await original<typeof import("./lane")>()),
  laneBriefs: async () => briefs.saved,
  saveLaneBrief: async (
    _target: unknown,
    conversationId: string,
    handleId: string,
    brief: string,
  ) => {
    if (briefs.refuse && brief) throw new Error(briefs.refuse);
    briefs.writes.push(brief);
    briefs.saved = briefs.saved.filter(
      (b) => !(b.conversationId === conversationId && b.handleId === handleId),
    );
    if (brief) briefs.saved.push({ conversationId, handleId, brief });
  },
}));
it("answers a named agent question from its Needs you row", async () => {
  await commands.companyChat("start");
  await using resources = new AsyncDisposableStack();
  resources.defer(() => commands.companyChat("stop"));
  const item = await commands.companyChat("ask");
  using rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    const result = await commands.companyChat("call", action);
    if (!result.ok) throw new Error(result.message);
    return result.value;
  });
  const target = { environmentId: EnvironmentId.make("local"), relayOrigin: "https://chat.test" };
  {
    await using limited = await render(<NeedsRow item={item} target={target} />);
    expect(limited.getByRole("textbox", { name: "Your answer" }).elements()).toHaveLength(0);
  }
  await using screen = await render(<NeedsRow asks item={item} target={target} />);
  await expect.element(screen.getByRole("textbox", { name: "Your answer" })).toBeVisible();
  await screen.getByRole("button", { name: "Linux" }).click();
  await expect.element(screen.getByText("Answer sent")).toBeVisible();
  expect(rpc).toHaveBeenCalledWith(target, {
    kind: "answer",
    id: item.ask?.id,
    answer: { choice: "Linux" },
  });
});
/** `size: null` keeps the window as it is, for a layout test at its matrix size. */
async function setupChannel(
  resources: AsyncDisposableStack,
  scenario: ChatScenario,
  size: { readonly width: number; readonly height: number } | null = { width: 1440, height: 900 },
) {
  const {
    id: platformId,
    root: message,
    people,
    machineId,
  } = await commands.companyChat(`${scenario}:start`);
  resources.defer(() => commands.companyChat(`${scenario}:stop`));
  // The sidebar shows only pinned chats, so these cases pin the channel they open from it.
  const pinned = await commands.companyChat(`${scenario}:call`, { kind: "pin", id: platformId });
  if (!pinned.ok) throw new Error(pinned.message);
  // The tabs bar saves a tab for each channel shown.
  resources.use(keepBrowserStorage());
  useRelayFeedStore.setState({ feeds: {} });
  useTabsStore.setState(useTabsStore.getInitialState());
  const env = EnvironmentId.make("local"),
    origin = "https://chat.test",
    workspace = "ent-0123456789abcdef";
  useWorkspacesStore.setState({
    activeId: workspace,
    local: [
      {
        id: workspace,
        name: "Engineering",
        kind: "enterprise",
        updatedAt: "2026-11-27T00:00:00Z",
        projectKeys: [],
        relay: { origin, displayName: "Engineering" },
      },
    ],
    byEnvironment: {},
  });
  storeEnrolmentView(env, {
    state: "configured",
    workspaceId: workspace,
    relayOrigin: origin,
    machineId,
    me: {
      login: "ada",
      id: "p_me",
      permissions: [
        "relay.admin",
        "hub.team",
        "hub.pool",
        "hub.health",
        "dm.start:anyone",
        "dm.group",
        "agents.dm",
      ],
      role: { id: "founder", name: "Founder" },
      admission: "member" as const,
    },
  });
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(env);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([]);
  resources.use(vi.spyOn(feedRpc, "today")).mockResolvedValue(null);
  resources.use(vi.spyOn(feedRpc, "needs")).mockResolvedValue(null);
  const subscribed = Promise.withResolvers<void>();
  let publish: ((state: BanneretFeedState) => void) | undefined;
  resources.use(vi.spyOn(feedRpc, "subscribe")).mockImplementation((_, fn) => {
    publish = fn;
    subscribed.resolve();
    return () => {
      if (publish === fn) publish = undefined;
    };
  });
  let revision = 0;
  const access = {
    limited: scenario === "messages",
    /** The relay hides a task from this reader: its thread and a link into it answer 404. */
    hiddenTask: false,
    /** The channel's messages are the contract's system lines, with their detail or without it. */
    systemLines: undefined as "detail" | "text" | undefined,
    rights: "normal" as "normal" | "reply" | "readonly" | "hidden",
    /** A member whose role or channel does not let them invite anyone. */
    noInvite: false,
    /** The relay refuses to add this agent. */
    refusedAgent: "",
    board: null as BanneretFeedState["board"],
    review: undefined as ChatAsk | undefined,
    /** The relay offers recipes with the lane. */
    recipes: true,
  };
  const emit = (sections: string[]) =>
    publish?.({
      sections: ["today", "needs", "board", "map", "feed", "team", ...sections],
      sectionsKnown: true,
      chatFlags: access.limited
        ? ["channels", "threads", "private_channels"]
        : [
            "channels",
            "threads",
            "private_channels",
            "reactions",
            "channel_access",
            "join_requests",
            "pins",
            "agent_inbox",
            "dms",
            "group_dms",
            "agents",
            "agent_dms",
            "others_agents",
            "agent_owner_dm_read",
            "agent_ask_policy_patch",
            ...(scenario === "lane" ? ["agent_lane", ...(access.recipes ? ["recipes"] : [])] : []),
            ...(access.hiddenTask ? ["task_links"] : []),
            ...(access.systemLines ? ["search"] : []),
            ...(access.review ? ["reviews"] : []),
            ...(access.review || access.board ? ["promote"] : []),
          ],
      chatRevision: ++revision,
      revision: 1,
      joined: true,
      live: true,
      since: null,
      needsCount: null,
      board: access.board,
      map: null,
      feed: null,
      graveyard: null,
      team: { value: { people }, fetchedAt: null },
    } as BanneretFeedState);
  const rpc = resources.use(vi.spyOn(chatRpc, "run")).mockImplementation(async (target, action) => {
    if (action.kind === "addMember" && action.member === access.refusedAgent)
      // As the relay words it: accounts and rules that a person need not read.
      throw Object.assign(new Error("Refused for ada (staff): capacity"), { code: "capacity" });
    if (access.hiddenTask && (action.kind === "thread" || action.kind === "around"))
      throw Object.assign(new Error("Unknown thread."), { code: "not_found" });
    // The example lines carry sequence numbers the relay never gave out.
    if (access.systemLines && action.kind === "read") return undefined;
    const result = await commands.companyChat(
      target.environmentId === "manager" ? `${scenario}:leo` : `${scenario}:call`,
      action,
    );
    if (!result.ok) throw new Error(result.message);
    if (
      [
        "post",
        "edit",
        "delete",
        "read",
        "dm",
        "notifications",
        "setDmSettings",
        "settings",
        "subscribeLane",
        "laneView",
      ].includes(action.kind)
    )
      emit(["chat"]);
    if (action.kind === "list" && access.noInvite) {
      const page = decodeConversations(result.value);
      return {
        ...page,
        items: page.items.map((c) => ({
          ...c,
          me: { ...c.me, can: { ...c.me.can, invite: false } },
        })),
      };
    }
    if (action.kind === "list" && access.rights !== "normal") {
      const page = decodeConversations(result.value);
      return {
        ...page,
        items: page.items.flatMap<(typeof page.items)[number]>((c) =>
          c.kind !== "channel" || c.name !== "platform"
            ? [c]
            : access.rights === "hidden"
              ? []
              : [
                  {
                    ...c,
                    access: { ...c.access, post: "roles", postRoles: ["founder"] },
                    me: {
                      ...c.me,
                      can: { ...c.me.can, post: false, reply: access.rights === "reply" },
                    },
                  },
                ],
        ),
      };
    }
    if (access.systemLines && action.kind === "messages") {
      const { items } = decodeMessages(systemLines);
      return {
        nextCursor: null,
        items: items.map(({ detail, threadRootId: _root, ...m }) => ({
          ...m,
          conversationId: action.id,
          ...(access.systemLines === "detail" && detail && { detail }),
        })),
      };
    }
    if (access.review && action.kind === "messages") {
      const page = decodeMessages(result.value);
      return {
        ...page,
        items: page.items.map((item, index) =>
          index === 0 ? { ...item, kind: "ask", ask: access.review } : item,
        ),
      };
    }
    if (access.hiddenTask && action.kind === "messages") {
      const page = decodeMessages(result.value);
      return { ...page, items: page.items.map((m) => ({ ...m, taskRef: "t_unlisted" })) };
    }
    if (access.limited && action.kind === "messages") {
      const page = decodeMessages(result.value);
      return {
        ...page,
        items: page.items.map((m) => ({
          ...m,
          taskRef: "hidden-task",
          reactions: [{ emoji: "👍", count: 1, mine: false }],
        })),
      };
    }
    return result.value;
  });
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  resources.defer(() => style.remove());
  if (size) await page.viewport(size.width, size.height);
  const shell = createRootRoute({
    component: () => (
      <SidebarProvider>
        <nav className="w-64 shrink-0 border-r bg-sidebar p-3">
          <EnterpriseSidebarRows />
        </nav>
        <TabsFrame />
      </SidebarProvider>
    ),
  });
  const route = createRoute({
    getParentRoute: () => shell,
    path: "/channels/$channelId",
    component: () => {
      const search = route.useSearch() as {
        thread?: string;
        message?: string;
        recipeSetup?: string;
      };
      return (
        <ChannelPage
          id={(route.useParams() as { channelId: string }).channelId}
          root={search.thread}
          focus={search.message}
          recipeSetup={search.recipeSetup}
        />
      );
    },
  });
  const setupChat = createRoute({
    getParentRoute: () => shell,
    path: "/$environmentId/$threadId",
    component: () => {
      const { environmentId, threadId } = setupChat.useParams();
      return (
        <RecipeSetupNotice
          thread={{
            environmentId: EnvironmentId.make(environmentId),
            threadId: ThreadId.make(threadId),
          }}
        />
      );
    },
  });
  const router = createRouter({
    routeTree: shell.addChildren([
      route,
      setupChat,
      createRoute({ getParentRoute: () => shell, path: "/chats", component: ChatsPage }),
      createRoute({ getParentRoute: () => shell, path: "/", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return {
    router,
    access,
    origin,
    platformId,
    message,
    people,
    rpc,
    asLeo: (action: ChannelAction) => commands.companyChat(`${scenario}:leo`, action),
    async show(sections: string[]) {
      await subscribed.promise;
      await act(() => emit(sections));
    },
  };
}

async function proof(view: string) {
  if (!import.meta.env.VITE_CHAT_SCREENSHOTS) return;
  for (const theme of ["light", "dark"]) {
    document.documentElement.classList.toggle("dark", theme === "dark");
    await page.screenshot({
      path: import.meta.env.VITE_CHAT_SCREENSHOTS + "/" + view + "-" + theme + ".png",
    });
  }
  document.documentElement.classList.remove("dark");
}

it("hides and restores saved pins while keeping All chats", async () => {
  await using resources = new AsyncDisposableStack();
  const before = useFeatureChoices.getState();
  resources.defer(() => useFeatureChoices.setState(before, true));
  const { router, show, rpc } = await setupChannel(resources, "membership");
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await show(["chat"]);
  const pins = screen.getByRole("list", { name: "Pinned chats" });
  await expect.element(pins.getByRole("button", { name: /^platform\b/ })).toBeVisible();
  const env = EnvironmentId.make("local");
  await act(() =>
    useFeatureChoices.setState({
      [env]: [{ workspaceId: "ent-0123456789abcdef", feature: "pinnedChats", enabled: false }],
    }),
  );
  await expect.element(pins).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /^All chats/ })).toBeVisible();
  expect(rpc.mock.calls.some(([, action]) => action.kind === "unpin")).toBe(false);
  await act(() => useFeatureChoices.setState({ [env]: [] }));
  await expect.element(pins.getByRole("button", { name: /^platform\b/ })).toBeVisible();
});

it("posts only the chosen message to the selected issue after explicit confirmation", async () => {
  await using resources = new AsyncDisposableStack();
  const { router, rpc, show, access, message, platformId } = await setupChannel(
    resources,
    "messages",
    {
      width: 960,
      height: 650,
    },
  );
  const scope = "example-org/example-app";
  const url = "https://github.com/" + scope + "/issues/42";
  access.limited = false;
  access.board = {
    value: singleBoard({
      state: "ok",
      notMeasured: [],
      columns: [{ id: "free", title: "Free" }],
      cards: ["draft", "issue"].map((kind) => ({
        kind,
        column: "free",
        status: "planned",
        statusWhy: "Open",
        assignees: [],
        restsOn: [],
        prs: [],
        task: {
          id: kind,
          title:
            kind === "draft"
              ? "Draft without an issue"
              : "Check resumable uploads and progress indicators before releasing the desktop client",
          openedAt: "2026-12-01T00:00:00Z",
          closedAt: null,
          ref: {
            tracker: "github",
            host: "github.com",
            scope,
            key: kind === "draft" ? "draft-1" : "42",
            url: kind === "draft" ? "" : url,
          },
        },
      })),
    }),
    fetchedAt: null,
    atWork: [],
    leases: false,
    checked: true,
  };
  const run = rpc.getMockImplementation()!;
  let attempts = 0;
  rpc.mockImplementation(async (target, action) => {
    if (action.kind !== "promote") return run(target, action);
    if (++attempts === 1) throw new Error("Posting is temporarily unavailable.");
    return "Posted to GitHub";
  });
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await show(["chat"]);
  await router.navigate({ href: "/channels/" + platformId + "?message=" + message });
  const row = screen.getByRole("article").filter({ hasText: "The release candidate is ready" });
  await expect.element(row).toHaveAttribute("data-chat-focused", "true");
  await row.getByLabelText("Message actions").click();
  const open = row.getByRole("button", { name: "Post to an issue" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Post to an issue" });
  await expect.element(dialog.getByText(/The release candidate is ready/)).toBeVisible();
  const picker = dialog.getByRole("combobox", { name: "Issue" });
  await expect.element(picker).toBeVisible();
  expect(picker.getByRole("option", { name: /Draft without/ }).elements()).toHaveLength(0);
  expect(picker.element().getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
  await expect.element(dialog.getByRole("button", { name: "Post comment" })).toBeDisabled();
  await picker.selectOptions("issue");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(attempts).toBe(0);
  await expect.element(open).toHaveFocus();
  await open.click();
  await picker.selectOptions("issue");
  await page.viewport(340, 740);
  const post = dialog.getByRole("button", { name: "Post comment" });
  await vi.waitFor(() => {
    expectInside(dialog.element(), windowRect(), "the issue dialog");
    expectClickable(post.element(), "Post comment");
    expect(picker.element().getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
  });
  await post.click();
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("Posting is temporarily unavailable.");
  await expect.element(picker).toHaveValue("issue");
  await post.click();
  await expect.element(row.getByRole("link", { name: /Posted to/ })).toHaveAttribute("href", url);
  expect(rpc.mock.calls.flatMap(([, a]) => (a.kind === "promote" ? [a] : []))).toEqual(
    Array.from({ length: 2 }, () => ({
      kind: "promote",
      id: message,
      tracker: "github",
      host: "github.com",
      scope,
      key: "42",
      hubOrigin: location.origin,
    })),
  );
});

it("keeps the review result visible when Provider integrations are off", async () => {
  await using resources = new AsyncDisposableStack();
  const before = useFeatureChoices.getState();
  resources.defer(() => useFeatureChoices.setState(before, true));
  const { router, access, show } = await setupChannel(resources, "membership");
  const owner = { id: "p_me", login: "ada" };
  const at = "2026-11-27T00:00:00Z";
  const headSha = "a".repeat(40);
  access.review = {
    id: "review",
    kind: "review",
    state: "answered",
    question: "Check retries",
    to: { kind: "agent", handle: "reviewer", owner },
    from: { handle: "asker", owner },
    onBehalfOf: owner,
    pr: { tracker: "github", host: "github.com", repo: "example/project", number: 1, headSha },
    answer: { text: "Retries are bounded.", verdict: "clean", headSha, by: owner },
    choices: [],
    receipts: [],
    depth: 1,
    createdAt: at,
    expiresAt: at,
  };
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await show(["chat"]);
  await screen
    .getByRole("list", { name: "Pinned chats" })
    .getByRole("button", { name: /^platform\b/ })
    .click();
  const post = screen.getByRole("button", { name: "Post as review" });
  await expect.element(post).toBeVisible();
  await act(() =>
    useFeatureChoices.setState({
      local: [
        { workspaceId: "ent-0123456789abcdef", feature: "providerIntegrations", enabled: false },
      ],
    }),
  );
  await expect.element(post).not.toBeInTheDocument();
  await expect.element(screen.getByText("Retries are bounded.")).toBeVisible();
});

forEachViewport("the channel keeps a centred reading column", async (at) => {
  await using resources = new AsyncDisposableStack();
  const { router, show, asLeo } = await setupChannel(resources, "messages", null);
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await show(["chat"]);
  const channels = await asLeo({ kind: "list" });
  if (!channels.ok) throw new Error(channels.message);
  const platform = decodeConversations(channels.value).items.find(
    (c) => c.kind === "channel" && c.name === "platform",
  )!;
  const long =
    "A long release note that has to wrap: " + "the upload resumes after reconnecting. ".repeat(12);
  const posted = await asLeo({ kind: "post", id: platform.id, key: "long", text: long });
  if (!posted.ok) throw new Error(posted.message);
  await screen.getByRole("button", { name: /^platform\b/ }).click();
  const input = screen.getByRole("textbox", { name: "Channel message" });
  await expect.element(input).toBeVisible();
  await expect.element(screen.getByText(/A long release note/)).toBeVisible();

  const find = (selector: string) => screen.container.querySelector(selector)!;
  const column = find("[data-chat-column]");
  const scroll = find("[data-chat-column] > [data-chat-scroll]");
  const composer = find("[data-chat-column] > [data-chat-composer]");
  await vi.waitFor(() => {
    expectCentred(scroll, column, "channel messages");
    expectCentred(composer, column, "the composer");
    expectReadableLines(scroll, "channel messages");
    expectNoOverlap({ "the messages": scroll, "the composer": composer });
  });
  expectUnclipped(composer, "the composer");
  expectClickable(input.element(), "the message input");
  await at.screenshot();

  await screen.getByRole("button", { name: /2 replies/ }).click();
  await expect.element(screen.getByRole("textbox", { name: "Thread reply" })).toBeVisible();
  const thread = find("[data-chat-thread]");
  await vi.waitFor(() => {
    expectReadableLines(thread, "the thread pane");
    expectNoOverlap({ "the channel": column, "the thread pane": thread });
  });
  expectClickable(
    screen.getByRole("textbox", { name: "Thread reply" }).element(),
    "the reply input",
  );
});

forEachViewport("a task the reader cannot see reads cleanly in a channel", async (at) => {
  await using resources = new AsyncDisposableStack();
  const { router, message, access, show, asLeo } = await setupChannel(resources, "messages", null);
  access.limited = false;
  access.hiddenTask = true;
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await show(["chat"]);
  const channels = await asLeo({ kind: "list" });
  if (!channels.ok) throw new Error(channels.message);
  const platform = decodeConversations(channels.value).items.find(
    (c) => c.kind === "channel" && c.name === "platform",
  )!;
  // A link to a message this reader may no longer see still opens the channel.
  await router.navigate({ href: "/channels/" + platform.id + "?message=m_hidden" });
  // A chip the Hub cannot name is still a task this person may see; it never prints the id.
  const unnamed = screen.getByText("Task", { exact: true }).first();
  await expect.element(unnamed).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "Channel message" }))
    .toBeInTheDocument();
  expect(screen.getByText("t_unlisted").elements()).toHaveLength(0);
  expect(screen.getByText("This channel is no longer available to you.").elements()).toHaveLength(
    0,
  );

  // A thread under a hidden task line answers like one that does not exist.
  await router.navigate({ href: "/channels/" + platform.id + "?thread=" + message });
  const gone = screen.getByText(
    "This thread isn't available. It may belong to a task you can't see.",
  );
  await expect.element(gone).toBeVisible();
  // The channel beside it loads on its own.
  await expect.element(unnamed).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Thread reply" }).elements()).toHaveLength(0);
  const column = screen.container.querySelector("[data-chat-column]")!;
  const thread = screen.container.querySelector("[data-chat-thread]")!;
  await vi.waitFor(() => {
    expectNoOverlap({ "the channel": column, "the thread pane": thread });
    expectReadableLines(thread, "the thread pane");
  });
  expectUnclipped(gone.element(), "the unavailable thread note");
  // The list scrolls vertically, so only its sides may not cut the chip.
  expectUnclipped(unnamed.element(), "the unnamed task chip", "x");
  await at.screenshot();
});

/** Opens #platform with the contract's example of each system line as its messages. */
async function showSystemLines(
  setup: Awaited<ReturnType<typeof setupChannel>>,
  screen: Awaited<ReturnType<typeof render>>,
) {
  await setup.show(["chat"]);
  const channels = await setup.asLeo({ kind: "list" });
  if (!channels.ok) throw new Error(channels.message);
  await screen.getByRole("button", { name: /^platform\b/ }).click();
}

it("says each system line from its detail and keeps the relay's words on it", async () => {
  await using resources = new AsyncDisposableStack();
  const setup = await setupChannel(resources, "messages");
  setup.access.limited = false;
  setup.access.systemLines = "detail";
  await using screen = await render(<RouterProvider router={setup.router} />, { router: false });
  await showSystemLines(setup, screen);
  const released = screen.getByRole("button", {
    name: "ada-example released the task: Out of usage.",
  });
  await expect
    .element(released)
    .toHaveAttribute("aria-description", "ada-example released the task: out of usage.");
  await released.hover();
  await expect
    .element(page.getByText("ada-example released the task: out of usage.", { exact: true }))
    .toBeVisible();
  const input = screen.getByRole("textbox", { name: "Channel message" });
  // The search box finds a line by what it shows, and by the relay's own words.
  const filter = screen.getByRole("searchbox");
  for (const words of ["declined the request", "set the ask to declined", "away until Monday"]) {
    await filter.fill(words);
    await expect
      .element(screen.getByRole("button", { name: "bo-example declined the request." }))
      .toBeVisible();
    await expect.element(released).not.toBeInTheDocument();
  }
  await expect.element(screen.getByText("I am away until Monday.")).toBeVisible();
  await filter.fill("ho_upload");
  await expect.element(screen.getByText("No matching messages.")).toBeVisible();
  await expect.element(input).toBeInTheDocument();
});

it("shows the relay's words for a system line without detail", async () => {
  await using resources = new AsyncDisposableStack();
  const setup = await setupChannel(resources, "messages");
  setup.access.limited = false;
  setup.access.systemLines = "text";
  await using screen = await render(<RouterProvider router={setup.router} />, { router: false });
  await showSystemLines(setup, screen);
  const filter = screen.getByRole("searchbox");
  // One at a time: the list draws only the rows in view.
  for (const { text } of systemLines.items) {
    await filter.fill(text);
    await expect.element(screen.getByText(text, { exact: true }).first()).toBeVisible();
    expect(
      screen.container.querySelectorAll("[data-chat-content] [aria-description]"),
    ).toHaveLength(0);
  }
  await filter.fill("");
  // Plain text, as before: the Hub's own sentences are nowhere.
  await filter.fill("accepted the offer");
  await expect.element(screen.getByText("No matching messages.")).toBeVisible();
});

forEachViewport("system lines read as plain sentences in a channel", async (at) => {
  await using resources = new AsyncDisposableStack();
  const setup = await setupChannel(resources, "messages", null);
  setup.access.limited = false;
  setup.access.systemLines = "detail";
  await using screen = await render(<RouterProvider router={setup.router} />, { router: false });
  await showSystemLines(setup, screen);
  const first = screen.getByRole("button", {
    name: "ada-example started the discussion for “Resume uploads after a reconnect”.",
  });
  await expect.element(first).toBeVisible();
  const column = screen.container.querySelector("[data-chat-column]")!;
  const scroll = screen.container.querySelector("[data-chat-column] > [data-chat-scroll]")!;
  const composer = screen.container.querySelector("[data-chat-column] > [data-chat-composer]")!;
  await vi.waitFor(() => {
    expectCentred(scroll, column, "channel messages");
    expectReadableLines(scroll, "channel messages");
    expectNoOverlap({ "the messages": scroll, "the composer": composer });
  });
  // The list scrolls vertically, so only a line's sides may not be cut.
  for (const line of scroll.querySelectorAll("[data-chat-content] button[aria-description]"))
    expectUnclipped(line, "a system line", "x");
  expectClickable(first.element(), "the first system line");
  expect(screen.getByRole("alert").elements()).toHaveLength(0);
  await at.screenshot();
});

it("opens only when offered, reads the channel, posts, replies, edits and deletes through the fake relay", async () => {
  await using resources = new AsyncDisposableStack();
  const { router, message, access, show, asLeo } = await setupChannel(resources, "messages");
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await show([]);
  expect(screen.getByRole("button", { name: /^All chats/ }).elements()).toHaveLength(0);
  const created = await asLeo({
    kind: "create",
    name: "design",
    purpose: "",
    template: "team",
  });
  if (!created.ok) throw new Error(created.message);
  await show(["chat"]);
  await router.navigate({ href: "/chats?tab=browse" });
  await screen.getByRole("main").getByRole("button", { name: "design", exact: true }).click();
  await expect.element(screen.getByRole("heading", { name: "Welcome to #design" })).toBeVisible();
  await expect.element(screen.getByText("Join #design to post")).toBeVisible();
  await screen.getByRole("button", { name: "Join", exact: true }).click();
  await expect.element(screen.getByRole("textbox", { name: "Channel message" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^platform\b/ }))
    .toHaveAttribute("data-unread", "true");
  await screen.getByRole("button", { name: /^platform\b/ }).click();
  await expect.element(screen.getByText("New messages", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "platform", exact: true }))
    .toHaveAttribute("data-unread", "false");
  expect(useTabsStore.getState().tabs.at(-1)).toMatchObject({ kind: "chat", kept: false });
  await proof("channel");
  for (const mode of ["reply", "readonly", "hidden"] as const) {
    access.rights = mode;
    await show(["chat"]);
    await expect
      .element(
        screen.getByText(
          mode === "hidden"
            ? "This channel is no longer available to you."
            : mode === "reply"
              ? "Only people with the Founder role can post here. You can reply in threads."
              : "Only people with the Founder role can post here.",
          { exact: true },
        ),
      )
      .toBeVisible();
    expect(screen.getByRole("textbox", { name: "Channel message" }).elements()).toHaveLength(0);
  }
  access.rights = "normal";
  await show(["chat"]);
  expect(screen.getByRole("textbox", { name: "Search conversation" }).elements()).toHaveLength(0);
  expect(screen.getByText("hidden-task").elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "👍 1" }).elements()).toHaveLength(0);
  expect(screen.getByText("Upload verification").elements()).toHaveLength(0);
  const actions = screen.getByLabelText("Message actions").first();
  await actions.click();
  expect(screen.getByRole("button", { name: "Post to an issue" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "React with thumbs up" }).elements()).toHaveLength(0);
  expect(screen.getByText(/Only an explicit @mention/).elements()).toHaveLength(0);
  await actions.click();
  access.limited = false;
  await show(["chat"]);
  await screen.getByRole("button", { name: "Channel settings" }).click();
  const settings = page.getByRole("dialog");
  await settings.getByRole("button", { name: "Announcement" }).click();
  await expect.element(settings.getByLabelText("Who can post")).toHaveValue("managers");
  await expect.element(settings.getByLabelText("Agents", { exact: true })).toHaveValue("off");
  await settings.getByRole("button", { name: "Team", exact: true }).click();
  await settings.getByRole("button", { name: "Save settings" }).click();
  await expect.element(settings).not.toBeInTheDocument();
  const level = screen.getByRole("combobox", { name: "Channel notifications" });
  await level.selectOptions("all");
  await expect.element(level).toHaveValue("all");
  const input = screen.getByRole("textbox", { name: "Channel message" });
  await input.fill("Upload flow checked.");
  await screen.getByRole("button", { name: "Send message" }).click();
  const messageRow = (text: string) => screen.getByRole("article").filter({ hasText: text });
  await expect.element(messageRow("Upload flow checked.")).toBeVisible();
  await vi.waitFor(() =>
    expect(useTabsStore.getState().tabs.at(-1)).toMatchObject({ kind: "chat", kept: true }),
  );
  await screen.getByRole("button", { name: /2 replies/ }).click();
  await vi.waitFor(() => expect(router.state.location.search).toMatchObject({ thread: message }));
  const reply = screen.getByRole("textbox", { name: "Thread reply" });
  await reply.fill("Test passed on Linux.");
  await screen.getByRole("button", { name: "Send message" }).last().click();
  await expect.element(messageRow("Test passed on Linux.")).toBeVisible();
  expect(document.documentElement.scrollHeight).toBeLessThanOrEqual(window.innerHeight);
  await proof("thread");
  await messageRow("Test passed on Linux.").getByLabelText("Message actions").click();
  await messageRow("Test passed on Linux.")
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await reply.fill("Checked on Linux.");
  await screen.getByRole("button", { name: "Send message" }).last().click();
  await expect.element(messageRow("Checked on Linux.")).toBeVisible();
  await messageRow("Checked on Linux.")
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect.element(screen.getByText("Message deleted")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /2 replies/ })).toBeVisible();
});

it("completes dotted mentions in the middle of a draft without posting", async () => {
  await using resources = new AsyncDisposableStack();
  const { router, rpc, show, people } = await setupChannel(resources, "messages", {
    width: 960,
    height: 520,
  });
  const run = rpc.getMockImplementation()!;
  rpc.mockImplementation(async (target, action) => {
    if (action.kind === "members")
      return {
        items: Array.from({ length: 12 }, (_, i) => ({
          ...people[0],
          id: "person-" + i,
          kind: "person",
          login: i === 0 ? "first.last" : "teammate" + i,
        })),
        nextCursor: null,
      };
    return run(target, action);
  });
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await show(["chat"]);
  await screen.getByRole("button", { name: /^platform\b/ }).click();
  const input = screen.getByRole("textbox", { name: "Channel message" });
  const suggestion = screen.getByRole("button", { name: "@first.last", exact: true });
  await input.fill("Thanks @");
  await expect.element(suggestion).toBeVisible();
  expect(suggestion.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{Escape}");
  await expect.element(suggestion).not.toBeInTheDocument();
  await expect.element(input).toHaveFocus();
  await expect.element(input).toHaveValue("Thanks @");
  await input.fill("Thanks @first.");
  await expect.element(suggestion).toBeVisible();
  await suggestion.click();
  await expect.element(input).toHaveValue("Thanks @first.last ");
  await expect.element(input).toHaveFocus();
  await input.fill("Thanks for checking.");
  await input.click();
  (input.element() as HTMLTextAreaElement).setSelectionRange(7, 7);
  await userEvent.keyboard("@first.");
  await expect.element(suggestion).toBeVisible();
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(input).toHaveValue("Thanks @first.last for checking.");
  await userEvent.keyboard("again ");
  await expect.element(input).toHaveValue("Thanks @first.last again for checking.");
  expect(rpc.mock.calls.some(([, action]) => action.kind === "post")).toBe(false);
});

it("adds a channel member and approves a community join request", async () => {
  await using resources = new AsyncDisposableStack();
  const { router, origin, rpc, show, asLeo } = await setupChannel(resources, "membership");
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await show(["chat"]);
  await screen.getByRole("button", { name: /^platform\b/ }).click();
  const roster = screen.getByRole("button", { name: /[0-9]+ people/ }).first();
  await roster.click();
  const sheet = page.getByRole("dialog", { name: "Members of #platform" });
  await expect.element(sheet.getByText("Members of #platform")).toBeVisible();
  await expect.element(sheet.getByText("Manager", { exact: true }).first()).toBeVisible();
  await sheet.getByText("Add people", { exact: true }).click();
  await sheet.getByLabelText("Find people").fill("kim");
  await sheet.getByRole("button", { name: "Add kim", exact: true }).click();
  await expect.element(sheet.getByText(/They will see [0-9]+ earlier messages/)).toBeVisible();
  await sheet.getByRole("button", { name: "Confirm add" }).click();
  await expect.element(sheet.getByText("Already in this channel.", { exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();
  const createdCommunity = await asLeo({
    kind: "create",
    name: "contributors",
    purpose: "Discuss patches",
    template: "community",
  });
  if (!createdCommunity.ok) throw new Error(createdCommunity.message);
  const community = decodeConversation(createdCommunity.value);
  await router.navigate({ href: "/chats?tab=browse" });
  const directory = screen.getByRole("main");
  const ask = async (note?: string) => {
    await directory.getByRole("button", { name: "Ask to join" }).click();
    const form = page.getByRole("dialog", { name: "Ask to join #contributors" });
    if (note) await form.getByRole("textbox").fill(note);
    await form.getByRole("button", { name: "Send request" }).click();
    await expect.element(form).not.toBeInTheDocument();
  };
  await ask();
  await directory.getByRole("button", { name: "Cancel request" }).click();
  await ask("Working on patches");
  await expect.element(directory.getByRole("button", { name: "Cancel request" })).toBeVisible();
  {
    const target = { environmentId: EnvironmentId.make("manager"), relayOrigin: origin };
    await using requests = await render(
      <JoinRequests
        target={target}
        item={{
          id: community.id,
          conversationId: community.id,
          count: 1,
          kind: "chat_join_requests",
          title: "Requests to join #contributors",
          createdAt: "2026-11-27T00:00:00Z",
        }}
      />,
    );
    await requests.getByRole("button", { name: "1 person asked to join #contributors" }).click();
    await expect.element(requests.getByText("Working on patches")).toBeVisible();
    await requests.getByRole("button", { name: "Approve", exact: true }).click();
    await expect
      .element(requests.getByRole("button", { name: "Approve", exact: true }))
      .not.toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith(target, expect.objectContaining({ kind: "approve" }));
  }
});

/** Opens #platform's members panel for a person who has three agents outside it. */
async function openMyAgents(resources: AsyncDisposableStack, size?: null) {
  const channel = await setupChannel(resources, "membership", size);
  await commands.companyChat("membership:myAgents");
  channel.access.noInvite = true;
  const screen = await render(<RouterProvider router={channel.router} />, { router: false });
  resources.use(screen);
  await channel.show(["chat"]);
  await screen.getByRole("button", { name: /^platform\b/ }).click();
  await screen
    .getByRole("button", { name: /[0-9]+ people/ })
    .first()
    .click();
  const sheet = page.getByRole("dialog", { name: "Members of #platform" });
  await sheet.getByText("Add my agents", { exact: true }).click();
  return { ...channel, sheet };
}

it("adds several of a member's own agents at once and names the one the relay refuses", async () => {
  await using resources = new AsyncDisposableStack();
  const { sheet, access, rpc } = await openMyAgents(resources);
  // Adding people needs the invite right; adding your own agents does not.
  expect(sheet.getByText("Add people", { exact: true }).elements()).toHaveLength(0);
  const box = (name: string) => sheet.getByRole("checkbox", { name });
  await expect.element(sheet.getByRole("button", { name: "Add agents" })).toBeDisabled();
  // Only your own agents are offered: leo/reviewer is not.
  expect(sheet.getByRole("checkbox").elements()).toHaveLength(3);
  access.refusedAgent = "h_ada_release";
  await box("ada/builder").click();
  await box("ada/release-notes-writer").click();
  await sheet.getByRole("button", { name: "Add 2 agents" }).click();
  await expect
    .element(sheet.getByRole("alert"))
    .toHaveTextContent("Could not add ada/release-notes-writer: The channel is full.");
  // The added agent leaves the list for the roster; the refused one stays chosen.
  await expect.element(box("ada/builder")).not.toBeInTheDocument();
  await expect.element(sheet.getByText("ada/builder Agent of ada")).toBeVisible();
  await expect.element(box("ada/release-notes-writer")).toBeChecked();
  await expect.element(sheet.getByRole("alert")).not.toHaveTextContent("Refused for");
  // Unticking the refused agent clears its message.
  await box("ada/release-notes-writer").click();
  await expect.element(sheet.getByRole("alert")).not.toBeInTheDocument();
  await box("ada/release-notes-writer").click();
  await expect.element(sheet.getByRole("alert")).not.toBeInTheDocument();
  access.refusedAgent = "";
  await box("ada/claude-9f3c2ab1").click();
  await sheet.getByRole("button", { name: "Add 2 agents" }).click();
  await expect.element(sheet.getByText("Add my agents")).not.toBeInTheDocument();
  await expect.element(sheet.getByText("ada/release-notes-writer Agent of ada")).toBeVisible();
  await expect.element(sheet.getByText("ada/claude-9f3c2ab1 Agent of ada")).toBeVisible();
  expect(
    rpc.mock.calls.flatMap(([, action]) => (action.kind === "addMember" ? [action.member] : [])),
  ).toEqual(["h_ada_builder", "h_ada_release", "h_ada_release", "h_ada_claim"]);
});

it("opens group and agent DMs and shows who can read them", async () => {
  await using resources = new AsyncDisposableStack();
  const { router, show, asLeo } = await setupChannel(resources, "direct");
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await show(["chat"]);
  const startDm = async (...names: ReadonlyArray<string | RegExp>) => {
    await router.navigate({ href: "/chats?tab=dms" });
    await screen.getByRole("main").getByRole("button", { name: "Start DM" }).click();
    const picker = page.getByRole("dialog", { name: "Start DM" });
    for (const name of names) await picker.getByRole("checkbox", { name }).click();
    await picker.getByRole("button", { name: "Open conversation" }).click();
    await expect.element(picker).not.toBeInTheDocument();
  };
  await startDm("kim", "leo");
  await expect.element(screen.getByText(/The relay's operator can read it/)).toBeVisible();
  await expect.element(screen.getByText("kim's agents can read this conversation.")).toBeVisible();
  {
    await using settings = await render(<AgentWakeSetting />);
    const optIn = settings.getByRole("switch", { name: "My agents can read my DMs" });
    await expect.element(optIn).not.toBeChecked();
    await optIn.click();
    await expect.element(optIn).toBeChecked();
    const defaultWake = settings.getByLabelText("Who can wake new agents");
    await defaultWake.selectOptions("nobody");
    await expect.element(defaultWake).toHaveValue("nobody");
    // Saving the wake default keeps the choice made in the other section.
    await expect.element(optIn).toBeChecked();
    await settings.getByRole("button", { name: "Apply to all my agents" }).click();
    await expect.element(defaultWake).toBeEnabled();
  }
  await expect.element(screen.getByText("ada's agents can read this conversation.")).toBeVisible();
  const otherClient = await asLeo({ kind: "list" });
  if (!otherClient.ok) throw new Error(otherClient.message);
  const secondDm = decodeConversations(otherClient.value).items.find(
    (c) => c.kind === "dm" && c.members.some((m) => m.kind === "person" && m.login === "ada"),
  );
  if (secondDm?.kind !== "dm") throw new Error("Leo cannot open the DM.");
  {
    await using leoScreen = await render(
      <DmPrivacy showAgentReaders channel={secondDm} login="leo" title="ada, kim" />,
    );
    await expect
      .element(leoScreen.getByText("ada's agents can read this conversation."))
      .toBeVisible();
  }
  const dm = screen.getByRole("textbox", { name: "Direct message" });
  await dm.fill("Can we review the release together?");
  await screen.getByRole("button", { name: "Send message" }).click();
  await expect
    .element(screen.getByRole("article").filter({ hasText: "Can we review the release together?" }))
    .toBeVisible();
  await proof("group-dm");
  await startDm(/leo\/reviewer/);
  await expect
    .element(screen.getByText("Questions only. This agent takes instructions from leo."))
    .toBeVisible();
  await screen.getByRole("textbox", { name: "Direct message" }).fill("Which checks passed?");
  await screen.getByRole("button", { name: "Send message" }).click();
  await expect.element(screen.getByText("Which checks passed?")).toBeVisible();
  await proof("agent-dm");
  await act(() => useWorkspacesStore.setState({ activeId: null }));
  await expect.element(screen.getByRole("button", { name: /^All chats/ })).not.toBeInTheDocument();
});

it("archives a channel after a confirm step and restores it from the settings sheet", async () => {
  await using resources = new AsyncDisposableStack();
  const { router, rpc, show } = await setupChannel(resources, "membership");
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await show(["chat"]);
  const row = screen.getByRole("button", { name: /^platform\b/ });
  await row.click();
  await screen.getByRole("button", { name: "Channel settings" }).click();
  const sheet = page.getByRole("dialog", { name: "#platform settings" });
  await sheet.getByRole("button", { name: "Archive channel" }).click();
  const confirm = sheet.getByRole("group", { name: "Archive #platform" });
  await expect.element(confirm).toBeVisible();
  await proof("archive-confirm");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  expect(rpc.mock.calls.filter(([, action]) => action.kind === "settings")).toHaveLength(0);
  await sheet.getByRole("button", { name: "Archive channel" }).click();
  await sheet.getByRole("button", { name: "Confirm archive" }).click();
  await expect.element(screen.getByText("This channel is archived.")).toBeVisible();
  expect(rpc).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ kind: "settings", patch: { archived: true } }),
  );
  // An archived pin leaves the sidebar and keeps its pin.
  const pins = screen.getByRole("list", { name: "Pinned chats" });
  await expect.element(pins).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Channel settings" }).click();
  await sheet.getByRole("button", { name: "Unarchive channel" }).click();
  await expect.element(screen.getByRole("textbox", { name: "Channel message" })).toBeVisible();
  await expect.element(pins.getByRole("button", { name: /^platform\b/ })).toBeVisible();
});

it("hides Archive channel from non-managers and explains why a default channel keeps it off", async () => {
  const { ArchiveChannel } = await import("./ArchiveChannel");
  const channel = {
    id: "c_x",
    kind: "channel",
    name: "x",
    archived: false,
    me: { can: { manage: false } },
  } as unknown as Parameters<typeof ArchiveChannel>[0]["channel"];
  const target = { environmentId: EnvironmentId.make("local"), relayOrigin: "https://chat.test" };
  const managed = { ...channel, me: { ...channel.me, can: { ...channel.me.can, manage: true } } };
  {
    await using screen = await render(
      <ArchiveChannel target={target} channel={channel} done={() => {}} />,
    );
    expect(screen.getByRole("button").elements()).toHaveLength(0);
  }
  await using screen = await render(
    <ArchiveChannel
      target={target}
      channel={{ ...managed, defaultChannel: true }}
      done={() => {}}
    />,
  );
  const button = screen.getByRole("button", { name: "Archive channel" });
  await expect.element(button).toBeDisabled();
  await expect.element(button).toHaveAccessibleDescription(/default channel.*cannot be archived/);
});

const syntheticDraft = () => ["fixture", "0000"].join("-");

async function openSecretScanComposer(resources: AsyncDisposableStack, size: null | undefined) {
  const { router, rpc, show } = await setupChannel(resources, "messages", size);
  const send = rpc.getMockImplementation()!;
  rpc.mockImplementation(async (target, action) => {
    if (action.kind === "post" && action.text === syntheticDraft())
      throw Object.assign(new Error("Relay refused the content."), { code: "secret_detected" });
    return send(target, action);
  });
  const screen = await render(<RouterProvider router={router} />, { router: false });
  resources.use(screen);
  await show(["chat"]);
  await screen.getByRole("button", { name: /^platform\b/ }).click();
  const input = screen.getByRole("textbox", { name: "Channel message" });
  await expect.element(input).toBeVisible();
  return { screen, input, rpc };
}

it("keeps a refused draft editable and shows only the plain refusal", async () => {
  await using resources = new AsyncDisposableStack();
  const { screen, input, rpc } = await openSecretScanComposer(resources, undefined);
  const draft = syntheticDraft();
  await input.fill(draft);
  await screen.getByRole("button", { name: "Send message" }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent(CHAT_SECRET_NOTICE);
  expect(screen.getByRole("alert").element().textContent).not.toContain(draft);
  await expect.element(input).toHaveValue(draft);
  await expect.element(input).toBeEnabled();
  expect(rpc.mock.calls.filter(([, action]) => action.kind === "post")).toHaveLength(1);
  await input.fill("The draft is safe to send.");
  await screen.getByRole("button", { name: "Send message" }).click();
  await expect.element(screen.getByText("The draft is safe to send.")).toBeVisible();
  await expect.element(input).toHaveValue("");
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});

it("starts a fresh send after a definitive refusal or an edit away and back", async () => {
  await using resources = new AsyncDisposableStack();
  const { screen, input, rpc } = await openSecretScanComposer(resources, undefined);
  const draft = syntheticDraft();
  const send = screen.getByRole("button", { name: "Send message" });
  const keys = () =>
    rpc.mock.calls.flatMap(([, action]) => (action.kind === "post" ? [action.key] : []));
  await input.fill(draft);
  await send.click();
  await expect.element(send).toBeEnabled();
  await send.click();
  await expect.element(send).toBeEnabled();
  expect(keys()).toHaveLength(2);
  expect(new Set(keys()).size).toBe(2);

  const run = rpc.getMockImplementation()!;
  rpc.mockImplementation(async (target, action) => {
    if (action.kind === "post") throw new Error("Cannot reach this machine.");
    return run(target, action);
  });
  await send.click();
  await expect.element(send).toBeEnabled();
  await send.click();
  await expect.element(send).toBeEnabled();
  expect(keys()[3]).toBe(keys()[2]);
  await input.fill("Different draft");
  await input.fill(draft);
  await send.click();
  await expect.element(send).toBeEnabled();
  expect(keys()[4]).not.toBe(keys()[3]);
});

// The layout cases stay last: each takes the shared browser storage and gives it back.
forEachViewport("the members panel adds your own agents", async (at) => {
  await using resources = new AsyncDisposableStack();
  const { sheet } = await openMyAgents(resources, null);
  await sheet.getByRole("checkbox", { name: "ada/builder" }).click();
  await sheet.getByRole("checkbox", { name: "ada/release-notes-writer" }).click();
  const add = sheet.getByRole("button", { name: "Add 2 agents" });
  await expect.element(add).toBeEnabled();
  const panel = sheet.element();
  const boxes = sheet.getByRole("checkbox").elements();
  await vi.waitFor(() => {
    expectNoPageScroll();
    expectInside(panel, windowRect(), "the members panel");
    expectNoOverlap({ ...numbered("checkbox", boxes), "the Add button": add.element() });
  });
  expectClickable(add.element(), "the Add button");
  for (const [index, box] of boxes.entries()) expectClickable(box, "checkbox " + index);
  expectReadableLines(panel, "the members panel");
  await at.screenshot();
});

forEachViewport("the members panel once all your agents are in", async (at) => {
  await using resources = new AsyncDisposableStack();
  const { sheet } = await openMyAgents(resources, null);
  for (const name of ["ada/builder", "ada/release-notes-writer", "ada/claude-9f3c2ab1"])
    await sheet.getByRole("checkbox", { name }).click();
  await sheet.getByRole("button", { name: "Add 3 agents" }).click();
  await expect.element(sheet.getByText("Add my agents")).not.toBeInTheDocument();
  const last = sheet.getByText("ada/claude-9f3c2ab1 Agent of ada");
  await expect.element(last).toBeVisible();
  const panel = sheet.element();
  await vi.waitFor(() => {
    expectNoPageScroll();
    expectInside(panel, windowRect(), "the members panel");
  });
  expectUnclipped(last.element(), "the last added agent");
  await at.screenshot();
});

forEachViewport("the chat composer before a refusal", async (at) => {
  await using resources = new AsyncDisposableStack();
  await openSecretScanComposer(resources, null);
  await at.screenshot();
});

forEachViewport("the secret refusal fits beside the composer", async (at) => {
  await using resources = new AsyncDisposableStack();
  const { screen, input } = await openSecretScanComposer(resources, null);
  await input.fill(syntheticDraft());
  await screen.getByRole("button", { name: "Send message" }).click();
  const alert = screen.getByRole("alert");
  await expect.element(alert).toHaveTextContent(CHAT_SECRET_NOTICE);
  await vi.waitFor(() => {
    expectNoPageScroll();
    expectInside(alert.element(), windowRect(), "the secret notice");
    expectNoOverlap({ notice: alert.element(), composer: input.element() });
  });
  expectClickable(input.element(), "the draft");
  await at.screenshot();
});

/** The lane in a rendered channel, opened from the sidebar. */
async function openLaneChannel(
  resources: AsyncDisposableStack,
  size: { width: number; height: number } | null,
) {
  briefs.saved = [];
  briefs.refuse = "";
  briefs.writes = [];
  recipeStore.items = [];
  recipeStore.runs = [];
  recipeStore.saves = [];
  recipeStore.decisions = [];
  recipeStore.person = true;
  recipeStore.started = undefined;
  recipeStore.proposed = undefined;
  const setup = await setupChannel(resources, "lane", size);
  const screen = await render(<RouterProvider router={setup.router} />, { router: false });
  resources.use(screen);
  await setup.show(["chat"]);
  await screen.getByRole("button", { name: /^platform\b/ }).click();
  await expect.element(screen.getByRole("textbox", { name: "Channel message" })).toBeVisible();
  const channels = await setup.asLeo({ kind: "list" });
  if (!channels.ok) throw new Error(channels.message);
  const platform = decodeConversations(channels.value).items.find(
    (c) => c.kind === "channel" && c.name === "platform",
  )!;
  return { ...setup, screen, channelId: platform.id };
}

forEachViewport(
  "the agents lane sits beside the channel, or behind a People | Agents switch",
  async (at) => {
    await using resources = new AsyncDisposableStack();
    const { screen } = await openLaneChannel(resources, null);
    const find = (selector: string) => screen.container.querySelector(selector)!;
    const lane = screen.getByRole("complementary", { name: "Agents lane" });
    if (at.width >= 1180) {
      // A side chat: its own header, the subscribed agents with their descriptions, its own composer.
      await expect.element(lane).toBeVisible();
      await expect
        .element(screen.getByText("Reviews pull requests for the upload service."))
        .toBeVisible();
      await expect.element(screen.getByText(/Review of #214 finished/)).toBeVisible();
      const laneInput = screen.getByRole("textbox", { name: "Agents lane message" });
      await expect.element(laneInput).toBeVisible();
      await vi.waitFor(() => {
        const column = find("[data-chat-column]");
        const aside = find("[data-chat-lane]");
        expectNoOverlap({ "the people column": column, "the agents lane": aside });
        expect(aside.getBoundingClientRect().left).toBeGreaterThanOrEqual(
          column.getBoundingClientRect().right - 2,
        );
        expectInside(aside, windowRect(), "the agents lane");
        expectNoPageScroll();
      });
      expectClickable(laneInput.element(), "the lane composer");
      expectUnclipped(find("[data-chat-lane] > [data-chat-composer]"), "the lane composer");
      // The people lane keeps its own composer, and the lane's text is not in its column.
      expect(find("[data-chat-column]").textContent).not.toContain("Review of #214");
    } else {
      // One column with a switch, People first. Agents shows the same lane in that column.
      expect(lane.elements()).toHaveLength(0);
      const group = screen.getByRole("group", { name: "Lane" });
      await expect.element(group).toBeVisible();
      await group.getByRole("button", { name: "Agents" }).click();
      await expect.element(lane).toBeVisible();
      await expect.element(screen.getByText(/Review of #214 finished/)).toBeVisible();
      await vi.waitFor(() => {
        expectInside(find("[data-chat-lane]"), windowRect(), "the agents lane");
        expectNoPageScroll();
      });
      // The narrow case shows the lane as it will be used: the Agents side of the switch.
      await at.screenshot();
      await group.getByRole("button", { name: /People/ }).click();
      await expect.element(screen.getByRole("textbox", { name: "Channel message" })).toBeVisible();
    }
    if (at.width >= 1180) await at.screenshot();
  },
);

it("collapses the lane to a slim tab and keeps that on this device", async () => {
  await using resources = new AsyncDisposableStack();
  const { screen } = await openLaneChannel(resources, { width: 1440, height: 900 });
  const lane = screen.getByRole("complementary", { name: "Agents lane" });
  await expect.element(lane).toBeVisible();
  await screen.getByRole("button", { name: "Collapse the agents lane to a tab" }).click();
  expect(lane.elements()).toHaveLength(0);
  const tab = screen.getByRole("button", { name: "Show the agents lane" });
  await expect.element(tab).toBeVisible();
  expect(JSON.parse(localStorage.getItem("banneret:agent-lane-layout") ?? "{}")).toMatchObject({
    collapsed: true,
  });
  await tab.click();
  await expect.element(lane).toBeVisible();
  expect(JSON.parse(localStorage.getItem("banneret:agent-lane-layout") ?? "{}")).toMatchObject({
    collapsed: false,
  });
});

it("resizes the split by the keyboard within its limits", async () => {
  await using resources = new AsyncDisposableStack();
  const { screen } = await openLaneChannel(resources, { width: 1440, height: 900 });
  const handle = screen.getByRole("separator", { name: "Resize the agents lane" });
  await expect.element(handle).toBeVisible();
  const lane = screen.container.querySelector("[data-chat-lane]")!;
  const before = lane.getBoundingClientRect().width;
  handle.element().focus();
  await userEvent.keyboard("{ArrowLeft}");
  await vi.waitFor(() => expect(lane.getBoundingClientRect().width).toBeGreaterThan(before));
  for (let i = 0; i < 14; i++) await userEvent.keyboard("{ArrowRight}");
  await vi.waitFor(() => expect(lane.getBoundingClientRect().width).toBeCloseTo(320, -1));
});

it("subscribes one of my agents with a public description and a private brief, kept apart", async () => {
  await using resources = new AsyncDisposableStack();
  const { screen, rpc, asLeo, channelId } = await openLaneChannel(resources, {
    width: 1440,
    height: 900,
  });
  const description = "Ada's builder: runs the upload tests when asked here.";
  const secretWords = "Only run tests for the upload service. Never merge.";
  await screen.getByRole("button", { name: "Subscribe my agent" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Others see this")).toBeVisible();
  await expect.element(dialog.getByText("Only this agent sees it")).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: "Confirm and subscribe" }))
    .toBeDisabled();
  await dialog.getByRole("combobox", { name: "Agent" }).selectOptions("h_ada_builder");
  await dialog.getByRole("textbox", { name: "Public description" }).fill(description);
  await dialog.getByRole("textbox", { name: "Private brief" }).fill(secretWords);
  await proof("agent-lane-subscribe");
  await dialog.getByRole("button", { name: "Confirm and subscribe" }).click();
  await vi.waitFor(() =>
    expect(rpc).toHaveBeenCalledWith(expect.anything(), {
      kind: "subscribeLane",
      id: channelId,
      agent: "h_ada_builder",
      lane: { agentLane: true, description },
    }),
  );
  await expect.element(screen.getByText(description)).toBeVisible();
  expect(briefs.saved).toEqual([
    { conversationId: channelId, handleId: "h_ada_builder", brief: secretWords },
  ]);
  // The brief is Ada's and stays on her machine: the relay and Leo, who share the channel, never get it.
  const roster = JSON.stringify((await asLeo({ kind: "members", id: channelId })) as unknown);
  expect(roster).toContain(description);
  expect(roster).not.toContain("Never merge");
  const messages = JSON.stringify(
    (await asLeo({ kind: "messages", id: channelId, lane: "all" })) as unknown,
  );
  expect(messages).not.toContain("Never merge");
  // Her own row has the brief, behind a disclosure; Leo's agent shows its description and no brief.
  const inLane = screen.getByRole("complementary", { name: "Agents lane" });
  const mine = inLane.getByRole("listitem").filter({ hasText: "builder" });
  await expect.element(mine.getByText("Yours")).toBeVisible();
  await mine.getByText("Your private brief").click();
  await expect.element(mine.getByText(secretWords)).toBeVisible();
  await proof("agent-lane-subscribed");
  const others = inLane.getByRole("listitem").filter({ hasText: "reviewer" });
  await expect
    .element(others.getByText("Reviews pull requests for the upload service."))
    .toBeVisible();
  expect(others.getByText("Your private brief").elements()).toHaveLength(0);
  // Unsubscribing takes the brief with it.
  await mine.getByRole("button", { name: "Unsubscribe" }).click();
  await vi.waitFor(() => expect(briefs.saved).toEqual([]));
});

it("offers only the agents of this machine for subscribing", async () => {
  await using resources = new AsyncDisposableStack();
  const { screen } = await openLaneChannel(resources, { width: 1440, height: 900 });
  const env = EnvironmentId.make("local");
  const here = useEnrolmentStore
    .getState()
    .views[env]!.find((v) => v.relayOrigin === "https://chat.test")!;
  // The same person on another machine: the agents they own there are not this Hub's to wake or brief.
  storeEnrolmentView(env, { ...here, machineId: "m_another_machine" });
  await screen.getByRole("button", { name: "Subscribe my agent" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Others see this")).toBeVisible();
  expect(dialog.getByRole("option").elements()).toHaveLength(0);
  await expect
    .element(dialog.getByRole("button", { name: "Confirm and subscribe" }))
    .toBeDisabled();
});

it("keeps a brief the Hub refuses from subscribing the agent", async () => {
  await using resources = new AsyncDisposableStack();
  const { screen, rpc } = await openLaneChannel(resources, { width: 1440, height: 900 });
  briefs.refuse = "This brief looks like it contains a secret. It was not saved.";
  await screen.getByRole("button", { name: "Subscribe my agent" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Agent" }).selectOptions("h_ada_builder");
  await dialog.getByRole("textbox", { name: "Public description" }).fill("Runs the upload tests.");
  await dialog.getByRole("textbox", { name: "Private brief" }).fill("A refused brief.");
  await dialog.getByRole("button", { name: "Confirm and subscribe" }).click();
  await expect.element(dialog.getByText(/was not saved, so nothing was subscribed/)).toBeVisible();
  expect(rpc.mock.calls.filter(([, action]) => action.kind === "subscribeLane")).toEqual([]);
  expect(briefs.writes).toEqual([]);
  expect(briefs.saved).toEqual([]);
  // Nothing was subscribed: the lane lists no builder, and the dialog is still there to fix the brief.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const inLane = screen.getByRole("complementary", { name: "Agents lane" });
  expect(inLane.getByRole("listitem").filter({ hasText: "builder" }).elements()).toHaveLength(0);
});

it("puts the brief back when subscribing fails", async () => {
  await using resources = new AsyncDisposableStack();
  const { screen, rpc } = await openLaneChannel(resources, { width: 1440, height: 900 });
  const run = rpc.getMockImplementation()!;
  rpc.mockImplementation(async (target, action) => {
    if (action.kind === "subscribeLane") throw new Error("Cannot reach this machine.");
    return run(target, action);
  });
  await screen.getByRole("button", { name: "Subscribe my agent" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Agent" }).selectOptions("h_ada_builder");
  await dialog.getByRole("textbox", { name: "Public description" }).fill("Runs the upload tests.");
  await dialog.getByRole("textbox", { name: "Private brief" }).fill("Never merge.");
  await dialog.getByRole("button", { name: "Confirm and subscribe" }).click();
  await expect.element(dialog.getByText("Cannot reach this machine.")).toBeVisible();
  // The brief was kept first, then taken off again: nothing of it is left for an agent that is not subscribed.
  expect(briefs.writes).toEqual(["Never merge.", ""]);
  expect(briefs.saved).toEqual([]);
  expect(rpc.mock.calls.filter(([, action]) => action.kind === "subscribeLane")).toHaveLength(1);
});

forEachViewport("recipe form keeps its model and context fields in the dialog", async (at) => {
  await using resources = new AsyncDisposableStack();
  const savedOrchestrators = useOrchestrators.getState().byRelay;
  resources.defer(() => useOrchestrators.setState({ byRelay: savedOrchestrators }));
  const target = { environmentId: EnvironmentId.make("local"), relayOrigin: "https://chat.test" };
  useOrchestrators.setState({
    byRelay: { [relayKey(target)]: { main: ThreadId.make("orch-main"), projects: {} } },
  });
  const { screen } = await openLaneChannel(resources, null);
  if (at.width < 1180)
    await screen
      .getByRole("group", { name: "Lane" })
      .getByRole("button", { name: "Agents" })
      .click();
  await screen.getByRole("button", { name: "Add a recipe" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("combobox", { name: "Model" })).toHaveValue("");
  await expect.element(dialog.getByRole("checkbox", { name: "This chat" })).toBeChecked();
  await expect.element(dialog.getByRole("textbox", { name: /Files/ })).toBeInTheDocument();
  await expect.element(dialog.getByRole("combobox", { name: "Report to" })).toHaveValue("");
  const warning = dialog.getByText(
    /Anyone who can wake this recipe can ask it to repeat what it reads from memory, skills, or files.*Post right away.*posts its reply/,
  );
  await expect.element(warning).toBeVisible();
  warning.element().scrollIntoView({ block: "center" });
  expectInside(warning.element(), dialog.element().getBoundingClientRect(), "the recipe warning");
  expectInside(dialog.element(), windowRect(), "the recipe dialog");
  expectNoPageScroll();
  await dialog.getByRole("radio", { name: "Keep for the orchestrator's approval" }).click();
  const approver = dialog.getByRole("combobox", { name: "Approving orchestrator" });
  await approver.selectOptions("main");
  await expect.element(approver).toHaveValue("main");
  approver.element().scrollIntoView({ block: "center" });
  expectInside(
    approver.element(),
    dialog.element().getBoundingClientRect(),
    "the approving orchestrator",
  );
  await at.screenshot();
});

it("adds a recipe to the lane, shows only its description to others, and lets the owner decide on a kept result", async () => {
  await using resources = new AsyncDisposableStack();
  const { screen, rpc, asLeo, channelId } = await openLaneChannel(resources, {
    width: 1440,
    height: 900,
  });
  const description = "Summarizes export failures when asked here.";
  const instructions = "Read the export logs. Never change a file.";
  vi.mocked(useEnvironmentProviders).mockReturnValue(
    new Map([
      [
        EnvironmentId.make("local"),
        [
          {
            instanceId: "codex-test",
            enabled: true,
            installed: true,
            driver: "codex",
            displayName: "Codex",
            models: [{ slug: "gpt-test", name: "GPT test" }],
          } as never,
        ],
      ],
    ]),
  );

  recipeStore.runs = [
    {
      deliveryId: "d_kept",
      recipeId: "r_export-bot",
      state: "kept",
      conversationId: channelId,
      createdAt: "2026-12-06T12:00:00.000Z",
      reason: "billing",
      draft: "The export hit a bad row for the billing team.",
    },
    {
      deliveryId: "d_done",
      recipeId: "r_export-bot",
      state: "posted",
      conversationId: channelId,
      createdAt: "2026-12-06T11:00:00.000Z",
    },
  ];
  await screen.getByRole("button", { name: "Add a recipe" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Only its runs see them")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Save and subscribe" })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Recipe name" }).fill("export-bot");
  await dialog.getByRole("textbox", { name: "Instructions" }).fill(instructions);
  await dialog
    .getByRole("combobox", { name: "Model" })
    .selectOptions(JSON.stringify(["codex-test", "gpt-test"]));
  await dialog.getByRole("checkbox", { name: "Project" }).click();
  await dialog.getByRole("textbox", { name: /Skills/ }).fill("export-check");
  await dialog.getByRole("textbox", { name: /Files/ }).fill("docs/run.md");
  await dialog.getByRole("textbox", { name: "Public description" }).fill(description);
  await expect.element(dialog.getByRole("radio", { name: "Hold for me" })).toBeChecked();
  await dialog.getByRole("checkbox", { name: "It changes code" }).click();
  await proof("agent-lane-recipe");
  await dialog.getByRole("button", { name: "Save and subscribe" }).click();
  await vi.waitFor(() =>
    expect(rpc).toHaveBeenCalledWith(expect.anything(), {
      kind: "subscribeLane",
      id: channelId,
      agent: "h_recipe_export-bot",
      lane: { agentLane: true, description },
    }),
  );
  expect(recipeStore.saves).toEqual([
    expect.objectContaining({
      name: "export-bot",
      projectId: "project-export",
      model: { instanceId: "codex-test", model: "gpt-test" },
      context: {
        memoryBoxes: ["chat", "project"],
        skills: ["export-check"],
        files: ["docs/run.md"],
      },
      instructions,
      maxConcurrent: 1,
      startWindowMinutes: 15,
      maxPerHour: 6,
      okBeforeRun: true,
      output: { posting: "keep", checkPresets: ["changes_code"], checkText: "" },
    }),
  ]);
  // Another person sees the recipe's description and nothing it knows.
  const roster = JSON.stringify((await asLeo({ kind: "members", id: channelId })) as unknown);
  expect(roster).toContain(description);
  expect(roster).not.toContain("Never change a file");
  expect(roster).not.toContain("project-export");
  const inLane = screen.getByRole("complementary", { name: "Agents lane" });
  const row = inLane.getByRole("listitem").filter({ hasText: "export-bot" });
  await expect.element(row.getByText("Recipe", { exact: true })).toBeVisible();
  await expect.element(row.getByText(description)).toBeVisible();
  // Its kept result waits for the owner: Post and Discard, never automatic.
  await expect
    .element(row.getByText("The export hit a bad row for the billing team."))
    .toBeVisible();
  await proof("agent-lane-recipe-kept");
  await row.getByRole("button", { name: "Post" }).click();
  await vi.waitFor(() => expect(recipeStore.decisions).toEqual([["d_kept", "post"]]));
});

it("keeps a recipe's account list and an override for a requester on this machine", async () => {
  await using resources = new AsyncDisposableStack();
  budgets.saved = [];
  const { screen, rpc, people } = await openLaneChannel(resources, { width: 1440, height: 900 });
  // An auto rule names Leo, so Leo can have an override.
  const leo = people.find((p) => p.login === "leo")!;
  const rule = await commands.companyChat("lane:call", {
    kind: "setDmSettings",
    settings: {
      agentAskPolicyEdit: {
        kind: "rule",
        add: true,
        rule: { from: { person: { id: leo.id, login: "leo" } }, kinds: ["question"] },
      },
    },
  });
  expect(rule.ok).toBe(true);
  await screen.getByRole("button", { name: "Add a recipe" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Recipe name" }).fill("budget-bot");
  await dialog.getByRole("textbox", { name: "Instructions" }).fill("Read only.");
  await dialog.getByRole("textbox", { name: "Public description" }).fill("Reads, within budget.");
  const list = dialog.getByRole("group", { name: "Accounts", exact: true });
  await list
    .getByRole("combobox", { name: "Add an account to Accounts" })
    .selectOptions("codex:a@example.test");
  await list
    .getByRole("combobox", { name: "Add an account to Accounts" })
    .selectOptions("claude:b@example.test");
  await list.getByRole("spinbutton", { name: "Limit for Codex (a)" }).fill("40");
  await list.getByRole("button", { name: "Move Claude (b) up" }).click();
  await dialog
    .getByRole("combobox", { name: "Add an override for a requester" })
    .selectOptions("person:" + leo.id);
  const override = dialog.getByRole("region", { name: "Override for leo" });
  await expect.element(override).toBeVisible();
  await override
    .getByRole("combobox", { name: "Add an account to Accounts for leo" })
    .selectOptions("claude:b@example.test");
  await override.getByRole("spinbutton", { name: "Daily cap for leo" }).fill("2");
  await dialog.getByRole("button", { name: "Save and subscribe" }).click();
  await vi.waitFor(() =>
    expect(budgets.saved).toEqual([
      {
        recipeId: "r_budget-bot",
        accounts: [
          { accountKey: "claude:b@example.test", on: true },
          { accountKey: "codex:a@example.test", on: true, underPercent: 40 },
        ],
        overrides: [
          {
            requester: "person:" + leo.id,
            dailyCap: 2,
            accounts: [{ accountKey: "claude:b@example.test", on: true }],
          },
        ],
      },
    ]),
  );
  expect(rpc).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ kind: "subscribeLane" }),
  );
});

it("asks before each run unless a person turns it off, and keeps the hourly cap", async () => {
  await using resources = new AsyncDisposableStack();
  const { screen } = await openLaneChannel(resources, { width: 1440, height: 900 });
  await screen.getByRole("button", { name: "Add a recipe" }).click();
  const dialog = page.getByRole("dialog");
  // On by default.
  await expect.element(dialog.getByRole("checkbox", { name: "OK before each run" })).toBeChecked();
  await dialog.getByRole("textbox", { name: "Recipe name" }).fill("quiet-bot");
  await dialog.getByRole("textbox", { name: "Instructions" }).fill("Read only.");
  await dialog.getByRole("textbox", { name: "Public description" }).fill("Reads quietly.");
  await dialog.getByRole("spinbutton", { name: "Most runs in an hour" }).fill("3");
  await dialog.getByRole("checkbox", { name: "OK before each run" }).click();
  await dialog.getByRole("button", { name: "Save and subscribe" }).click();
  await vi.waitFor(() =>
    expect(recipeStore.saves.at(-1)).toMatchObject({
      name: "quiet-bot",
      maxPerHour: 3,
      okBeforeRun: false,
    }),
  );
});

it("offers no recipe when the relay does not offer them", async () => {
  await using resources = new AsyncDisposableStack();
  briefs.saved = [];
  const setup = await setupChannel(resources, "lane", { width: 1440, height: 900 });
  setup.access.recipes = false;
  const screen = await render(<RouterProvider router={setup.router} />, { router: false });
  resources.use(screen);
  await setup.show(["chat"]);
  await screen.getByRole("button", { name: /^platform\b/ }).click();
  await expect.element(screen.getByRole("button", { name: "Subscribe my agent" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Add a recipe" }).elements()).toHaveLength(0);
});

it("posts to the selected Combined view destination, remembering the last destination", async () => {
  await using resources = new AsyncDisposableStack();
  const destinationKey = "banneret:combined-chat-destination";
  localStorage.removeItem(destinationKey);
  resources.defer(() => localStorage.removeItem(destinationKey));
  const { screen, rpc, channelId } = await openLaneChannel(resources, { width: 1440, height: 900 });
  await screen
    .getByRole("group", { name: "View" })
    .getByRole("button", { name: "Combined" })
    .click();
  await vi.waitFor(() =>
    expect(rpc).toHaveBeenCalledWith(expect.anything(), {
      kind: "laneView",
      id: channelId,
      view: "combined",
    }),
  );
  await vi.waitFor(() => expect(screen.container.querySelector("[data-chat-lane]")).toBeNull(), {
    timeout: 5_000,
  });
  await expect.element(screen.getByText(/Review of #214 finished/)).toBeVisible();
  await vi.waitFor(
    () =>
      expect(
        screen.container.querySelector("[data-chat-agent-post] [data-chat-lane-mark]"),
      ).not.toBeNull(),
    { timeout: 5_000 },
  );
  expect(screen.getByRole("complementary", { name: "Agents lane" }).elements()).toHaveLength(0);
  await proof("agent-lane-combined");
  await expect.element(screen.getByRole("radio", { name: "People", exact: true })).toBeChecked();
  const input = screen.getByRole("textbox", { name: "Channel message" });
  await input.fill("People can read this.");
  await screen.getByRole("button", { name: "Send message" }).click();
  await vi.waitFor(() =>
    expect(rpc).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "post", text: "People can read this." }),
    ),
  );
  const people = rpc.mock.calls.findLast(([, a]) => a.kind === "post")![1];
  expect(people).not.toHaveProperty("lane");
  await screen.getByRole("radio", { name: "Agents lane" }).click();
  await expect.element(screen.getByRole("radio", { name: "Agents lane" })).toBeChecked();
  const laneInput = screen.getByRole("textbox", { name: "Agents lane message" });
  await laneInput.fill("Only agents read this.");
  await screen.getByRole("button", { name: "Send message" }).click();
  await vi.waitFor(() =>
    expect(rpc).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "post", text: "Only agents read this.", lane: "agents" }),
    ),
  );
  await vi.waitFor(() => expect(localStorage.getItem(destinationKey)).toBe("agents"));
  const view = screen.getByRole("group", { name: "View" });
  await view.getByRole("button", { name: "Separate" }).click();
  await expect.element(screen.getByRole("complementary", { name: "Agents lane" })).toBeVisible();
  await view.getByRole("button", { name: "Combined" }).click();
  await expect.element(screen.getByRole("radio", { name: "Agents lane" })).toBeChecked();
});

forEachViewport("guided recipe setup returns to the unsaved form", async (at) => {
  await using resources = new AsyncDisposableStack();
  const { screen } = await openLaneChannel(resources, null);
  if (at.width < 1180)
    await screen
      .getByRole("group", { name: "Lane" })
      .getByRole("button", { name: "Agents" })
      .click();
  await screen.getByRole("button", { name: "Add a recipe" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("radio", { name: "Hold for me" })).toBeChecked();
  const guide = dialog.getByRole("button", { name: "Guide me in chat" });
  await expect.element(guide).toBeEnabled();
  expectClickable(guide.element(), "Guide me in chat");
  await at.screenshot("Form entry");
  await dialog.getByRole("textbox", { name: "Recipe name" }).fill("release-check");
  await dialog.getByRole("textbox", { name: "Public description" }).fill("Checks release notes.");
  await guide.click();
  await expect.element(screen.getByText("Only you see this setup chat")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Save and subscribe" }))
    .not.toBeInTheDocument();
  await at.screenshot("Setup chat");
  recipeStore.proposed = { instructions: "Summarize missing release notes." };
  await screen.getByRole("button", { name: "Back to recipe form" }).click();
  await expect
    .element(dialog.getByRole("textbox", { name: "Recipe name" }))
    .toHaveValue("release-check");
  await expect
    .element(dialog.getByRole("textbox", { name: "Public description" }))
    .toHaveValue("Checks release notes.");
  await expect
    .element(dialog.getByRole("textbox", { name: "Instructions" }))
    .toHaveValue("Summarize missing release notes.");
  await expect.element(dialog.getByRole("radio", { name: "Hold for me" })).toBeChecked();
  const save = dialog.getByRole("button", { name: "Save and subscribe" });
  await expect.element(save).toBeEnabled();
  expectClickable(save.element(), "Save and subscribe");
  expect(recipeStore.saves).toEqual([]);
  await at.screenshot();
  await save.click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(recipeStore.saves).toMatchObject([{ name: "release-check", output: { posting: "keep" } }]);
});

it("withholds the recipe setup hand-back from an unverified session", async () => {
  await using resources = new AsyncDisposableStack();
  const { screen, router, channelId } = await openLaneChannel(resources, {
    width: 1440,
    height: 900,
  });
  recipeStore.started = {
    threadId: ThreadId.make("recipe-setup-00000000-0000-4000-8000-000000000001"),
    projectId: "project-export",
    conversationId: channelId,
    form: {
      name: "release-check",
      description: "Looks for missing release notes.",
      instructions: "Summarize omissions.",
    },
  };
  recipeStore.person = false;
  await router.navigate({
    href: "/channels/" + channelId + "?recipeSetup=" + recipeStore.started.threadId,
  });
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("This recipe setup is unavailable.");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(recipeStore.saves).toEqual([]);
});
