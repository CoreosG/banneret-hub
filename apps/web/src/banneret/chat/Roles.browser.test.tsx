import {
  CHAT_SECRET_NOTICE,
  EnvironmentId,
  type ChannelAction,
  type PermissionKey,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";
import rolesExample from "../../../../../docs/banneret/relay-v1/examples/roles.json" with { type: "json" };
import { render } from "../../../test/render";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import appCss from "../../index.css?inline";
import { useEnrolmentStore } from "../enrolmentStore";
import "../nativeSelect.css";
import { keepBrowserStorage } from "../test/browserStorage";
import {
  expectClickable,
  expectNoOverlap,
  expectNoPageScroll,
  expectReadableLines,
  expectUnclipped,
  forEachViewport,
  numbered,
} from "../test/viewports";
import { useWorkspacesStore } from "../workspacesStore";
import { chatRpc } from "./client";
import { WorkspaceRoles } from "./Roles";

const { useEnterpriseFeed } = vi.hoisted(() => ({ useEnterpriseFeed: vi.fn() }));
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("../../state/session", async (load) => ({
  ...(await load<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("../useEnterpriseFeed", () => ({ useEnterpriseFeed }));
vi.mock("../../state/environments", async (load) => ({
  ...(await load<typeof import("../../state/environments")>()),
  usePrimaryEnvironmentId: () => "desk",
}));
const namedFlags = [
  ["Channels", "Delete other people’s messages"],
  ["Hub pages", "See health details"],
  ["Hub pages", "See shared usage"],
  ["Relay", "Approve new people"],
  ["Relay", "Manage the pool"],
  ["Relay", "Receive critical alarms"],
  ["Work and people", "Release other people’s leases"],
  ["Work and people", "Approve requests"],
  ["Work and people", "Mark tasks checked"],
] as const;

it("creates an outside role, assigns it, handles role_in_use, then deletes after reassignment", async () => {
  const { people } = await commands.companyChat("roles:start");
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => commands.companyChat("roles:stop"));
  using _rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    const r = await commands.companyChat("roles:call", action);
    if (!r.ok) throw new Error(r.message);
    return r.value;
  });
  const enterprise = {
    target: { environmentId: EnvironmentId.make("desk"), relayOrigin: "https://chat.test" },
    workspace: { id: "demo" },
    enrolment: { me: { permissions: ["relay.admin"] } },
    feed: { sections: ["roles"], team: { value: { people } } },
  };
  vi.mocked(useEnterpriseFeed).mockReturnValue(enterprise);
  await using screen = await render(<WorkspaceRoles />);
  const button = (name: string | RegExp) => screen.getByRole("button", { name });
  await button("Roles").click();
  await button("New role").click();
  const roleId = screen.getByLabelText("Role ID");
  await expect
    .element(screen.getByText(/lowercase letters, numbers and underscores/))
    .toBeVisible();
  await expect.element(roleId).toHaveAccessibleDescription(/No hyphens or spaces/);
  await roleId.fill("release-manager");
  expect((roleId.element() as HTMLInputElement).validity.patternMismatch).toBe(true);
  await roleId.fill("reviewer");
  await screen.getByLabelText("Role name").fill("Reviewer");
  const flag = (group: string, label: string) =>
    screen.getByRole("group", { name: group }).getByRole("checkbox", { name: label });
  for (const [group, label] of namedFlags) {
    await expect.element(flag(group, label)).toBeVisible();
    await expect.element(flag(group, label)).toBeEnabled();
  }
  await flag("Relay", "Manage the pool").click();
  await screen.getByLabelText("For outside collaborators").click();
  await expect.element(screen.getByLabelText("Administer relay")).toBeDisabled();
  for (const [group, label] of namedFlags) {
    await expect.element(flag(group, label)).toBeDisabled();
    await expect.element(flag(group, label)).not.toBeChecked();
  }
  await screen.getByLabelText("Ask other agents").click();
  await button("Save role").click();
  await button("Reviewer (0)").click();
  await expect.element(screen.getByLabelText("Ask other agents")).toBeChecked();
  const member = people.find((p) => p.login === "leo")!;
  await screen.getByLabelText("Assign to person").fill(member.id);
  await button("Assign role").click();
  await expect.element(button("Reviewer (1)")).toBeVisible();
  await button(/^Founder \(/).click();
  const founders = people.filter((p) => p.role.id === "founder").map((p) => p.login);
  expect(founders.length).toBeGreaterThan(1);
  // Every holder by login, and no bare head count.
  await expect.element(screen.getByText(/^Changes apply to /)).toBeVisible();
  expect(screen.getByText(/^Changes apply to /).element().textContent).toBe(
    `Changes apply to ${founders.slice(0, -1).join(", ")} and ${founders.at(-1)}. Channel memberships stay as they are.`,
  );
  await button("Reviewer (1)").click();
  await button("Delete role").click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Move members before removing this role.");
  await expect.element(button("Reviewer (1)")).toBeVisible();
  await button(/^Staff \(/).click();
  await screen.getByLabelText("Assign to person").fill(member.id);
  await button("Assign role").click();
  await button("Reviewer (0)").click();
  await button("Delete role").click();
  await expect.element(button(/^Reviewer \(/)).not.toBeInTheDocument();
});

const role = (permissions: Record<string, unknown> = {}, safeguards?: unknown) => ({
  id: "helper",
  name: "Helper",
  forOutside: false,
  permissions,
  ...(safeguards !== undefined && { safeguards }),
  memberCount: 0,
});

const exampleCatalog: readonly PermissionKey[] = rolesExample.catalog.filter(
  ({ id }) => !id.startsWith("persona."),
);

/** A relay that lists one role, with the given catalog or none, and records what is saved. */
function mockedRelay({
  catalog = exampleCatalog,
  permissions,
  safeguards,
}: {
  catalog?: readonly PermissionKey[] | null;
  permissions?: Parameters<typeof role>[0];
  safeguards?: unknown;
} = {}) {
  const saved: Extract<ChannelAction, { kind: "roles" }>["action"][] = [];
  const spy = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    if (action.kind !== "roles") return {};
    if (action.action.op !== "list") saved.push(action.action);
    return { items: [role(permissions, safeguards)], ...(catalog && { catalog }) };
  });
  return { saved, [Symbol.dispose]: () => spy.mockRestore() };
}

const enterpriseFor = (workspaceId: string, permissions = ["relay.admin"]) => ({
  target: { environmentId: EnvironmentId.make("desk"), relayOrigin: "https://chat.test" },
  workspace: { id: workspaceId },
  enrolment: { me: { permissions } },
  feed: { sections: ["roles"], team: { value: { people: [] } } },
});

async function openEditor(screen: Awaited<ReturnType<typeof render>>) {
  await screen.getByRole("button", { name: "Roles", exact: true }).click();
  await expect.element(screen.getByLabelText("Role name")).toHaveValue("Helper");
}

it("keeps the role name editable after a secret refusal", async () => {
  using _rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    if (action.kind === "roles" && action.action.op === "list") {
      return { items: [role()], catalog: exampleCatalog };
    }
    throw new Error(CHAT_SECRET_NOTICE);
  });
  vi.mocked(useEnterpriseFeed).mockReturnValue(enterpriseFor("w"));
  await using screen = await render(<WorkspaceRoles />);
  await openEditor(screen);
  const name = screen.getByLabelText("Role name");
  await name.fill("fixture-0000");
  await screen.getByRole("button", { name: "Save role" }).click();
  await expect.element(screen.getByText(CHAT_SECRET_NOTICE)).toBeVisible();
  await expect.element(name).toHaveValue("fixture-0000");
  await expect.element(name).toBeEnabled();
});

/** The permission controls by the words next to them, and whether each is disabled. */
const permissionControls = (container: Element) =>
  [...container.querySelectorAll("fieldset fieldset label")].map((label) => {
    const control = label.querySelector("input, select")!;
    const words = [...label.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join("")
      .trim();
    return { words, disabled: control.matches(":disabled") };
  });

const groupNames = (container: Element) =>
  [...container.querySelectorAll("fieldset fieldset legend")].map((node) => node.textContent);

it("builds its controls from the relay's catalog, including keys this Hub never listed", async () => {
  const catalog: PermissionKey[] = [
    {
      id: "tasks.archive",
      type: "flag",
      label: "Archive tasks",
      group: "Tasks",
      outsideAllowed: false,
    },
    {
      id: "tasks.scope",
      type: "choice",
      label: "Task access",
      group: "Tasks",
      outsideAllowed: true,
      values: [{ value: "own_tasks", label: "Own tasks" }],
    },
    {
      id: "tasks.boards",
      type: "boards",
      label: "Task boards",
      group: "Tasks",
      outsideAllowed: true,
    },
    {
      id: "tasks.later",
      type: "number",
      label: "Task limit",
      group: "Limits",
      outsideAllowed: true,
    },
  ];
  using relay = mockedRelay({
    catalog,
    permissions: { "tasks.later": "5", "unlisted.key": true, "tasks.boards": [] },
  });
  vi.mocked(useEnterpriseFeed).mockReturnValue(enterpriseFor("w"));
  await using screen = await render(<WorkspaceRoles />);
  await openEditor(screen);
  expect(permissionControls(screen.container).map((control) => control.words)).toEqual([
    "Archive tasks",
    "Task access",
    "Task boards",
  ]);
  // A type this Hub does not know gets no control, and its group no empty heading.
  expect(groupNames(screen.container)).toEqual(["Tasks"]);
  await screen.getByLabelText("Archive tasks").click();
  await screen.getByRole("combobox", { name: /^Task access/ }).selectOptions("Own tasks");
  await screen.getByRole("button", { name: "Save role" }).click();
  await expect.poll(() => relay.saved.length).toBe(1);
  expect(relay.saved[0]).toMatchObject({
    op: "save",
    role: {
      permissions: {
        "tasks.archive": true,
        "tasks.scope": "own_tasks",
        // Untouched, hidden and unlisted keys go back as they were stored.
        "tasks.boards": [],
        "tasks.later": "5",
        "unlisted.key": true,
      },
    },
  });
  await screen.getByRole("textbox", { name: "Task boards" }).fill(" platform, relay ,");
  await screen.getByRole("button", { name: "Save role" }).click();
  await expect.poll(() => relay.saved.length).toBe(2);
  expect(relay.saved[1]).toMatchObject({
    role: { permissions: { "tasks.boards": ["platform", "relay"] } },
  });
});

it("says to update a relay that sends no catalog, and saves permissions as stored", async () => {
  const stored = { "relay.admin": true, "dm.start": "anyone", "scope.boards": ["platform"] };
  using relay = mockedRelay({ catalog: null, permissions: stored });
  vi.mocked(useEnterpriseFeed).mockReturnValue(enterpriseFor("w"));
  await using screen = await render(<WorkspaceRoles />);
  await openEditor(screen);
  await expect
    .element(screen.getByText("This relay doesn't list its permissions; update the relay."))
    .toBeVisible();
  expect(permissionControls(screen.container)).toEqual([]);
  expect(groupNames(screen.container)).toEqual([]);
  // The Hub holds no list of keys an outside role cannot hold, so the relay judges the save.
  await screen.getByLabelText("For outside collaborators").click();
  await screen.getByRole("button", { name: "Save role" }).click();
  await expect.poll(() => relay.saved.length).toBe(1);
  expect(relay.saved[0]).toMatchObject({ role: { forOutside: true } });
  expect(relay.saved[0]).toHaveProperty(["role", "permissions"], stored);
});

it("saves a role without its safeguards, so the relay keeps them", async () => {
  using relay = mockedRelay({ safeguards: { deviceConfirmation: true } });
  vi.mocked(useEnterpriseFeed).mockReturnValue(enterpriseFor("w"));
  await using screen = await render(<WorkspaceRoles />);
  await openEditor(screen);
  await screen.getByLabelText("Role name").fill("Helpers");
  await screen.getByRole("button", { name: "Save role" }).click();
  await expect.poll(() => relay.saved.length).toBe(1);
  expect(relay.saved[0]).toMatchObject({ op: "save", role: { name: "Helpers" } });
  expect(relay.saved[0]).not.toHaveProperty(["role", "safeguards"]);
});

it("offers Ask other agents under Agents, and saves it", async () => {
  using relay = mockedRelay();
  vi.mocked(useEnterpriseFeed).mockReturnValue(enterpriseFor("w"));
  await using screen = await render(<WorkspaceRoles />);
  await openEditor(screen);
  expect(groupNames(screen.container)).toEqual([
    "Channels",
    "Direct messages",
    "Agents",
    "Hub pages",
    "Relay",
    "Work and people",
  ]);
  const ask = screen.getByRole("group", { name: "Agents" }).getByLabelText("Ask other agents");
  await ask.click();
  await screen.getByRole("button", { name: "Save role" }).click();
  await expect.poll(() => relay.saved.length).toBe(1);
  expect(relay.saved[0]).toMatchObject({ role: { permissions: { "agents.ask": true } } });
});

it("disables and clears exactly the keys an outside role cannot hold", async () => {
  using relay = mockedRelay({
    permissions: {
      "relay.admin": true,
      "channels.manageAll": true,
      "leases.takeover": true,
      "agents.ask": true,
    },
  });
  vi.mocked(useEnterpriseFeed).mockReturnValue(enterpriseFor("w"));
  await using screen = await render(<WorkspaceRoles />);
  await openEditor(screen);
  const disabled = () =>
    permissionControls(screen.container).flatMap((c) => (c.disabled ? [c.words] : []));
  expect(disabled()).toEqual([]);
  await screen.getByLabelText("For outside collaborators").click();
  await expect.element(screen.getByLabelText("Administer relay")).toBeDisabled();
  expect(disabled()).toEqual([
    "Manage every channel",
    "Open channels to outsiders",
    "See private channel listings",
    "Delete other people’s messages",
    "See health details",
    "See shared usage",
    "Administer relay",
    "Approve new people",
    "Manage the pool",
    "Receive critical alarms",
    "Release other people’s leases",
    "Request task takeovers",
    "Approve requests",
    "Mark tasks checked",
    "Use the company's staff tools",
  ]);
  await screen.getByRole("button", { name: "Save role" }).click();
  await expect.poll(() => relay.saved.length).toBe(1);
  expect(relay.saved[0]).toMatchObject({
    role: { forOutside: true, permissions: { "agents.ask": true } },
  });
  expect(relay.saved[0]).not.toHaveProperty(["role", "permissions", "relay.admin"]);
  expect(relay.saved[0]).not.toHaveProperty(["role", "permissions", "channels.manageAll"]);
  expect(relay.saved[0]).not.toHaveProperty(["role", "permissions", "leases.takeover"]);
});

it("keeps a number or an object under a key it does not know, and edits the rest", async () => {
  const unknown = { "later.limit": 5, "later.rules": { max: 3, boards: ["platform"] } };
  using relay = mockedRelay({ permissions: { ...unknown, "agents.mention": true } });
  vi.mocked(useEnterpriseFeed).mockReturnValue(enterpriseFor("w"));
  await using screen = await render(<WorkspaceRoles />);
  await openEditor(screen);
  await screen.getByLabelText("Mention other agents").click();
  await screen.getByLabelText("Ask other agents").click();
  await screen.getByRole("button", { name: "Save role" }).click();
  await expect.poll(() => relay.saved.length).toBe(1);
  expect(relay.saved[0]).toHaveProperty(["role", "permissions"], {
    ...unknown,
    "agents.ask": true,
  });
});

it.each([true, { max: 3 }, [1], "platform"])(
  "shows a board value that is no board list as stored, until replaced: %j",
  async (stored) => {
    using relay = mockedRelay({ permissions: { "scope.boards": stored } });
    vi.mocked(useEnterpriseFeed).mockReturnValue(enterpriseFor("w"));
    await using screen = await render(<WorkspaceRoles />);
    await openEditor(screen);
    const boards = screen.getByRole("textbox", { name: "Board access" });
    const shown = typeof stored === "string" ? stored : JSON.stringify(stored);
    await expect.element(boards).toHaveValue(shown + " (not a board list)");
    await expect.element(boards).toHaveAttribute("readonly");
    await screen.getByRole("button", { name: "Save role" }).click();
    await expect.poll(() => relay.saved.length).toBe(1);
    expect(relay.saved[0]).toHaveProperty(["role", "permissions"], { "scope.boards": stored });
    await screen.getByRole("button", { name: "Replace Board access" }).click();
    await expect.element(boards).toHaveValue("");
    await boards.fill("platform, relay");
    await screen.getByRole("button", { name: "Save role" }).click();
    await expect.poll(() => relay.saved.length).toBe(2);
    expect(relay.saved[1]).toHaveProperty(["role", "permissions"], {
      "scope.boards": ["platform", "relay"],
    });
  },
);

it("shows a choice the catalog does not list, and saves what it shows", async () => {
  const stored = { "dm.start": "teammates", "scope.people": { teams: ["core"] } };
  using relay = mockedRelay({ permissions: stored });
  vi.mocked(useEnterpriseFeed).mockReturnValue(enterpriseFor("w"));
  await using screen = await render(<WorkspaceRoles />);
  await openEditor(screen);
  const choice = (name: RegExp) => screen.getByRole("combobox", { name });
  const shown = (name: RegExp) =>
    (choice(name).element() as HTMLSelectElement).selectedOptions[0]?.textContent;
  expect(shown(/^Start messages with/)).toBe("teammates (not in list)");
  expect(shown(/^People/)).toBe('{"teams":["core"]} (not in list)');
  await screen.getByRole("button", { name: "Save role" }).click();
  await expect.poll(() => relay.saved.length).toBe(1);
  expect(relay.saved[0]).toHaveProperty(["role", "permissions"], stored);
  await choice(/^Start messages with/).selectOptions("Nobody");
  await choice(/^People/).selectOptions("Off");
  expect(screen.container.textContent).not.toContain("(not in list)");
  await screen.getByRole("button", { name: "Save role" }).click();
  await expect.poll(() => relay.saved.length).toBe(2);
  expect(relay.saved[1]).toHaveProperty(["role", "permissions"], { "dm.start": "nobody" });
});

const company = (id: string, name: string) => ({
  id,
  name,
  kind: "enterprise" as const,
  relay: { origin: `https://${id}.test`, displayName: name },
  projectKeys: [],
  updatedAt: "2026-11-28T00:00:00Z",
});

/** This machine, in Personal, joined to each company with the permissions given for it. */
function joinedFromPersonal(
  joined: ReadonlyArray<readonly [ReturnType<typeof company>, readonly string[]]>,
) {
  const stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  const workspaces = useWorkspacesStore.getState();
  const enrolments = useEnrolmentStore.getState();
  stack.defer(() => {
    useWorkspacesStore.setState(workspaces, true);
    useEnrolmentStore.setState(enrolments, true);
  });
  useWorkspacesStore.setState({ local: joined.map(([w]) => w), byEnvironment: {}, activeId: null });
  useEnrolmentStore.setState({
    views: {
      [EnvironmentId.make("desk")]: joined.map(([workspace, permissions]) => ({
        state: "configured" as const,
        workspaceId: workspace.id,
        relayOrigin: workspace.relay.origin,
        label: "Desk",
        me: {
          id: "p_me",
          login: "ada",
          permissions: [...permissions],
          role: { id: "helper", name: "Helper" },
          admission: "member" as const,
        },
      })),
    },
  });
  vi.mocked(useEnterpriseFeed).mockImplementation(function useActiveCompany() {
    const activeId = useWorkspacesStore((state) => state.activeId);
    const active = joined.find(([workspace]) => workspace.id === activeId);
    return active ? enterpriseFor(active[0].id, [...active[1]]) : null;
  });
  stack.defer(() => void vi.mocked(useEnterpriseFeed).mockReset());
  return stack;
}

it("switches from Personal to the company an admin manages, with its Roles screen open", async () => {
  using _relay = mockedRelay();
  using _joined = joinedFromPersonal([
    [company("alpha", "Company A"), ["relay.admin"]],
    [company("beta", "Company B"), []],
  ]);
  await using screen = await render(<WorkspaceRoles />);
  await expect.element(screen.getByText("Switch to Company A to manage roles")).toBeVisible();
  await expect.element(screen.getByText(/Company B/)).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Switch to Company A" }).click();
  expect(useWorkspacesStore.getState().activeId).toBe("alpha");
  await expect.element(screen.getByRole("heading", { name: "Roles" })).toBeVisible();
  await expect.element(screen.getByLabelText("Role name")).toHaveValue("Helper");
});

it("says who manages roles instead of leaving the settings search target empty", async () => {
  using _joined = joinedFromPersonal([[company("beta", "Company B"), []]]);
  await using screen = await render(<WorkspaceRoles />);
  await expect.element(screen.getByText("Company admins manage roles.")).toBeVisible();
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  useWorkspacesStore.setState({ activeId: "beta" });
  await expect.element(screen.getByText("Company admins manage roles.")).toBeVisible();
});

// Layout tests stay last in this file.

/** The app sidebar's default width. */
const SIDEBAR = 256;

function styles(): Disposable {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  document.documentElement.classList.add("dark");
  document.body.style.background = "var(--background)";
  document.body.style.color = "var(--foreground)";
  return {
    [Symbol.dispose]() {
      style.remove();
      document.documentElement.classList.remove("dark");
      document.body.removeAttribute("style");
    },
  };
}

/** The settings page's own scroller and readable container. */
const settingsPage = () => (
  <div
    data-settings-scroller
    className="flex flex-col overflow-y-auto"
    style={{ height: "100vh", marginLeft: SIDEBAR }}
  >
    <WorkspacePageContainer width="readable">
      <WorkspaceRoles />
    </WorkspacePageContainer>
  </div>
);

forEachViewport("the roles editor shows an outside role", async (at) => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  stack.use(styles());
  stack.use(mockedRelay({ permissions: { "agents.mention": true, "dm.start": "shared_channel" } }));
  vi.mocked(useEnterpriseFeed).mockReturnValue(enterpriseFor("w"));
  await using screen = await render(settingsPage());
  await openEditor(screen);
  await screen.getByLabelText("For outside collaborators").click();
  await expect.element(screen.getByLabelText("Administer relay")).toBeDisabled();
  const labels = [...screen.container.querySelectorAll("fieldset fieldset label")];
  expect(labels).toHaveLength(exampleCatalog.length);
  expectNoOverlap(numbered("permission", labels));
  for (const [index, label] of labels.entries()) {
    label.scrollIntoView({ block: "nearest" });
    expectUnclipped(label, "permission " + index);
  }
  expectNoPageScroll();
  screen.getByRole("group", { name: "Direct messages" }).element().scrollIntoView();
  await at.screenshot();
});

forEachViewport("the roles editor says to update a relay without a catalog", async (at) => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  stack.use(styles());
  stack.use(mockedRelay({ catalog: null }));
  vi.mocked(useEnterpriseFeed).mockReturnValue(enterpriseFor("w"));
  await using screen = await render(settingsPage());
  await openEditor(screen);
  const line = screen.getByText("This relay doesn't list its permissions; update the relay.");
  await expect.element(line).toBeVisible();
  expectUnclipped(line.element(), "no catalog");
  expectClickable(screen.getByRole("button", { name: "Save role" }).element(), "save");
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport("Personal points an admin to the company's roles", async (at) => {
  using stack = new DisposableStack();
  stack.use(styles());
  stack.use(
    joinedFromPersonal([
      [company("alpha", "Company A"), ["relay.admin"]],
      // The longest likely name, with nowhere to break.
      [company("beta", "W".repeat(60)), ["relay.admin"]],
    ]),
  );
  await using screen = await render(settingsPage());
  await expect.element(screen.getByText("Switch to Company A to manage roles")).toBeVisible();
  const buttons = [...screen.container.querySelectorAll("button")];
  expect(buttons).toHaveLength(2);
  for (const button of buttons) expectClickable(button, "switch");
  expectNoOverlap(numbered("switch row", screen.container.querySelectorAll("li > *")));
  expectReadableLines(screen.container.querySelector("ul")!, "switch hint");
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport("roles says in one line who manages them", async (at) => {
  using stack = new DisposableStack();
  stack.use(styles());
  stack.use(joinedFromPersonal([[company("beta", "Company B"), []]]));
  await using screen = await render(settingsPage());
  const line = screen.getByText("Company admins manage roles.");
  await expect.element(line).toBeVisible();
  expectUnclipped(line.element(), "admins only");
  expectNoPageScroll();
  await at.screenshot();
});

it.each([false, true])("gates template deletion on chat policy support (%s)", async (supported) => {
  using rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    if (action.kind === "roles" && action.action.op === "list")
      return { items: [{ ...role(), template: "helper" }], catalog: exampleCatalog };
    return {};
  });
  const enterprise = enterpriseFor("w");
  vi.mocked(useEnterpriseFeed).mockReturnValue({
    ...enterprise,
    feed: { ...enterprise.feed, chatFlags: supported ? ["chat_policy"] : [] },
  });
  await using screen = await render(<WorkspaceRoles />);
  await openEditor(screen);
  await expect.element(screen.getByRole("button", { name: "Reset to template" })).toBeVisible();
  const remove = screen.getByRole("button", { name: "Delete role" });
  if (!supported) {
    await expect.element(remove).not.toBeInTheDocument();
    return;
  }
  await remove.click();
  expect(rpc).toHaveBeenCalledWith(enterprise.target, {
    kind: "roles",
    action: { op: "delete", id: "helper" },
  });
});
