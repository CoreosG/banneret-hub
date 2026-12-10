import { EnvironmentId, ProjectId, ThreadId, type BanneretWorkspace } from "@t3tools/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { Project } from "../types";
import { readWorkspaceScopedProjects } from "./newThreadScope";
import { routerWorkspaceBinding } from "./routerWorkspace";
import { threadsInActiveWorkspace } from "./threadGroupScope";
import { useWorkspaceScopedProjects } from "./useWorkspaceScopedProjects";
import {
  useSidebarDraftWorkspaceFilter,
  useWorkspaceScopedThreads,
  useWorkspaceScopeProjectKeys,
} from "./useWorkspaceScopedThreads";
import { workspaceProjectKey, type WorkspaceBinding } from "./workspaces.logic";
import { BoundWorkspaceContext } from "./workspaceScope";

const state = vi.hoisted(() => ({
  activeId: null as string | null,
  projects: [] as unknown[],
  workspaces: [] as unknown[],
}));

vi.mock("./workspacesStore", () => {
  const snapshot = () => ({ activeId: state.activeId, byEnvironment: {} });
  return {
    useWorkspacesStore: Object.assign(
      (select: (value: ReturnType<typeof snapshot>) => unknown) => select(snapshot()),
      { getState: snapshot },
    ),
    useWorkspaces: () => state.workspaces,
    currentWorkspaces: () => state.workspaces,
  };
});
vi.mock("../state/entities", () => ({
  useProjects: () => state.projects,
  readProjects: () => state.projects,
}));
vi.mock("./scratchOwnership", () => ({
  useScratchOwners: Object.assign(
    (select: (value: { byEnvironment: object }) => unknown) => select({ byEnvironment: {} }),
    { getState: () => ({ byEnvironment: {} }) },
  ),
  scratchDraftOwner: (key: string | null | undefined) =>
    key?.startsWith("owner:") ? key.slice("owner:".length) : undefined,
}));

const environmentId = EnvironmentId.make("local");
const project = (id: string, scratch = false): Project => ({
  id: ProjectId.make(id),
  environmentId,
  title: id,
  workspaceRoot: `/projects/${id}`,
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
  ...(scratch ? { isScratch: true as const } : {}),
});
const acmeProject = project("acme-app");
const globexProject = project("globex-app");
const homeProject = project("home");
const scratchProject = project("scratch", true);

const workspace = (id: string, owned: Project): BanneretWorkspace => ({
  id,
  name: id,
  kind: "solo",
  projectKeys: [workspaceProjectKey(owned)],
  updatedAt: "2026-11-26T10:00:00.000Z",
});

const thread = (id: string, owner: Project) => ({
  environmentId,
  id: ThreadId.make(id),
  projectId: owner.id,
});
const threads = [
  thread("in-acme", acmeProject),
  thread("in-globex", globexProject),
  thread("in-default", homeProject),
];

/** What the sidebar's filters answer in a part of the app bound to `binding`. */
function filtersBoundTo(binding: WorkspaceBinding) {
  let seen:
    | {
        threads: string[];
        projects: string[];
        scope: string[] | null;
        drafts: (draft: { projectId: string; logicalProjectKey?: string }) => boolean;
      }
    | undefined;
  function Probe() {
    const scope = useWorkspaceScopeProjectKeys(null);
    const inWorkspace = useSidebarDraftWorkspaceFilter();
    seen = {
      threads: useWorkspaceScopedThreads(threads).map((entry) => entry.id),
      projects: useWorkspaceScopedProjects(state.projects as Project[]).map((entry) => entry.id),
      scope: scope && [...scope],
      drafts: (draft) => inWorkspace({ environmentId, ...draft }),
    };
    return null;
  }
  renderToStaticMarkup(
    <BoundWorkspaceContext value={binding}>
      <Probe />
    </BoundWorkspaceContext>,
  );
  return seen!;
}

beforeEach(() => {
  state.activeId = "acme";
  state.projects = [acmeProject, globexProject, homeProject, scratchProject];
  state.workspaces = [workspace("acme", acmeProject), workspace("globex", globexProject)];
});

describe("a part of the app bound to a workspace", () => {
  it("lists that workspace's threads and projects, whichever one is active", () => {
    const bound = filtersBoundTo("globex");
    expect(bound.threads).toEqual(["in-globex"]);
    expect(bound.projects).toEqual(["globex-app", "scratch"]);
    expect(bound.scope).toEqual(["local:globex-app", "local:scratch"]);
  });

  it("keeps the other workspaces' drafts out", () => {
    const { drafts } = filtersBoundTo("globex");
    expect(drafts({ projectId: "globex-app" })).toBe(true);
    expect(drafts({ projectId: "acme-app" })).toBe(false);
    expect(drafts({ projectId: "scratch", logicalProjectKey: "owner:globex" })).toBe(true);
    expect(drafts({ projectId: "scratch", logicalProjectKey: "owner:acme" })).toBe(false);
  });

  it("can be bound to Default while a workspace is active", () => {
    const bound = filtersBoundTo(null);
    expect(bound.threads).toEqual(["in-default"]);
    expect(bound.projects).toEqual(["home", "scratch"]);
    expect(bound.drafts({ projectId: "acme-app" })).toBe(false);
  });

  it("offers thread groups from that workspace's threads only", () => {
    expect(threadsInActiveWorkspace(threads, "globex").map((entry) => entry.id)).toEqual([
      "in-globex",
    ]);
  });

  it("scopes New thread outside React the same way", () => {
    expect(readWorkspaceScopedProjects("globex").map((entry) => entry.id)).toEqual([
      "globex-app",
      "scratch",
    ]);
  });
});

describe("the main window, bound to nothing", () => {
  it("follows the active workspace", () => {
    expect(filtersBoundTo(undefined).threads).toEqual(["in-acme"]);
    state.activeId = "globex";
    expect(filtersBoundTo(undefined).threads).toEqual(["in-globex"]);
  });

  it("follows it outside React too, as it stands at the call", () => {
    state.activeId = "globex";
    expect(readWorkspaceScopedProjects(undefined).map((entry) => entry.id)).toEqual([
      "globex-app",
      "scratch",
    ]);
  });
});

describe("routerWorkspaceBinding", () => {
  const router = (context: object) =>
    ({ options: { context } }) as unknown as Parameters<typeof routerWorkspaceBinding>[0];

  it("is the workspace a window's router was made for, Default included", () => {
    expect(routerWorkspaceBinding(router({ banneretWorkspace: "globex" }))).toBe("globex");
    expect(routerWorkspaceBinding(router({ banneretWorkspace: null }))).toBe(null);
  });

  it("is nothing for the main window's router", () => {
    expect(routerWorkspaceBinding(router({}))).toBe(undefined);
  });
});
