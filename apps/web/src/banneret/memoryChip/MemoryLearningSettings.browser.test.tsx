import type { MemoryRoundupRequest, MemoryRoundupView } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { SettingsPageContainer } from "../../components/settings/settingsLayout";
import { keepBrowserStorage } from "../test/browserStorage";
import { expectNoPageScroll, expectUnclipped, forEachViewport } from "../test/viewports";
import { ENVIRONMENT, learning, roundup } from "./fixtures.testkit";
import { MemoryLearningRows } from "./MemoryLearningSettings";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

const memory = vi.hoisted(() => ({
  view: undefined as unknown as MemoryRoundupView,
  refuse: undefined as string | undefined,
  calls: [] as unknown[],
}));
vi.mock(import("./client"), async () => ({
  callRoundup: async (_environment: unknown, input: MemoryRoundupRequest) => {
    memory.calls.push(input);
    if (input.kind === "setIdleLearning" || input.kind === "setNoteFade") {
      if (memory.refuse) return { ok: false as const, message: memory.refuse };
      const now = memory.view.learning!;
      memory.view = {
        ...memory.view,
        learning:
          input.kind === "setNoteFade"
            ? { ...now, fade: input.fade }
            : { ...now, idleLearning: input.idleLearning, idleMinutes: input.idleMinutes },
      };
    }
    return { ok: true as const, value: memory.view };
  },
  callBudget: vi.fn(),
  callModels: vi.fn(),
}));

const arrange = (settings = learning(), person = true) => {
  memory.view = roundup({ person, learning: settings });
  memory.refuse = undefined;
  memory.calls = [];
};
const rows = () => (
  <SettingsPageContainer>
    <MemoryLearningRows environmentId={ENVIRONMENT} label="This computer" />
  </SettingsPageContainer>
);
const IDLE = "Learn from idle chats on This computer";
const MINUTES = "Minutes of quiet before a chat is read";

it("ships idle learning off, and turns it on with the person's quiet time", async () => {
  using _storage = keepBrowserStorage();
  arrange();
  await using screen = await render(rows());
  const idle = screen.getByRole("switch", { name: IDLE });
  const minutes = screen.getByRole("spinbutton", { name: MINUTES });
  await expect.element(idle).not.toBeChecked();
  await expect.element(minutes).not.toBeInTheDocument();
  await idle.click();
  await expect.element(idle).toBeChecked();
  expect(memory.calls).toContainEqual({
    kind: "setIdleLearning",
    idleLearning: true,
    idleMinutes: 30,
  });
  await expect.element(minutes).toHaveValue(30);
  const save = screen.getByRole("button", { name: "Save time" });
  await minutes.fill("4");
  await expect.element(screen.getByText("Enter 5 to 10080 minutes.")).toBeVisible();
  await expect.element(save).toBeDisabled();
  await minutes.fill("45");
  await save.click();
  await vi.waitFor(() =>
    expect(memory.calls).toContainEqual({
      kind: "setIdleLearning",
      idleLearning: true,
      idleMinutes: 45,
    }),
  );
  await expect.element(minutes).toHaveValue(45);
});

it("saves the fade days, and holds back a note archived before it is stale", async () => {
  using _storage = keepBrowserStorage();
  arrange();
  await using screen = await render(rows());
  const archive = screen.getByRole("spinbutton", { name: "Notes: archived after (days)" });
  const save = screen.getByRole("button", { name: "Save days" });
  await expect.element(archive).toHaveValue(90);
  await expect.element(save).toBeDisabled();
  await archive.fill("40");
  await expect
    .element(screen.getByText("Enter whole days. A note must go stale before it is archived."))
    .toBeVisible();
  await expect.element(save).toBeDisabled();
  await archive.fill("120");
  await save.click();
  await vi.waitFor(() =>
    expect(memory.calls).toContainEqual({
      kind: "setNoteFade",
      fade: { staleDays: 45, archiveDays: 120, skillStaleDays: 90, skillArchiveDays: 180 },
    }),
  );
  await expect.element(archive).toHaveValue(120);
  await expect.element(save).toBeDisabled();
});

it("keeps the switch off and says why when the server refuses", async () => {
  using _storage = keepBrowserStorage();
  arrange();
  await using screen = await render(rows());
  memory.refuse = "Only a person can change memory, from their own device.";
  const idle = screen.getByRole("switch", { name: IDLE });
  await idle.click();
  await expect.element(screen.getByText(/Only a person can change memory/)).toBeVisible();
  await expect.element(idle).not.toBeChecked();
});

it("shows the settings as words, with no control, to anyone but a person", async () => {
  using _storage = keepBrowserStorage();
  arrange(learning(), false);
  await using screen = await render(rows());
  await expect.element(screen.getByText("Off", { exact: true })).toBeVisible();
  await expect
    .element(
      screen.getByText("Notes are stale after 45 days and archived after 90. Skills: 90 and 180."),
    )
    .toBeVisible();
  await expect.element(screen.getByRole("switch")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("spinbutton")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
});

it("says the switch does nothing while capture is off in the file", async () => {
  using _storage = keepBrowserStorage();
  arrange(learning({ captureOff: true }));
  await using screen = await render(rows());
  await expect
    .element(screen.getByText(/Learning from chats is off in memory-capture.json/))
    .toBeVisible();
});

forEachViewport("memory learning settings", async (at) => {
  using _storage = keepBrowserStorage();
  arrange(learning({ idleLearning: true }));
  await using screen = await render(rows());
  const idle = screen.getByRole("switch", { name: IDLE });
  await expect.element(idle).toBeVisible();
  expectNoPageScroll();
  expectUnclipped(idle.element(), "the idle learning switch");
  for (const name of ["Save time", "Save days"])
    expectUnclipped(screen.getByRole("button", { name }).element(), name, "x");
  await at.screenshot();
});
