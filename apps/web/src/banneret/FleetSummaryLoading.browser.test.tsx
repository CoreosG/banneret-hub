// Banneret Hub: the Environments map summary never shows a machine count before the links it
// depends on are read.
import { CROSS_WORKSPACE_WS_METHODS, EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { AppRouteModal } from "../components/AppRouteModal";
import { FleetDetails } from "../components/settings/EnvironmentsMapDetails";
import {
  buildFleetGraph,
  fleetEnvironmentNodeId,
  type FleetEnvironmentInput,
  fleetStacks,
} from "../components/settings/environmentsMap.logic";
import { forEachViewport } from "./test/viewports";

vi.mock("../components/chat/GlobalVoiceInputIndicator", () => ({
  GlobalVoiceInputIndicator: () => null,
}));
vi.mock("./firstDeviceStatus", () => ({ useFirstDeviceStatus: () => null }));
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...original,
    createEnvironmentRpcCommand: (
      ...args: Parameters<typeof original.createEnvironmentRpcCommand>
    ) =>
      args[1].tag === CROSS_WORKSPACE_WS_METHODS.list
        ? { permissionAtom: () => Atom.make(true) }
        : original.createEnvironmentRpcCommand(...args),
    runAtomCommand: async () => ({
      _tag: "Success",
      value: {
        grantsEnabled: true,
        person: true,
        incoming: [
          {
            linkId: "new-incoming",
            label: "Only linked in",
            environmentId: null,
            pairedAt: "2026-11-19T12:00:00Z",
          },
        ],
      },
    }),
  };
});

const linkedAt = DateTime.makeUnsafe("2026-11-19T12:00:00.000Z");
const hub = (outgoing: FleetEnvironmentInput["outgoing"]): FleetEnvironmentInput => ({
  environmentId: EnvironmentId.make("hub"),
  label: "hub",
  machine: "server",
  phase: "connected",
  enabled: true,
  routes: [],
  activeRouteId: null,
  refusedRouteIds: [],
  offersLinks: true,
  canWriteAccess: true,
  hasLinkAddress: true,
  outgoing,
});
const loaded: FleetEnvironmentInput["outgoing"] = {
  state: "loaded",
  links: Array.from({ length: 3 }, (_, index) => ({
    environmentId: EnvironmentId.make(`vm-${index + 1}`),
    label: `vm-${index + 1}`,
    urls: [],
    access: "approval-required",
    linkedAt,
    expiresAt: DateTime.makeUnsafe("2027-01-01T00:00:00.000Z"),
    lastReachedAt: null,
    lastError: null,
    status: "reachable",
  })),
};

const summary = (outgoing: FleetEnvironmentInput["outgoing"], selectHub = false) => {
  const graph = buildFleetGraph({
    clientLabel: "This browser",
    environments: [hub(outgoing)],
    connectMachines: [],
    now: linkedAt,
  });
  return render(
    <AppRouteModal label="Settings">
      <FleetDetails
        graph={graph}
        stacks={fleetStacks(graph, new Set())}
        environments={[]}
        connectProblem={null}
        selection={
          selectHub ? { kind: "node", id: fleetEnvironmentNodeId(EnvironmentId.make("hub")) } : null
        }
        found={null}
        onSelect={() => {}}
        onLinkFrom={() => {}}
        onLinkBack={() => {}}
        onToggleStack={() => {}}
        renderSavedEnvironment={() => null}
        renderConnectMachine={() => null}
        onAddEnvironment={() => {}}
      />
    </AppRouteModal>,
    { router: "/settings/connections" },
  );
};

it("uses a neutral skeleton while a connected machine's links load", async () => {
  await using _screen = await summary({ state: "loading" });
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings.getByRole("status", { name: "Reading links" })).toBeVisible();
  expect(settings.element().textContent).not.toMatch(/\d+ machines?|Loading links/);
});

it("counts machines and links once they are read", async () => {
  await using _screen = await summary(loaded);
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings.getByText("4 machines, 3 links")).toBeVisible();
  expect(settings.element().textContent).not.toContain("Loading");
});

forEachViewport(
  "environment details distinguish incoming links from outgoing links",
  async (at) => {
    await using _screen = await summary(loaded, true);
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect
      .element(settings.getByRole("heading", { name: "Links to 3 machines" }))
      .toBeVisible();
    await expect.element(settings.getByRole("heading", { name: "Incoming links" })).toBeVisible();
    await expect.element(settings.getByText("Only linked in")).toBeVisible();
    await expect
      .element(settings.getByText("A cross-workspace grant here applies", { exact: false }))
      .toBeVisible();
    await expect.element(settings.getByText("vm-1", { exact: true })).toBeVisible();
    await at.screenshot();
  },
);
