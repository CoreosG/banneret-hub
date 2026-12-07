import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { SettingsPageContainer } from "../../components/settings/settingsLayout";
import { keepBrowserStorage } from "../test/browserStorage";
import {
  expectNoOverlap,
  expectNoPageScroll,
  expectReadableLines,
  expectUnclipped,
  forEachViewport,
} from "../test/viewports";
import { account, COMPANY, ENVIRONMENT, status } from "./fixtures.testkit";
import { SwitchCard } from "./UsageSwitchCard";
import { UsageGuardSettings } from "./UsageGuardSettings";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

const guard = vi.hoisted(() => ({
  status: undefined as unknown,
  canChange: true,
  result: { ok: true } as { readonly ok: true } | { readonly ok: false; readonly message: string },
  saveAccount: vi.fn(),
  saveWorkspace: vi.fn(),
  switchAction: vi.fn(),
  resumeAccount: vi.fn(),
}));
vi.mock(import("./store"), async () => ({
  useUsageGuard: () => guard.status as never,
  useCanChangeUsageGuard: () => guard.canChange,
  saveAccount: async (...args: unknown[]) => (guard.saveAccount(...args), guard.result),
  saveWorkspace: async (...args: unknown[]) => (guard.saveWorkspace(...args), guard.result),
  switchAction: async (...args: unknown[]) => (guard.switchAction(...args), guard.result),
  resumeAccount: async (...args: unknown[]) => (guard.resumeAccount(...args), guard.result),
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentProviders: () =>
    new Map([
      [
        ENVIRONMENT,
        [
          {
            instanceId: "codex-a",
            driver: "codex",
            displayName: "Codex · person-a",
            enabled: true,
            installed: true,
            models: [{ slug: "gpt-5.5", name: "GPT-5.5" }],
          },
          {
            instanceId: "cursor-a",
            driver: "cursor",
            displayName: "Cursor · person-a",
            enabled: true,
            installed: true,
            models: [{ slug: "auto", name: "Auto" }],
          },
        ],
      ],
    ]) as never,
}));

const arrange = (change: { canChange?: boolean; status?: ReturnType<typeof status> } = {}) => {
  guard.status = { ...(change.status ?? status()), person: change.canChange ?? true };
  guard.canChange = change.canChange ?? true;
  guard.result = { ok: true };
  for (const fn of [
    guard.saveAccount,
    guard.saveWorkspace,
    guard.switchAction,
    guard.resumeAccount,
  ])
    fn.mockClear();
};
const settings = () => (
  <SettingsPageContainer>
    <UsageGuardSettings environmentId={ENVIRONMENT} />
  </SettingsPageContainer>
);
const claudeCompany = () => status().accounts[0]!.workspaces[1]!;
const card = (canChange = true) => (
  <SwitchCard
    environmentId={ENVIRONMENT}
    threadId="orch"
    account={status().accounts[0]!}
    view={canChange ? claudeCompany() : claudeCompany()}
  />
);

it("shows each account with its state, a company's stricter cap, and no money", async () => {
  arrange();
  await using screen = await render(settings());
  await expect.element(screen.getByRole("heading", { name: "Usage guard" })).toBeVisible();
  await expect.element(screen.getByRole("region", { name: "Claude · person-a" })).toBeVisible();
  const claude = screen.getByRole("region", { name: "Claude · person-a" });
  await expect
    .element(claude.getByText(/Company workspace sets a stricter cap · stop at 90%/))
    .toBeVisible();
  await expect.element(screen.getByText("Provided by your company")).toBeVisible();
  expect(document.body.textContent).not.toMatch(/[$€£]\s?\d|\d\s?(USD|EUR|dollars?)/i);
});

it("keeps a company-provided account read-only and says unreadable usage plainly", async () => {
  arrange();
  await using screen = await render(settings());
  const seat = screen.getByRole("region", { name: "Claude · Company seat" });
  await expect.element(seat.getByText(/Thresholds are read-only/)).toBeVisible();
  // The company's values in force are shown as text, with the locked cap line; no control is drawn.
  await expect
    .element(seat.getByLabelText("Thresholds for Claude · Company seat"))
    .toHaveTextContent("Stop 90%");
  await expect
    .element(seat.getByText(/Company workspace sets a stricter cap · stop at 90%/))
    .toBeVisible();
  await expect.element(seat.getByLabelText("Stop at · Claude")).not.toBeInTheDocument();
  await expect
    .element(seat.getByLabelText("Guard on for Claude · Company seat"))
    .not.toBeInTheDocument();
  const cursor = screen.getByRole("region", { name: "Cursor · person-a" });
  await expect
    .element(cursor.getByText(/Usage can't be read, so the guard does nothing/))
    .toBeVisible();
  // Unreadable usage is said in words: no meter with a value that would read as zero.
  await expect.element(cursor.getByRole("meter")).not.toBeInTheDocument();
  await expect.element(cursor.getByText(/usage can't be read right now/)).toBeVisible();
});

it("saves a changed threshold and the guard switch for the account", async () => {
  arrange();
  await using screen = await render(settings());
  const codex = screen.getByRole("region", { name: "Codex · person-a" });
  await codex.getByLabelText("Stop at · Codex").selectOptions("90");
  expect(guard.saveAccount).toHaveBeenCalledWith(ENVIRONMENT, {
    accountKey: "codex:person-a",
    enabled: true,
    thresholds: { warn: 75, switch: 85, stop: 90 },
  });
  await codex.getByLabelText("Switch at · Codex").selectOptions("");
  expect(guard.saveAccount).toHaveBeenLastCalledWith(ENVIRONMENT, {
    accountKey: "codex:person-a",
    enabled: true,
    thresholds: { warn: 75, stop: 95 },
  });
  await codex.getByLabelText("Guard on for Codex · person-a").click();
  expect(guard.saveAccount).toHaveBeenLastCalledWith(
    ENVIRONMENT,
    expect.objectContaining({ enabled: false }),
  );
});

it("edits a workspace's fallback list and options", async () => {
  arrange();
  await using screen = await render(settings());
  const personal = screen.getByRole("region", { name: "Personal fallbacks" });
  await personal.getByLabelText("Fallback provider for Personal").selectOptions("cursor-a");
  await personal.getByLabelText("Fallback model for Personal").selectOptions("auto");
  await personal.getByRole("button", { name: "Add a fallback" }).click();
  expect(guard.saveWorkspace).toHaveBeenLastCalledWith(
    ENVIRONMENT,
    expect.objectContaining({
      workspaceId: "personal",
      fallbacks: [
        { instanceId: "codex-a", model: "gpt-5.5" },
        { instanceId: "cursor-a", model: "auto" },
      ],
    }),
  );
  await personal.getByLabelText("Without asking for Personal").click();
  expect(guard.saveWorkspace).toHaveBeenLastCalledWith(
    ENVIRONMENT,
    expect.objectContaining({
      options: { runningChats: true, orchestrator: false, switchBack: true, withoutAsking: true },
    }),
  );
  await personal.getByRole("button", { name: "Remove" }).click();
  expect(guard.saveWorkspace).toHaveBeenLastCalledWith(
    ENVIRONMENT,
    expect.objectContaining({ fallbacks: [] }),
  );
});

it("shows values, not controls, to a session that is not a verified person's", async () => {
  arrange({ canChange: false });
  await using screen = await render(settings());
  await expect
    .element(screen.getByText(/Change the usage guard from a confirmed device/))
    .toBeVisible();
  const codex = screen.getByRole("region", { name: "Codex · person-a" });
  await expect
    .element(codex.getByLabelText("Thresholds for Codex · person-a"))
    .toHaveTextContent("Warn 75% · Switch 85% · Stop 95%");
  await expect.element(codex.getByText("Guard on")).toBeVisible();
  await expect
    .element(screen.getByLabelText("Guard on for Codex · person-a"))
    .not.toBeInTheDocument();
  await expect.element(screen.getByLabelText("Stop at · Codex")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Add a fallback" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Remove" })).not.toBeInTheDocument();
});

it("resumes an account held in a workspace", async () => {
  const base = status();
  const held = {
    ...base,
    accounts: base.accounts.map((entry, index) =>
      index === 0
        ? {
            ...entry,
            workspaces: [entry.workspaces[0]!, { ...claudeCompany(), state: "stopped" as const }],
          }
        : entry,
    ),
  };
  arrange({ status: held });
  await using screen = await render(settings());
  await screen.getByRole("button", { name: "Resume" }).click();
  expect(guard.resumeAccount).toHaveBeenCalledWith(ENVIRONMENT, {
    accountKey: "claude:person-a",
    workspaceId: COMPANY,
  });
});

it("asks for the person's OK with a preview, and approves exactly that preview", async () => {
  arrange();
  await using screen = await render(card());
  await expect.element(screen.getByText("Waiting for your OK")).toBeVisible();
  await expect.element(screen.getByText("Billing")).toBeVisible();
  await expect.element(screen.getByText(/Invoice export/)).toBeVisible();
  await expect.element(screen.getByText(/after its current turn/)).toBeVisible();
  await expect.element(screen.getByText(/Orchestrator · stays/)).toBeVisible();
  await screen.getByRole("button", { name: "Approve switch" }).click();
  expect(guard.switchAction).toHaveBeenCalledWith(ENVIRONMENT, {
    accountKey: "claude:person-a",
    workspaceId: COMPANY,
    action: "approve",
    threadId: "orch",
    previewId: "preview-1",
  });
});

it("keeps Don't switch and says when the preview changed", async () => {
  arrange();
  await using screen = await render(card());
  await screen.getByRole("button", { name: "Don't switch" }).click();
  expect(guard.switchAction).toHaveBeenLastCalledWith(
    ENVIRONMENT,
    expect.objectContaining({ action: "decline" }),
  );
  guard.result = { ok: false, message: "Preview changed, review again." };
  await screen.getByRole("button", { name: "Approve switch" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Preview changed, review again.");
});

it("reports a switch with Undo, and no buttons for a session that cannot decide", async () => {
  const done = status();
  const switched = done.accounts[0]!.workspaces[0]!;
  arrange({ status: done });
  {
    await using screen = await render(
      <SwitchCard
        environmentId={ENVIRONMENT}
        threadId="orch"
        account={done.accounts[0]!}
        view={switched}
      />,
    );
    await expect.element(screen.getByText(/Usage guard · Switched/)).toBeVisible();
    await expect.element(screen.getByText(/switch after their current turn/)).toBeVisible();
    await screen.getByRole("button", { name: "Undo" }).click();
    expect(guard.switchAction).toHaveBeenCalledWith(
      ENVIRONMENT,
      expect.objectContaining({ action: "undo", workspaceId: "personal" }),
    );
  }
  arrange({ status: done, canChange: false });
  await using screen = await render(
    <SwitchCard
      environmentId={ENVIRONMENT}
      threadId="orch"
      account={done.accounts[0]!}
      view={switched}
    />,
  );
  await expect.element(screen.getByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

forEachViewport("usage guard settings", async (at) => {
  using _storage = keepBrowserStorage();
  arrange();
  // The page is long, so it scrolls inside the app's own pane, as in the Hub.
  await using screen = await render(<div className="h-dvh overflow-y-auto">{settings()}</div>);
  const title = screen.getByRole("heading", { name: "Usage guard" });
  await expect.element(title).toBeVisible();
  expectNoPageScroll();
  expectUnclipped(title.element(), "the title");
  for (const region of ["Claude · person-a", "Cursor · person-a", "Personal fallbacks"]) {
    const element = screen.getByRole("region", { name: region }).element() as HTMLElement;
    const box = element.getBoundingClientRect();
    expect(box.left, `${region} starts inside the window`).toBeGreaterThanOrEqual(0);
    expect(box.right, `${region} ends inside the window`).toBeLessThanOrEqual(window.innerWidth);
    expect(element.scrollWidth, `${region} does not scroll sideways`).toBeLessThanOrEqual(
      element.clientWidth + 1,
    );
    expectReadableLines(element, region);
  }
  await at.screenshot();
});

forEachViewport("usage guard switch card", async (at) => {
  using _storage = keepBrowserStorage();
  arrange();
  await using screen = await render(<div className="mx-auto max-w-3xl p-4">{card()}</div>);
  const section = screen.getByRole("region", { name: "Usage guard switch" });
  await expect.element(section).toBeVisible();
  expectNoPageScroll();
  const approve = screen.getByRole("button", { name: "Approve switch" }).element();
  const decline = screen.getByRole("button", { name: "Don't switch" }).element();
  expectUnclipped(approve, "Approve switch");
  expectNoOverlap({ approve, decline });
  expectReadableLines(section.element() as HTMLElement, "the card");
  await at.screenshot();
});

it("gives each threshold control one accessible name, so the bar's ticks never share it", async () => {
  arrange();
  await using screen = await render(settings());
  const codex = screen.getByRole("region", { name: "Codex · person-a" });
  for (const word of ["Warn at", "Switch at", "Stop at"]) {
    expect(codex.getByLabelText(new RegExp(word)).elements()).toHaveLength(1);
  }
  expect(codex.getByRole("meter").element().querySelectorAll("[aria-label]")).toHaveLength(0);
});

const personalAccount = () =>
  account("codex:person-a", "Codex · person-a", {
    enabled: false,
    thresholds: {},
    workspaces: [
      {
        workspaceId: "personal",
        name: "Personal",
        state: "off",
        effective: {},
        companySet: [],
      },
    ],
  });

it("still shows readable usage in a read-only session without exposing workspace data", async () => {
  arrange({
    canChange: false,
    status: status({
      accounts: [{ ...personalAccount(), workspaces: [] }],
      workspaces: [],
    }),
  });
  await using screen = await render(settings());
  await expect
    .element(screen.getByRole("meter", { name: "Codex usage" }))
    .toHaveAttribute("aria-valuenow", "86");
  await expect
    .element(screen.getByRole("switch", { name: "Guard on for Codex · person-a" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("link", { name: /Sharing & access/ })).toBeVisible();
});

forEachViewport("Personal Settings Usage Guard", async (at) => {
  arrange({ status: status({ accounts: [personalAccount()], workspaces: [] }) });
  const ui = () => (
    <div className="h-dvh overflow-y-auto bg-background text-foreground">{settings()}</div>
  );
  await using screen = await render(ui());
  const card = screen.getByRole("region", { name: "Codex · person-a" });
  const switcher = card.getByRole("switch", { name: "Guard on for Codex · person-a" });
  await expect.element(card.getByRole("meter")).toBeVisible();
  await switcher.click();
  const updated = () => guard.saveAccount.mock.lastCall?.[1];
  expect(updated()).toMatchObject({ enabled: true });
  for (const [label, value, kind] of [
    ["Warn at · Codex", "75", "warn"],
    ["Switch at · Codex", "85", "switch"],
    ["Stop at · Codex", "95", "stop"],
  ] as const) {
    const current = updated();
    guard.status = {
      person: true,
      events: [],
      workspaces: [],
      accounts: [
        {
          ...personalAccount(),
          ...current,
        },
      ],
    };
    await screen.rerender(ui());
    await card.getByRole("combobox", { name: label }).selectOptions(value);
    expect(updated()).toMatchObject({ enabled: true, thresholds: { [kind]: Number(value) } });
  }
  guard.status = {
    person: true,
    events: [],
    workspaces: [],
    accounts: [
      {
        ...personalAccount(),
        ...updated(),
        workspaces: [
          { ...personalAccount().workspaces[0]!, state: "normal", effective: updated().thresholds },
        ],
      },
    ],
  };
  await screen.rerender(ui());
  await expect.element(switcher).toBeChecked();
  expectUnclipped(card.getByRole("meter").element(), "usage meter");
  expectNoPageScroll();
  await at.screenshot();
});
