import "../../index.css";

import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { useProjects } from "../../state/entities";
import { ArchivedThreadsPanel } from "./ArchivedThreadsPanel";
import { useSettingsScope } from "./SettingsScopeContext";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../lib/archivedThreadsState", { spy: true });
vi.mock("./SettingsScopeContext", { spy: true });
vi.mock(import("../../hooks/useThreadActions"), async (original) => ({
  ...(await original()),
  useThreadActions: (() => ({})) as never,
}));

const environmentId = EnvironmentId.make("desk");
const project = (id: string, workspaceRoot: string, flags = {}) => ({
  id: ProjectId.make(id),
  environmentId,
  title: "No project",
  workspaceRoot,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...flags,
});
const projects = [
  project("home", "/home/ada/.banneret/scratch", { isScratch: true }),
  project("old-home", "/home/ada/.t3/scratch", { legacyScratch: true }),
];
const at = DateTime.makeUnsafe("2026-01-02T00:00:00.000Z");
const thread = (id: string, projectId: string, title: string) => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make(projectId),
  title,
  lineage: { relationshipToParent: null },
  status: "idle",
  latestRunId: null,
  pendingRuntimeRequest: null,
  latestUserMessageAt: null,
  settledAt: null,
  snoozedAt: null,
  snoozedUntil: null,
  deletedAt: null,
  createdAt: at,
  updatedAt: at,
  archivedAt: at,
});

it("puts every No project folder's archived threads under one No project", async () => {
  using stack = new DisposableStack();
  stack.use(vi.mocked(useProjects).mockReturnValue(projects as never));
  stack.use(
    vi.mocked(useSettingsScope).mockReturnValue({
      scope: { kind: "all", environmentIds: [environmentId] },
      groups: [],
      environments: [],
    } as never),
  );
  stack.use(
    vi.mocked(useArchivedThreadSnapshots).mockReturnValue({
      snapshots: [
        {
          environmentId,
          snapshot: {
            projects,
            threads: [
              thread("a", "home", "Plan the garden"),
              thread("b", "old-home", "Sort photos"),
            ],
          },
        },
      ] as never,
      error: null,
      isLoading: false,
      refresh: () => undefined,
    }),
  );

  await using _screen = await render(<ArchivedThreadsPanel />);

  await expect.element(page.getByText("Plan the garden")).toBeVisible();
  await expect.element(page.getByText("Sort photos")).toBeVisible();
  expect(page.getByRole("heading", { name: "No project" }).elements()).toHaveLength(1);
});
