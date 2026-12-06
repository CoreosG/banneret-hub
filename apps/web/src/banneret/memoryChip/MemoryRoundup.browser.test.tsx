import type { MemoryRoundupRequest, MemoryRoundupView } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { SettingsPageContainer } from "../../components/settings/settingsLayout";
import { useRightPanelStore } from "../../rightPanelStore";
import { relayKey } from "../enrolmentStore";
import { useOrchestrators } from "../orchestratorStore";
import { personKey, useSurfaceState } from "../orchestratorSurface/surfaceState";
import { keepBrowserStorage } from "../test/browserStorage";
import {
  expectNoPageScroll,
  expectReadableLines,
  expectUnclipped,
  forEachViewport,
} from "../test/viewports";
import { ENVIRONMENT, roundup } from "./fixtures.testkit";
import { MemoryRoundupCard, MemoryRoundupSetting } from "./MemoryRoundup";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

const memory = vi.hoisted(() => ({
  view: undefined as unknown as MemoryRoundupView,
  person: true,
  refuse: undefined as string | undefined,
  calls: [] as unknown[],
}));
vi.mock(import("./client"), async () => ({
  useVerifiedPerson: (environment: unknown) => (environment ? memory.person : false),
  callRoundup: async (_environment: unknown, input: MemoryRoundupRequest) => {
    memory.calls.push(input);
    if (input.kind === "set") {
      if (memory.refuse) return { ok: false as const, message: memory.refuse };
      memory.view = { ...memory.view, mode: input.mode, due: false, count: 0, items: [] };
    }
    return { ok: true as const, value: memory.view };
  },
  callBudget: vi.fn(),
  callModels: vi.fn(),
}));

const arrange = (change: Partial<MemoryRoundupView> = {}, person = true) => {
  memory.view = roundup(change);
  memory.person = person;
  memory.refuse = undefined;
  memory.calls = [];
};
const thread = { environmentId: ENVIRONMENT, threadId: "main-orchestrator" } as never;
const designated = (threadId: string): Disposable => {
  useOrchestrators.setState({
    byRelay: {
      [relayKey({ environmentId: ENVIRONMENT, relayOrigin: "" })]: {
        main: threadId as never,
        projects: {},
      },
    },
  });
  return { [Symbol.dispose]: () => useOrchestrators.setState({ byRelay: {} }) };
};
const setting = () => (
  <SettingsPageContainer>
    <MemoryRoundupSetting environmentId={ENVIRONMENT} label="This computer" />
  </SettingsPageContainer>
);

it("shows what waits in To review in the main chat when the roundup is due, and says it is quiet", async () => {
  using _storage = keepBrowserStorage();
  using _designated = designated("main-orchestrator");
  arrange();
  await using screen = await render(<MemoryRoundupCard thread={thread} />);
  const card = screen.getByRole("region", { name: "Memory roundup" });
  await expect.element(card).toBeVisible();
  await expect.element(card.getByText(/2 notes wait in To review/)).toBeVisible();
  await expect.element(card.getByText("Project · Came up in two chats.")).toBeVisible();
  await expect.element(card.getByText("Personal · You said it twice.")).toBeVisible();
  expect(memory.calls).toContainEqual({
    kind: "read",
    threadId: "main-orchestrator",
    opening: true,
  });
  // The card was shown, so a daily roundup does not come due again today.
  await vi.waitFor(() => expect(memory.calls).toContainEqual({ kind: "shown" }));
  // Quiet: not an alert, not a live region, nothing that announces or counts.
  expect(card.element().closest("[role=alert],[aria-live]")).toBeNull();
});

it("opens To review from the card and lets it wait", async () => {
  using _storage = keepBrowserStorage();
  using _designated = designated("main-orchestrator");
  const surface = useSurfaceState.getState();
  const before = surface.byPerson;
  const panels = useRightPanelStore.getState().byThreadKey;
  const personal = personKey("", undefined);
  try {
    surface.setTab(personal, "setup");
    surface.toggleFolded(personal, "memory-review");
    arrange();
    {
      await using screen = await render(<MemoryRoundupCard thread={thread} />);
      await screen.getByRole("button", { name: "Open To review" }).click();
      expect(useSurfaceState.getState().byPerson[personal]).toEqual({ tab: "memory", folded: [] });
      expect(
        Object.values(useRightPanelStore.getState().byThreadKey).flatMap((panel) => panel.surfaces),
      ).toContainEqual({ id: "orchestrator", kind: "orchestrator" });
      await expect
        .element(screen.getByRole("region", { name: "Memory roundup" }))
        .not.toBeInTheDocument();
    }
    useRightPanelStore.setState({ byThreadKey: panels });
    await using screen = await render(<MemoryRoundupCard thread={thread} />);
    await screen.getByRole("button", { name: "Later" }).click();
    await expect
      .element(screen.getByRole("region", { name: "Memory roundup" }))
      .not.toBeInTheDocument();
    expect(useRightPanelStore.getState().byThreadKey).toEqual(panels);
  } finally {
    useRightPanelStore.setState({ byThreadKey: panels });
    useSurfaceState.setState({ byPerson: before });
  }
});

it("shows no card when it is not due, in any chat but the main one, or to anyone but a person", async () => {
  using _storage = keepBrowserStorage();
  using _designated = designated("main-orchestrator");
  const none = async (element: React.ReactElement) => {
    await using screen = await render(element);
    await expect.element(screen.getByRole("region")).not.toBeInTheDocument();
  };
  arrange({ due: false, items: [] });
  await none(<MemoryRoundupCard thread={thread} />);
  arrange();
  await none(
    <MemoryRoundupCard thread={{ environmentId: ENVIRONMENT, threadId: "some-chat" } as never} />,
  );
  arrange({}, false);
  await none(<MemoryRoundupCard thread={thread} />);
  expect(memory.calls).toEqual([]);
});

it("lets a person choose the roundup and keeps the choice the server gave", async () => {
  using _storage = keepBrowserStorage();
  arrange({ mode: "off", due: false, count: 0, items: [] });
  await using screen = await render(setting());
  const choice = screen.getByLabelText("Memory roundup on This computer");
  await expect.element(choice).toHaveValue("off");
  await choice.selectOptions("onOpen");
  expect(memory.calls).toContainEqual({ kind: "set", mode: "onOpen" });
  await expect.element(choice).toHaveValue("onOpen");
});

it("shows the roundup as words, with no control, to anyone but a person", async () => {
  using _storage = keepBrowserStorage();
  arrange({ mode: "daily" }, false);
  await using screen = await render(setting());
  await expect.element(screen.getByText("Once a day")).toBeVisible();
  await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
});

it("says so when the server refuses the choice", async () => {
  using _storage = keepBrowserStorage();
  arrange({ mode: "off", due: false, count: 0, items: [] });
  await using screen = await render(setting());
  memory.refuse = "Only a person can change this, from their own device.";
  await screen.getByLabelText("Memory roundup on This computer").selectOptions("daily");
  await expect.element(screen.getByText(/Only a person can change this/)).toBeVisible();
  await expect.element(screen.getByLabelText("Memory roundup on This computer")).toHaveValue("off");
});

forEachViewport("memory roundup card", async (at) => {
  using _storage = keepBrowserStorage();
  using _designated = designated("main-orchestrator");
  arrange();
  await using screen = await render(
    <div className="mx-auto max-w-3xl p-4">
      <MemoryRoundupCard thread={thread} />
    </div>,
  );
  const card = screen.getByRole("region", { name: "Memory roundup" });
  await expect.element(card).toBeVisible();
  expectNoPageScroll();
  expectUnclipped(card.element(), "the roundup card");
  expectReadableLines(card.element() as HTMLElement, "the roundup card");
  for (const name of ["Open To review", "Later"])
    expectUnclipped(screen.getByRole("button", { name }).element(), name);
  await at.screenshot();
});

forEachViewport("memory roundup setting", async (at) => {
  using _storage = keepBrowserStorage();
  arrange({ mode: "daily" });
  await using screen = await render(setting());
  const choice = screen.getByLabelText("Memory roundup on This computer");
  await expect.element(choice).toBeVisible();
  expectNoPageScroll();
  expectUnclipped(choice.element(), "the roundup choice");
  await at.screenshot();
});
