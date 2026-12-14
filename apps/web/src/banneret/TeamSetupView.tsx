// Banneret Hub: Team's Setup view. For each company machine, whether its company skills are in sync,
// drifted or off, and which version it has. It reads what machines report and changes nothing.
// TeamSetupPanel.tsx reads that from the company's relay.
import type { EnvironmentMachineKind } from "@t3tools/contracts";
import { CheckIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";

import { EnvironmentMachineIcon } from "../components/EnvironmentMachineIcon";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/ui/table";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { QuietLine } from "./ui/QuietLine";

/** "updating" is pending; "behind" and "changed" are the two ways to drift. */
export type SkillsStatus = "inSync" | "updating" | "behind" | "changed" | "off";

export interface SetupMachine {
  /** Two machines may share a name. */
  readonly id?: string;
  readonly name: string;
  readonly kind: EnvironmentMachineKind;
  readonly status: SkillsStatus;
  /** The full version; null while company skills are off. */
  readonly version: string | null;
}

export type TeamSetup =
  | {
      readonly state: "machines";
      readonly latest: string;
      readonly machines: ReadonlyArray<SetupMachine>;
    }
  /** No machine installs them yet. */
  | { readonly state: "off" }
  /** The company's server does not serve skills. */
  | { readonly state: "unavailable" }
  | { readonly state: "error" };

const SECOND_LINE: Record<SkillsStatus, string | null> = {
  inSync: null,
  updating: null,
  behind: "Behind the latest version",
  changed: "Changed on this machine",
  off: "Not turned on",
};

function Version({ value }: { readonly value: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="font-mono text-xs" />}>
        {value.slice(0, 7)}
      </TooltipTrigger>
      <TooltipPopup>{value}</TooltipPopup>
    </Tooltip>
  );
}

function StatusBadge({ status }: { readonly status: SkillsStatus }) {
  if (status === "updating") return <Badge variant="outline">Updating</Badge>;
  if (status === "off") return <Badge variant="outline">Off</Badge>;
  const drift = status === "behind" || status === "changed";
  return (
    <Badge variant={drift ? "warning" : "success"}>
      {drift ? <TriangleAlertIcon /> : <CheckIcon />}
      {drift ? "Drift" : "In sync"}
    </Badge>
  );
}

export function TeamSetupView({
  setup,
  onTurnOn,
  onOpenSettings,
  onRetry,
}: {
  readonly setup: TeamSetup;
  readonly onTurnOn: () => void;
  readonly onOpenSettings: () => void;
  readonly onRetry: () => void;
}) {
  if (setup.state === "off")
    return (
      <QuietLine
        fact="No visible machine reports company skills."
        action={
          <Button size="sm" onClick={onTurnOn}>
            Turn on for this machine
          </Button>
        }
      />
    );
  if (setup.state === "unavailable")
    return (
      <QuietLine
        fact="Your company doesn't serve skills to machines yet."
        action={
          <Button size="sm" variant="outline" onClick={onOpenSettings}>
            Open company settings
          </Button>
        }
      />
    );
  if (setup.state === "error")
    return (
      <Alert variant="error">
        <TriangleAlertIcon />
        <AlertTitle>Couldn't load machine setup</AlertTitle>
        <AlertDescription>
          Couldn't read the full list of machines and company skills.
        </AlertDescription>
        <AlertAction>
          <Button size="xs" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </AlertAction>
      </Alert>
    );
  const drifted = setup.machines.filter(
    (machine) => machine.status === "behind" || machine.status === "changed",
  ).length;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm">
          Latest company skills: <Version value={setup.latest} />
        </p>
        <Button size="xs" variant="outline" onClick={onRetry}>
          <RefreshCwIcon />
          Refresh
        </Button>
      </div>
      {drifted > 0 ? (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertTitle>
            {drifted === 1 ? "1 machine differs" : `${drifted} machines differ`} from the company's
            skills
          </AlertTitle>
          <AlertDescription>
            Check company skills on the affected machine for skipped files or local edits. Updates
            wait for running turns to finish.
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="rounded-lg border bg-card px-2">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Machine</TableHead>
              <TableHead className="whitespace-normal">Company skills</TableHead>
              <TableHead>Version</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {setup.machines.map((machine) => (
              <TableRow key={machine.id ?? machine.name}>
                <TableCell className="whitespace-normal">
                  <span className="flex items-center gap-2 [overflow-wrap:anywhere]">
                    <EnvironmentMachineIcon
                      kind={machine.kind}
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                    {machine.name}
                  </span>
                </TableCell>
                <TableCell className="whitespace-normal">
                  <span className="flex flex-col items-start gap-0.5">
                    <StatusBadge status={machine.status} />
                    {SECOND_LINE[machine.status] ? (
                      <span className="text-muted-foreground text-xs">
                        {SECOND_LINE[machine.status]}
                      </span>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell>
                  {machine.version ? (
                    <Version value={machine.version} />
                  ) : (
                    <span className="text-muted-foreground">None</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
