import { act } from "../../test/render";
import { useFeatureChoices } from "./featuresStore";
import "../index.css";

import { EnvironmentId, type PauseAction } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { PauseControls, PauseHost, PauseRecovery, PauseSetting, usePause } from "./Pause";
import { useWorkspacesStore } from "./workspacesStore";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectUnclipped, forEachViewport } from "./test/viewports";

const { respond, connection } = vi.hoisted(() => ({
  respond: vi.fn(),
  connection: { online: true },
}));
const machine = EnvironmentId.make("local-fixture");
const linked = EnvironmentId.make("linked-fixture");
const linkedMachines = [machine, linked];
vi.mock("../state/environments", async (load) => ({
  ...(await load<typeof import("../state/environments")>()),
  useConnectedEnvironmentIds: () => (connection.online ? linkedMachines : []),
  useEnvironmentIdentities: () => [
    { environmentId: machine, label: "Workshop" },
    { environmentId: linked, label: "Studio" },
  ],
}));
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...original,
    createEnvironmentRpcCommand: (
      ...args: Parameters<typeof original.createEnvironmentRpcCommand>
    ) =>
      args[1].tag.startsWith("banneretPause.")
        ? { tag: args[1].tag, permissionAtom: () => Atom.make(true) }
        : original.createEnvironmentRpcCommand(...args),
    runAtomCommand: respond,
  };
});

it("pauses new work in one click and asks before Stop all", async () => {
  using _storage = keepBrowserStorage();
  respond.mockClear();
  const id = EnvironmentId.make("machine");
  usePause.setState({ [id]: { status: { paused: false, held: 0, running: [] } } });
  respond.mockResolvedValue({ _tag: "Success", value: { paused: true, held: 0, running: [] } });
  await using screen = await render(<PauseControls id={id} size="xs" />);
  const actions = () => respond.mock.calls.map((call) => call[2].input);
  await screen.getByRole("button", { name: "Stop all" }).click();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(actions()).toEqual([]);
  await screen.getByRole("button", { name: "Stop all" }).click();
  await screen.getByRole("button", { name: "Stop everything" }).click();
  await expect.element(screen.getByRole("button", { name: "Resume" })).toBeVisible();
  expect(actions()).toEqual([{ kind: "stopAll" }]);
  await screen.getByRole("button", { name: "Resume" }).click();
  expect(actions().at(-1)).toEqual({ kind: "resume" });
});

const origin = "https://relay.example.test";
const unsupported = "This company's relay doesn't support pause yet";

function pauseFixture(workspace: "personal" | "enrolled-personal" | "company") {
  const snapshot = useWorkspacesStore.getState();
  const priorPause = usePause.getState();
  usePause.setState({}, true);
  useWorkspacesStore.setState({
    byEnvironment: {},
    activeId: workspace === "company" ? "test-workspace" : null,
    local:
      workspace === "personal"
        ? []
        : [
            {
              id: "test-workspace",
              name: "Test workspace",
              kind: "enterprise",
              projectKeys: [],
              updatedAt: "2026-01-01T00:00:00Z",
              relay: { origin, displayName: "Test relay" },
            },
          ],
  });
  let paused = false;
  respond.mockClear();
  respond.mockImplementation(
    async (
      _registry,
      command,
      target: {
        environmentId: EnvironmentId;
        input: PauseAction | { relayOrigin?: string };
      },
    ) => {
      if (command.tag === "banneretPause.change" && "kind" in target.input) {
        paused = target.input.kind === "pause";
      }
      const localPaused = target.environmentId === machine && paused;
      return {
        _tag: "Success",
        value: {
          paused: localPaused,
          localPaused,
          held: 0,
          running: [],
          targets:
            workspace !== "personal"
              ? [{ relayOrigin: origin, name: "Test relay", paused: false, supported: false }]
              : [],
        },
      };
    },
  );
  return {
    actions: () =>
      respond.mock.calls
        .filter((call) => call[1].tag === "banneretPause.change")
        .map((call) => call[2]),
    [Symbol.dispose]() {
      useWorkspacesStore.setState(snapshot, true);
      usePause.setState(priorPause, true);
    },
  };
}

const pauseControls = () =>
  render(
    <>
      <PauseHost />
      <div data-testid="controls">
        <PauseControls id={machine} size="xs" />
      </div>
    </>,
  );

it.each(["personal", "enrolled-personal"] as const)(
  "pauses only the local machine in %s",
  async (workspace) => {
    using _storage = keepBrowserStorage();
    using fixture = pauseFixture(workspace);
    await using screen = await pauseControls();
    const row = screen.getByTestId("controls");
    await expect.element(row.getByText(unsupported)).not.toBeInTheDocument();
    await row.getByRole("button", { name: "Pause new work" }).click();
    const notice = screen.getByRole("region", { name: "Your agents are paused" });
    await expect.element(notice).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(notice).not.toBeInTheDocument();
    const resume = row.getByRole("button", { name: "Resume" });
    await expect.element(resume).toHaveFocus();
    await resume.click();
    expect(fixture.actions()).toEqual([
      { environmentId: machine, input: { kind: "pause" } },
      { environmentId: machine, input: { kind: "resume" } },
    ]);
    expect(respond.mock.calls.every((call) => call[2].input.relayOrigin === undefined)).toBe(true);
  },
);

it("explains unsupported pause only in the selected company workspace", async () => {
  using _storage = keepBrowserStorage();
  using _fixture = pauseFixture("company");
  await using screen = await pauseControls();
  await expect.element(screen.getByText(unsupported)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Pause new work" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Stop all" })).toBeEnabled();
});

it("hides and restores Pause when its workspace switch changes", async () => {
  using _storage = keepBrowserStorage();
  using _fixture = pauseFixture("personal");
  const before = useFeatureChoices.getState();
  try {
    await using screen = await render(
      <>
        <PauseHost />
        <PauseControls id={machine} />
      </>,
    );
    const pause = screen.getByRole("button", { name: "Pause new work" });
    await expect.element(pause).toBeEnabled();
    await act(() =>
      useFeatureChoices.setState({
        [machine]: [{ workspaceId: null, feature: "pause", enabled: false }],
      }),
    );
    await expect.element(pause).not.toBeInTheDocument();
    await act(() => useFeatureChoices.setState({ [machine]: [] }));
    await expect.element(pause).toBeVisible();
  } finally {
    useFeatureChoices.setState(before, true);
  }
});

it("retries pause status, refreshes on reconnect, and resumes locally while Pause is off", async () => {
  using _storage = keepBrowserStorage();
  using _fixture = pauseFixture("company");
  using resources = new DisposableStack();
  const priorFeatures = useFeatureChoices.getState();
  resources.defer(() => {
    useFeatureChoices.setState(priorFeatures, true);
    connection.online = true;
  });
  useFeatureChoices.setState({
    [machine]: [{ workspaceId: "test-workspace", feature: "pause", enabled: false }],
  });
  const waiting = "Waiting for Test relay to report its pause state.";
  let failure = true;
  let localPaused = true;
  respond.mockImplementation(async (_registry, command, { input }) => {
    if (command.tag === "banneretPause.change") localPaused = false;
    return {
      _tag: "Success",
      value: {
        paused: localPaused,
        localPaused,
        held: 0,
        running: [],
        ...(input.relayOrigin &&
          (failure
            ? { waiting }
            : {
                targets: [{ relayOrigin: origin, supported: true, paused: false }],
                company: { relayOrigin: origin, paused: true, canChange: false },
              })),
      },
    };
  });

  const content = () => (
    <>
      <PauseRecovery id={machine} origin={origin} />
      <PauseControls id={machine} />
    </>
  );
  await using screen = await render(content());
  const retry = screen.getByRole("button", { name: "Retry status" });
  const resume = screen.getByRole("button", { name: "Resume", exact: true });
  const companyPause = screen.getByText("Your company has paused automatic work");
  await expect.element(screen.getByText(waiting)).toBeVisible();
  expect(screen.getByRole("button", { name: "Pause new work" }).query()).toBeNull();

  failure = false;
  await retry.click();
  await expect.element(companyPause).toBeVisible();

  connection.online = false;
  await screen.rerender(content());
  await expect.element(resume).toBeDisabled();
  failure = true;
  connection.online = true;
  await screen.rerender(content());
  await expect.element(screen.getByText(waiting)).toBeVisible();

  failure = false;
  await resume.click();
  await expect.element(resume).not.toBeInTheDocument();
  await expect.element(companyPause).toBeVisible();
  expect(respond.mock.calls.slice(-2).map((call) => [call[1].tag, call[2].input])).toEqual([
    ["banneretPause.change", { kind: "resumeLocal" }],
    ["banneretPause.status", { relayOrigin: origin }],
  ]);
  await screen.rerender(<PauseSetting id={machine} label="This machine" origin={origin} />);
  await expect.element(companyPause).toBeVisible();
});

forEachViewport("Personal pause controls fit without relay wording", async (at) => {
  using _storage = keepBrowserStorage();
  using _fixture = pauseFixture("enrolled-personal");
  await using screen = await pauseControls();
  const pause = screen.getByRole("button", { name: "Pause new work" });
  await expect.element(pause).toBeVisible();
  await vi.waitFor(() => expect(usePause.getState()[machine]?.status).toBeDefined());
  await at.screenshot();
  await expect.element(pause).toBeEnabled();
  expectUnclipped(pause.element(), "Pause new work");
  await expect.element(screen.getByText(unsupported)).not.toBeInTheDocument();
});

// Settings → Banneret at a 1280×800 window leaves the settings column about 640 px wide. A long line in
// the controls (the relay note, or the Stop all question) must not squeeze the row's description.
it("keeps the Pause controls description readable beside a long control line", async () => {
  using _storage = keepBrowserStorage();
  using _fixture = pauseFixture("company");
  await using screen = await render(
    <>
      <PauseHost />
      <div style={{ width: 640 }}>
        <PauseSetting id={machine} label="This machine" origin={origin} />
      </div>
    </>,
  );
  await expect.element(screen.getByText(unsupported)).toBeVisible();
  const description = screen.getByText("Pause new work lets running turns finish.", {
    exact: false,
  });
  const readable = () => {
    const text = description.element().getBoundingClientRect();
    expect(text.width).toBeGreaterThan(200);
    for (const button of screen.getByRole("button").elements()) {
      const box = button.getBoundingClientRect();
      const overlaps =
        text.left < box.right &&
        box.left < text.right &&
        text.top < box.bottom &&
        box.top < text.bottom;
      expect(overlaps, button.textContent ?? "").toBe(false);
    }
  };
  readable();
  await screen.getByRole("button", { name: "Stop all" }).click();
  await expect.element(screen.getByRole("button", { name: "Stop everything" })).toBeVisible();
  readable();
});

// The relay keeps a company workspace's pause for the person, so it holds every machine they have there.
it("says a company pause holds all the person's machines and Stop all interrupts only this one", async () => {
  using _storage = keepBrowserStorage();
  for (const workspace of ["company", "personal"] as const) {
    using _fixture = pauseFixture(workspace);
    const company = workspace === "company";
    await using screen = await render(
      <PauseSetting id={machine} label="Pause" origin={company ? origin : undefined} />,
    );
    const allMachines = screen.getByText("all your machines in this company", { exact: false });
    await expect
      .element(screen.getByText("Pause new work lets running turns finish.", { exact: false }))
      .toBeVisible();
    if (company) await expect.element(allMachines).toBeVisible();
    else await expect.element(allMachines).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Stop all" }).click();
    await expect
      .element(screen.getByText("interrupt every running turn on this machine?", { exact: false }))
      .toBeVisible();
    expect(allMachines.elements()).toHaveLength(company ? 2 : 0);
  }
});
