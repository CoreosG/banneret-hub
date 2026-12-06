import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { relayKey } from "../enrolmentStore";
import { useOrchestrators } from "../orchestratorStore";
import { keepBrowserStorage } from "../test/browserStorage";
import { COMPANY, ENVIRONMENT, status } from "./fixtures.testkit";
import { UsageSwitchCards } from "./UsageSwitchCard";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

const owner = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("./threadWorkspace", () => ({ useThreadOwningWorkspace: () => owner.value }));
vi.mock("./store", () => ({
  useUsageGuard: (environment: unknown) => (environment ? status() : undefined),
  useCanChangeUsageGuard: () => true,
  switchAction: vi.fn(),
}));

const thread = { environmentId: ENVIRONMENT, threadId: "orch" } as never;
const orchestrate = (threadId: string) =>
  useOrchestrators.setState({
    byRelay: {
      [relayKey({ environmentId: ENVIRONMENT, relayOrigin: "" })]: {
        main: threadId as never,
        projects: {},
      },
    },
  });
/** Forgets the orchestrator designations when the test ends. */
const designated = (threadId: string): Disposable => {
  orchestrate(threadId);
  return { [Symbol.dispose]: () => useOrchestrators.setState({ byRelay: {} }) };
};

it("shows the card of the workspace that owns the thread, not the one the window shows", async () => {
  using _storage = keepBrowserStorage();
  using _designated = designated("orch");
  owner.value = COMPANY;
  await using screen = await render(<UsageSwitchCards thread={thread} />);
  // The company workspace's card is waiting for an OK; Personal's is a report. Only the owner's shows.
  await expect.element(screen.getByRole("region", { name: "Usage guard switch" })).toBeVisible();
  await expect
    .element(screen.getByRole("region", { name: "Usage guard switch report" }))
    .not.toBeInTheDocument();
});

it("shows the owner's report in Personal's thread, and nothing while no workspace owns it", async () => {
  using _storage = keepBrowserStorage();
  using _designated = designated("orch");
  owner.value = "personal";
  {
    await using screen = await render(<UsageSwitchCards thread={thread} />);
    await expect
      .element(screen.getByRole("region", { name: "Usage guard switch report" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Usage guard switch" }))
      .not.toBeInTheDocument();
  }
  owner.value = null;
  await using screen = await render(<UsageSwitchCards thread={thread} />);
  await expect.element(screen.getByRole("region")).not.toBeInTheDocument();
});

it("shows no card in a thread that is not an orchestrator", async () => {
  using _storage = keepBrowserStorage();
  using _designated = designated("another");
  owner.value = COMPANY;
  await using screen = await render(<UsageSwitchCards thread={thread} />);
  await expect.element(screen.getByRole("region")).not.toBeInTheDocument();
});
