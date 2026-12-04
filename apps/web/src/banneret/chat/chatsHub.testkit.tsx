// Banneret Hub: the app shell for the Chats browser tests: T3's own sidebar with its threads, the
// tabs bar and the chat routes, over whatever answers `chatRpc` in the test.
import appCss from "../../index.css?inline";

import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type BanneretFeedState,
  type ChannelAction,
  type RelayMe,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import Sidebar from "../../components/Sidebar";
import { Sidebar as SidebarFrame, SidebarProvider } from "../../components/ui/sidebar";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { makeThreadFixture } from "../../test-fixtures";
import type { Project } from "../../types";
import { storeEnrolmentView } from "../enrolmentStore";
import { feedRpc, useRelayFeedStore } from "../relayFeedStore";
import { TabsFrame } from "../tabs/TabsFrame";
import { useTabsStore } from "../tabs/tabsStore";
import { keepBrowserStorage } from "../test/browserStorage";
import { useScratchOwners } from "../scratchOwnership";
import { useWorkspacesStore } from "../workspacesStore";
import { ChannelPage } from "./ChannelPage";
import { ChatsPage } from "./ChatsPage";
import { chatRpc } from "./client";

const ENVIRONMENT = EnvironmentId.make("local");
export const ORIGIN = "https://chat.test";
const WORKSPACE = "ent-0123456789abcdef";

export const CHAT_FLAGS = [
  "channels",
  "private_channels",
  "threads",
  "channel_access",
  "join_requests",
  "pins",
  "dms",
  "group_dms",
  "agents",
  "agent_dms",
  "others_agents",
  "agent_inbox",
] as const;

export type Person = Pick<
  typeof RelayMe.Type,
  "id" | "login" | "role" | "admission" | "permissions"
>;

export const companyAdmin: Person = {
  id: "p_me",
  login: "ada",
  role: { id: "founder", name: "Founder" },
  admission: "member",
  permissions: [
    "hub.team",
    "hub.pool",
    "channels.seePublic",
    "channels.createPublic",
    "channels.createPrivate",
    "dm.start:anyone",
    "dm.group",
    "agents.dm",
  ],
};

export interface HubOptions {
  readonly me?: Person;
  /** The relay has not told the Hub who the person is yet. */
  readonly meMissing?: boolean;
  readonly flags?: ReadonlyArray<string>;
  readonly feed?: Partial<BanneretFeedState>;
  /** T3's one-line thread rows instead of its two-line cards. */
  readonly compactThreads?: boolean;
  /** Shows "Offer a machine", the longest company list. */
  readonly relayAdmin?: boolean;
  readonly call: (action: ChannelAction) => Promise<unknown>;
  /** Shown on the home route, inside the shell. */
  readonly home?: () => ReactNode;
  /** More pages inside the shell, by path. */
  readonly pages?: Readonly<Record<string, () => ReactNode>>;
}

const THREADS = [
  "Fix flaky relay reconnect test",
  "Draft release notes",
  "Board filters keep resetting",
  "Review: worktree cleanup",
  "Speed up the thread list",
  "Try the new diff viewer",
  "Upgrade build tooling",
  "Notes on onboarding",
  "Investigate memory growth",
  "Rename settings sections",
  "Tidy the palette results",
  "Mobile deep links",
];

export async function mountHub(resources: AsyncDisposableStack, options: HubOptions) {
  // The tabs bar saves a tab for each page shown.
  resources.use(keepBrowserStorage());
  const previous = getClientSettings();
  resources.defer(() => __setClientSettingsForTests(previous));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: options.compactThreads === true,
  });
  useRelayFeedStore.setState({ feeds: {} });
  useTabsStore.setState(useTabsStore.getInitialState());
  const me = options.me ?? companyAdmin;
  useWorkspacesStore.setState({
    activeId: WORKSPACE,
    local: [
      {
        id: WORKSPACE,
        name: "Northwind",
        kind: "enterprise",
        updatedAt: "2026-11-27T00:00:00Z",
        projectKeys: [],
        relay: { origin: ORIGIN, displayName: "Northwind" },
      },
    ],
    byEnvironment: {},
  });
  storeEnrolmentView(ENVIRONMENT, {
    state: "configured",
    workspaceId: WORKSPACE,
    relayOrigin: ORIGIN,
    ...(options.meMissing
      ? {}
      : {
          me: {
            ...me,
            permissions: options.relayAdmin
              ? [...me.permissions, "relay.admin"]
              : [...me.permissions],
          },
        }),
  });
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENVIRONMENT);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([]);
  vi.mocked(useEnvironmentScope).mockReturnValue(options.relayAdmin === true);
  const project: Project = {
    id: ProjectId.make("scratch"),
    environmentId: ENVIRONMENT,
    title: "No project",
    workspaceRoot: "/home/ada/.banneret/scratch",
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
    isScratch: true,
  };
  vi.mocked(useProjects).mockReturnValue([project]);
  const threads = THREADS.map((title, index) => {
    const thread = makeThreadFixture({
      environmentId: ENVIRONMENT,
      id: ThreadId.make("thread-" + index),
      projectId: project.id,
      title,
    });
    // The server annotates each company No-project thread's shell before sending it to the app.
    return { ...thread, source: { ...thread.source, scratchWorkspaceId: WORKSPACE } };
  });
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  // No project threads wait for their machine's ownership map; this one names none of them.
  useScratchOwners.setState({ byEnvironment: { [ENVIRONMENT]: {} } });
  resources.defer(() => useScratchOwners.setState({ byEnvironment: {} }));
  // Answered: a read with no answer would mark this machine unreachable.
  const answered = { joined: true, value: null, fetchedAt: null };
  resources.use(vi.spyOn(feedRpc, "today")).mockResolvedValue(answered);
  resources.use(vi.spyOn(feedRpc, "needs")).mockResolvedValue(answered);
  const subscribed = Promise.withResolvers<void>();
  let publish: ((state: BanneretFeedState) => void) | undefined;
  resources.use(vi.spyOn(feedRpc, "subscribe")).mockImplementation((_, listener) => {
    publish = listener;
    subscribed.resolve();
    return () => {
      if (publish === listener) publish = undefined;
    };
  });
  let revision = 0;
  let overrides: Partial<BanneretFeedState> = options.feed ?? {};
  const emit = () =>
    publish?.({
      sections: ["today", "needs", "board", "map", "feed", "pool", "team", "chat"],
      sectionsKnown: true,
      chatFlags: [...(options.flags ?? CHAT_FLAGS)],
      chatRevision: ++revision,
      revision: 1,
      joined: true,
      live: true,
      since: null,
      needsCount: 5,
      board: null,
      map: null,
      feed: null,
      graveyard: null,
      team: { value: { people: [] }, fetchedAt: null },
      ...overrides,
    } as BanneretFeedState);
  const rpc = resources
    .use(vi.spyOn(chatRpc, "run"))
    .mockImplementation(async (_, action) => options.call(action));
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  resources.defer(() => style.remove());
  const shell = createRootRoute({
    component: () => (
      <SidebarProvider>
        <SidebarFrame side="left" collapsible="offcanvas">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarFrame>
        <TabsFrame />
      </SidebarProvider>
    ),
  });
  const channel = createRoute({
    getParentRoute: () => shell,
    path: "/channels/$channelId",
    component: () => (
      <ChannelPage id={(channel.useParams() as { channelId: string }).channelId} root={undefined} />
    ),
  });
  const router = createRouter({
    routeTree: shell.addChildren([
      channel,
      createRoute({ getParentRoute: () => shell, path: "/chats", component: ChatsPage }),
      ...Object.entries(options.pages ?? {}).map(([path, component]) =>
        createRoute({ getParentRoute: () => shell, path, component }),
      ),
      createRoute({
        getParentRoute: () => shell,
        path: "/",
        component: () => options.home?.() ?? null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const screen = resources.use(await render(<RouterProvider router={router} />, { router: false }));
  await subscribed.promise;
  const publishFeed = (next: Partial<BanneretFeedState> = {}) => {
    overrides = { ...overrides, ...next };
    return act(() => emit());
  };
  await publishFeed();
  return { screen, router, rpc, publishFeed };
}
