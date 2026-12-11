// The main orchestrator's suggestion to demote a quiet project orchestrator, as a card in its chat.
import {
  BANNERET_PROJECT_ORCHESTRATOR_WS_METHOD,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type ProjectOrchestratorList,
  type ProjectOrchestratorRequest,
} from "@t3tools/contracts";
import { RegistryContext } from "@effect/atom-react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { relayKey } from "./enrolmentStore";
import { PERSONAL_ORIGIN, useOrchestrators } from "./orchestratorStore";
import { ThreadProjectOffers } from "./ThreadProjectOffers";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectUnclipped, forEachViewport } from "./test/viewports";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

/** The machine: what it lists, what it was asked, and whether it refuses an answer. */
const machine = vi.hoisted(() => ({
  list: null as unknown,
  asked: [] as unknown[],
  refuses: false,
}));
vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => {
  const real = await original();
  return {
    ...real,
    createEnvironmentRpcCommand: ((runtime: never, options: { readonly tag: string }) =>
      options.tag === BANNERET_PROJECT_ORCHESTRATOR_WS_METHOD
        ? { offers: true }
        : real.createEnvironmentRpcCommand(runtime, options as never)) as never,
    runAtomCommand: (async (...args: Parameters<typeof real.runAtomCommand>) => {
      if (!(args[1] as { offers?: boolean }).offers) return real.runAtomCommand(...args);
      const { input } = args[2] as { readonly input: ProjectOrchestratorRequest };
      if (input.kind !== "list") {
        machine.asked.push(input);
        if (machine.refuses) return AsyncResult.failure(Cause.fail("refused"));
        if (input.kind === "suggestion") {
          const list = machine.list as ProjectOrchestratorList;
          machine.list = {
            ...list,
            orchestrators: list.orchestrators.filter((row) => row.project !== input.projectId),
          };
        }
      }
      return AsyncResult.success(machine.list);
    }) as never,
  };
});

const main = ThreadId.make("main");
const orchestrator = (project: string, name: string, suggestDemote: boolean) => ({
  project: ProjectId.make(project),
  projectName: name,
  thread: ThreadId.make(`${project}-orchestrator`),
  status: "idle" as const,
  agents: 0,
  lastReportAt: null,
  suggestDemote,
});

let machines = 0;
/** A machine of its own for each case, so one case's list is never another's. */
function setUp(options: { readonly designated?: ThreadId; readonly refuses?: boolean } = {}) {
  const environmentId = EnvironmentId.make(`demote-${++machines}`);
  machine.list = {
    offers: [],
    orchestrators: [
      orchestrator("notes", "Field Notes", true),
      orchestrator("atlas", "Atlas", false),
    ],
    neverFor: [],
  } satisfies ProjectOrchestratorList;
  machine.asked = [];
  machine.refuses = options.refuses ?? false;
  useOrchestrators.setState({
    byRelay: {
      [relayKey({ environmentId, relayOrigin: PERSONAL_ORIGIN })]: {
        main: options.designated ?? main,
        projects: {},
      },
    },
  });
  return {
    environmentId,
    [Symbol.dispose]: () => useOrchestrators.setState({ byRelay: {} }),
  };
}

const mount = (environmentId: EnvironmentId) => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <ThreadProjectOffers environmentId={environmentId} threadId={main} />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <RouterProvider router={router as never} />
    </RegistryContext.Provider>,
  );
};

const card = () => page.getByRole("region", { name: "Demote the orchestrator of Field Notes?" });

it("suggests demoting only the quiet orchestrator, and Keep takes the card away", async () => {
  using _storage = keepBrowserStorage();
  using chat = setUp();
  await using _screen = await mount(chat.environmentId);

  await expect.element(card()).toBeVisible();
  await expect.element(card().getByText("No agents running")).toBeVisible();
  await expect.element(card().getByText("No report yet")).toBeVisible();
  await expect
    .element(page.getByRole("region", { name: "Demote the orchestrator of Atlas?" }))
    .not.toBeInTheDocument();

  await userEvent.click(card().getByRole("button", { name: "Keep" }));
  await expect.element(card()).not.toBeInTheDocument();
  expect(machine.asked).toEqual([
    { kind: "suggestion", workspaceId: "personal", projectId: "notes", answer: "keep" },
  ]);
});

it("says nothing changed when the machine refuses, and Demote works on the next try", async () => {
  using _storage = keepBrowserStorage();
  using chat = setUp({ refuses: true });
  await using _screen = await mount(chat.environmentId);

  await userEvent.click(card().getByRole("button", { name: "Demote" }));
  await expect
    .element(card().getByRole("alert"))
    .toHaveTextContent("Couldn't save that. Nothing changed. Try again.");

  machine.refuses = false;
  await userEvent.click(card().getByRole("button", { name: "Demote" }));
  await expect.element(card()).not.toBeInTheDocument();
  expect(machine.asked).toHaveLength(2);
  expect(machine.asked[1]).toMatchObject({ projectId: "notes", answer: "demote" });
});

it("suggests nothing outside the main orchestrator's chat", async () => {
  using _storage = keepBrowserStorage();
  using chat = setUp({ designated: ThreadId.make("somewhere-else") });
  await using _screen = await mount(chat.environmentId);
  await expect.element(page.getByRole("region")).not.toBeInTheDocument();
});

forEachViewport("the demote suggestion card", async (at) => {
  using _storage = keepBrowserStorage();
  using chat = setUp();
  await using _screen = await mount(chat.environmentId);
  await expect.element(card()).toBeVisible();
  expectUnclipped(card().element(), "demote card", "x");
  await at.screenshot();
});
