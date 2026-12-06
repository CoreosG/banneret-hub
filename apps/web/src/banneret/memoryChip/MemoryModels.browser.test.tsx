import type { MemoryModelsRequest, MemoryModelsView } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { SettingsPageContainer } from "../../components/settings/settingsLayout";
import { keepBrowserStorage } from "../test/browserStorage";
import {
  expectNoPageScroll,
  expectReadableLines,
  expectUnclipped,
  forEachViewport,
} from "../test/viewports";
import { ENVIRONMENT, entry, models } from "./fixtures.testkit";
import { MemoryModelsSettings } from "./MemoryModelsSettings";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

const memory = vi.hoisted(() => ({
  view: undefined as unknown as MemoryModelsView,
  person: true,
  refuse: undefined as string | undefined,
  calls: [] as unknown[],
}));
vi.mock(import("./client"), async () => ({
  useVerifiedPerson: () => memory.person,
  callModels: async (_environment: unknown, input: MemoryModelsRequest) => {
    memory.calls.push(input);
    if (input.kind === "read") return { ok: true as const, value: memory.view };
    if (memory.refuse) return { ok: false as const, message: memory.refuse };
    // The server answers with the list it saved, each entry given its place.
    memory.view = {
      ...memory.view,
      sameProviderOnly: input.sameProviderOnly,
      entries: input.entries.map((e) => entry(e.instanceId, e.model, { local: e.local })),
    };
    return { ok: true as const, value: memory.view };
  },
  callBudget: vi.fn(),
  callRoundup: vi.fn(),
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentProviders: () =>
    new Map([
      [
        ENVIRONMENT,
        [
          {
            instanceId: "claude-a",
            driver: "claudeAgent",
            displayName: "Claude · person-a",
            enabled: true,
            installed: true,
            models: [{ slug: "claude-haiku-5-5", name: "Haiku 5.5" }],
          },
          {
            instanceId: "codex-a",
            driver: "codex",
            displayName: "Codex · person-a",
            enabled: true,
            installed: true,
            models: [
              { slug: "gpt-5.5-mini", name: "GPT-5.5 mini" },
              { slug: "gpt-5.5", name: "GPT-5.5" },
            ],
          },
        ],
      ],
    ]) as never,
}));

const arrange = (change: Partial<MemoryModelsView> = {}, person = true) => {
  memory.view = models(change);
  memory.person = person;
  memory.refuse = undefined;
  memory.calls = [];
};
const page = () => (
  <SettingsPageContainer>
    <MemoryModelsSettings environmentId={ENVIRONMENT} label="This computer" />
  </SettingsPageContainer>
);
const lastSet = () =>
  memory.calls.findLast((call) => (call as { kind: string }).kind === "set") as Extract<
    MemoryModelsRequest,
    { kind: "set" }
  >;

it("lists the models in order with each one's status and why it cannot answer", async () => {
  using _storage = keepBrowserStorage();
  arrange();
  await using screen = await render(page());
  const list = screen.getByRole("list", { name: "Memory models" });
  await expect.element(list).toBeVisible();
  const rows = list.element().querySelectorAll("li");
  expect([...rows].map((row) => row.getAttribute("data-memory-model-status"))).toEqual([
    "unavailable",
    "active",
    "standby",
  ]);
  await expect.element(list.getByText("Over its usage limit until 14:00.")).toBeVisible();
  await expect.element(list.getByText("Answering now")).toBeVisible();
  await expect.element(list.getByText("Next in line")).toBeVisible();
  await expect.element(list.getByText("Runs on this machine")).toBeVisible();
  const now = screen.getByLabelText("Right now");
  await expect.element(now.getByText("gpt-5.5-mini", { exact: true })).toBeVisible();
  await expect
    .element(now.getByText(/claude-haiku-5-5: was over its limit\. gpt-5\.5-mini took over\./))
    .toBeVisible();
  expect(document.body.textContent).not.toMatch(/[$€£]\s?\d|\d\s?(USD|EUR|dollars?)/i);
});

it("lets a person reorder, remove and add, and saves what they chose", async () => {
  using _storage = keepBrowserStorage();
  arrange();
  await using screen = await render(page());
  await screen.getByRole("button", { name: "Move gpt-5.5-mini up" }).click();
  expect(lastSet().entries.map((e) => e.model)).toEqual([
    "gpt-5.5-mini",
    "claude-haiku-5-5",
    "llama-small",
  ]);
  await expect.element(screen.getByRole("button", { name: "Move gpt-5.5-mini up" })).toBeDisabled();
  await screen.getByRole("button", { name: "Remove llama-small" }).click();
  expect(lastSet().entries.map((e) => e.model)).toEqual(["gpt-5.5-mini", "claude-haiku-5-5"]);
  await screen.getByLabelText("Provider for the new memory model").selectOptions("codex-a");
  await screen.getByLabelText("New memory model").selectOptions("gpt-5.5");
  await screen.getByRole("button", { name: "Add model" }).click();
  expect(lastSet().entries.at(-1)).toEqual({
    instanceId: "codex-a",
    model: "gpt-5.5",
    local: false,
  });
  await expect
    .element(
      screen.getByRole("list", { name: "Memory models" }).getByText("gpt-5.5", { exact: true }),
    )
    .toBeVisible();
});

it("turns Same provider only on and off, and says what each means", async () => {
  using _storage = keepBrowserStorage();
  arrange();
  await using screen = await render(page());
  await expect.element(screen.getByText(/adding a model here is your permission/)).toBeVisible();
  await screen.getByRole("switch", { name: "Same provider only" }).click();
  expect(lastSet().sameProviderOnly).toBe(true);
  await expect
    .element(screen.getByText(/Local models count as allowed because nothing leaves this machine/))
    .toBeVisible();
});

it("says plainly when no entry can answer and the memory work is skipped", async () => {
  using _storage = keepBrowserStorage();
  arrange({
    entries: [
      entry("claude-a", "claude-haiku-5-5", { status: "unavailable", reason: "Signed out." }),
    ],
    active: null,
    lastFallback: null,
    warning: {
      at: "2026-12-06T08:00:00.000Z",
      text: "No memory model can answer, so memory work is skipped.",
    },
  });
  await using screen = await render(page());
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("No memory model can answer, so memory work is skipped.");
  await expect.element(screen.getByText("No model", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("None yet")).toBeVisible();
});

it("shows the list read-only to anyone who is not a verified person", async () => {
  using _storage = keepBrowserStorage();
  arrange({}, false);
  await using screen = await render(page());
  await expect.element(screen.getByRole("list", { name: "Memory models" })).toBeVisible();
  for (const name of [/Move .* up/, /Move .* down/, /Remove /, "Add model"])
    await expect.element(screen.getByRole("button", { name })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("switch", { name: "Same provider only" })).toBeDisabled();
  await expect.element(screen.getByText(/Only a person can change this list/)).toBeVisible();
});

it("shows the server's refusal and keeps the list it had", async () => {
  using _storage = keepBrowserStorage();
  arrange();
  await using screen = await render(page());
  memory.refuse = "Only a person can change this, from their own device.";
  await screen.getByRole("button", { name: "Remove llama-small" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Only a person can change this, from their own device.");
  await expect.element(screen.getByRole("button", { name: "Remove llama-small" })).toBeVisible();
});

forEachViewport("memory models settings", async (at) => {
  using _storage = keepBrowserStorage();
  arrange({}, true);
  await using screen = await render(<div className="h-dvh overflow-y-auto">{page()}</div>);
  const region = screen.getByRole("region", { name: "Memory models on This computer" });
  await expect.element(region).toBeVisible();
  expectNoPageScroll();
  expectUnclipped(region.element(), "the memory models card");
  const element = region.element() as HTMLElement;
  expect(element.scrollWidth, "the card does not scroll sideways").toBeLessThanOrEqual(
    element.clientWidth + 1,
  );
  expectReadableLines(element, "the memory models card");
  for (const name of [
    "Move gpt-5.5-mini up",
    "Move gpt-5.5-mini down",
    "Remove gpt-5.5-mini",
    "Add model",
  ])
    expectUnclipped(screen.getByRole("button", { name }).element(), name);
  await at.screenshot();
});
