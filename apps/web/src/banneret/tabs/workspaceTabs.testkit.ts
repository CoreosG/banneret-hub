// Banneret Hub: saved state in release 0.1.1307's format, for the tests that load it.

/** "Tabs show: Workspaces" with a tab per project, under `banneret.tabs.workspaces.v1`. */
export const PREVIOUS_RELEASE_WORKSPACE_TABS =
  '{"mode":"workspaces","activeKey":"no-project","entries":[{"key":"environment-local:/workspace/render","members":["environment-local:/workspace/render"],"open":true,"pinned":true,"visitedAt":1000,"lastChat":{"href":"/environment-local/thread-tabs","threadRef":{"environmentId":"environment-local","threadId":"thread-tabs"}}},{"key":"no-project","members":["environment-local:/home/none"],"open":true,"pinned":false,"visitedAt":2000,"lastChat":{"href":"/draft/draft-No-project","threadRef":null}}]}';

/** The chats tabs, under `banneret.tabs.v1`. */
export const PREVIOUS_RELEASE_TABS = JSON.stringify({
  tabs: [
    {
      id: "tab-1",
      kind: "thread",
      href: "/env/one",
      workspaceId: null,
      threadRef: { environmentId: "env", threadId: "one" },
      title: "One",
      pinned: true,
      kept: true,
      lastActiveAt: 5,
    },
    {
      id: "tab-2",
      kind: "page",
      href: "/board",
      workspaceId: null,
      threadRef: null,
      title: "Board",
      pinned: false,
      kept: false,
      lastActiveAt: 6,
    },
  ],
  activeId: "tab-2",
  hidden: false,
});
