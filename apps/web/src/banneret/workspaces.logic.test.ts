import {
  EnvironmentId,
  ProjectId,
  type BanneretEnrolmentView,
  type BanneretWorkspace,
  type RepositoryIdentity,
  ThreadId,
  UNASSIGNED_SCRATCH_OWNER,
  mergeBanneretWorkspaces,
  withWorkspaceClaims,
} from "@t3tools/contracts";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import { describe, expect, it } from "vite-plus/test";

import type { Project } from "../types";
import {
  assignProjects,
  homeWorkspacesSettled,
  workspaceSwitchTarget,
  deleteWorkspace,
  enrolledCopies,
  filterProjectsForWorkspace,
  filterThreadsForWorkspace,
  workspaceIdForThread,
  joinedWorkspaces,
  machinesAskingConfirmation,
  notSignedInWorkspaces,
  workspaceScopeProjectKeys,
  projectIdentityKeys,
  newlySharedProjects,
  projectOwnership,
  ownershipIssue,
  sidebarProjectsForWorkspace,
  resolveAllWorkspaces,
  resolveJoinedWorkspaces,
  resolveWorkspaces,
  staleOnEnvironment,
  workspaceIdForProject,
  workspaceProjectKey,
  type EnvironmentWorkspaces,
} from "./workspaces.logic";
import { projectRowText, workspaceWithProjects } from "./WorkspaceProjectPicker";
import { claimNewProject } from "./claimNewProject";
import { useWorkspacesStore } from "./workspacesStore";

function project(
  id: string,
  options: { environment?: string; repo?: string; scratch?: boolean } = {},
): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make(options.environment ?? "local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: options.repo
      ? ({ canonicalKey: options.repo, rootPath: `/projects/${id}` } as RepositoryIdentity)
      : null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
    ...(options.scratch ? { isScratch: true as const } : {}),
  };
}

const workspace = (overrides: Partial<BanneretWorkspace> = {}): BanneretWorkspace => ({
  id: "w1",
  name: "Client",
  kind: "solo",
  projectKeys: [],
  updatedAt: "2026-11-26T10:00:00.000Z",
  ...overrides,
});

describe("resolveJoinedWorkspaces", () => {
  const shared = "repo:shared";
  const joined = workspace({ id: "joined", name: "Joined", projectKeys: [shared] });
  const unjoined = workspace({
    id: "unjoined",
    name: "Unjoined",
    kind: "enterprise",
    relay: { origin: "https://relay.example", displayName: "Company" },
    projectKeys: [shared],
    updatedAt: "2026-11-26T11:00:00.000Z",
  });
  const keysOf = (workspaces: BanneretWorkspace[], id: string) =>
    workspaces.find((entry) => entry.id === id)?.projectKeys;

  it("never lets an entry that is not joined take a project from one that is", () => {
    const enrolments = { local: [] };
    const result = resolveJoinedWorkspaces([[joined, unjoined]], enrolments);
    expect(result.map((entry) => entry.id)).toEqual(["joined"]);
    expect(keysOf(result, "joined")).toEqual([shared]);
    // Resolving over every entry first loses the key to the entry that then drops out.
    expect(
      keysOf(joinedWorkspaces(resolveWorkspaces([joined, unjoined]), enrolments), "joined"),
    ).toEqual([]);
  });

  it("still settles a project claimed by two joined workspaces on the newest", () => {
    const newer = { ...joined, id: "newer", name: "Newer", updatedAt: unjoined.updatedAt };
    const result = resolveJoinedWorkspaces([[joined, newer]], {});
    expect(keysOf(result, "newer")).toEqual([shared]);
    expect(keysOf(result, "joined")).toEqual([]);
  });
});

describe("an Enterprise workspace another machine left", () => {
  const relay = { origin: "https://relay.example", displayName: "Company" };
  const live = workspace({
    id: "company",
    name: "Company",
    kind: "enterprise",
    relay,
    projectKeys: ["path:a:/repo"],
  });
  const tombstone = {
    ...withWorkspaceClaims(live, new Map([["path:a:/repo", true]]), "2026-11-26T12:00:00.000Z"),
    projectKeys: [],
    deleted: true,
  };
  const copies = { a: [live], b: [tombstone] } as unknown as EnvironmentWorkspaces;
  const lists = Object.values(copies);
  const view = (state: string) => ({ workspaceId: "company", state });

  it("stays, with its projects, while a machine that holds it is still joined", () => {
    const result = resolveJoinedWorkspaces(lists, { a: [view("configured")], b: [] }, copies);
    expect(result.map((entry) => [entry.id, entry.projectKeys])).toEqual([
      ["company", ["path:a:/repo"]],
    ]);
  });

  it("goes once no machine that holds it is joined", () => {
    const result = resolveJoinedWorkspaces(lists, { a: [view("none")], b: [] }, copies);
    expect(result).toEqual([]);
  });

  it("never sends the tombstone to a machine that holds it live", () => {
    expect(staleOnEnvironment(lists, [live])).toEqual([]);
    const solo = { ...tombstone, kind: "solo" as const, relay: undefined };
    expect(staleOnEnvironment([[solo]], [{ ...live, kind: "solo", relay: undefined }])).toEqual([
      solo,
    ]);
  });

  it("never sends the claims it released to a machine whose live copy is newer", () => {
    // The merge keeps the newer live copy but takes the tombstone's newer released claim, so a
    // filter on the merged record alone sends this machine a copy with its project removed.
    const newer = withWorkspaceClaims(live, new Map(), "2026-11-26T13:00:00.000Z");
    expect(mergeBanneretWorkspaces([newer], [tombstone])[0]?.projectKeys).toEqual([]);
    expect(staleOnEnvironment([[newer], [tombstone]], [newer])).toEqual([]);
  });

  describe("a joined machine's row newer than the tombstone, its claim older", () => {
    // The joined machine's row was written after the other machine left, its project claim before.
    const claimed = withWorkspaceClaims(
      { ...live, projectKeys: [] },
      new Map([["path:a:/repo", false]]),
      "2026-11-26T08:04:38.000Z",
    );
    const joined = { ...claimed, updatedAt: "2026-11-26T08:11:58.000Z" };
    const left = {
      ...withWorkspaceClaims(joined, new Map([["path:a:/repo", true]]), "2026-11-26T08:10:17.000Z"),
      projectKeys: [],
      deleted: true,
    };
    const views = { a: [view("configured")], b: [] };

    it("never brings the company back on the machine that left", () => {
      expect(staleOnEnvironment([[joined], [left]], [left])).toEqual([]);
    });

    it("keeps the project in the company before the joined machine's enrolments are read", () => {
      const all = { a: [joined], b: [left] } as unknown as EnvironmentWorkspaces;
      for (const enrolments of [{}, { b: [] }]) {
        const result = resolveJoinedWorkspaces(Object.values(all), enrolments, all);
        expect(result.map((entry) => [entry.id, entry.projectKeys])).toEqual([
          ["company", ["path:a:/repo"]],
        ]);
      }
    });

    it("never sends the claims it released to a machine that does not hold the company", () => {
      expect(staleOnEnvironment([[joined], [left]], [])).toEqual([joined]);
    });

    it("keeps the joined machine's project in the company across load orders", () => {
      for (const order of [
        ["a", "b"],
        ["b", "a"],
      ] as const) {
        const copies: Record<string, BanneretWorkspace[]> = { a: [joined], b: [left] };
        for (const id of order) {
          const others = Object.entries(copies).filter(([key]) => key !== id);
          const stale = staleOnEnvironment(
            [copies[id]!, ...others.map(([, copy]) => copy)],
            copies[id]!,
          );
          copies[id] = mergeBanneretWorkspaces(copies[id]!, stale);
        }
        const all = copies as unknown as EnvironmentWorkspaces;
        expect(copies.a![0]?.projectKeys).toEqual(["path:a:/repo"]);
        const result = resolveJoinedWorkspaces(Object.values(all), views, all);
        expect(result.map((entry) => [entry.id, entry.projectKeys])).toEqual([
          ["company", ["path:a:/repo"]],
        ]);
      }
    });
  });
});

describe("a company row already brought back on the machine that left", () => {
  // The tester's files: b left, then a save on a wrote a live row to b that kept the first project
  // released. a keeps both claims.
  const relay = { origin: "https://relay.example", displayName: "Company" };
  const base = workspace({ id: "ent-company", name: "Company", kind: "enterprise", relay });
  const joined = {
    ...withWorkspaceClaims(
      withWorkspaceClaims(base, new Map([["path:a:/first", false]]), "2026-12-12T09:34:31.924Z"),
      new Map([["path:a:/second", false]]),
      "2026-12-12T09:37:04.746Z",
    ),
    updatedAt: "2026-12-12T09:37:04.746Z",
  };
  const revived = withWorkspaceClaims(
    joined,
    new Map([["path:a:/first", true]]),
    "2026-12-12T09:35:43.924Z",
  );
  const all = { a: [joined], b: [revived] } as unknown as EnvironmentWorkspaces;
  const enrolment = (workspaceId: string, state: string) => ({ workspaceId, state });
  const views = {
    a: [enrolment("ent-company", "configured")],
    b: [enrolment("ent-company", "none")],
  };

  it("never counts the copy of a machine not in the company", () => {
    const copies = enrolledCopies(all, views);
    const result = resolveJoinedWorkspaces([[], ...Object.values(copies)], views, copies);
    expect(result.map((entry) => [entry.id, entry.projectKeys])).toEqual([
      ["ent-company", ["path:a:/first", "path:a:/second"]],
    ]);
    expect(staleOnEnvironment(Object.values(copies), [joined])).toEqual([]);
  });

  it("keeps it before enrolments are read, and for a company no machine is in", () => {
    expect(enrolledCopies(all, {})).toEqual(all);
    const nobody = { a: [enrolment("ent-company", "none")], b: [] };
    expect(enrolledCopies(all, nobody)).toEqual(all);
  });
});

describe("resolveAllWorkspaces", () => {
  it("never gives a joined company the claims another machine's tombstone released", () => {
    const relay = { origin: "https://relay.example", displayName: "Company" };
    const claimed = withWorkspaceClaims(
      workspace({ id: "company", kind: "enterprise", relay }),
      new Map([["path:a:/repo", false]]),
      "2026-11-26T08:04:38.000Z",
    );
    const joined = { ...claimed, updatedAt: "2026-11-26T08:11:58.000Z" };
    const left = {
      ...withWorkspaceClaims(joined, new Map([["path:a:/repo", true]]), "2026-11-26T08:10:17.000Z"),
      projectKeys: [],
      deleted: true,
    };
    const all = { a: [joined], b: [left] } as unknown as EnvironmentWorkspaces;
    const views = { a: [{ workspaceId: "company", state: "configured" }], b: [] };
    expect(resolveWorkspaces([joined], [left])[0]?.projectKeys).toEqual([]);
    expect(
      resolveAllWorkspaces(Object.values(all), views, all).map((entry) => entry.projectKeys),
    ).toEqual([["path:a:/repo"]]);
  });
});

describe("resolveWorkspaces", () => {
  it("keeps the newest copy per id across environments, and drops tombstones", () => {
    const older = workspace({ name: "Old" });
    const newer = workspace({ name: "New", updatedAt: "2026-11-26T11:00:00.000Z" });
    const gone = workspace({ id: "w2", deleted: true, updatedAt: "2026-11-26T12:00:00.000Z" });
    const stale = workspace({ id: "w2", name: "Still here" });
    expect(resolveWorkspaces([older, gone], [newer, stale])).toEqual([newer]);
    expect(resolveWorkspaces([newer, stale], [older, gone])).toEqual([newer]);
  });

  it("gives a project claimed twice to the newest workspace", () => {
    const a = workspace({ id: "a", name: "A", projectKeys: ["repo:x", "repo:y"] });
    const b = workspace({
      id: "b",
      name: "B",
      projectKeys: ["repo:y"],
      updatedAt: "2026-11-26T11:00:00.000Z",
    });
    expect(resolveWorkspaces([a, b]).map((entry) => entry.projectKeys)).toEqual([
      ["repo:x"],
      ["repo:y"],
    ]);
  });
  it("keeps the disputed owner when another workspace adds an unrelated claim", () => {
    const shared = "repo:shared";
    const first = workspace({ id: "first", projectKeys: [shared] });
    const second = workspace({
      id: "second",
      projectKeys: [shared],
      updatedAt: "2026-11-26T11:00:00Z",
    });
    const edited = withWorkspaceClaims(
      first,
      new Map([["repo:new", false]]),
      "2026-11-26T12:00:00Z",
    );
    expect(
      resolveWorkspaces([edited, second]).find((entry) => entry.id === second.id)?.projectKeys,
    ).toEqual([shared]);
    const editing = workspace({
      id: "editing",
      projectKeys: [shared],
      updatedAt: second.updatedAt,
    });
    expect(
      assignProjects({
        workspaces: [first, editing],
        workspace: editing,
        projectKeys: [shared, "repo:new"],
        now: edited.updatedAt,
      }).map((entry) => entry.id),
    ).toEqual([editing.id]);
  });
  it("syncs a missing claim when the environment already has the workspace metadata", () => {
    const current = withWorkspaceClaims(
      workspace(),
      new Map([["repo:first", false]]),
      "2026-11-26T14:00:00Z",
    );
    const union = {
      ...withWorkspaceClaims(current, new Map([["repo:second", false]]), "2026-11-26T13:00:00Z"),
      updatedAt: current.updatedAt,
    };
    expect(staleOnEnvironment([[union]], [current])).toEqual([union]);
  });
});

describe("filterThreadsForWorkspace", () => {
  const alpha = project("alpha");
  const beta = project("beta");
  const scratch = project("scratch", { scratch: true });
  const thread = (id: string, projectId: string) => ({
    id,
    environmentId: EnvironmentId.make("local"),
    projectId,
    source: { scratchWorkspaceId: null as string | null | undefined },
  });
  const threads = [
    thread("a", "alpha"),
    thread("b", "beta"),
    thread("s", "scratch"),
    thread("company", "scratch"),
    thread("n", "not-loaded-yet"),
  ];
  const client = workspace({ projectKeys: [workspaceProjectKey(beta)] });

  it("isolates both workspaces inside a shared No project home", () => {
    const ids = (activeId: string | null) =>
      filterThreadsForWorkspace(threads, [alpha, beta, scratch], [client], activeId, {
        local: { [ThreadId.make("company")]: "w1" },
      }).map((entry) => entry.id);
    // "n"'s project has not loaded: it shows in Personal until it does.
    expect(ids(null)).toEqual(["a", "s", "n"]);
    expect(ids("w1")).toEqual(["b", "company"]);
  });

  it("keeps a company thread out of Personal while the workspace copy loads", () => {
    const personal = thread("personal", "scratch");
    const company = { ...thread("company", "scratch"), source: { scratchWorkspaceId: "w1" } };
    expect(filterThreadsForWorkspace([personal, company], [scratch], [], null)).toEqual([personal]);
    expect(
      filterThreadsForWorkspace(
        [personal, company],
        [scratch],
        [],
        null,
        { local: {} },
        { [EnvironmentId.make("local")]: [] },
      ),
    ).toEqual([personal, company]);
  });

  it("keeps a company repo at a scratch-like path in its workspace; the server flag alone decides", () => {
    const repo = { ...project("repo"), workspaceRoot: "/work/company/.t3/scratch" };
    const company = workspace({ projectKeys: [workspaceProjectKey(repo)] });
    const work = thread("work", "repo");
    const ids = (activeId: string | null) =>
      filterThreadsForWorkspace([work], [repo], [company], activeId, { local: {} }).map(
        (entry) => entry.id,
      );
    expect(ids("w1")).toEqual(["work"]);
    expect(ids(null)).toEqual([]);
  });

  it("uses the current scratch owner even while the shell has the old workspace", () => {
    const moved = { ...thread("moved", "scratch"), source: { scratchWorkspaceId: client.id } };
    const movedId = ThreadId.make(moved.id);
    const owners = { local: { [movedId]: "other" } };
    const workspaces = [client, workspace({ id: "other" })];
    expect(filterThreadsForWorkspace([moved], [scratch], workspaces, client.id, owners)).toEqual(
      [],
    );
    expect(filterThreadsForWorkspace([moved], [scratch], workspaces, "other", owners)).toEqual([
      moved,
    ]);
    expect(
      filterThreadsForWorkspace([moved], [scratch], workspaces, null, {
        local: { [movedId]: "personal" },
      }),
    ).toEqual([moved]);
  });

  it("follows whichever of the ownership map and the shell's hint changed last", () => {
    const other = workspace({ id: "other", name: "Other" });
    const workspaces = [client, other];
    const id = ThreadId.make("racing");
    const listed = (hint: string, owner: string) => {
      const racing = { ...thread(id, "scratch"), source: { scratchWorkspaceId: hint } };
      const ids = (activeId: string) =>
        filterThreadsForWorkspace([racing], [scratch], workspaces, activeId, {
          local: { [id]: owner },
        }).length;
      return [ids(client.id), ids(other.id)];
    };
    // Settled in the first workspace: both sources agree.
    expect(listed(client.id, client.id)).toEqual([1, 0]);
    // The project update arrives first: its hint names the second workspace, the cached owner lags.
    expect(listed(other.id, client.id)).toEqual([0, 1]);
    // The ownership map catches up.
    expect(listed(other.id, other.id)).toEqual([0, 1]);
    // A move that only changes the owner sends no new shell: the stale hint loses to the map.
    expect(listed(other.id, client.id)).toEqual([1, 0]);
  });

  it("keeps a thread with a lost owner out of every workspace, whatever the shell's hint says", () => {
    const id = ThreadId.make("lost-owner");
    const lost = { ...thread(id, "scratch"), source: { scratchWorkspaceId: client.id } };
    const owners = { local: { [id]: UNASSIGNED_SCRATCH_OWNER } };
    for (const activeId of [null, client.id])
      expect(filterThreadsForWorkspace([lost], [scratch], [client], activeId, owners)).toEqual([]);
    // A hint that changes afterwards does not release it either.
    const hinted = { ...lost, source: { scratchWorkspaceId: "other" } };
    expect(filterThreadsForWorkspace([hinted], [scratch], [client], client.id, owners)).toEqual([]);
  });

  it("lists a new company thread only in its workspace; an unlisted owner is Personal", () => {
    const owners = { local: {} };
    const company = { ...thread("new", "scratch"), source: { scratchWorkspaceId: client.id } };
    const unknown = { ...thread("unknown", "scratch"), source: {} };
    const personal = thread("personal", "scratch");
    const listed = (activeId: string | null) =>
      filterThreadsForWorkspace(
        [company, unknown, personal],
        [scratch],
        [client],
        activeId,
        owners,
      );
    expect(listed(null)).toEqual([unknown, personal]);
    expect(listed(client.id)).toEqual([company]);
  });

  it("lists a thread whose owner was lost in no workspace, while an unknown owner stays in Personal", () => {
    const lost = thread("lost", "scratch");
    const unknown = { ...thread("unknown", "scratch"), source: {} };
    const owners = { local: { [ThreadId.make("lost")]: "unassigned" } };
    for (const workspaces of [[], [client]])
      for (const activeId of [null, client.id])
        expect(
          filterThreadsForWorkspace([lost, unknown], [scratch], workspaces, activeId, owners).map(
            (entry) => entry.id,
          ),
        ).toEqual(activeId === null || workspaces.length === 0 ? ["unknown"] : []);
    expect(workspaceIdForThread(lost, scratch, [client], owners)).toBeUndefined();
    expect(workspaceIdForThread(unknown, scratch, [client], owners)).toBeNull();
  });

  it("shows a No project thread of no known owner in Personal while its machine's workspaces load", () => {
    const unknown = { ...thread("unknown", "scratch"), source: {} };
    expect(filterThreadsForWorkspace([unknown, threads[0]!], [alpha, scratch], [], null)).toEqual([
      unknown,
      threads[0],
    ]);
  });

  describe("a Mac with deleted workspaces and one Enterprise entry it never joined", () => {
    const local = EnvironmentId.make("local");
    const enterprise = workspace({
      id: "ent-0123456789abcdef",
      name: "Company",
      kind: "enterprise",
      relay: { origin: "https://relay.example", displayName: "Company" },
      projectKeys: ["alpha", "beta", "repo:c", "repo:d", "repo:e", "repo:f"].map((key) =>
        key.startsWith("repo:") ? key : workspaceProjectKey(project(key)),
      ),
    });
    const file = [
      ...Array.from({ length: 8 }, (_, index) =>
        workspace({ id: `solo-${index}`, name: `Old ${index}`, deleted: true }),
      ),
      enterprise,
    ];
    const noProject = (hint: string | null | undefined) => ({
      ...thread(`np-${String(hint)}`, "scratch"),
      source: hint === undefined ? {} : { scratchWorkspaceId: hint },
    });
    const personalNoProject = [noProject(null), noProject(undefined)];
    const cases = [
      { name: "list and ownership loaded", owners: { local: {} }, loaded: { [local]: file } },
      { name: "ownership never arrived", owners: {}, loaded: { [local]: file } },
      { name: "workspace list never answered", owners: { local: {} }, loaded: {} },
      { name: "neither arrived", owners: {}, loaded: {} },
    ];
    it("offers the entry once to sign in or remove, and only after enrolments are read", () => {
      const all = resolveWorkspaces(file);
      expect(notSignedInWorkspaces(all, joinedWorkspaces(all, { [local]: [] }))).toEqual([
        enterprise,
      ]);
      expect(notSignedInWorkspaces(all, joinedWorkspaces(all, {}))).toEqual([]);
    });

    it.each(cases)("shows its own No project threads in Personal: $name", ({ owners, loaded }) => {
      const workspaces = joinedWorkspaces(resolveWorkspaces(file), { [local]: [] });
      expect(workspaces).toEqual([]);
      for (const activeId of [null, enterprise.id, "solo-3"]) {
        expect(
          filterThreadsForWorkspace(
            [...personalNoProject, thread("a", "alpha"), thread("gone", "not-loaded")],
            [alpha, beta, scratch],
            workspaces,
            activeId,
            owners,
            loaded,
          ).map((entry) => entry.id),
        ).toEqual(["np-null", "np-undefined", "a", "gone"]);
      }
    });

    it("still scopes by the entry while it counts, and keeps No project threads visible", () => {
      const workspaces = resolveWorkspaces(file);
      expect(workspaces.map((entry) => entry.id)).toEqual([enterprise.id]);
      const listed = (activeId: string | null, owners = {}, loaded = {}) =>
        filterThreadsForWorkspace(
          [...personalNoProject, thread("a", "alpha"), thread("gone", "not-loaded")],
          [alpha, beta, scratch],
          workspaces,
          activeId,
          owners,
          loaded,
        ).map((entry) => entry.id);
      expect(listed(null)).toEqual(["np-null", "np-undefined", "gone"]);
      expect(listed(null, { local: {} }, { [local]: file })).toEqual([
        "np-null",
        "np-undefined",
        "gone",
      ]);
      expect(listed(enterprise.id)).toEqual(["a"]);
    });

    it("counts the entry once a machine starts a sign-in, or before any enrolment is read", () => {
      const all = resolveWorkspaces(file);
      const view = (state: string) => ({ workspaceId: enterprise.id, state });
      expect(joinedWorkspaces(all, {})).toEqual(all);
      expect(joinedWorkspaces(all, { [local]: [view("none")] })).toEqual([]);
      expect(joinedWorkspaces(all, { [local]: [view("revoked")], other: [] })).toEqual(all);
      expect(joinedWorkspaces(all, { [local]: [], other: [view("configured")] })).toEqual(all);
      // A machine whose copy holds the entry and whose enrolments are not read yet keeps it.
      const remote = EnvironmentId.make("remote");
      const copies = { [local]: file, [remote]: [enterprise] };
      expect(joinedWorkspaces(all, { [local]: [] }, copies)).toEqual(all);
      expect(joinedWorkspaces(all, { [local]: [], [remote]: [] }, copies)).toEqual([]);
      const solo = workspace({ id: "solo" });
      expect(joinedWorkspaces([solo, ...all], { [local]: [] })).toEqual([solo]);
    });
  });

  it("leaves the list untouched without workspaces", () => {
    expect(filterThreadsForWorkspace(threads.slice(0, 2), [alpha, beta], [], null)).toEqual(
      threads.slice(0, 2),
    );
  });
});

describe("workspaceScopeProjectKeys", () => {
  const alpha = project("alpha");
  const beta = project("beta");
  const client = workspace({ projectKeys: [workspaceProjectKey(beta)] });

  it("narrows All projects to the active workspace and keeps a chosen scope", () => {
    const keys = (scope: ReadonlySet<string> | null, activeId: string | null) => {
      const result = workspaceScopeProjectKeys(scope, [alpha, beta], [client], activeId);
      return result === null ? null : [...result];
    };
    expect(keys(null, null)).toEqual(["local:alpha"]);
    expect(keys(null, "w1")).toEqual(["local:beta"]);
    expect(keys(new Set(["local:beta"]), null)).toEqual(["local:beta"]);
    expect(workspaceScopeProjectKeys(null, [alpha, beta], [], null)).toBeNull();
  });
});

describe("filterProjectsForWorkspace", () => {
  const site = project("site", { repo: "github.com/acme/site" });
  const siteRemote = project("site-remote", { environment: "vps", repo: "github.com/acme/site" });
  const notes = project("notes");
  const scratch = project("scratch", { scratch: true });
  const projects = [site, siteRemote, notes, scratch];
  const client = workspace({ projectKeys: [workspaceProjectKey(site)] });

  it.each([
    { label: "no workspaces shows everything", workspaces: [], active: null, shown: projects },
    {
      label: "a workspace shows its repository on every environment, plus scratch",
      workspaces: [client],
      active: "w1",
      shown: [site, siteRemote, scratch],
    },
    {
      label: "Personal shows the rest",
      workspaces: [client],
      active: null,
      shown: [notes, scratch],
    },
    {
      label: "a deleted active workspace falls back to Personal",
      workspaces: [client],
      active: "deleted-id",
      shown: [notes, scratch],
    },
  ])("$label", ({ workspaces, active, shown }) => {
    expect(filterProjectsForWorkspace(projects, workspaces, active)).toEqual(shown);
  });

  it("matches a project by path while its repository identity has not arrived", () => {
    const pathOnly = project("site");
    const byPath = workspace({ projectKeys: [workspaceProjectKey(pathOnly)] });
    expect(filterProjectsForWorkspace([site], [byPath], "w1")).toEqual([site]);
  });
});

describe("assignProjects and deleteWorkspace", () => {
  it("moves projects out of other workspaces and stamps only changed records", () => {
    const a = workspace({ id: "a", projectKeys: ["repo:x", "repo:y"] });
    const b = workspace({ id: "b", projectKeys: [] });
    const c = workspace({ id: "c", projectKeys: ["repo:z"] });
    const now = "2026-11-26T13:00:00.000Z";
    expect(
      assignProjects({ workspaces: [a, b, c], workspace: b, projectKeys: ["repo:y"], now }),
    ).toEqual([
      {
        ...b,
        projectKeys: ["repo:y"],
        updatedAt: now,
        projectClaims: { "repo:y": { updatedAt: now, removed: false } },
      },
      {
        ...a,
        projectKeys: ["repo:x"],
        updatedAt: now,
        projectClaims: {
          "repo:x": { updatedAt: a.updatedAt, removed: false },
          "repo:y": { updatedAt: now, removed: true },
        },
      },
    ]);
    // A project stored by path before its repository identity arrived still moves out of `a`.
    const site = project("site", { repo: "github.com/acme/site" });
    const byPath = workspace({ id: "a", projectKeys: [`path:local:/projects/site`] });
    const [, released] = assignProjects({
      workspaces: [byPath, b],
      workspace: b,
      projectKeys: [workspaceProjectKey(site)],
      claimedKeys: projectIdentityKeys(site),
      now,
    });
    expect(released?.projectKeys).toEqual([]);
    expect(deleteWorkspace(a, [a, c], now)).toMatchObject([
      { ...a, projectKeys: [], deleted: true, updatedAt: now },
    ]);
  });
});

describe("a folder and its repository claimed by two workspaces", () => {
  // Two checkouts of one repository: Solo claims the folder of one, the company the repository.
  const mine = project("mine", { repo: "github.com/example/shared" });
  const theirs = project("theirs", { repo: "github.com/example/shared" });
  const [repoKey, minePath] = projectIdentityKeys(mine) as [string, string];
  const company = (updatedAt = "2026-11-26T10:00:00.000Z") =>
    workspace({
      id: "company",
      name: "Company",
      kind: "enterprise",
      relay: { origin: "https://relay.example", displayName: "Company" },
      projectKeys: [repoKey],
      updatedAt,
    });
  const solo = workspace({
    id: "solo",
    name: "Solo",
    projectKeys: [minePath],
    updatedAt: "2026-11-26T11:00:00.000Z",
  });
  const groups = [{ projectKey: "group", memberProjects: [mine, theirs] } as never];
  const now = "2026-11-26T13:00:00.000Z";
  const owners = (...lists: BanneretWorkspace[][]) => {
    const workspaces = resolveWorkspaces(...lists);
    return [mine, theirs].map((entry) => workspaceIdForProject(entry, workspaces));
  };
  const save = (id: string, changes: [string, boolean][]) => {
    const workspaces = resolveWorkspaces([company(), solo]);
    return workspaceWithProjects({
      workspaces,
      workspace: workspaces.find((entry) => entry.id === id)!,
      groups,
      changes: new Map(changes),
      now,
    });
  };

  it.each(["2026-11-26T10:00:00.000Z", "2026-11-26T12:00:00.000Z"])(
    "gives the folder to its own claimant, whenever the repository was claimed (%s)",
    (claimedAt) => {
      expect(owners([company(claimedAt), solo])).toEqual(["solo", "company"]);
    },
  );

  it("sends a deleted workspace's folder to Default, not to the repository's claimant", () => {
    const workspaces = resolveWorkspaces([company(), solo]);
    const changed = deleteWorkspace(
      workspaces.find((entry) => entry.id === "solo")!,
      workspaces,
      now,
    );
    expect(owners([company(), solo], changed)).toEqual([null, "company"]);
  });

  const theirsPath = projectIdentityKeys(theirs)[1]!;

  it.each([
    ["solo", [minePath]],
    // The folder of the checkout the company shows stays unshared: nobody chose Share.
    ["company", [repoKey]],
  ])("moves nothing when %s saves without a change", (id, keys) => {
    for (const changes of [[], [["group", true]]] as [string, boolean][][]) {
      const changed = save(id, changes);
      expect(changed.map((entry) => entry.id)).toEqual([id]);
      expect(changed[0]?.projectKeys).toEqual(keys);
      expect(owners([company(), solo], changed)).toEqual(["solo", "company"]);
    }
  });

  it("claims the folder a company only shows once its row is chosen to Share", () => {
    const workspaces = resolveWorkspaces([company(), solo]);
    const changed = workspaceWithProjects({
      workspaces,
      workspace: workspaces.find((entry) => entry.id === "company")!,
      groups,
      changes: new Map(),
      shared: new Set(["group"]),
      now,
    });
    expect(changed[0]?.projectKeys).toEqual([theirsPath, repoKey]);
    expect(owners([company(), solo], changed)).toEqual(["solo", "company"]);
  });

  it("does not claim a folder the company released when it saves", () => {
    const released = withWorkspaceClaims(company(), new Map([[theirsPath, true]]), now);
    const workspaces = resolveWorkspaces([released]);
    const changed = workspaceWithProjects({
      workspaces,
      workspace: workspaces[0]!,
      groups,
      changes: new Map(),
      now,
    });
    expect(changed.map((entry) => entry.projectKeys)).toEqual([[repoKey]]);
    expect(owners([released], changed)).toEqual(["company", null]);
  });

  it("releases a fully unticked row's folders and the repository with them", () => {
    expect(owners([company(), solo], save("solo", [["group", false]]))).toEqual([null, "company"]);
    const changed = save("company", [["group", false]]);
    expect(changed.map((entry) => [entry.id, entry.projectKeys])).toEqual([["company", []]]);
    expect(owners([company(), solo], changed)).toEqual(["solo", null]);
  });

  it("keeps the repository while another checkout of it stays ticked", () => {
    const workspaces = resolveWorkspaces([company()]);
    const rows = [mine, theirs].map(
      (member) => ({ projectKey: member.id, memberProjects: [member] }) as never,
    );
    const changed = workspaceWithProjects({
      workspaces,
      workspace: workspaces[0]!,
      groups: rows,
      changes: new Map([[theirs.id, false]]),
      now,
    });
    expect(changed.map((entry) => entry.projectKeys)).toEqual([[repoKey]]);
    expect(owners([company()], changed)).toEqual(["company", null]);
  });

  it("claims the folder of a checkout added in the company that already claims its repository", () => {
    useWorkspacesStore.setState({ local: [company()], byEnvironment: {} });
    expect(claimNewProject("company", mine)).toBe(true);
    expect(useWorkspacesStore.getState().local[0]?.projectKeys).toEqual([minePath, repoKey]);
    useWorkspacesStore.setState({ local: [] });
  });

  it("keeps a checkout added in Default out of the company that claims its repository", () => {
    useWorkspacesStore.setState({ local: [company()], byEnvironment: {} });
    claimNewProject(null, {
      environmentId: theirs.environmentId,
      workspaceRoot: theirs.workspaceRoot,
      remoteUrl: "https://github.com/example/shared.git",
    });
    expect(owners([...useWorkspacesStore.getState().local])).toEqual(["company", null]);
    useWorkspacesStore.setState({ local: [] });
  });
});

describe("one row per checkout", () => {
  const mine = project("mine", { repo: "github.com/example/shared" });
  const theirs = project("theirs", { repo: "github.com/example/shared" });
  const [repoKey, minePath] = projectIdentityKeys(mine) as [string, string];
  const theirsPath = projectIdentityKeys(theirs)[1]!;
  const rows = [mine, theirs].map(
    (member) => ({ projectKey: member.id, memberProjects: [member] }) as never,
  );
  const now = "2026-11-26T13:00:00.000Z";
  const company = workspace({
    id: "company",
    kind: "enterprise",
    relay: { origin: "https://relay.example", displayName: "Company" },
  });
  const tick = (workspaces: BanneretWorkspace[], ...ids: string[]) =>
    workspaceWithProjects({
      workspaces,
      workspace: workspaces.find((entry) => entry.id === "company")!,
      groups: rows,
      changes: new Map(ids.map((id) => [id, true])),
      now,
    });
  const owners = (workspaces: BanneretWorkspace[]) =>
    [mine, theirs].map((entry) => projectOwnership(entry, workspaces)?.id);

  it("shares only the ticked checkout of a repository", () => {
    const changed = tick([company], mine.id);
    expect(changed[0]?.projectKeys).toEqual([minePath]);
    expect(owners(resolveWorkspaces([company], changed))).toEqual(["company", undefined]);
  });

  it("claims the repository once every checkout of it is ticked", () => {
    expect(tick([company], mine.id, theirs.id)[0]?.projectKeys).toEqual([
      minePath,
      theirsPath,
      repoKey,
    ]);
  });

  it("leaves the other checkout in the Solo workspace that held the repository", () => {
    const solo = workspace({ id: "solo", projectKeys: [repoKey] });
    const changed = tick([company, solo], mine.id);
    expect(owners(resolveWorkspaces([company, solo], changed))).toEqual(["company", "solo"]);
  });

  it("names the projects a delete would share without being asked", () => {
    const holdsFolder = { ...company, projectKeys: [theirsPath] };
    const solo = workspace({ id: "solo", projectKeys: [repoKey] });
    const before = resolveWorkspaces([holdsFolder, solo]);
    expect(projectOwnership(theirs, before)).toBeNull();
    const changed = deleteWorkspace(
      before.find((entry) => entry.id === "solo")!,
      before,
      now,
    );
    expect(
      newlySharedProjects([mine, theirs], before, changed).map(({ project }) => project.id),
    ).toEqual([theirs.id]);
  });

  it("distinguishes an unassigned checkout from competing workspace claims", () => {
    const group = { memberProjects: [mine] };
    const repo = { ...company, projectKeys: [repoKey] };
    expect(ownershipIssue(group, [repo])).toBe("folder");
    expect(ownershipIssue(group, [repo, workspace({ id: "solo", projectKeys: [minePath] })])).toBe(
      "conflict",
    );
    expect(ownershipIssue(group, [{ ...repo, projectKeys: [repoKey, minePath] }])).toBeNull();
    expect(ownershipIssue(group, [])).toBeNull();
  });

  it("shows a project of unclear ownership in Default too", () => {
    const workspaces = [
      { ...company, projectKeys: [repoKey] },
      workspace({ id: "solo", projectKeys: [minePath] }),
    ];
    expect(filterProjectsForWorkspace([mine, theirs], workspaces, null)).toEqual([]);
    // The server counts both claims against each checkout, so both can be fixed from Default.
    expect(sidebarProjectsForWorkspace([mine, theirs], workspaces, null)).toEqual([mine, theirs]);
    expect(sidebarProjectsForWorkspace([mine, theirs], workspaces, "company")).toEqual([theirs]);
    expect(sidebarProjectsForWorkspace([mine, theirs], workspaces, "solo")).toEqual([mine]);
  });

  it("says where a row is only when its title or repository is not its own", () => {
    const row = (id: string, title: string, repositoryIdentity: Project["repositoryIdentity"]) =>
      ({
        projectKey: id,
        title,
        workspaceRoot: `/projects/${id}`,
        environmentId: "local",
        repositoryIdentity,
        memberProjects: [{ environmentId: "local", environmentLabel: "Desk" }],
      }) as never;
    const text = projectRowText([
      row("a", "Site", mine.repositoryIdentity),
      row("b", "Site test clone", theirs.repositoryIdentity),
      row("c", "Notes", null),
      row("d", "notes", null),
      row("e", "Tools", null),
    ]);
    expect([...text.values()].map((entry) => entry.where)).toEqual([
      "Desk · /projects/a",
      "Desk · /projects/b",
      "Desk · /projects/c",
      "Desk · /projects/d",
      null,
    ]);
  });
});

describe("workspaceSwitchTarget", () => {
  const company = workspace({ name: "Company" });
  it("only asks to switch when a thread belongs to a different workspace", () => {
    const target = (targetId: string | null, activeId: string | null) =>
      workspaceSwitchTarget({ targetId, activeId, workspaces: [company] });
    expect(target("w1", null)).toEqual({ id: "w1", name: "Company" });
    expect(target(null, "w1")).toEqual({ id: null, name: "Default" });
    expect(target("w1", "w1")).toBeNull();
  });
});

describe("staleOnEnvironment", () => {
  it("lists what an environment lacks or holds older", () => {
    const current = workspace({ updatedAt: "2026-11-26T11:00:00.000Z" });
    const other = workspace({ id: "w2" });
    expect(staleOnEnvironment([[current, other]], [workspace({}), other])).toEqual([current]);
  });
});

describe("sidebar search over No project threads", () => {
  const client = workspace();
  const scratch = (environment: string) => project("scratch", { environment, scratch: true });
  const projects = [scratch("desk"), scratch("laptop")];
  const row = (environment: string, id: string) => ({
    environmentId: EnvironmentId.make(environment),
    id: ThreadId.make(id),
    projectId: ProjectId.make("scratch"),
    archivedAt: null,
    lineage: {
      rootThreadId: ThreadId.make(id),
      parentThreadId: null,
      relationshipToParent: null,
    },
  });
  // Handed off from the desk, where it belongs to the Client workspace, to the laptop.
  const copy = {
    ...row("desk", "copy"),
    source: { scratchWorkspaceId: client.id },
    handoff: {
      handoffId: "h-1",
      state: "departed" as const,
      environmentId: EnvironmentId.make("laptop"),
      label: "Laptop",
      threadId: ThreadId.make("continuation"),
    },
  };
  // The sidebar's order: the workspace's threads, then the list's rules, then what search looks through.
  const searched = (continuationWorkspace: string, activeId: string | null) =>
    filterSearchableThreads(
      filterVisibleThreadListThreads(
        filterThreadsForWorkspace(
          [
            copy,
            {
              ...row("laptop", "continuation"),
              source: { scratchWorkspaceId: continuationWorkspace },
            },
          ],
          projects,
          [client],
          activeId,
        ),
      ),
    ).map((thread) => thread.id);

  it("finds the continuation where the workspace lists it, once", () => {
    expect(searched(client.id, client.id)).toEqual(["continuation"]);
  });

  it("finds the copy left behind in a workspace that does not list the continuation", () => {
    expect(searched("personal", client.id)).toEqual(["copy"]);
    expect(searched("personal", null)).toEqual(["continuation"]);
  });
});

describe("machinesAskingConfirmation", () => {
  const relay = "https://relay.example";
  const linked = EnvironmentId.make("linked");
  const primary = EnvironmentId.make("primary");
  const view = (deviceConfirmation: boolean, relayOrigin = relay) => ({
    relayOrigin,
    state: "configured" as const,
    safeguards: { deviceConfirmation } as NonNullable<BanneretEnrolmentView["safeguards"]>,
  });

  it("keeps all candidates with the primary first", () => {
    const both = { [linked]: [view(true)], [primary]: [view(true)] };
    expect(machinesAskingConfirmation(both, relay, primary)).toEqual([primary, linked]);
    expect(
      machinesAskingConfirmation({ ...both, [primary]: [view(false)] }, relay, primary),
    ).toEqual([linked]);
    expect(machinesAskingConfirmation(both, relay, null)).toEqual([linked, primary]);
  });

  it("is empty without a relay, for another relay and when no confirmation is asked", () => {
    const machines = { [primary]: [view(true, "https://other.example"), view(false)] };
    expect(machinesAskingConfirmation(machines, relay, primary)).toEqual([]);
    expect(machinesAskingConfirmation({ [primary]: [view(true)] }, undefined, primary)).toEqual([]);
  });
});

describe("homeWorkspacesSettled", () => {
  const desk = EnvironmentId.make("desk");
  it("waits while no machine is connected, though the cached thread list already shows", () => {
    expect(homeWorkspacesSettled([], {})).toBe(false);
  });
  it("waits for every connected machine's list, then settles", () => {
    expect(homeWorkspacesSettled([desk], {})).toBe(false);
    expect(homeWorkspacesSettled([desk], { [desk]: [] })).toBe(true);
  });
  it("waits for a linked machine's list while no settled list names the active workspace", () => {
    const linked = EnvironmentId.make("linked");
    const solo = workspace({ id: "solo" });
    expect(homeWorkspacesSettled([desk], { [desk]: [] }, [desk, linked], "solo")).toBe(false);
    expect(homeWorkspacesSettled([desk], { [desk]: [solo] }, [desk, linked], "solo")).toBe(true);
    expect(
      homeWorkspacesSettled(
        [desk, linked],
        { [desk]: [], [linked]: [solo] },
        [desk, linked],
        "solo",
      ),
    ).toBe(true);
    // Once every known machine has answered, a workspace none lists falls back to Default.
    expect(
      homeWorkspacesSettled([desk, linked], { [desk]: [], [linked]: [] }, [desk, linked], "solo"),
    ).toBe(true);
    expect(homeWorkspacesSettled([desk], { [desk]: [] }, [desk, linked], null)).toBe(true);
  });
});
