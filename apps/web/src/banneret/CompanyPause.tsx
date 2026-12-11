// Banneret Hub: an admin's company-wide pause (Settings → Banneret) and what members see of it.
// Props-driven; CompanyPauseControls.tsx wires it.
import { InboxIcon, PauseIcon, PlayIcon, XIcon } from "lucide-react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../components/ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";

export function CompanyPauseSection({
  company,
  state,
  failed = false,
  disabled = false,
  onPause,
  onResume,
}: {
  readonly company: string;
  readonly state: "running" | "paused" | "unsupported";
  /** The last change did not reach the relay. */
  readonly failed?: boolean;
  /** A change is on its way, or the machine is disconnected. */
  readonly disabled?: boolean;
  readonly onPause: () => void;
  readonly onResume: () => void;
}) {
  const paused = state === "paused";
  return (
    <SettingsSection title="Company">
      <SettingsRow
        title={
          paused ? (
            <span className="inline-flex flex-wrap items-center gap-2">
              Agents are paused for the company
              <Badge variant="warning">
                <PauseIcon />
                Paused
              </Badge>
            </span>
          ) : (
            "Pause agents for the company"
          )
        }
        description={
          paused
            ? `Automatic work waits for everyone in ${company}. Turns people start themselves still run.`
            : state === "unsupported"
              ? `Holds automatic work for everyone in ${company}.`
              : `Holds automatic work for everyone in ${company}. Turns people start themselves still run.`
        }
        status={
          state === "unsupported" ? (
            <span className="text-warning-foreground">
              This company's relay doesn't support pause yet
            </span>
          ) : failed ? (
            <span role="alert" className="text-destructive-foreground">
              Could not {paused ? "resume" : "pause"} company work. Nothing changed.{" "}
              <button
                type="button"
                className="underline underline-offset-2"
                disabled={disabled}
                onClick={paused ? onResume : onPause}
              >
                Try again
              </button>
            </span>
          ) : undefined
        }
        control={
          paused ? (
            <Button size="sm" variant="outline" disabled={disabled} onClick={onResume}>
              <PlayIcon />
              Resume company work
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || state === "unsupported"}
              onClick={onPause}
            >
              <PauseIcon />
              Pause agents…
            </Button>
          )
        }
      />
    </SettingsSection>
  );
}

export function CompanyPauseDialog({
  company,
  open,
  onOpenChange,
  onConfirm,
}: {
  readonly company: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Pause agents for {company}?</AlertDialogTitle>
          <AlertDialogDescription>
            This applies to every member, on every machine.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="grid gap-2 px-6 pb-5 text-sm [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
          <li className="flex gap-2.5">
            <PauseIcon aria-hidden />
            Scheduled tasks, asks and hand-offs wait.
          </li>
          <li className="flex gap-2.5">
            <InboxIcon aria-hidden />
            Mentions land in the inbox without waking the agent.
          </li>
          <li className="flex gap-2.5">
            <PlayIcon aria-hidden />
            Running turns finish, and people can still send messages.
          </li>
        </ul>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button onClick={onConfirm}>Pause for everyone</Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** Above a member's chat while their company holds automatic work. */
export function CompanyPausedBanner({
  company,
  onDismiss,
}: {
  readonly company: string;
  readonly onDismiss: () => void;
}) {
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <PauseIcon />
      <AlertTitle>{company} paused automatic work</AlertTitle>
      <AlertDescription>
        Mentions, asks and scheduled tasks wait. Messages you send still run.
      </AlertDescription>
      <AlertAction>
        <Button size="icon-xs" variant="ghost-warning" aria-label="Dismiss" onClick={onDismiss}>
          <XIcon />
        </Button>
      </AlertAction>
    </Alert>
  );
}
