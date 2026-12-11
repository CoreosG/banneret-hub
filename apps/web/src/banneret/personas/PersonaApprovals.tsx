// Banneret Hub: company persona approvals in Needs you: requests and grants for someone with the
// approve permission, and this machine's duty reports for their holder to post or discard. The
// relay's generic Needs item for the same request is left out, so each approval shows once.
import type {
  PersonaFeature,
  PersonaHubAction,
  PersonaHubApprovals,
  PersonaHubGrant,
  PersonaHubHeldReport,
  PersonaHubRequest,
  PersonaHubResult,
} from "@t3tools/contracts";
import { BotIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import type { RelayTarget } from "../enrolmentStore";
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
import { personaRpc } from "./personasStore";

export interface PersonaApprovalsState {
  readonly lists: ReadonlyArray<PersonaHubApprovals>;
  /** Duty reports waiting on this machine. */
  readonly reports: ReadonlyArray<PersonaHubHeldReport>;
  /** When the lists were read, for the grants' time left. */
  readonly readAt: number;
  /** The request ids shown here, to leave out of the generic Needs you list. */
  readonly ids: ReadonlySet<string>;
  readonly reload: () => void;
}

/** Reads every persona's waiting approvals when Needs you opens and whenever it changes. */
export function usePersonaApprovals(
  target: RelayTarget | null,
  feature: PersonaFeature | undefined,
  revision: number,
): PersonaApprovalsState {
  const canApprove = personaAbilities(feature)?.approve === true;
  const canHold = personaAbilities(feature)?.assume === true;
  const [{ lists, readAt }, setLists] = useState<{
    lists: ReadonlyArray<PersonaHubApprovals>;
    readAt: number;
  }>({ lists: [], readAt: 0 });
  const [reports, setReports] = useState<ReadonlyArray<PersonaHubHeldReport>>([]);
  const [reloads, setReloads] = useState(0);
  const environmentId = target?.environmentId;
  const relayOrigin = target?.relayOrigin;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the relay's persona approvals while Needs you is shown
  useEffect(
    () => {
      if (environmentId === undefined || relayOrigin === undefined) return;
      let current = true;
      const target = { environmentId, relayOrigin };
      if (canApprove)
        void personaRpc.run(target, { kind: "approvals" }).then((result) => {
          if (current && result.kind === "approvals")
            setLists({ lists: result.items, readAt: Date.now() });
        });
      if (canHold)
        void personaRpc.run(target, { kind: "heldReports" }).then((result) => {
          if (current && result.kind === "heldReports") setReports(result.items);
        });
      return () => {
        current = false;
      };
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A moved feed revision or a decision here means the approvals changed.
    [environmentId, relayOrigin, canApprove, canHold, revision, reloads],
  );
  const shown = target !== null && canApprove ? lists : [];
  return {
    lists: shown,
    reports: target !== null && canHold ? reports : [],
    readAt,
    ids: new Set(shown.flatMap(({ requests }) => requests.map(({ id }) => id))),
    reload: () => setReloads((n) => n + 1),
  };
}

type Decision =
  | { readonly kind: "request"; readonly personaId: string; readonly item: PersonaHubRequest }
  | { readonly kind: "grant"; readonly personaId: string; readonly item: PersonaHubGrant };
type Pending =
  | Decision
  | { readonly kind: "report"; readonly personaId: string; readonly item: PersonaHubHeldReport };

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
    ...props.state.lists.flatMap(({ personaId, personaName, requests, grants }) => [
      ...requests.map((item) => ({ kind: "request" as const, personaId, personaName, item })),
      ...grants.map((item) => ({ kind: "grant" as const, personaId, personaName, item })),
    ]),
  ];
  if (rows.length === 0) return null;
  const send = async (action: PersonaHubAction) => {
    setBusy(true);
    const result: PersonaHubResult = await personaRpc.run(props.target, action);
    setBusy(false);
    setProblem(refusalMessage(result));
    props.state.reload();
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
  return (
    <Section title="Persona approvals" icon={BotIcon} count={rows.length}>
      {problem && (
        <p role="alert" className="px-2.5 py-2 text-destructive-foreground text-sm">
          {problem}
        </p>
      )}
      <ul aria-label="Persona approvals">
        {rows.map((row) => (
          <ApprovalRow
            key={row.kind + (row.kind === "report" ? row.item.requestId : row.item.id)}
            row={row}
            busy={busy}
            onApprove={() =>
              void (row.kind === "report"
                ? decideReport("postReport", row.item)
                : decide(row, "accept", APPROVE_REASON))
            }
            readAt={props.state.readAt}
            onDecline={() =>
              row.kind === "report"
                ? void decideReport("discardReport", row.item)
                : setDeclining(row)
            }
          />
        ))}
      </ul>
      {declining && (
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
        : `${permissionLabel(row.item.permission)} for an agent`;
  return (
    <li className="flex flex-col">
      <SectionRow onSelect={() => setOpen(!open)} aria-expanded={open}>
        <span className="flex min-w-0 flex-1 flex-col">
          {/* Opened, it shows in full: nothing else on the row repeats the request. */}
          <span className={open ? "whitespace-pre-wrap break-words" : "truncate"}>{title}</span>
          <span className={cn("text-muted-foreground text-xs", open ? "break-words" : "truncate")}>
            {row.personaName} · Requested by {row.item.requester.login}
            {row.kind === "grant" ? ` · Run by ${row.item.operator.login}` : null}
          </span>
        </span>
        <span className="shrink-0 text-muted-foreground text-xs">
          {row.kind === "grant" ? (
            expiryText(row.item.expiresAt, props.readAt)
          ) : (
            <RelativeTime at={row.kind === "report" ? row.item.at : row.item.createdAt} />
          )}
        </span>
      </SectionRow>
      {open && (
        <div className="flex flex-col gap-2 px-2.5 pt-1 pb-3 text-sm">
          {row.kind === "report" ? (
            // The whole report, as it will be posted.
            <p className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words">
              {row.item.text}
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
                  : "Approve"}
            </Button>
            <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onDecline}>
              {row.kind === "report" ? "Discard" : "Decline"}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
