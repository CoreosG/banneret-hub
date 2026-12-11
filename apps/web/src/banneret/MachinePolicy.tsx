// Banneret Hub: a machine that has not applied the company's latest signed policy, or refused it. One
// badge on the machine's row, nothing when all is well. A refusal turns company features off there,
// so company pages say it too. Props-driven; the Machines list and company pages wire it.
import { CircleXIcon, TriangleAlertIcon } from "lucide-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";

export type PolicyRefusal = "signature" | "appTooOld" | "older";

const REFUSALS: Record<PolicyRefusal, { readonly why: string; readonly next: string }> = {
  signature: {
    why: "The signature doesn't match your company's key.",
    next: "Ask your company admin to publish it again.",
  },
  appTooOld: {
    why: "This version of Banneret Hub can't read it.",
    next: "Update Banneret Hub on this computer.",
  },
  older: {
    why: "The server sent an older policy than the one already here.",
    next: "Ask your company admin to check the server.",
  },
};

export function MachinePolicyBadge({ status }: { readonly status: "outdated" | "refused" }) {
  return status === "refused" ? (
    <Badge variant="error" className="ms-1.5">
      <CircleXIcon />
      Policy refused
    </Badge>
  ) : (
    <Badge variant="warning" className="ms-1.5">
      <TriangleAlertIcon />
      Policy outdated
    </Badge>
  );
}

/** Under an outdated machine: what it means there. */
export function MachinePolicyOutdatedNote({ thisMachine }: { readonly thisMachine: boolean }) {
  return thisMachine ? (
    <p className="text-warning-foreground text-xs">
      It can't book shared sandboxes until it has the latest policy.
    </p>
  ) : (
    <p className="text-muted-foreground text-xs">
      It picks up the latest policy when it's back online.
    </p>
  );
}

/** Under this machine when it refused the policy: why, and who can fix it. */
export function MachinePolicyRefusedNote({ reason }: { readonly reason: PolicyRefusal }) {
  return (
    <p role="alert" className="text-destructive-foreground text-xs">
      <strong className="font-medium">Company features are off here.</strong> {REFUSALS[reason].why}{" "}
      {REFUSALS[reason].next}
    </p>
  );
}

/** At the top of company pages on a machine that refused the policy. */
export function PolicyRefusedBanner({
  company,
  reason,
  onSeeMachine,
}: {
  readonly company: string;
  readonly reason: PolicyRefusal;
  readonly onSeeMachine: () => void;
}) {
  const why = REFUSALS[reason].why;
  return (
    <Alert variant="error">
      <CircleXIcon />
      <AlertTitle>Company features are off on this computer</AlertTitle>
      <AlertDescription>
        {company}'s policy was refused: {why.charAt(0).toLowerCase() + why.slice(1)} Your own
        threads still work.
      </AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" onClick={onSeeMachine}>
          See machine
        </Button>
      </AlertAction>
    </Alert>
  );
}
