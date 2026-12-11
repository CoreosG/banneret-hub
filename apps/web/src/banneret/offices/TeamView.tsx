// Banneret Hub: the Team page's body. Office (drawn) and List (text), one header, and filters only
// for a company of five or more people (PRD R1 to R3, R14, R15). With the skills feature on, a third
// view, Setup, shows each company machine's skills.
import {
  allBoardCards,
  type BanneretTeam,
  type BanneretBoardEntry,
  type OfficeSummary,
} from "@t3tools/contracts";
import { groupBy } from "effect/Array";
import * as Schema from "effect/Schema";
import { ExternalLinkIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { Switch } from "../../components/ui/switch";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { readLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import type { RelayTarget } from "../enrolmentStore";
import { rememberFilters } from "../filterMemory";
import type { EnterpriseFeed } from "../useEnterpriseFeed";
import { useUrlSearch } from "../useUrlSearch";
import { FilterBox } from "../ui/FilterBox";
import { usePoolResources } from "../ui/MachineResources";
import { PageHeader, SummaryFigure } from "../ui/PageHeader";
import { QuietLine } from "../ui/QuietLine";
import { toneProps } from "../ui/tokens";
import { ListActivity } from "./AgentActivity";
import { AgentCounts, Claims, labels, states } from "./DeskDetails";
import { Message, OfficeChat } from "./OfficeChat";
import { createAgentIndex, needsAgent, useAgentIndex, useAgentPage } from "./agentIndex";
import { TeamFrame } from "../TeamFrame";
import { PersonAvatar } from "./SpriteCanvas";
import { PersonPanel } from "./PersonPanel";
import { useTeamDock } from "./TeamDock";
import { useFeature } from "../featuresStore";
import { TeamSetupPanel } from "../TeamSetupPanel";
import { personName } from "./office/rooms";
import type { Person } from "./office/layout";

const TeamOffice = lazy(() => import("./office/TeamOffice"));

type Office = NonNullable<BanneretTeam["office"]>;
type Counts = OfficeSummary["hallway"]["counts"];
type Props = {
  enterprise: EnterpriseFeed;
  people: readonly Person[];
  office: Office;
  /** Shown under the header, for the feed's own status. */
  status: ReactNode;
};
const value = (v: unknown) => (typeof v === "string" ? v : "");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const DOCS = "https://github.com/CoreosG/banneret-hub/blob/main/docs/banneret/enterprise.md";
const HOW_JOINING_WORKS = DOCS + "#joining-a-relay";
const ADD_A_BOARD = DOCS + "#board";

function openExternal(url: string) {
  return (event: { preventDefault: () => void }) => {
    const api = readLocalApi();
    if (api) {
      event.preventDefault();
      void api.shell.openExternal(url);
    }
  };
}

function ExternalLink(props: { href: string; children: ReactNode }) {
  return (
    <a
      className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
      href={props.href}
      target="_blank"
      rel="noreferrer"
      onClick={openExternal(props.href)}
    >
      {props.children}
      <ExternalLinkIcon aria-hidden className="size-3" />
    </a>
  );
}

function InviteAction({ relayOrigin }: { relayOrigin: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Popover>
      <PopoverTrigger render={<Button size="xs" variant="outline" />}>Invite people</PopoverTrigger>
      <PopoverPopup align="end" width="md">
        <div className="grid gap-2 text-sm">
          <div className="font-semibold">Invite people</div>
          <label htmlFor="team-relay-address" className="text-xs font-medium text-muted-foreground">
            Relay address
          </label>
          <div className="flex items-center gap-1.5">
            <output
              id="team-relay-address"
              className="min-w-0 flex-1 truncate rounded-lg border border-input bg-popover px-2 py-1 text-sm"
            >
              {relayOrigin}
            </output>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                void navigator.clipboard?.writeText(relayOrigin).then(() => setCopied(true));
              }}
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <ExternalLink href={HOW_JOINING_WORKS}>How joining works</ExternalLink>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function Select({
  label,
  selected,
  options,
  change,
}: {
  label: string;
  selected: string;
  options: readonly (readonly [string, string])[];
  change: (s: string) => void;
}) {
  return (
    <select
      className="h-8 rounded-lg border border-input bg-popover px-2 text-sm shadow-xs/5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:h-7 dark:bg-input/32"
      aria-label={label}
      value={selected}
      onChange={(e) => change(e.target.value)}
    >
      <option value="">
        {label === "Presence" ? "Any presence" : "All " + label.toLowerCase()}
      </option>
      {options.map(([k, v]) => (
        <option value={k} key={k}>
          {v}
        </option>
      ))}
    </select>
  );
}

const ROW = 48;
type Row =
  | { kind: "group"; key: string; title: string; count: number }
  | { kind: "person"; key: string; person: Person };

function PersonRow(props: {
  person: Person;
  flags: readonly string[];
  counts: Counts | undefined;
  cards: Parameters<typeof Claims>[0]["cards"];
  target: RelayTarget;
  selected: boolean;
  open: () => void;
}) {
  const { person: p, flags } = props;
  const sub = [
    flags.includes("presence") && p.presence && capital(p.presence),
    flags.includes("status") && p.status?.text,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      role="listitem"
      data-person={p.login}
      data-selected={props.selected || undefined}
      className="group/row flex h-full w-full items-center gap-3 border-b px-4 text-sm hover:bg-accent/50 data-selected:bg-accent"
    >
      <button
        type="button"
        data-person-target={p.id}
        onClick={props.open}
        className="flex min-w-0 flex-1 items-center gap-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <PersonAvatar login={p.login} size={32} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 font-medium">
            <span className="truncate">{personName(p)}</span>
            {flags.includes("presence") && p.presence && (
              <span
                aria-hidden
                {...toneProps(
                  p.presence === "available"
                    ? "ok"
                    : p.presence === "focusing"
                      ? "info"
                      : p.presence === "away"
                        ? "warn"
                        : "muted",
                  "fg",
                )}
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  p.presence === "off" ? "border border-current" : "bg-current",
                )}
                style={{ color: "var(--tone-fg)" }}
              />
            )}
          </span>
          {sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}
        </span>
      </button>
      <div className="flex min-w-0 max-w-[40%] gap-2 overflow-x-auto text-xs max-md:hidden">
        <Claims cards={props.cards} login={p.login} target={props.target} />
      </div>
      <ListActivity owner={p.id} />
      <AgentCounts counts={props.counts} />
      <Message person={p} target={props.target} />
    </div>
  );
}

export function TeamView({ enterprise, office, people, status }: Props) {
  const flags = office.flags;
  const pool = usePoolResources(
    enterprise.target,
    flags.includes("sharing") && enterprise.feed.sections.includes("pool"),
  );
  const [raw, set] = useUrlSearch();
  const filters = {
    q: value(raw.q),
    board: value(raw.board),
    state: value(raw.state),
    // A presence filter from the URL means nothing while the company has presence off.
    presence: flags.includes("presence") ? value(raw.presence) : "",
  };
  const update = (patch: Partial<typeof filters>) => {
    rememberFilters(enterprise.workspace.id, "team", { ...filters, ...patch });
    set({ ...filters, ...patch, person: undefined }, { replace: true });
  };

  // The view: the URL, then the choice kept on this device, then Office; reduced motion, forced colours
  // and a narrow window open List when nothing says otherwise.
  const preferenceKey = "banneret.team.view." + enterprise.workspace.id;
  const simple = useMediaQuery("(prefers-reduced-motion: reduce), (forced-colors: active)");
  const narrow = useMediaQuery("(max-width: 479px)");
  const [preferred, rememberView] = useLocalStorage(preferenceKey, "", Schema.String);
  const skillsOn = useFeature(enterprise.environmentId, enterprise.workspace.id, "skills");
  const machineSetup =
    skillsOn && (raw.view === "setup" || (!value(raw.view) && preferred === "Setup"));
  const list =
    !machineSetup &&
    (raw.view === "list" ||
      (raw.view !== "office" &&
        (simple || preferred === "List" || (narrow && preferred !== "Office"))));
  const views = skillsOn ? ["Office", "List", "Setup"] : ["Office", "List"];
  const grouped = raw.group === "room";
  const { summary } = office;
  const [cached, setCached] = useState(() => ({
    revision: office.revision,
    index: createAgentIndex(enterprise.target, summary),
  }));
  if (cached.revision !== office.revision)
    setCached({ revision: office.revision, index: createAgentIndex(enterprise.target, summary) });
  const { index } = cached;
  const indexState = useAgentIndex(index);
  const { byPerson, error } = indexState;
  const me = people.find((p) => p.login === enterprise.enrolment.me?.login);
  const boards = enterprise.feed.board?.value?.boards ?? [];
  const boardById = new Map<string, BanneretBoardEntry>(boards.map((b) => [b.id, b]));
  const claims = boards.flatMap((b) =>
    (b.board?.cards ?? []).flatMap((c) =>
      c.lease ? [{ board: b.id, login: c.lease.holder.login }] : [],
    ),
  );
  const cardsByLogin = groupBy(
    allBoardCards(enterprise.feed.board?.value).filter((c) => c.lease),
    (c) => c.lease!.holder.login,
  );
  const cardsFor = (login: string) =>
    Object.hasOwn(cardsByLogin, login) ? cardsByLogin[login]! : [];
  const candidates = people.filter(
    (p) =>
      (!filters.presence || p.presence === filters.presence) &&
      [p.login, p.displayName].some((n) => n?.toLowerCase().includes(filters.q.toLowerCase())),
  );
  const matches = candidates.filter((p) => {
    const a = byPerson.get(p.id);
    return (
      (!filters.state || !!a?.counts[filters.state as keyof Counts]) &&
      (!filters.board ||
        a?.rooms.some((r) => r.board === filters.board) ||
        claims.some((c) => c.board === filters.board && c.login === p.login))
    );
  });
  const taskTitles = new Map(
    allBoardCards(enterprise.feed.board?.value).map((c) => [c.task.id, c.task.title]),
  );
  const unresolved = (p: Person) => needsAgent(indexState, p.id);
  const filterPerson = Boolean(filters.q || filters.presence);
  const [scrolled, scrollTo] = useState({ selection: "", start: 0 });
  const selection = JSON.stringify([filters, grouped]);
  const start = scrolled.selection === selection ? scrolled.start : 0;
  function hasDesk(p: Person, board: string) {
    return (
      byPerson.get(p.id)?.rooms.some((r) => r.board === board) ||
      claims.some((c) => c.login === p.login && c.board === board)
    );
  }
  function seatFor(p: Person, here: string) {
    const has = (board: string) => here === board || hasDesk(p, board);
    return p.seatBoard && has(p.seatBoard)
      ? p.seatBoard
      : summary.rooms.find((r) => has(r.board))?.board;
  }
  const hasBoardDesk = (p: Person) =>
    summary.rooms.some((r) => hasDesk(p, r.board)) || unresolved(p);
  const roomList = summary.rooms.filter(
    (r) =>
      (!filters.board || r.board === filters.board) &&
      (!filters.state || r.counts[filters.state as keyof Counts] > 0) &&
      (!filterPerson || candidates.some((p) => hasDesk(p, r.board))),
  );
  // The list shows its group headers as rows of the same height, so its windowing needs no offsets.
  const rows: Row[] = grouped
    ? [
        ...roomList.flatMap((r) => {
          const inside = matches.filter((p) => hasDesk(p, r.board));
          return inside.length
            ? [
                {
                  kind: "group" as const,
                  key: "g/" + r.board,
                  title: boardById.get(r.board)?.title ?? r.board,
                  count: inside.length,
                },
                ...inside.map((p) => ({
                  kind: "person" as const,
                  key: r.board + "/" + p.id,
                  person: p,
                })),
              ]
            : [];
        }),
        ...(() => {
          const inside =
            !filters.board && !filters.state ? matches.filter((p) => !hasBoardDesk(p)) : [];
          return inside.length
            ? [
                {
                  kind: "group" as const,
                  key: "g/hallway",
                  title: "Hallway",
                  count: inside.length,
                },
                ...inside.map((p) => ({
                  kind: "person" as const,
                  key: "hallway/" + p.id,
                  person: p,
                })),
              ]
            : [];
        })(),
      ]
    : matches.map((p) => ({ kind: "person" as const, key: p.id, person: p }));
  const visibleRows = rows.slice(start, start + 25);
  const more = list
    ? visibleRows.some((r) => r.kind === "person" && unresolved(r.person)) ||
      (matches.length < start + 25 && candidates.some(unresolved))
    : (!!me && unresolved(me)) || (filterPerson && candidates.some(unresolved));
  useAgentPage(
    index,
    !machineSetup && (more || (!list && !!filters.state && candidates.some(unresolved))),
  );

  const showFilters = !machineSetup && people.length >= 5;
  const filtered = Boolean(filters.q || filters.board || filters.state || filters.presence);
  const noMatch = showFilters && filtered && matches.length === 0;
  const working = [...byPerson.values()].reduce((n, a) => n + a.counts.working, 0);
  const wide = !list && !machineSetup;
  const [moreBelow, setBelow] = useState(false);
  const dock = useTeamDock({ target: enterprise.target, people });
  const aside = dock.person
    ? dock.aside(
        <PersonPanel
          person={dock.person}
          target={enterprise.target}
          office={office}
          flags={flags}
          index={index}
          viewer={me?.login}
          cards={cardsFor(dock.person.login)}
          boardTitle={(board) => boardById.get(board)?.title ?? board}
          taskTitle={(id) => (id ? taskTitles.get(id) : undefined)}
          pool={pool}
          close={dock.close}
        />,
      )
    : null;
  const panel = { selected: dock.person?.id ?? null, select: dock.select };
  // A link to `/team?person=<login>`, from search, opens that person's panel. The address is cleared once it
  // has, so closing the panel does not open it again.
  const linked = value(raw.person);
  const arrived = linked ? people.find((p) => p.login === linked) : undefined;
  const opened = useRef<string | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the linked person's panel once, then clears the address
  useEffect(() => {
    if (!arrived) {
      opened.current = undefined;
      return;
    }
    if (opened.current === arrived.id) return;
    opened.current = arrived.id;
    dock.select(arrived);
    set({ person: undefined }, { replace: true });
  }, [arrived, dock, set]);

  return (
    <OfficeChat enterprise={enterprise}>
      <TeamFrame company={enterprise.workspace.name} aside={aside}>
        <div
          data-layout={wide ? "team-wide" : "page"}
          className="mx-auto flex min-h-0 w-full flex-1 flex-col gap-4"
        >
          <PageHeader
            title="Team"
            summary={
              <>
                <SummaryFigure>{people.length}</SummaryFigure>{" "}
                {people.length === 1 ? "person" : "people"}
                {summary.rooms.length > 0 && (
                  <>
                    {" · "}
                    <SummaryFigure>{summary.rooms.length}</SummaryFigure>{" "}
                    {summary.rooms.length === 1 ? "room" : "rooms"}
                  </>
                )}
                {working > 0 && (
                  <>
                    {" · "}
                    <SummaryFigure>{working}</SummaryFigure> {working === 1 ? "agent" : "agents"}{" "}
                    working
                  </>
                )}
              </>
            }
          >
            <ToggleGroup
              aria-label="Team view"
              value={[machineSetup ? "Setup" : list ? "List" : "Office"]}
              onValueChange={(values) => {
                const next = views.find((v) => v === values[0]);
                if (!next) return;
                rememberView(next);
                scrollTo({ selection, start: 0 });
                set({ view: next.toLowerCase() }, { replace: true });
              }}
            >
              {views.map((view) => (
                <Toggle key={view} value={view} className="w-17 justify-center">
                  {view}
                </Toggle>
              ))}
            </ToggleGroup>
          </PageHeader>
          {status}
          {showFilters && (
            <div className="flex flex-wrap items-center gap-2">
              <FilterBox
                className="max-w-40"
                placeholder="Find a person"
                label="Find a person"
                value={filters.q}
                onChange={(q) => update({ q })}
              />
              <Select
                label="Rooms"
                selected={filters.board}
                options={summary.rooms.map((r) => [
                  r.board,
                  boardById.get(r.board)?.title ?? r.board,
                ])}
                change={(board) => update({ board })}
              />
              <Select
                label="Agent states"
                selected={filters.state}
                options={states.map((k) => [k, labels[k]])}
                change={(state) => update({ state })}
              />
              {flags.includes("presence") && (
                <Select
                  label="Presence"
                  selected={filters.presence}
                  options={["available", "focusing", "away", "off"].map((k) => [
                    k,
                    k.charAt(0).toUpperCase() + k.slice(1),
                  ])}
                  change={(presence) => update({ presence })}
                />
              )}
            </div>
          )}
          {error && !machineSetup && (
            <Button
              size="xs"
              variant="outline"
              className="self-start"
              onClick={() => index.retry()}
            >
              Retry agent counts
            </Button>
          )}
          {machineSetup ? (
            <TeamSetupPanel key={enterprise.target.relayOrigin} enterprise={enterprise} />
          ) : people.length === 0 ? (
            <QuietLine fact="Nobody is here yet." />
          ) : noMatch ? (
            <QuietLine
              fact="No one matches these filters."
              action={
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => update({ q: "", board: "", state: "", presence: "" })}
                >
                  Clear filters
                </Button>
              }
            />
          ) : !list && summary.rooms.length === 0 ? (
            <QuietLine
              fact="No rooms yet."
              hint="Rooms come from boards."
              action={
                <Button
                  size="xs"
                  variant="outline"
                  render={
                    <a
                      href={ADD_A_BOARD}
                      target="_blank"
                      rel="noreferrer"
                      onClick={openExternal(ADD_A_BOARD)}
                    />
                  }
                >
                  Add a board
                  <ExternalLinkIcon aria-hidden />
                </Button>
              }
            />
          ) : !list && people.length === 1 ? (
            <QuietLine
              fact="Only you so far."
              action={<InviteAction relayOrigin={enterprise.target.relayOrigin} />}
            />
          ) : null}
          {machineSetup || noMatch || people.length === 0 ? null : list ? (
            <section
              aria-label="Team members"
              className="flex max-h-full min-h-0 flex-col self-stretch overflow-hidden rounded-xl border bg-card"
            >
              <div className="flex h-10 shrink-0 items-center justify-between border-b pr-3 pl-4 text-sm font-semibold">
                People
                <label className="flex items-center gap-2 text-sm font-normal">
                  <Switch
                    size="sm"
                    checked={grouped}
                    onCheckedChange={(on) => {
                      scrollTo({ selection, start: 0 });
                      set({ group: on ? "room" : undefined }, { replace: true });
                    }}
                  />
                  Group by room
                </label>
              </div>
              {rows.length === 0 ? (
                <QuietLine
                  fact={people.length ? "No matching people." : "Nobody is here yet."}
                  className="m-3"
                />
              ) : (
                <div
                  key={selection}
                  role="list"
                  aria-label="Team members"
                  className={cn(
                    "min-h-0 overflow-auto",
                    moreBelow &&
                      "[mask-image:linear-gradient(to_bottom,black_calc(100%-28px),transparent)]",
                  )}
                  onScroll={(e) => {
                    setBelow(
                      e.currentTarget.scrollTop + e.currentTarget.clientHeight <
                        e.currentTarget.scrollHeight - 1,
                    );
                    const next = Math.max(0, Math.floor(e.currentTarget.scrollTop / ROW) - 2);
                    if (next !== start) scrollTo({ selection, start: next });
                  }}
                >
                  <div style={{ height: rows.length * ROW, position: "relative" }}>
                    {visibleRows.map((row, i) => (
                      <div
                        key={row.key}
                        className="absolute w-full"
                        style={{ top: (start + i) * ROW, height: ROW }}
                      >
                        {row.kind === "group" ? (
                          <div
                            role="presentation"
                            className="flex h-full items-center gap-2 border-b bg-muted/70 px-4 text-xs font-semibold"
                          >
                            {row.title}
                            <span className="font-normal text-muted-foreground tabular-nums">
                              {row.count}
                            </span>
                          </div>
                        ) : (
                          <PersonRow
                            person={row.person}
                            flags={flags}
                            counts={byPerson.get(row.person.id)?.counts}
                            cards={cardsFor(row.person.login)}
                            target={enterprise.target}
                            selected={panel.selected === row.person.id}
                            open={() => panel.select(row.person)}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          ) : (
            <Suspense fallback={<p>Loading office…</p>}>
              <TeamOffice
                index={index}
                viewer={me?.login}
                target={enterprise.target}
                office={office}
                rooms={roomList}
                boards={boardById}
                people={filters.state ? matches : candidates}
                seatFor={seatFor}
                hallway={!filters.board && !filters.state}
                hasBoardDesk={hasBoardDesk}
                admin={enterprise.enrolment.me?.permissions.includes("relay.admin") ?? false}
                selected={panel.selected}
                select={panel.select}
                close={dock.close}
                openList={(board) => set({ view: "list", board }, { replace: true })}
              />
            </Suspense>
          )}
        </div>
      </TeamFrame>
    </OfficeChat>
  );
}
