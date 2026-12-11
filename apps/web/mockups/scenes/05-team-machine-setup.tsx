import { TeamFrame } from "~/banneret/TeamFrame";
import { type SetupMachine, type TeamSetup, TeamSetupView } from "~/banneret/TeamSetupView";
import { LAYOUT_PAGE } from "~/banneret/ui/tokens";
import { PageHeader } from "~/banneret/ui/PageHeader";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Route as TeamRoute } from "~/routes/_chat.team";
import { joinCompany } from "../company";
import { noop } from "../noop";
import type { Scene } from "../scene";

const LATEST = "a41f9c2e7b0d4c93815f6a2d90bb41e3c7a5d812";
const OLDER = "7d02e18c4a6f9b21d3e05c7788ab19f4e2c60b57";
const machine = (
  name: string,
  kind: SetupMachine["kind"],
  status: SetupMachine["status"],
  version: string | null,
): SetupMachine => ({ name, kind, status, version });

const LAPTOP = machine("Laptop", "laptop", "inSync", LATEST);
const TRAVEL = machine("Travel laptop", "laptop", "off", null);

const SETUPS: Record<string, TeamSetup> = {
  normal: {
    state: "machines",
    latest: LATEST,
    machines: [
      LAPTOP,
      machine("Build server", "server", "updating", OLDER),
      machine("Studio PC", "desktop", "inSync", LATEST),
      TRAVEL,
    ],
  },
  drift: {
    state: "machines",
    latest: LATEST,
    machines: [
      machine("Studio PC", "desktop", "changed", LATEST),
      machine("Build server", "server", "behind", OLDER),
      LAPTOP,
      TRAVEL,
    ],
  },
  off: { state: "off" },
  unavailable: { state: "unavailable" },
  error: { state: "error" },
};

function Page({ state }: { readonly state: string }) {
  return (
    <TeamFrame company="Northstar">
      <div className="mx-auto flex min-h-0 w-full flex-1 flex-col gap-4" {...LAYOUT_PAGE}>
        <PageHeader title="Team">
          <ToggleGroup aria-label="View" value={["Setup"]}>
            {["Office", "List", "Setup"].map((view) => (
              <Toggle key={view} value={view} className="w-17 justify-center">
                {view}
              </Toggle>
            ))}
          </ToggleGroup>
        </PageHeader>
        <TeamSetupView
          setup={SETUPS[state]!}
          onTurnOn={noop}
          onOpenSettings={noop}
          onRetry={noop}
        />
      </div>
    </TeamFrame>
  );
}

const scene: Scene = {
  path: () => "/team",
  setup: (state) => {
    joinCompany({ admin: true });
    TeamRoute.update({ component: () => <Page state={state} /> });
  },
};
export default scene;
