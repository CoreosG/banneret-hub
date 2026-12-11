// Banneret Hub: company personas. The catalog, then one persona with its duty, hand-off note, queue
// and reports. Only shown while the company relay advertises personas; what each person may do
// comes from `personaAbilities`, and the relay refuses anything else.
import {
  ThreadId,
  type PersonaHubItem,
  type PersonaHubRequest,
  type PersonaHubResult,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { BotIcon, EllipsisIcon, InboxIcon, NotebookPenIcon, ScrollTextIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { Switch } from "../../components/ui/switch";
import { cn } from "../../lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { RelayTarget } from "../enrolmentStore";
import { FeedFrame } from "../TodayRows";
import { PageHeader } from "../ui/PageHeader";
import { QuietLine } from "../ui/QuietLine";
import { RelativeTime } from "../ui/RelativeTime";
import { Section, SectionRow } from "../ui/Section";
import { TYPE, toneProps } from "../ui/tokens";
import { useEnterpriseFeed } from "../useEnterpriseFeed";
import { NoteDialog, ReasonDialog, SessionDialog } from "./PersonaDialogs";
import { PersonaSettingsView, PersonaTemplates } from "./PersonaSettings";
import {
  dutyHint,
  dutyLine,
  holdsDuty,
  leadAction,
  NOTE_FIELDS,
  personaAbilities,
  refusalMessage,
  requestStateLabel,
  type PersonaAbilities,
} from "./personas.logic";
import { runPersonaAction, usePersonaCatalog } from "./personasStore";

export type PersonaTab = "overview" | "queue" | "reports" | "settings";

export function PersonasPage(props: { readonly personaId?: string; readonly tab?: PersonaTab }) {
  const enterprise = useEnterpriseFeed();
  const abilities = personaAbilities(enterprise?.feed.personas);
  const catalog = usePersonaCatalog(
    abilities === null ? null : (enterprise?.target ?? null),
    enterprise?.feed.revision ?? 0,
  );
  const navigate = useNavigate();
  const open = (personaId?: string, tab?: PersonaTab) =>
    void navigate({
      to: "/personas",
      search: {
        ...(personaId && { persona: personaId }),
        ...(tab && tab !== "overview" && { tab }),
      },
    } as never);
  if (enterprise === null || abilities === null) {
    return (
      <FeedFrame title="Personas" {...(enterprise && { company: enterprise.workspace.name })}>
        <PageHeader title="Company personas" />
        <QuietLine fact="Company personas are off in this workspace." />
      </FeedFrame>
    );
  }
  const company = enterprise.workspace.name;
  const item = props.personaId && catalog.items?.find(({ id }) => id === props.personaId);
  if (props.tab === "settings" && (!props.personaId || item)) {
    const persona = item || null;
    return (
      <FeedFrame
        title={persona ? "Settings" : "Manage personas"}
        company={company}
        parent={{ label: "Personas", onOpen: () => open() }}
      >
        <PageHeader title={persona ? `${persona.name} settings` : "Company personas"}>
          {persona && (
            <Button size="sm" variant="outline" onClick={() => open(persona.id)}>
              Back to {persona.name}
            </Button>
          )}
        </PageHeader>
        {!abilities.manage ? (
          <QuietLine fact="Ask a persona manager to edit company personas." />
        ) : persona ? (
          <PersonaSettingsView key={persona.id} target={enterprise.target} personaId={persona.id} />
        ) : (
          <PersonaTemplates
            target={enterprise.target}
            onCreated={(personaId) => open(personaId, "settings")}
          />
        )}
      </FeedFrame>
    );
  }
  if (props.personaId && item) {
    return (
      <PersonaDetail
        key={item.id}
        company={company}
        target={enterprise.target}
        item={item}
        abilities={abilities}
        tab={props.tab ?? "overview"}
        onOpen={open}
        problem={catalog.problem}
      />
    );
  }
  return (
    <FeedFrame title="Personas" company={company}>
      <PageHeader title="Company personas">
        {abilities.manage && !!catalog.items?.length && (
          <Button size="sm" variant="outline" onClick={() => open(undefined, "settings")}>
            Manage personas
          </Button>
        )}
      </PageHeader>
      {catalog.problem && <Problem text={catalog.problem} />}
      {catalog.items === null ? (
        catalog.problem ? null : (
          <QuietLine fact="Loading…" />
        )
      ) : catalog.items.length === 0 ? (
        abilities.manage ? (
          <>
            <QuietLine icon={BotIcon} fact="Company personas appear here when you add one." />
            <Button
              size="sm"
              variant="outline"
              className="self-start"
              onClick={() => open(undefined, "settings")}
            >
              Browse templates
            </Button>
          </>
        ) : (
          <QuietLine
            icon={BotIcon}
            fact="No company personas yet."
            hint="They appear here when a persona manager adds one."
          />
        )
      ) : (
        <section
          aria-label="Company personas"
          className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card p-1"
        >
          {catalog.items.map((persona) => (
            <SectionRow
              key={persona.id}
              onSelect={() => open(persona.id)}
              // On a phone the duty status takes its own line, so the name stays readable.
              className="max-[440px]:flex-wrap max-[440px]:gap-y-0.5"
            >
              <PersonaAvatar />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{persona.name}</span>
                {!persona.ready && (
                  <span className="truncate text-muted-foreground text-xs">
                    Waiting for an approved version
                  </span>
                )}
              </span>
              <DutyStatus
                item={persona}
                className="shrink-0 text-right max-[440px]:w-full max-[440px]:pl-9"
              />
            </SectionRow>
          ))}
        </section>
      )}
    </FeedFrame>
  );
}

function PersonaAvatar(props: { readonly large?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-lg border bg-muted text-muted-foreground",
        props.large ? "size-9 max-[440px]:hidden" : "size-7",
      )}
    >
      <BotIcon className={props.large ? "size-4.5" : "size-4"} />
    </span>
  );
}

function DutyStatus(props: { readonly item: PersonaHubItem; readonly className?: string }) {
  const { text, tone } = dutyLine(props.item);
  return (
    <span
      data-testid="persona-duty"
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 text-xs",
        tone === "muted" && "text-muted-foreground",
        props.className,
      )}
      {...(tone !== "muted" && toneProps(tone === "good" ? "ok" : "warn", "fg"))}
    >
      {tone === "muted" ? null : (
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
      )}
      <span className="truncate">{text}</span>
    </span>
  );
}

function Problem(props: { readonly text: string }) {
  return (
    <p role="alert" className="text-destructive-foreground text-sm">
      {props.text}
    </p>
  );
}

type Dialog =
  | { readonly kind: "assume" | "chat" }
  | { readonly kind: "note" | "release" }
  | { readonly kind: "judge"; readonly request: PersonaHubRequest };

function PersonaDetail(props: {
  readonly company: string;
  readonly target: RelayTarget;
  readonly item: PersonaHubItem;
  readonly abilities: PersonaAbilities;
  readonly tab: PersonaTab;
  readonly onOpen: (personaId?: string, tab?: PersonaTab) => void;
  readonly problem: string | null;
}) {
  const { item, target, abilities } = props;
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const mine = holdsDuty(item);
  const working = mine && item.duty.kind === "you" && !item.duty.stale;
  const tabs: ReadonlyArray<[PersonaTab, string]> = [
    ["overview", "Overview"],
    ...(working ? [["queue", "Queue"] as [PersonaTab, string]] : []),
    ...(abilities.reports ? [["reports", "Reports"] as [PersonaTab, string]] : []),
  ];
  const tab = tabs.some(([id]) => id === props.tab) ? props.tab : "overview";
  const lead = leadAction(item, abilities);
  const chatInMenu = abilities.use && item.ready && lead !== "chat";
  const navigate = useNavigate();
  const run = async (action: Parameters<typeof runPersonaAction>[1]) => {
    setBusy(true);
    setProblem(null);
    const result = await runPersonaAction(target, action);
    setBusy(false);
    setProblem(refusalMessage(result));
    return result;
  };
  return (
    <FeedFrame
      title={item.name}
      company={props.company}
      parent={{ label: "Personas", onOpen: () => props.onOpen() }}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 max-[440px]:items-start">
        <div className="flex min-w-0 items-center gap-3">
          <PersonaAvatar large />
          <div className="flex min-w-0 flex-col">
            <h1 className={cn("truncate", TYPE.pageTitle)}>{item.name}</h1>
            <p className="text-muted-foreground text-xs">Company persona</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {lead === "assume" && (
            <Button size="sm" disabled={busy} onClick={() => setDialog({ kind: "assume" })}>
              Assume duty
            </Button>
          )}
          {lead === "chat" && (
            <Button size="sm" disabled={busy} onClick={() => setDialog({ kind: "chat" })}>
              Start personal chat
            </Button>
          )}
          {lead === "reload" && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void run({ kind: "reload", personaId: item.id })}
            >
              Load approved bundle
            </Button>
          )}
          {(mine || chatInMenu || abilities.manage) && (
            <Menu>
              <MenuTrigger
                render={
                  <Button size="icon-sm" variant="outline" aria-label="More actions">
                    <EllipsisIcon />
                  </Button>
                }
              />
              <MenuPopup align="end">
                {mine && (
                  <MenuItem onClick={() => setDialog({ kind: "release" })}>Release duty</MenuItem>
                )}
                {chatInMenu && (
                  <MenuItem onClick={() => setDialog({ kind: "chat" })}>
                    Start personal chat
                  </MenuItem>
                )}
                {abilities.manage && (
                  <MenuItem onClick={() => props.onOpen(item.id, "settings")}>
                    Open company settings
                  </MenuItem>
                )}
              </MenuPopup>
            </Menu>
          )}
        </div>
      </header>
      {tabs.length > 1 && (
        <nav aria-label={item.name} className="-mt-1 flex gap-5 border-b max-[440px]:gap-3">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-current={tab === id ? "page" : undefined}
              onClick={() => props.onOpen(item.id, id)}
              className={cn(
                "-mb-px border-b-2 border-transparent py-2 text-muted-foreground text-sm",
                tab === id && "border-foreground font-medium text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </nav>
      )}
      {(problem ?? props.problem) && <Problem text={(problem ?? props.problem)!} />}
      {tab === "overview" && (
        <Overview
          item={item}
          target={target}
          abilities={abilities}
          working={working}
          onEditNote={() => setDialog({ kind: "note" })}
        />
      )}
      {tab === "queue" && working && (
        <Queue
          target={target}
          item={item}
          onJudge={(request) => setDialog({ kind: "judge", request })}
        />
      )}
      {tab === "reports" && abilities.reports && <Reports target={target} item={item} />}
      {(dialog?.kind === "assume" || dialog?.kind === "chat") && (
        <SessionDialog
          target={target}
          item={item}
          kind={dialog.kind}
          onClose={() => setDialog(null)}
          onStart={async (model) => {
            if (dialog.kind === "assume") {
              const result = await run({ kind: "assume", personaId: item.id, model });
              if (result.kind === "persona") setDialog(null);
              return result;
            }
            const result = await run({ kind: "startChat", personaId: item.id, model });
            if (result.kind === "chatStarted") {
              setDialog(null);
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams({
                  environmentId: target.environmentId,
                  threadId: ThreadId.make(result.threadId),
                }),
              });
            }
            return result;
          }}
        />
      )}
      {(dialog?.kind === "note" || dialog?.kind === "release") && (
        <NoteDialog
          release={dialog.kind === "release"}
          note={item.note}
          onClose={() => setDialog(null)}
          onSave={async (note) => {
            const result = await run({
              kind: dialog.kind === "release" ? "release" : "note",
              personaId: item.id,
              note,
            });
            if (result.kind === "persona") setDialog(null);
            return result;
          }}
        />
      )}
      {dialog?.kind === "judge" && (
        <ReasonDialog
          title="Decline request"
          confirm="Decline"
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            const result = await run({
              kind: "judge",
              personaId: item.id,
              requestId: dialog.request.id,
              decision: "refuse",
              reason,
            });
            if (result.kind === "decided") setDialog(null);
            return result;
          }}
        />
      )}
    </FeedFrame>
  );
}

function Overview(props: {
  readonly item: PersonaHubItem;
  readonly target: RelayTarget;
  readonly abilities: PersonaAbilities;
  readonly working: boolean;
  readonly onEditNote: () => void;
}) {
  const { item } = props;
  const duty = (
    <Section title="Duty">
      <div className="flex flex-col gap-1 px-2.5 py-2">
        <DutyStatus item={item} className="text-sm" />
        <p className="text-muted-foreground text-xs">{dutyHint(item)}</p>
      </div>
      {props.working && <AutoPost target={props.target} personaId={item.id} />}
    </Section>
  );
  const note = holdsDuty(item) && (
    <Section
      title="Hand-off note"
      icon={NotebookPenIcon}
      {...(props.working && {
        action: (
          <Button size="sm" variant="ghost" onClick={props.onEditNote}>
            Edit
          </Button>
        ),
      })}
    >
      <dl className="flex flex-col">
        {NOTE_FIELDS.map(([key, label]) => (
          <div
            key={key}
            className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-2 px-2.5 py-2 text-sm"
          >
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">
              {item.note?.[key] || <span className="text-muted-foreground">Not written yet</span>}
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  );
  // On a narrow window the duty comes first; on a wide one it sits on the right.
  const side = (
    <div className="order-first flex min-w-0 flex-col gap-4 lg:order-none">
      {duty}
      {note}
    </div>
  );
  const main = (props.working || props.abilities.reports) && (
    <div className="flex min-w-0 flex-col gap-4">
      {props.working && <Queue target={props.target} item={item} preview />}
      {props.abilities.reports && <Reports target={props.target} item={item} preview />}
    </div>
  );
  return main ? (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
      {main}
      {side}
    </div>
  ) : (
    side
  );
}

/**
 * The holder's choice for this duty: post its reports without waiting. Each duty starts with it off.
 * Shows only where the duty loop runs, because nothing else writes those reports.
 */
function AutoPost(props: { readonly target: RelayTarget; readonly personaId: string }) {
  const { environmentId, relayOrigin } = props.target;
  const { personaId } = props;
  // Null, and nothing shown, until the server says this machine runs the loop and which way it is.
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads this duty's auto-post choice from the server while shown
  useEffect(() => {
    let current = true;
    void runPersonaAction({ environmentId, relayOrigin }, { kind: "heldReports" }).then(
      (result) => {
        if (current && result.kind === "heldReports" && result.dutyLoop)
          setOn(result.autoPost.includes(personaId));
      },
    );
    return () => {
      current = false;
    };
  }, [environmentId, relayOrigin, personaId]);
  const change = async (autoPost: boolean) => {
    setBusy(true);
    setProblem(null);
    const result = await runPersonaAction(props.target, {
      kind: "setAutoPost",
      personaId,
      autoPost,
    });
    setBusy(false);
    if (result.kind === "decided") setOn(autoPost);
    else setProblem(refusalMessage(result));
  };
  if (on === null) return null;
  return (
    <div className="flex flex-col gap-1 px-2.5 py-2">
      <label className="flex items-start justify-between gap-3">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm">Auto-post reports</span>
          <span className="text-muted-foreground text-xs">
            Posts the agent's reports and reasons without waiting for you, until this duty ends.
          </span>
        </span>
        <Switch
          aria-label="Auto-post reports"
          checked={on}
          disabled={busy}
          onCheckedChange={(checked) => void change(checked)}
        />
      </label>
      {problem && <Problem text={problem} />}
    </div>
  );
}

/** Reads this persona's queue or reports while shown, and again after a judgement. */
function useList(target: RelayTarget, item: PersonaHubItem, kind: "queue" | "reports") {
  const [state, setState] = useState<{
    result: PersonaHubResult | null;
    problem: string | null;
  }>({ result: null, problem: null });
  const [revision, setRevision] = useState(0);
  const { environmentId, relayOrigin } = target;
  const personaId = item.id;
  const duty = item.duty.kind;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads this persona's queue or reports from the relay while shown
  useEffect(
    () => {
      let current = true;
      void runPersonaAction({ environmentId, relayOrigin }, { kind, personaId }).then((result) => {
        if (current) setState({ result, problem: refusalMessage(result) });
      });
      return () => {
        current = false;
      };
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A change of holder or a judgement changes what the relay lists.
    [environmentId, relayOrigin, personaId, duty, kind, revision],
  );
  return { ...state, reload: () => setRevision((n) => n + 1) };
}

function Queue(props: {
  readonly target: RelayTarget;
  readonly item: PersonaHubItem;
  readonly preview?: boolean;
  readonly onJudge?: (request: PersonaHubRequest) => void;
}) {
  const { result, problem, reload } = useList(props.target, props.item, "queue");
  const rows = result?.kind === "queue" ? result.items : null;
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const shown = props.preview ? rows?.slice(0, 3) : rows;
  if (shown?.length === 0 && !problem)
    return (
      <QuietLine
        icon={InboxIcon}
        fact="The queue is empty."
        hint="Accepted requests and mentions for this persona show here."
      />
    );
  return (
    <Section
      title={props.preview ? "Queue" : "Requests"}
      icon={InboxIcon}
      {...(rows && rows.length > 0 && { count: rows.length })}
    >
      {(refusal ?? problem) && (
        <p className="px-2.5 py-2 text-destructive-foreground text-sm">{refusal ?? problem}</p>
      )}
      {shown === null || shown === undefined ? (
        <p className="px-2.5 py-2 text-muted-foreground text-xs">Loading…</p>
      ) : shown.length === 0 ? null : (
        <ul aria-label="Persona queue">
          {shown.map((request) => (
            <li key={request.id} className="flex flex-col gap-2 px-2.5 py-2">
              <div className="flex min-w-0 items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col">
                  <span className="break-words text-sm">{request.text}</span>
                  <span className="text-muted-foreground text-xs">
                    {request.kind === "mention" ? "Mentioned by " : "Requested by "}
                    {request.requester.login} · <RelativeTime at={request.createdAt} />
                  </span>
                </div>
                <span className="shrink-0 rounded-md border px-1.5 py-0.5 text-muted-foreground text-xs">
                  {requestStateLabel[request.state]}
                </span>
              </div>
              {!props.preview && request.state === "judging" && (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setRefusal(null);
                      const result = await runPersonaAction(props.target, {
                        kind: "judge",
                        personaId: props.item.id,
                        requestId: request.id,
                        decision: "accept",
                        reason: "Accepted.",
                      });
                      setBusy(false);
                      // A refusal (someone decided first, duty lost) is shown; the list reloads either way.
                      setRefusal(result.kind === "decided" ? null : refusalMessage(result));
                      reload();
                    }}
                  >
                    Accept request
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => props.onJudge?.(request)}
                  >
                    Decline
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Reports(props: {
  readonly target: RelayTarget;
  readonly item: PersonaHubItem;
  readonly preview?: boolean;
}) {
  const { result, problem } = useList(props.target, props.item, "reports");
  const rows = result?.kind === "reports" ? result.items : null;
  const shown = props.preview ? rows?.slice(0, 1) : rows;
  if (shown?.length === 0 && !problem)
    return (
      <QuietLine
        icon={ScrollTextIcon}
        fact="No reports yet."
        hint="What the persona did shows here, with who asked and who ran it."
      />
    );
  return (
    <Section title={props.preview ? "Latest report" : "Persona reports"} icon={ScrollTextIcon}>
      {problem && <p className="px-2.5 py-2 text-destructive-foreground text-sm">{problem}</p>}
      {shown === null || shown === undefined ? (
        <p className="px-2.5 py-2 text-muted-foreground text-xs">Loading…</p>
      ) : shown.length === 0 ? null : (
        <ul aria-label="Persona reports">
          {shown.map((report) => (
            <li key={report.id} className="flex flex-col px-2.5 py-2">
              <span className="break-words text-sm">{report.text}</span>
              <span className="text-muted-foreground text-xs">
                Requested by {report.requester.login} · Run by {report.operator.login} ·{" "}
                <RelativeTime at={report.at} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
