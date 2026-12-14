import { EnvironmentId, type ChannelAction, type BanneretRoleSafeguards } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "../index.css";
import "./nativeSelect.css";
import { render } from "../../test/render";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { chatRpc } from "./chat/client";
import { WorkspaceSafeguards } from "./Safeguards";
import { keepBrowserStorage } from "./test/browserStorage";
import {
  expectClickable,
  expectNoOverlap,
  expectNoPageScroll,
  expectUnclipped,
  forEachViewport,
  numbered,
} from "./test/viewports";

const { useEnterpriseFeed } = vi.hoisted(() => ({ useEnterpriseFeed: vi.fn() }));
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("../state/session", async (load) => ({
  ...(await load<typeof import("../state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("./useEnterpriseFeed", () => ({ useEnterpriseFeed }));
vi.mock("./safeguardServers", () => ({
  useKnownMcpServers: () => [{ name: "tracker", title: "Tracker" }],
}));

const company = ({ permissions = ["relay.admin"], kind = "enterprise" } = {}) => ({
  environmentId: EnvironmentId.make("desk"),
  target: { environmentId: EnvironmentId.make("desk"), relayOrigin: "https://chat.test" },
  workspace: { id: "w", kind },
  enrolment: { me: { permissions } },
  feed: { sections: ["roles"] },
});

const permissions = { "channels.seePublic": true };

/**
 * A relay with two roles that records each save. `takes: "nothing"` refuses the field as a relay
 * from before safeguards does; `"silently"` accepts the save and drops it.
 */
function mockedRelay({
  contractor,
  takes = "all",
}: { contractor?: BanneretRoleSafeguards; takes?: "all" | "nothing" | "silently" } = {}) {
  const saved: unknown[] = [];
  let stored = contractor;
  const spy = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action: ChannelAction) => {
    if (action.kind !== "roles") return {};
    if (action.action.op === "save") {
      saved.push(action.action);
      if (takes === "nothing")
        throw Object.assign(new Error("unknown field"), { code: "malformed" });
      if (takes === "all") stored = action.action.role.safeguards;
      return {};
    }
    return {
      items: [
        {
          id: "contractor",
          name: "Contractor",
          forOutside: false,
          permissions,
          memberCount: 3,
          ...(stored && { safeguards: stored }),
        },
        { id: "staff", name: "Staff", forOutside: false, permissions: {}, memberCount: 9 },
      ],
    };
  });
  return { saved, [Symbol.dispose]: () => spy.mockRestore() };
}

it.each([
  ["someone who is not an admin", company({ permissions: ["hub.team"] })],
  ["a Solo workspace", company({ kind: "solo" })],
  ["the Personal workspace", null],
])("shows nothing to %s", async (_, enterprise) => {
  using relay = mockedRelay();
  vi.mocked(useEnterpriseFeed).mockReturnValue(enterprise);
  await using screen = await render(<WorkspaceSafeguards />);
  expect(screen.container.textContent).toBe("");
  expect(relay.saved).toEqual([]);
});

it("saves each change at once as the role's whole safeguards", async () => {
  using relay = mockedRelay();
  vi.mocked(useEnterpriseFeed).mockReturnValue(company());
  await using screen = await render(<WorkspaceSafeguards />);
  const add = screen.getByRole("combobox", { name: "Add a tool or MCP server" });
  const sent = async (count: number) => {
    await expect.poll(() => relay.saved.length).toBe(count);
    return relay.saved.at(-1);
  };
  const expiry = screen.getByRole("combobox", { name: "Unanswered cards expire after" });

  await expect.element(add).toBeVisible();
  await expect
    .element(screen.getByText(/They don’t apply to Default or Solo workspaces/))
    .toBeVisible();
  await expect.element(screen.getByText(/before opening company threads/)).toBeVisible();
  await expect.element(expiry).not.toBeInTheDocument();
  await add.selectOptions("mcp:tracker");
  expect(await sent(1)).toEqual({
    op: "save",
    id: "contractor",
    role: {
      name: "Contractor",
      forOutside: false,
      permissions,
      safeguards: {
        approvals: { expiryMinutes: 10, tools: { "mcp:tracker": "ask" } },
        deviceConfirmation: false,
        crossWorkspaceGrants: false,
      },
    },
  });

  await add.selectOptions("Another MCP server or tool, by name…");
  const typed = screen.getByRole("textbox", { name: "MCP server name, or server/tool" });
  const confirm = screen.getByRole("button", { name: "Add", exact: true });
  await typed.fill("Not a server");
  await expect.element(confirm).toBeDisabled();
  await typed.fill("tracker/search_issues");
  await confirm.click();
  await sent(2);

  const exempt = screen.getByRole("combobox", { name: "Tracker · search issues" });
  await exempt.selectOptions("Runs on its own");
  await sent(3);
  await expect.element(exempt).toHaveValue("auto");

  await expiry.selectOptions("5 minutes");
  await sent(4);
  await add.selectOptions("banneret_thread_move");
  await sent(5);
  await screen.getByRole("switch", { name: "Device confirmation" }).click();
  expect(await sent(6)).toHaveProperty(["role", "safeguards"], {
    approvals: {
      expiryMinutes: 5,
      tools: {
        banneret_thread_move: "ask",
        "mcp:tracker": "ask",
        "mcp:tracker/search_issues": "auto",
      },
    },
    deviceConfirmation: true,
    crossWorkspaceGrants: false,
  });

  await screen.getByRole("button", { name: "Remove Tracker · search issues" }).click();
  expect(await sent(7)).toHaveProperty(["role", "safeguards", "approvals", "tools"], {
    banneret_thread_move: "ask",
    "mcp:tracker": "ask",
  });
});

it("sends an empty object once every control is back at its default", async () => {
  using relay = mockedRelay({ contractor: { deviceConfirmation: true } });
  vi.mocked(useEnterpriseFeed).mockReturnValue(company());
  await using screen = await render(<WorkspaceSafeguards />);
  const devices = screen.getByRole("switch", { name: "Device confirmation" });
  await expect.element(devices).toBeChecked();
  await devices.click();
  await expect.element(devices).not.toBeChecked();
  expect(relay.saved).toHaveLength(1);
  expect(relay.saved[0]).toHaveProperty(["role", "safeguards"], {});
});

it.each(["nothing", "silently"] as const)(
  "says so and changes nothing when the relay takes the field %s",
  async (takes) => {
    using _relay = mockedRelay({ takes });
    vi.mocked(useEnterpriseFeed).mockReturnValue(company());
    await using screen = await render(<WorkspaceSafeguards />);
    const devices = screen.getByRole("switch", { name: "Device confirmation" });
    await devices.click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Couldn't save, so nothing changed. This relay doesn't support safeguards yet. Ask whoever runs it to update it.",
      );
    await expect.element(devices).not.toBeChecked();
    await expect.element(devices).toBeEnabled();
  },
);

function darkTheme(): Disposable {
  document.documentElement.classList.add("dark");
  document.body.style.background = "var(--background)";
  document.body.style.color = "var(--foreground)";
  return {
    [Symbol.dispose]() {
      document.documentElement.classList.remove("dark");
      document.body.removeAttribute("style");
    },
  };
}

forEachViewport("safeguards with tools that ask first", async (at) => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  stack.use(darkTheme());
  stack.use(
    mockedRelay({
      contractor: {
        approvals: {
          expiryMinutes: 5,
          tools: {
            banneret_thread_move: "ask",
            banneret_chat_post: "ask",
            "mcp:tracker": "ask",
            "mcp:tracker/search_issues": "auto",
          },
        },
        deviceConfirmation: true,
      },
    }),
  );
  vi.mocked(useEnterpriseFeed).mockReturnValue(company());
  // The settings page's own scroller beside its sidebar, and its readable container.
  await using screen = await render(
    <div className="flex flex-col overflow-y-auto" style={{ height: "100vh", marginLeft: 240 }}>
      <WorkspacePageContainer width="readable">
        <WorkspaceSafeguards />
      </WorkspacePageContainer>
    </div>,
  );
  await expect.element(screen.getByRole("list", { name: "Listed tools" })).toBeVisible();
  const rows = [...screen.container.querySelectorAll("li select, li button")];
  expect(rows).toHaveLength(8);
  expectNoOverlap(numbered("list control", rows));
  for (const [index, control] of rows.entries()) {
    control.scrollIntoView({ block: "nearest" });
    expectUnclipped(control, "list control " + index);
  }
  for (const name of ["Device confirmation", "Reach across workspaces"]) {
    const control = screen.getByRole("switch", { name }).element();
    control.scrollIntoView({ block: "nearest" });
    expectClickable(control, name);
  }
  expectNoPageScroll();
  screen.container.querySelector("h2")!.scrollIntoView();
  await at.screenshot();
});
