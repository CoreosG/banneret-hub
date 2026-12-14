// Banneret Hub: reads what the Team page's Setup view shows: the skills set the company offers now,
// and what each company machine reports about the one it installed. It changes nothing.
import { useNavigate } from "@tanstack/react-router";
import type { BanneretRelayMachine } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { enrolmentRpc, type RelayTarget } from "./enrolmentStore";
import { callServedSkills } from "./setupSync/servedSkillsClient";
import { teamSetup } from "./teamSetup.logic";
import { type TeamSetup, TeamSetupView } from "./TeamSetupView";
import type { EnterpriseFeed } from "./useEnterpriseFeed";
import { openWorkspaceDialog } from "./workspacesStore";

/** Every company machine the relay lists, or null when it does not answer. */
async function readMachines(target: RelayTarget) {
  const machines: BanneretRelayMachine[] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  while (true) {
    const result = await enrolmentRpc.machines(target, cursor);
    if (!result.ok) return null;
    machines.push(...result.value.items);
    if (result.value.nextCursor === null) return machines;
    cursor = result.value.nextCursor;
    if (seen.has(cursor)) return null;
    seen.add(cursor);
  }
}

/** `only` limits the rows to one person's machines, for someone who may not see the others. */
async function readTeamSetup(target: RelayTarget, only: string | null): Promise<TeamSetup> {
  const [offer, machines] = await Promise.all([
    callServedSkills(target.environmentId, { kind: "offer", relayOrigin: target.relayOrigin }),
    readMachines(target),
  ]);
  if (!offer.ok || !machines) return { state: "error" };
  return teamSetup(
    offer.view.offeredSha,
    only === null ? machines : machines.filter((machine) => machine.ownerLogin === only),
  );
}

export function TeamSetupPanel({ enterprise }: { readonly enterprise: EnterpriseFeed }) {
  const { environmentId, relayOrigin } = enterprise.target;
  const [revision, refresh] = useState(0);
  const me = enterprise.enrolment.me;
  const only =
    me?.admission === "outside" && !me.permissions.includes("hub.machinesAll") ? me.login : null;
  return (
    <SetupRequest
      key={JSON.stringify([
        environmentId,
        relayOrigin,
        enterprise.workspace.id,
        me?.login,
        only,
        revision,
      ])}
      onRetry={() => refresh((previous) => previous + 1)}
      target={enterprise.target}
      only={only}
      workspaceId={enterprise.workspace.id}
    />
  );
}

function SetupRequest({
  target,
  only,
  workspaceId,
  onRetry,
}: {
  readonly onRetry: () => void;
  readonly target: RelayTarget;
  readonly only: string | null;
  readonly workspaceId: EnterpriseFeed["workspace"]["id"];
}) {
  const { environmentId, relayOrigin } = target;
  const [setup, setSetup] = useState<TeamSetup | null>(null);
  const navigate = useNavigate();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the relay's machines through the server when the view opens
  useEffect(() => {
    let live = true;
    void readTeamSetup({ environmentId, relayOrigin }, only)
      .catch((): TeamSetup => ({ state: "error" }))
      .then((next) => {
        if (live) setSetup(next);
      });
    return () => {
      live = false;
    };
  }, [environmentId, relayOrigin, only]);

  if (!setup) return <p className="text-muted-foreground text-sm">Loading machine setup…</p>;
  return (
    <TeamSetupView
      setup={setup}
      onTurnOn={() => void navigate({ to: "/settings/agent-setup-sync" })}
      onOpenSettings={() => openWorkspaceDialog({ kind: "manage", workspaceId })}
      onRetry={onRetry}
    />
  );
}
