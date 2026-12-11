// Banneret Hub: the company's signed machine policy as the product shows it. A company that never
// gave this machine a policy key sends no policy state, so nothing here appears.
import type {
  BanneretEnrolmentView,
  BanneretFeature,
  BanneretMachinePolicyStatus,
  BanneretRelayMachine,
} from "@t3tools/contracts";

import {
  MachinePolicyBadge,
  MachinePolicyOutdatedNote,
  MachinePolicyRefusedNote,
  PolicyRefusedBanner,
  type PolicyRefusal,
} from "./MachinePolicy";
import { machinePolicyRow } from "./machinePolicy.logic";
import { PageHeader } from "./ui/PageHeader";
import { QuietLine } from "./ui/QuietLine";
import { openWorkspaceDialog } from "./workspacesStore";

type Props = {
  readonly machine: BanneretRelayMachine;
  /** What the machine reading the list says about its own policy. */
  readonly own: BanneretMachinePolicyStatus | undefined;
};

export function MachinePolicyMark({ machine, own }: Props) {
  const row = machinePolicyRow(machine, own);
  return row ? <MachinePolicyBadge status={row.status} /> : null;
}

export function MachinePolicyNote({
  machine,
  own,
  relayOutdated,
}: Props & { readonly relayOutdated: boolean }) {
  const row = machinePolicyRow(machine, own, relayOutdated);
  if (!row) return null;
  if (row.status === "refused") return <MachinePolicyRefusedNote reason={row.refusal} />;
  // The note about another machine says what happens once it is back online.
  return row.thisMachine || row.offline ? (
    <MachinePolicyOutdatedNote thisMachine={row.thisMachine} />
  ) : null;
}

const PAGE_NAMES: Partial<Record<BanneretFeature, string>> = {
  today: "Today",
  teamOffice: "Team",
  teamChat: "Chats",
  boards: "Boards",
  maps: "Map",
  needsYou: "Needs you",
  feed: "Feed",
  sharedMachines: "Shared machines",
};

/** In place of a company page on a machine that refused the company's policy. */
export function PolicyRefusedPage({
  feature,
  view,
  refusal,
}: {
  readonly feature: BanneretFeature;
  readonly view: BanneretEnrolmentView;
  readonly refusal: PolicyRefusal;
}) {
  const name = PAGE_NAMES[feature] ?? "This page";
  return (
    <main className="mx-auto flex w-full min-w-0 max-w-4xl flex-col gap-4 p-4">
      <PageHeader title={name} />
      <PolicyRefusedBanner
        company={view.displayName ?? view.relayOrigin}
        reason={refusal}
        onSeeMachine={() => openWorkspaceDialog({ kind: "machines", origin: view.relayOrigin })}
      />
      <QuietLine fact={`${name} comes back when this computer gets a policy it can trust.`} />
    </main>
  );
}
