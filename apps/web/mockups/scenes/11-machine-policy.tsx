import type { BanneretRelayMachine } from "@t3tools/contracts";
import { useEffect } from "react";

import { enrolmentRpc } from "~/banneret/enrolmentStore";
import {
  MachinePolicyBadge,
  MachinePolicyOutdatedNote,
  MachinePolicyRefusedNote,
  PolicyRefusedBanner,
  type PolicyRefusal,
} from "~/banneret/MachinePolicy";
import { TeamFrame } from "~/banneret/TeamFrame";
import { PageHeader } from "~/banneret/ui/PageHeader";
import { QuietLine } from "~/banneret/ui/QuietLine";
import { LAYOUT_PAGE } from "~/banneret/ui/tokens";
import { openWorkspaceDialog } from "~/banneret/workspacesStore";
import { Route as TeamRoute } from "~/routes/_chat.team";
import { joinCompany } from "../company";
import { Inject } from "../Inject";
import { noop } from "../noop";
import type { Scene } from "../scene";
import { RELAY, THREADS, threadPath } from "../world";

const REFUSED: Record<string, PolicyRefusal> = {
  refusedSig: "signature",
  refusedNew: "appTooOld",
  refusedOld: "older",
};

const machine = (
  label: string,
  kind: string,
  thisMachine: boolean,
  connected = true,
): BanneretRelayMachine => ({
  id: label,
  label,
  kind,
  hostname: label.toLowerCase().replaceAll(" ", "-"),
  os: "linux",
  ownerLogin: "member",
  connected,
  lastHeardAt: null,
  revocable: !thisMachine,
  thisMachine,
});

const row = (label: string) => () =>
  [...document.querySelectorAll('ul[aria-label="Machines"] > li')].find((item) =>
    item.querySelector("p")?.textContent?.startsWith(label),
  );

function OnRow({
  label,
  badge,
  note,
}: {
  readonly label: string;
  readonly badge: "outdated" | "refused";
  readonly note: React.ReactNode;
}) {
  return (
    <>
      <Inject anchor={() => row(label)()?.querySelector("p")} place="last">
        <MachinePolicyBadge status={badge} />
      </Inject>
      <Inject anchor={() => row(label)()?.querySelector("div")} place="last">
        {note}
      </Inject>
    </>
  );
}

function Dialog({ state }: { readonly state: string }) {
  useEffect(() => openWorkspaceDialog({ kind: "machines", origin: RELAY }), []);
  const refused = REFUSED[state];
  if (refused)
    return (
      <OnRow label="Laptop" badge="refused" note={<MachinePolicyRefusedNote reason={refused} />} />
    );
  if (state === "thisOutdated")
    return (
      <OnRow label="Laptop" badge="outdated" note={<MachinePolicyOutdatedNote thisMachine />} />
    );
  if (state === "otherOutdated")
    return (
      <OnRow
        label="Build server"
        badge="outdated"
        note={<MachinePolicyOutdatedNote thisMachine={false} />}
      />
    );
  return null;
}

function RefusedTeamPage() {
  return (
    <TeamFrame company="Northstar">
      <div className="mx-auto flex min-h-0 w-full flex-1 flex-col gap-4" {...LAYOUT_PAGE}>
        <PageHeader title="Team" />
        <PolicyRefusedBanner company="Northstar" reason="signature" onSeeMachine={noop} />
        <QuietLine fact="Team comes back when this computer gets a policy it can trust." />
      </div>
    </TeamFrame>
  );
}

const scene: Scene = {
  path: (state) => (state === "banner" ? "/team" : threadPath(THREADS.header)),
  setup: (state) => {
    joinCompany({ admin: true });
    enrolmentRpc.machines = async () => ({
      ok: true,
      value: {
        items: [
          machine("Laptop", "laptop", true),
          machine("Build server", "server", false, state !== "otherOutdated"),
          machine("Studio PC", "desktop", false),
        ],
        nextCursor: null,
      },
    });
    if (state === "banner") TeamRoute.update({ component: RefusedTeamPage });
  },
  Layer: ({ state }) => (state === "banner" ? null : <Dialog state={state} />),
};
export default scene;
