import { ClaudeChoices, ManageClaudeProviders } from "./WorkspaceAccount";
import {
  EnvironmentId,
  ProviderInstanceId,
  ProviderDriverKind,
  type SignInAction,
  type SourceSignIn,
} from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { fakeTimers, render } from "../../test/render";
import { PluginCards, SignInPrompts, SignInSettingsList, WorkspacePlugins } from "./SourceSignIns";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectClickable, forEachViewport, NARROW_VIEWPORT, windowRect } from "./test/viewports";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

const row = (over: Partial<SourceSignIn> & Pick<SourceSignIn, "sourceId">): SourceSignIn => ({
  relayOrigin: "https://relay.example.test",
  company: "Acme",
  title: "Acme " + over.sourceId,
  address: "mcp.example.test",
  auth: "oauth",
  state: "signed_out",
  ...over,
});

const signInPage = "https://id.example.test/authorize?state=" + "s".repeat(120);

/** One row for each state a person can meet, with long text where a company can send it. */
const EVERY_STATE: readonly SourceSignIn[] = [
  row({ sourceId: "tracker", state: "signed_in", check: { state: "ok" } }),
  row({
    sourceId: "wiki",
    state: "signed_out",
    check: { state: "shape_missing", incomplete: ["changes", "repoAccess"] },
  }),
  row({ sourceId: "memory", state: "expired", authorizationUrl: signInPage }),
  row({ sourceId: "search", state: "refused" }),
  row({
    sourceId: "jira",
    auth: "bearer_per_person",
    help: "Create a personal token at https://jira.example.test/secure/ViewProfile/personal-access-tokens-for-your-own-account and give it read and write access.",
    address: "a-very-long-gateway-host-name.internal.platform.engineering.example.test:8443",
  }),
  row({ sourceId: "vpn", auth: "none", state: "network" }),
];

const card = (name: string) => page.getByRole("region", { name, exact: true });

/** The person's own copies: off beside a signed-in and a network server, still on beside the rest. */
const OWN_COPIES: readonly SourceSignIn[] = [
  row({ sourceId: "tracker", state: "signed_in", ownCopy: { settings: "Codex", off: true } }),
  row({
    sourceId: "vpn",
    title: "Acme platform engineering gateway for every internal service and long-lived tool",
    auth: "none",
    state: "network",
    ownCopy: { settings: "Claude", off: true },
  }),
  row({ sourceId: "wiki", state: "signed_out", ownCopy: { settings: "Claude", off: false } }),
];

const follow = vi.hoisted(() => vi.fn<() => () => void>());
vi.mock(import("./relayFeedStore"), async (original) => ({
  ...(await original()),
  watchFeed: follow,
}));

it("follows an inactive company's integrations while Manage workspaces is open", async () => {
  const stop = vi.fn();
  follow.mockReturnValue(stop);
  const target = {
    environmentId: EnvironmentId.make("local"),
    relayOrigin: "https://relay.example.test",
  };
  {
    await using _view = await render(<WorkspacePlugins {...target} />);
    expect(follow).toHaveBeenCalledWith(target);
    expect(follow.mock.calls.length - stop.mock.calls.length).toBe(1);
  }
  expect(stop.mock.calls.length).toBe(follow.mock.calls.length);
});

describe("company sign-ins", () => {
  it.each([
    [["work"], null, "work"],
    [["work", "home"], "home", "home"],
    [["work"], "removed", "work"],
    [["work", "home"], "removed", null],
    [["work", "home"], null, null],
    [[], "codex", null],
  ] as const)(
    "routes Manage providers for %j with selection %s",
    async (ids, selected, expected) => {
      await using screen = await render(
        <ManageClaudeProviders
          environmentId={EnvironmentId.make("laptop")}
          selected={selected}
          providers={[
            {
              driver: ProviderDriverKind.make("codex"),
              instanceId: ProviderInstanceId.make("codex"),
            },
            ...ids.map((id) => ({
              driver: ProviderDriverKind.make("claudeAgent"),
              instanceId: ProviderInstanceId.make(id),
            })),
          ]}
        />,
      );
      const links = screen.getByRole("link", { name: /^Manage providers/ }).elements();
      const targets = links.map((link) => {
        const url = new URL((link as HTMLAnchorElement).href);
        expect(url.pathname).toBe("/settings/providers");
        expect(url.searchParams.get("environmentId")).toBe("laptop");
        return url.searchParams.get("instanceId");
      });
      expect(targets).toEqual(expected === null && ids.length > 1 ? ids : [expected]);
    },
  );

  it("requires an explicit share and passes only the verified selection to the machine", async () => {
    const change = vi.fn();
    await using _view = await render(
      <ClaudeChoices
        view={{
          selected: "current",
          choices: [
            {
              instanceId: "other",
              label: "Another",
              shared: true,
              login: "member@example.invalid",
              confirmation: "fresh",
            },
          ],
        }}
        change={change}
        busy={false}
      />,
    );
    const use = page.getByRole("button", { name: "Use this account" });
    await expect.element(use).toBeDisabled();
    await page.getByRole("checkbox", { name: "Share this login with another workspace" }).click();
    await use.click();
    await page.getByRole("button", { name: "Clear selection" }).click();
    expect(change.mock.calls).toEqual([
      [{ kind: "choose", instanceId: "other", share: true, confirmation: "fresh" }],
      [{ kind: "clear" }],
    ]);
  });
  it("keeps Clear selection with the chosen login when another profile is unavailable", async () => {
    const change = vi.fn();
    await using _view = await render(
      <ClaudeChoices
        view={{
          selected: "work",
          choices: [
            { instanceId: "other", label: "Other", shared: false },
            {
              instanceId: "work",
              label: "Work",
              shared: false,
              login: "work@example.invalid",
              confirmation: "fresh",
            },
          ],
        }}
        change={change}
        busy={false}
      />,
    );
    const work = page.getByRole("group", { name: "Work", exact: true });
    await expect.element(work.getByText("Selected")).toBeVisible();
    await work.getByRole("button", { name: "Clear selection" }).click();
    expect(change).toHaveBeenCalledWith({ kind: "clear" });
  });

  it("does not label a changed login as selected before reconfirmation", async () => {
    const change = vi.fn();
    await using screen = await render(
      <ClaudeChoices
        view={{
          selected: "work",
          reason:
            "The Claude login or home changed. Confirm the account again in Manage workspaces.",
          choices: [
            {
              instanceId: "work",
              label: "Work",
              login: "new@example.invalid",
              confirmation: "new-profile",
              shared: true,
            },
          ],
        }}
        busy={false}
        change={change}
      />,
    );
    await expect.element(screen.getByRole("status")).toBeVisible();
    await expect.element(screen.getByText("Selected", { exact: true })).not.toBeInTheDocument();
    const confirm = screen.getByRole("button", { name: "Confirm this account" });
    await expect.element(confirm).toBeDisabled();
    await screen.getByRole("checkbox").click();
    await confirm.click();
    expect(change).toHaveBeenCalledWith({
      kind: "choose",
      instanceId: "work",
      confirmation: "new-profile",
      share: true,
    });
    await expect.element(confirm).toBeDisabled();
  });

  it("explains how to recover when no local Claude login is available", async () => {
    await using _view = await render(
      <ClaudeChoices
        view={{
          selected: null,
          choices: [{ instanceId: "local", label: "Local Claude", shared: false }],
          reason: "Choose a Claude account in Manage workspaces on the executing machine.",
        }}
        busy={false}
        change={vi.fn()}
      />,
    );
    await expect.element(page.getByText(/Sign in to Claude under Manage providers/)).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Use this account" }))
      .not.toBeInTheDocument();
  });

  it("opens a workspace view only on request and refuses a stale link", async () => {
    const open = vi.fn();
    const plugins = [
      { id: "metrics", title: "Delivery metrics", view: { url: "https://metrics.example.test/" } },
    ];
    await using screen = await render(
      <PluginCards entries={plugins} stale={false} rows={[]} open={open} />,
    );
    expect(open).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Open Delivery metrics" }).click();
    expect(open.mock.calls).toEqual([["metrics", "https://metrics.example.test/"]]);
    await screen.rerender(<PluginCards entries={plugins} stale rows={[]} open={open} />);
    await expect
      .element(page.getByRole("button", { name: "Open Delivery metrics" }))
      .toBeDisabled();
  });
  it("says each state and offers only what fits it", async () => {
    await using _view = await render(
      <SignInSettingsList label="this machine" rows={EVERY_STATE} act={vi.fn()} />,
    );
    for (const [title, state] of [
      ["Acme tracker", "Signed in"],
      ["Acme wiki", "Signed out"],
      ["Acme memory", "Expired"],
      ["Acme search", "Refused"],
      ["Acme vpn", "No sign-in needed"],
    ] as const)
      await expect.element(card(title).getByText(state, { exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Sign out of Acme tracker" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Sign in to Acme wiki" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Sign in to Acme search" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Open sign-in page" }))
      .toHaveAttribute("href", signInPage);
    await expect.element(page.getByText(/Create a personal token/)).toBeVisible();
    await expect.element(card("Acme tracker").getByText("Company check: working")).toBeVisible();
    await expect
      .element(
        card("Acme wiki").getByText(
          "Company check: some Change requests and Repository access tools are missing",
        ),
      )
      .toBeVisible();
    // A server the relay sent no readable check for says nothing about one.
    expect(card("Acme vpn").element().querySelector("[data-slot=source-check]")).toBeNull();
    // A network identity has nothing to press.
    expect(card("Acme vpn").element().querySelector("button, input, a")).toBeNull();
    expect(card("Acme tracker").element().querySelector("input, a")).toBeNull();
  });

  it("sends each action once, redacts what was pasted and empties the field", async () => {
    const sent: SignInAction[] = [];
    const act = vi.fn(async (action: SignInAction) => void sent.push(action));
    await using _view = await render(
      <SignInSettingsList label="this machine" rows={EVERY_STATE} act={act} />,
    );
    await page.getByRole("button", { name: "Sign in to Acme wiki" }).click();
    await page.getByRole("button", { name: "Sign out of Acme tracker" }).click();

    const pasted = page.getByRole("textbox", { name: "Address from the Acme memory sign-in" });
    await pasted.fill(" http://127.0.0.1:3793/banneret/sources/oauth/callback?code=c&state=s ");
    await page.getByRole("button", { name: "Finish sign-in" }).click();
    await expect.element(pasted).toHaveValue("");

    const token = page.getByLabelText("Access token for Acme jira");
    await expect.element(token).toHaveAttribute("type", "password");
    await token.fill("personal-secret");
    await page.getByRole("button", { name: "Save token" }).click();
    await expect.element(token).toHaveValue("");

    const target = (sourceId: string) => ({
      relayOrigin: "https://relay.example.test",
      sourceId,
    });
    expect(sent.slice(0, 2)).toEqual([
      { kind: "start", ...target("wiki") },
      { kind: "sign_out", ...target("tracker") },
    ]);
    const [, , finish, save] = sent;
    expect(finish?.kind === "finish" && Redacted.value(finish.callbackUrl)).toBe(
      "http://127.0.0.1:3793/banneret/sources/oauth/callback?code=c&state=s",
    );
    expect(save?.kind === "token" && Redacted.value(save.token)).toBe("personal-secret");
    expect(JSON.stringify(sent)).not.toContain("personal-secret");
    expect(document.body.innerHTML).not.toContain("personal-secret");
  });

  it("shows what the machine answered when an action fails", async () => {
    await using _view = await render(
      <SignInSettingsList
        label="this machine"
        rows={[EVERY_STATE[4]!]}
        act={async () => {
          throw new Error("Acme jira refused that token.");
        }}
      />,
    );
    await page.getByLabelText("Access token for Acme jira").fill("wrong");
    await page.getByRole("button", { name: "Save token" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Acme jira refused that token.");
  });

  it("prompts in a thread only for servers that wait on the person", async () => {
    await using view = await render(<SignInPrompts rows={EVERY_STATE} act={vi.fn()} />);
    // The company's check belongs in Settings, not in a prompt to sign in.
    expect(view.container.querySelector("[data-slot=source-check]")).toBeNull();
    for (const name of ["wiki", "memory", "search", "jira"])
      await expect.element(card(`Acme ${name} needs your sign-in`)).toBeVisible();
    expect(view.container.querySelectorAll("section")).toHaveLength(4);
    await view.rerender(
      <SignInPrompts
        rows={EVERY_STATE.filter((r) => r.state === "signed_in" || r.state === "network")}
        act={vi.fn()}
      />,
    );
    expect(view.container.querySelectorAll("section")).toHaveLength(0);
  });

  it("says in the thread what happened to the person's own copies, whatever the sign-in", async () => {
    await using view = await render(<SignInPrompts rows={OWN_COPIES} act={vi.fn()} />);
    const notes = card("Company servers");
    await expect
      .element(
        notes.getByText(
          "Your own copy of Acme tracker is turned off in this chat; the company copy runs through the Hub. It is also in your Codex settings, which stay as they are.",
        ),
      )
      .toBeVisible();
    await expect
      .element(notes.getByText(/gateway .* is turned off in this chat.*your Claude settings/))
      .toBeVisible();
    await expect
      .element(
        notes.getByText(
          "Your own copy of Acme wiki is also in your Claude settings and is still on in this chat. It skips the company's tool access and approvals. Remove it from your Claude settings, then start a new chat.",
        ),
      )
      .toBeVisible();
    // The one server that waits on the person still asks them to sign in.
    await expect.element(card("Acme wiki needs your sign-in")).toBeVisible();
    expect(view.container.querySelectorAll("[data-slot=own-copy]")).toHaveLength(3);

    await view.rerender(<SignInPrompts rows={EVERY_STATE} act={vi.fn()} />);
    expect(view.container.querySelector("[data-slot=own-copy]")).toBeNull();
    expect(page.getByRole("region", { name: "Company servers" }).elements()).toHaveLength(0);
  });

  it("explains the split between Cursor and company tool approvals", async () => {
    await using _view = await render(
      <SignInPrompts rows={[EVERY_STATE[0]!]} act={vi.fn()} nativeToolApprovals />,
    );
    await expect
      .element(card("Company servers").getByText(/Cursor handles approvals for its own tools/))
      .toBeVisible();
    await expect
      .element(
        card("Company servers").getByText(/the agent’s shell can reach the network directly/),
      )
      .toBeVisible();
  });

  it("shows nothing on a machine without company servers", async () => {
    await using view = await render(
      <SignInSettingsList label="this machine" rows={[]} act={vi.fn()} />,
    );
    expect(view.container.textContent).toBe("");
  });
});

for (const [surface, content] of [
  [
    "the sign-in settings",
    <SignInSettingsList key="settings" label="this machine" rows={EVERY_STATE} act={vi.fn()} />,
  ],
  [
    "the sign-in prompts",
    <SignInPrompts key="thread" rows={[EVERY_STATE[2]!, EVERY_STATE[4]!]} act={vi.fn()} />,
  ],
] as const) {
  forEachViewport(`${surface} keep every control reachable`, async (at) => {
    await using view = await render(
      // The app's panels scroll inside the window; the page itself never does.
      <main
        data-testid="panel"
        className="scrollbar-gutter-both h-dvh overflow-y-auto overflow-x-hidden bg-background p-4 text-foreground"
      >
        <div className="mx-auto w-full max-w-3xl">{content}</div>
      </main>,
    );
    const panel = page.getByTestId("panel").element();
    await expect.element(page.getByRole("button", { name: "Save token" })).toBeVisible();
    await at.screenshot();
    expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
    for (const element of view.container.querySelectorAll(
      "button, input, a, [data-slot=sign-in-state], p, strong",
    )) {
      element.scrollIntoView({ block: "center" });
      const box = element.getBoundingClientRect();
      expect(box.width).toBeGreaterThan(0);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(windowRect().right);
      // Text that is wider than its own box would be cut off.
      expect(element.scrollWidth).toBeLessThanOrEqual(Math.ceil(box.width) + 1);
      if (element.matches("button, a"))
        expectClickable(element, element.textContent ?? "a control");
    }
  });
}

forEachViewport("the own copy notes wrap inside the thread", async (at) => {
  using _storage = keepBrowserStorage();
  await using view = await render(
    <main
      data-testid="panel"
      className="scrollbar-gutter-both h-dvh overflow-y-auto overflow-x-hidden bg-background p-4 text-foreground"
    >
      <div className="mx-auto w-full max-w-3xl">
        <SignInPrompts rows={OWN_COPIES} act={vi.fn()} />
      </div>
    </main>,
  );
  await expect.element(card("Company servers")).toBeVisible();
  await at.screenshot();
  const panel = page.getByTestId("panel").element();
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
  const notes = view.container.querySelectorAll("[data-slot=own-copy]");
  expect(notes).toHaveLength(3);
  for (const note of notes) {
    note.scrollIntoView({ block: "center" });
    const box = note.getBoundingClientRect();
    expect(box.height).toBeGreaterThan(0);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(windowRect().right);
    expect(note.scrollWidth).toBeLessThanOrEqual(Math.ceil(box.width) + 1);
  }
});

/** One server for each company check state, with the longest text each can show. */
const EVERY_CHECK: readonly SourceSignIn[] = (
  [
    ["unchecked", "not checked yet"],
    ["checking", "checking now"],
    ["ok", "working"],
    ["shape_missing", "some Change requests, Identity and Repository access tools are missing"],
    ["degraded", "slow to answer"],
    ["auth_failed", "the server denied access"],
    ["reachable", "answers, but asks for a sign-in before it shows its tools"],
    ["down", "not reachable"],
  ] as const
).map(([state], index) =>
  row({
    sourceId: `server-${index}`,
    title: `Acme platform engineering gateway number ${index} for every internal service`,
    state: index % 2 ? "signed_in" : "signed_out",
    check: {
      state,
      checkedAt: `2026-12-01T${String(10 + index).padStart(2, "0")}:00:00.000Z`,
      ...(state === "shape_missing"
        ? { incomplete: ["changes", "identity", "repoAccess", "future"] }
        : {}),
    },
  }),
);

forEachViewport("the company check on each server wraps inside its card", async (at) => {
  using _storage = keepBrowserStorage();
  await using view = await render(
    <main
      data-testid="panel"
      className="scrollbar-gutter-both h-dvh overflow-y-auto overflow-x-hidden bg-background p-4 text-foreground"
    >
      <div className="mx-auto w-full max-w-3xl">
        <SignInSettingsList label="this machine" rows={EVERY_CHECK} act={vi.fn()} />
      </div>
    </main>,
  );
  await expect
    .element(page.getByText(/Company check: some Change requests, Identity and Repository access/))
    .toBeVisible();
  await at.screenshot();
  const panel = page.getByTestId("panel").element();
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
  const lines = view.container.querySelectorAll("[data-slot=source-check]");
  expect(lines).toHaveLength(EVERY_CHECK.length);
  for (const line of lines) {
    line.scrollIntoView({ block: "center" });
    const box = line.getBoundingClientRect();
    expect(box.height).toBeGreaterThan(0);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(windowRect().right);
    expect(line.scrollWidth).toBeLessThanOrEqual(Math.ceil(box.width) + 1);
    // A check still running has no time yet.
    if (line.textContent === "Company check: checking now") continue;
    expect(line.textContent).toMatch(/^Company check: .+ · (\d+ (min|h|d) ago|just now)$/);
  }
  expect([...lines].map((line) => line.textContent)).toContain("Company check: checking now");
});

it("reports company checks accurately and keeps the separate view available during an outage", async () => {
  const open = vi.fn();
  const entries = [
    {
      id: "docs",
      title: "Team docs",
      mcp: { sourceId: "docs", contractVersion: 1 },
      view: { url: "https://docs.example.test/" },
    },
  ];
  const cards = (check?: SourceSignIn["check"]) => (
    <PluginCards
      entries={entries}
      stale={false}
      rows={[row({ sourceId: "docs", state: "signed_in", ...(check && { check }) })]}
      open={open}
    />
  );
  await using screen = await render(cards({ state: "ok" }));
  const ready = page.getByText("Ready", { exact: true });
  await expect.element(ready).toBeVisible();
  for (const [state, message] of [
    ["auth_failed", "the server denied access"],
    ["degraded", "slow to answer"],
    ["unchecked", "not checked yet"],
    ["checking", "checking now"],
    ["reachable", "asks for a sign-in"],
    ["shape_missing", "some tools are missing"],
    ["down", "not reachable"],
  ] as const) {
    await screen.rerender(cards({ state }));
    await expect.element(ready).not.toBeInTheDocument();
    await expect.element(page.getByText(message, { exact: false })).toBeVisible();
  }
  await page.getByRole("button", { name: "Open Team docs" }).click();
  expect(open.mock.calls).toEqual([["docs", "https://docs.example.test/"]]);
  await screen.rerender(cards());
  await expect.element(page.getByText(/not checked yet/)).toBeVisible();
  await screen.rerender(cards({ state: "ok" }));
  await expect.element(ready).toBeVisible();
});

it("does not describe a retired tool contract as supported", async () => {
  const entries = [
    {
      id: "docs",
      title: "Team docs",
      mcp: {
        sourceId: "docs",
        contractVersion: 1,
        versionStatus: "retiring" as const,
        removalDate: "2001-06-30",
      },
    },
  ];
  await using screen = await render(
    <PluginCards
      entries={entries}
      stale={false}
      rows={[row({ sourceId: "docs", state: "signed_in", check: { state: "ok" } })]}
      open={vi.fn()}
    />,
  );
  await expect.element(screen.getByText("Unavailable")).toBeVisible();
  await expect.element(screen.getByText(/Last supported day/)).toBeVisible();
  await expect.element(screen.getByText(/supported 1–1/)).not.toBeInTheDocument();
});

it("stops showing a retiring plugin as ready after its last UTC day without reopening the dialog", async () => {
  using _timers = fakeTimers({ now: Date.parse("2027-06-30T23:59:30Z"), shouldAdvanceTime: true });
  const entries = [
    {
      id: "docs",
      title: "Team docs",
      mcp: {
        sourceId: "docs",
        contractVersion: 1,
        versionStatus: "retiring" as const,
        removalDate: "2027-06-30",
      },
    },
  ];
  await using screen = await render(
    <PluginCards
      entries={entries}
      stale={false}
      rows={[row({ sourceId: "docs", state: "signed_in", check: { state: "ok" } })]}
      open={vi.fn()}
    />,
  );
  await expect.element(screen.getByText("Ready")).toBeVisible();
  await vi.advanceTimersByTimeAsync(31000);
  expect(screen.getByText("Ready").query()).toBeNull();
  await expect.element(screen.getByText("Unavailable")).toBeVisible();
});

forEachViewport(
  "unbound Claude profiles each open their own settings",
  async (at) => {
    await using screen = await render(
      <div className="flex w-72 flex-col gap-2 bg-background p-3">
        <ManageClaudeProviders
          environmentId={EnvironmentId.make("server")}
          selected={null}
          providers={["work", "home"].map((id) => ({
            driver: ProviderDriverKind.make("claudeAgent"),
            instanceId: ProviderInstanceId.make(id),
            displayName: "Engineering-on-a-machine-with-a-very-long-name.example.test",
          }))}
        />
      </div>,
    );
    for (const id of ["work", "home"]) {
      const link = screen.getByRole("link", { name: new RegExp(id + "$") }).element();
      expectClickable(link, id);
      expect(link.scrollWidth).toBeLessThanOrEqual(link.clientWidth);
    }
    await at.screenshot();
  },
  [NARROW_VIEWPORT],
);
