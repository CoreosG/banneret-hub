// Banneret Hub: company persona approvals in Needs you: requests and grants for someone with the
// approve permission, proposed memory notes for someone who manages personas, and this machine's
// duty reports for their holder to post or discard. The relay's generic Needs item for the same
// request is left out, so each approval shows once.
import type {
  PersonaHubAction,
  PersonaHubApprovals,
  PersonaHubGrant,
  PersonaHubHeldReport,
  PersonaHubMemoryProposal,
  PersonaHubRequest,
  PersonaHubResult,
} from "@t3tools/contracts";
import { BotIcon } from "lucide-react";
import { useState } from "react";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { useEnvironmentQuery } from "../../state/query";
import type { EnterpriseFeed } from "../useEnterpriseFeed";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import type { RelayTarget } from "../enrolmentStore";
import { QuietLine } from "../ui/QuietLine";
import { RelativeTime } from "../ui/RelativeTime";
import { Section, SectionRow } from "../ui/Section";
import { ReasonDialog } from "./PersonaDialogs";
import {
  APPROVE_REASON,
  expiryText,
  grantConditions,
  grantScope,
  permissionLabel,
  personaAbilities,
  refusalMessage,
} from "./personas.logic";
import { personaRpc, useMemoryRevision } from "./personasStore";

export interface PersonaApprovalsState {
  readonly lists: ReadonlyArray<PersonaHubApprovals>;
  /** Duty reports waiting on this machine. */
  readonly reports: ReadonlyArray<PersonaHubHeldReport>;
  /** Memory notes waiting for a decision. */
  readonly memory: ReadonlyArray<PersonaHubMemoryProposal>;
  /** When the lists were read, for the grants' time left. */
  readonly readAt: number;
  /** The request ids shown here, to leave out of the generic Needs you list. */
  readonly ids: ReadonlySet<string>;
  readonly checking: boolean;
  readonly retry: (() => void) | undefined;
  readonly reload: (action: PersonaHubAction) => void;
}

type ApprovalRead = "approvals" | "heldReports" | "memoryProposals";

// Each view subscribes to the same read. An unrelated chat update does not
// change the Needs revision, and each permission controls its own RPC.
const approvalRead = Atom.family((key: string) => {
  const [target, kind] = JSON.parse(key) as [RelayTarget, ApprovalRead];
  return Atom.make(Effect.promise(() => personaRpc.run(target, { kind }))).pipe(Atom.setIdleTTL(0));
});

function useApprovalRead(
  enterprise: EnterpriseFeed | null,
  kind: ApprovalRead,
  allowed: boolean,
  memoryRevision = 0,
) {
  const key =
    enterprise && allowed
      ? JSON.stringify([
          enterprise.target,
          kind,
          enterprise.workspace.id,
          enterprise.enrolment.machineId,
          enterprise.enrolment.me?.id,
          enterprise.feed.revision,
          memoryRevision,
        ])
      : null;
  const query = useEnvironmentQuery(key ? approvalRead(key) : null);
  return { ...query, failed: key !== null && !query.isPending && query.data?.kind !== kind };
}

export function usePersonaApprovals(enterprise: EnterpriseFeed | null): PersonaApprovalsState {
  const abilities = personaAbilities(enterprise?.feed.personas);
  const approvals = useApprovalRead(enterprise, "approvals", abilities?.approve === true);
  const reports = useApprovalRead(enterprise, "heldReports", abilities?.assume === true);
  const canManage = abilities?.manage === true;
  const memoryRevision = useMemoryRevision(canManage && enterprise ? enterprise.target : null);
  const notes = useApprovalRead(enterprise, "memoryProposals", canManage, memoryRevision);
  const failed = [approvals, reports, notes].filter((query) => query.failed);
  const lists = approvals.data?.kind === "approvals" ? approvals.data.items : [];
  return {
    lists,
    reports: reports.data?.kind === "heldReports" ? reports.data.items : [],
    memory: notes.data?.kind === "memoryProposals" ? notes.data.items : [],
    readAt: approvals.dataUpdatedAt,
    ids: new Set(lists.flatMap(({ requests }) => requests.map(({ id }) => id))),
    checking: approvals.isPending || reports.isPending || notes.isPending,
    retry: failed.length ? () => failed.forEach((query) => query.refresh()) : undefined,
    reload: (action) => {
      if (action.kind === "decideMemory") notes.refresh();
      else if (action.kind === "postReport" || action.kind === "discardReport") reports.refresh();
      else approvals.refresh();
    },
  };
}

type Decision =
  | { readonly kind: "request"; readonly personaId: string; readonly item: PersonaHubRequest }
  | { readonly kind: "grant"; readonly personaId: string; readonly item: PersonaHubGrant };
type Pending =
  | Decision
  | { readonly kind: "report"; readonly personaId: string; readonly item: PersonaHubHeldReport }
  | {
      readonly kind: "memory";
      readonly personaId: string;
      readonly item: PersonaHubMemoryProposal;
    };

export function PersonaApprovals(props: {
  readonly target: RelayTarget;
  readonly state: PersonaApprovalsState;
}) {
  const [declining, setDeclining] = useState<Decision | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = [
    ...props.state.reports.map((item) => ({
      kind: "report" as const,
      personaId: item.personaId,
      personaName: item.personaName,
      item,
    })),
    ...props.state.memory.map((item) => ({
      kind: "memory" as const,
      personaId: item.personaId,
      personaName: item.personaName,
      item,
    })),
    ...props.state.lists.flatMap(({ personaId, personaName, requests, grants }) => [
      ...requests.map((item) => ({ kind: "request" as const, personaId, personaName, item })),
      ...grants.map((item) => ({ kind: "grant" as const, personaId, personaName, item })),
    ]),
  ];
  const check = props.state.retry ? (
    <QuietLine
      fact="Could not check all persona approvals."
      action={
        <Button
          size="sm"
          variant="outline"
          onClick={props.state.retry}
          aria-label="Retry persona approvals"
        >
          Retry
        </Button>
      }
    />
  ) : props.state.checking && rows.length === 0 ? (
    <QuietLine fact="Checking persona approvals…" />
  ) : null;
  if (rows.length === 0) return check;
  const stillPending =
    declining &&
    rows.some(
      (row) =>
        row.kind === declining.kind &&
        row.personaId === declining.personaId &&
        row.item.id === declining.item.id,
    );
  const send = async (action: PersonaHubAction) => {
    setBusy(true);
    const result: PersonaHubResult = await personaRpc.run(props.target, action);
    setBusy(false);
    setProblem(refusalMessage(result));
    props.state.reload(action);
    return result;
  };
  const decide = (pending: Decision, decision: "accept" | "refuse", reason: string) =>
    send(
      pending.kind === "request"
        ? {
            kind: "decideRequest",
            personaId: pending.personaId,
            requestId: pending.item.id,
            decision,
            reason,
          }
        : {
            kind: "decideGrant",
            personaId: pending.personaId,
            grantId: pending.item.id,
            decision,
            reason,
          },
    );
  const decideReport = (kind: "postReport" | "discardReport", report: PersonaHubHeldReport) =>
    send({ kind, personaId: report.personaId, requestId: report.requestId });
  const decideMemory = (note: PersonaHubMemoryProposal, decision: "accept" | "refuse") =>
    send({ kind: "decideMemory", personaId: note.personaId, memoryId: note.id, decision });
  return (
    <Section title="Persona approvals" icon={BotIcon} count={rows.length}>
      {check}
      {problem && (
        <p role="alert" className="px-2.5 py-2 text-destructive-foreground text-sm">
          {problem}
        </p>
      )}
      <ul aria-label="Persona approvals">
        {rows.map((row) => (
          <ApprovalRow
            key={JSON.stringify([
              row.personaId,
              row.kind,
              row.kind === "report" ? row.item.requestId : row.item.id,
            ])}
            row={row}
            busy={busy}
            onApprove={() =>
              void (row.kind === "report"
                ? decideReport("postReport", row.item)
                : row.kind === "memory"
                  ? decideMemory(row.item, "accept")
                  : decide(row, "accept", APPROVE_REASON))
            }
            readAt={props.state.readAt}
            onDecline={() =>
              row.kind === "report"
                ? void decideReport("discardReport", row.item)
                : row.kind === "memory"
                  ? void decideMemory(row.item, "refuse")
                  : setDeclining(row)
            }
          />
        ))}
      </ul>
      {declining && stillPending && (
        <ReasonDialog
          title={declining.kind === "grant" ? "Decline grant" : "Decline request"}
          confirm="Decline"
          onClose={() => setDeclining(null)}
          onConfirm={async (reason) => {
            const result = await decide(declining, "refuse", reason);
            if (result.kind === "decided" || result.kind === "closed") setDeclining(null);
            return result;
          }}
        />
      )}
    </Section>
  );
}

function ApprovalRow(props: {
  readonly row: Pending & { readonly personaName: string };
  readonly busy: boolean;
  readonly readAt: number;
  readonly onApprove: () => void;
  readonly onDecline: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { row } = props;
  const title =
    row.kind === "request"
      ? row.item.text
      : row.kind === "report"
        ? `Report to post: ${row.item.request}`
        : row.kind === "memory"
          ? `Memory note: ${row.item.text}`
          : `${permissionLabel(row.item.permission)} for an agent`;
  return (
    <li className="flex flex-col">
      <SectionRow onSelect={() => setOpen(!open)} aria-expanded={open}>
        <span className="flex min-w-0 flex-1 flex-col">
          {/* Opened, it shows in full: nothing else on the row repeats the request. */}
          <span className={open ? "whitespace-pre-wrap break-words" : "truncate"}>{title}</span>
          <span className={cn("text-muted-foreground text-xs", open ? "break-words" : "truncate")}>
            {row.personaName} ·{" "}
            {row.kind === "memory"
              ? `Proposed by ${row.item.proposedBy.login}`
              : `Requested by ${row.item.requester.login}`}
            {row.kind === "grant" ? ` · Run by ${row.item.operator.login}` : null}
          </span>
        </span>
        {/* The relay does not say when a note was proposed. */}
        {row.kind !== "memory" && (
          <span className="shrink-0 text-muted-foreground text-xs">
            {row.kind === "grant" ? (
              expiryText(row.item.expiresAt, props.readAt)
            ) : (
              <RelativeTime at={row.kind === "report" ? row.item.at : row.item.createdAt} />
            )}
          </span>
        )}
      </SectionRow>
      {open && (
        <div className="flex flex-col gap-2 px-2.5 pt-1 pb-3 text-sm">
          {row.kind === "report" ? (
            // The whole report, as it will be posted.
            <p className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words">
              {row.item.text}
            </p>
          ) : row.kind === "memory" ? (
            <p className="text-muted-foreground">
              Approving gives this note to everyone's sessions with the persona.
            </p>
          ) : row.kind === "request" ? (
            <p className="text-muted-foreground">
              {row.item.repository
                ? `Applies to ${row.item.repository.split("/").slice(1).join("/")}.`
                : "Applies to no repository."}
            </p>
          ) : (
            <>
              <p>{grantScope(row.item)}.</p>
              {grantConditions(row.item) && (
                <p className="text-muted-foreground">{grantConditions(row.item)}</p>
              )}
            </>
          )}
          <div className="flex gap-2">
            <Button size="sm" disabled={props.busy} onClick={props.onApprove}>
              {row.kind === "grant"
                ? "Approve grant"
                : row.kind === "report"
                  ? "Post report"
                  : row.kind === "memory"
                    ? "Add to shared memory"
                    : "Approve"}
            </Button>
            <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onDecline}>
              {row.kind === "report"
                ? "Discard"
                : row.kind === "memory"
                  ? "Keep private"
                  : "Decline"}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
