// Banneret Hub: the Environments map summary never shows a machine count before the links it
// depends on are read.
import { EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { AppRouteModal } from "../components/AppRouteModal";
import { FleetDetails } from "../components/settings/EnvironmentsMapDetails";
import {
  buildFleetGraph,
  type FleetEnvironmentInput,
  fleetStacks,
} from "../components/settings/environmentsMap.logic";

vi.mock("../components/chat/GlobalVoiceInputIndicator", () => ({
  GlobalVoiceInputIndicator: () => null,
}));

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

const summary = (outgoing: FleetEnvironmentInput["outgoing"]) => {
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
        selection={null}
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

it("says only Loading… while a connected machine's links load", async () => {
  await using _screen = await summary({ state: "loading" });
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings.getByText("Loading…", { exact: true })).toBeVisible();
  expect(settings.element().textContent).not.toMatch(/\d+ machines?|Loading links/);
});

it("counts machines and links once they are read", async () => {
  await using _screen = await summary(loaded);
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings.getByText("4 machines, 3 links")).toBeVisible();
  expect(settings.element().textContent).not.toContain("Loading");
});
