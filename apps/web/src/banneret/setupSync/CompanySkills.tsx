// Banneret Hub: installing the company's skills into this machine's agents. The person previews
// first, a skill they edited is never overwritten, and turning it off puts back what was there.
// CompanySkillsSettings.tsx wires these to the machine.
import { CheckIcon, ClockIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Switch } from "../../components/ui/switch";
import { DiffLines } from "../ui/DiffLines";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table";

const describe = (company: string) => `${company}'s skills, installed into this computer's agents.`;
const INSTALL = "Install company skills here";

/** The section before it is on: not offered by the company, or offered and off. */
export function CompanySkillsOff({
  offered,
  onPreview,
}: {
  readonly offered: boolean;
  readonly onPreview: () => void;
}) {
  return (
    <SettingsSection title="Company skills">
      {offered ? (
        <SettingsRow
          title={INSTALL}
          description="Off. Agents on this computer keep only your own skill files. Company chats can still read company skills."
          control={
            <Button size="sm" onClick={onPreview}>
              Preview
            </Button>
          }
        />
      ) : (
        <SettingsRow
          title="Not available yet"
          description="Your company doesn't offer skills for installing yet."
        />
      )}
    </SettingsSection>
  );
}

export interface SkillChange {
  readonly skill: string;
  readonly agent: string;
  readonly action: "add" | "replace" | "skip";
  readonly note?: string;
}

const ACTION = {
  add: { label: "Add", variant: "success" },
  replace: { label: "Replace", variant: "info" },
  skip: { label: "Skipped", variant: "warning" },
} as const;

/** What turning it on would write. Nothing is written until "Turn on". */
export function CompanySkillsPreview({
  company,
  changes,
  stale = false,
  onCancel,
  onTurnOn,
  onPreviewAgain,
}: {
  readonly company: string;
  readonly changes: ReadonlyArray<SkillChange>;
  /** The company published again after this preview was made. */
  readonly stale?: boolean;
  readonly onCancel: () => void;
  readonly onTurnOn: () => void;
  readonly onPreviewAgain: () => void;
}) {
  const total = (action: SkillChange["action"]) =>
    changes.filter((change) => change.action === action).length;
  return (
    <>
      {stale ? (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertTitle>The company's skills changed since this preview</AlertTitle>
          <AlertDescription>Preview again to see the current set.</AlertDescription>
        </Alert>
      ) : null}
      <SettingsSection title="Company skills" description={describe(company)}>
        <div className="px-2 py-1">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Skill</TableHead>
                <TableHead>Agent</TableHead>
                <TableHead>What happens</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {changes.map((change) => (
                <TableRow key={`${change.skill}:${change.agent}`}>
                  <TableCell>
                    <span className="font-medium">{change.skill}</span>
                  </TableCell>
                  <TableCell>{change.agent}</TableCell>
                  <TableCell>
                    <span className="flex flex-col items-start gap-0.5">
                      <Badge variant={ACTION[change.action].variant}>
                        {ACTION[change.action].label}
                      </Badge>
                      {change.note ? (
                        <span className="text-muted-foreground text-xs">{change.note}</span>
                      ) : null}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <SettingsRow
          title={`${total("add")} to add, ${total("replace")} to replace, ${total("skip")} skipped`}
          description="Nothing has been written yet."
          control={
            <span className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={onCancel}>
                Cancel
              </Button>
              <Button size="sm" onClick={stale ? onPreviewAgain : onTurnOn}>
                {stale ? "Preview again" : "Turn on"}
              </Button>
            </span>
          }
        />
      </SettingsSection>
    </>
  );
}

export type SkillsInstallState = "inSync" | "updating" | "behind" | "drift" | "kept";

function stateBadge(state: SkillsInstallState): ReactNode {
  if (state === "inSync")
    return (
      <Badge variant="success">
        <CheckIcon />
        In sync
      </Badge>
    );
  if (state === "updating")
    return (
      <Badge variant="info">
        <ClockIcon />
        Updating
      </Badge>
    );
  if (state === "behind") return <Badge variant="warning">Behind</Badge>;
  return (
    <Badge variant="warning">
      <TriangleAlertIcon />
      Drift
    </Badge>
  );
}

/** The section while it is on. */
export function CompanySkillsOn({
  company,
  state,
  version,
  onTurnOff,
}: {
  readonly company: string;
  readonly state: SkillsInstallState;
  /** The version installed here. */
  readonly version: string;
  readonly onTurnOff: () => void;
}) {
  const short = <code className="font-mono">{version.slice(0, 7)}</code>;
  return (
    <SettingsSection title="Company skills" description={describe(company)}>
      <SettingsRow
        title={
          <span className="flex items-center gap-2">
            {INSTALL}
            {stateBadge(state)}
          </span>
        }
        description={
          state === "updating" ? (
            "A new version is ready. It installs when no turn is running on this computer."
          ) : state === "behind" ? (
            <>Still on version {short}.</>
          ) : state === "drift" ? (
            <>Version {short}. 1 skill differs.</>
          ) : state === "kept" ? (
            <>Version {short}. 1 skill is yours.</>
          ) : (
            <>Version {short}. Updates between turns.</>
          )
        }
        control={<Switch checked aria-label={INSTALL} onCheckedChange={onTurnOff} />}
      />
    </SettingsSection>
  );
}

export interface InstalledSkill {
  readonly skill: string;
  readonly agents: string;
  readonly status: "inSync" | "skipped" | "keeping";
  /** Why it was skipped. */
  readonly reason?: string;
}

export function InstalledCompanySkills({
  skills,
  onCompare,
}: {
  readonly skills: ReadonlyArray<InstalledSkill>;
  readonly onCompare: (skill: string) => void;
}) {
  return (
    <SettingsSection title="Installed">
      {skills.map((item) => (
        <SettingsRow
          key={item.skill}
          title={item.skill}
          description={item.agents}
          status={item.reason}
          control={
            item.status === "inSync" ? (
              <Badge variant="success">
                <CheckIcon />
                In sync
              </Badge>
            ) : item.status === "skipped" ? (
              <Badge variant="warning">Skipped</Badge>
            ) : (
              <span className="flex items-center gap-2">
                <Badge variant="outline">Keeping yours</Badge>
                <Button size="xs" variant="link" onClick={() => onCompare(item.skill)}>
                  Compare
                </Button>
              </span>
            )
          }
        />
      ))}
    </SettingsSection>
  );
}

/** A skill the person edited. Their file stays until they choose. */
export function SkillDriftCard({
  skill,
  agent,
  diff,
  onTakeLatest,
  onKeepMine,
}: {
  readonly skill: string;
  readonly agent: string;
  /** Lines of their file against the company's, each starting with " ", "-" or "+". */
  readonly diff: ReadonlyArray<string>;
  readonly onTakeLatest: () => void;
  readonly onKeepMine: () => void;
}) {
  return (
    <section
      aria-label={`You changed ${skill}`}
      className="flex flex-col gap-3 rounded-xl border border-warning/40 bg-card p-4"
    >
      <h3 className="flex flex-wrap items-center gap-2 font-medium text-sm">
        <TriangleAlertIcon className="size-4 text-warning" aria-hidden />
        You changed {skill}
        <Badge variant="secondary">{agent}</Badge>
      </h3>
      <p className="text-muted-foreground text-sm">
        The company's version is different. Yours stays until you choose.
      </p>
      <DiffLines title="Yours → Company's latest" lines={diff} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={onTakeLatest}>
          Take latest
        </Button>
        <Button size="sm" variant="outline" onClick={onKeepMine}>
          Keep mine
        </Button>
        <span className="text-muted-foreground text-xs">
          Taking the latest saves a copy of yours first.
        </span>
      </div>
    </section>
  );
}

/** A download that does not match what the company published. Nothing was written. */
export function SkillsDownloadRefused() {
  return (
    <Alert variant="error">
      <TriangleAlertIcon />
      <AlertTitle>The new version didn't check out</AlertTitle>
      <AlertDescription>
        The download doesn't match what the company published, so nothing was changed. It tries
        again when the company publishes.
      </AlertDescription>
    </Alert>
  );
}

export function TurnOffCompanySkillsDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Turn off company skills?</AlertDialogTitle>
          <AlertDialogDescription>
            The files this added are removed, and anything it replaced is put back. Company chats
            can still read company skills.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button onClick={onConfirm}>Turn off</Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
