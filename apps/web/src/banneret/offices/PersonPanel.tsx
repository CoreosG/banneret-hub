// Banneret Hub: the body of the Team page's person tab (PRD R9). It shows what the person set (presence
// and status line, when the company turns those on), their agents, the tasks they hold, the share of their
// provider usage (R13) and their machines.
// Agent state, task and wait time are about agents only; nothing here is derived about the person.
import type {
  BanneretBoardCard,
  BanneretTeam,
  OfficeRoomPage,
  OfficeSummary,
  PoolResources,
} from "@t3tools/contracts";
import { XIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import type { RelayTarget } from "../enrolmentStore";
import { Claims } from "./DeskDetails";
import { OfficeAskLink, activityText, useAgentActivity } from "./AgentActivity";
import { Message } from "./OfficeChat";
import { UsageSection, WakeButton, useTeamPerson } from "./PersonControls";
import { SharedMachine } from "./DeskDetails";
import { useRoomSessions } from "./useRoomSessions";
import { PersonAvatar, SpriteCanvas } from "./SpriteCanvas";
import { Button } from "../../components/ui/button";
import { QuietLine } from "../ui/QuietLine";
import { toneProps, type Tone } from "../ui/tokens";
import { useAgentIndex, type AgentIndex } from "./agentIndex";
import { personName } from "./office/rooms";

type Person = BanneretTeam["people"][number];
type Counts = OfficeSummary["hallway"]["counts"];
type Session = OfficeRoomPage["sessions"][number];

const presenceTone: Record<string, Tone> = {
  available: "ok",
  focusing: "info",
  away: "warn",
  off: "muted",
};
const stateTone: Record<string, Tone> = {
  working: "ok",
  waiting: "warn",
  idle: "muted",
  not_heard_from: "muted",
  stopped: "muted",
};
const stateText: Record<string, string> = {
  working: "Working",
  waiting: "Waiting",
  idle: "Idle",
  not_heard_from: "Not heard from",
  stopped: "Stopped",
};
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function Pill(props: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-full px-2 text-xs/5 whitespace-nowrap"
      {...toneProps(props.tone, "tint", "fg")}
    >
      {props.children}
    </span>
  );
}

function AgentRow(props: {
  session: Session;
  person: Person;
  viewer: string | undefined;
  where: string;
  task: string | undefined;
  target: RelayTarget;
}) {
  const { session: s, person } = props;
  const activity = useAgentActivity()(s);
  const mine = person.login === props.viewer;
  const state = s.state;
  const robot: ComponentProps<typeof SpriteCanvas>["sprite"] = {
    kind: "agent",
    name:
      s.stopReason === "usage_limit"
        ? "usage-limit"
        : state === "waiting"
          ? mine
            ? "waiting-on-you"
            : "waiting-on-someone-else"
          : state === "working" || state === "stopped" || state === "idle"
            ? state
            : "not-heard-from",
  };
  const label =
    state === "waiting"
      ? mine
        ? "Waiting on you"
        : `Waiting on ${personName(person).split(/\s+/)[0]}`
      : (stateText[state] ?? capital(state.replaceAll("_", " ")));
  return (
    <li className="grid grid-cols-[30px_minmax(0,1fr)_auto] items-center gap-2.5 border-t py-1.5 first:border-t-0">
      <SpriteCanvas sprite={robot} scale={1.25} px={30} />
      <div className="min-w-0">
        <div className="truncate text-sm font-medium">
          {props.task ?? (
            <span className="text-muted-foreground">
              {s.taskId ? "Task title unavailable" : "No task"}
            </span>
          )}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {[s.provider, props.where, activity && activityText(activity)]
            .filter(Boolean)
            .join(" · ")}
        </div>
        {mine &&
          activity?.notes.map(
            (n) =>
              n.ask && (
                <div key={n.ask.id} className="text-xs">
                  <OfficeAskLink ask={n.ask} target={props.target} />
                </div>
              ),
          )}
      </div>
      <Pill tone={stateTone[state] ?? "muted"}>{label}</Pill>
    </li>
  );
}

/** Rows for one room's file; renders nothing until the file is read, and one line with Retry if it cannot be. */
function RoomAgents(props: {
  target: RelayTarget;
  board: string | null;
  title: string;
  revision: string | undefined;
  person: Person;
  viewer: string | undefined;
  taskTitle: (taskId: string | undefined) => string | undefined;
}) {
  const { sessions, retry } = useRoomSessions(props.target, props.board, props.revision, true);
  if (sessions === null)
    return (
      <li className="py-1.5">
        <QuietLine
          fact={`Could not read ${props.title}.`}
          action={
            <Button size="xs" variant="outline" onClick={retry}>
              Retry
            </Button>
          }
        />
      </li>
    );
  return (
    <>
      {sessions
        ?.filter((s) => s.personId === props.person.id)
        .map((s) => (
          <AgentRow
            key={s.id}
            session={s}
            person={props.person}
            viewer={props.viewer}
            where={props.title}
            task={props.taskTitle(s.taskId)}
            target={props.target}
          />
        ))}
    </>
  );
}

const total = (counts: Counts | undefined) =>
  counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0;

export function PersonPanel(props: {
  person: Person;
  target: RelayTarget;
  office: NonNullable<BanneretTeam["office"]>;
  flags: readonly string[];
  index: AgentIndex;
  viewer: string | undefined;
  cards: readonly BanneretBoardCard[];
  boardTitle: (board: string) => string;
  taskTitle: (taskId: string | undefined) => string | undefined;
  pool: PoolResources | null;
  close: () => void;
}) {
  const { person, flags, target, office } = props;
  const { byPerson } = useAgentIndex(props.index);
  const row = byPerson.get(person.id);
  const name = personName(person);
  const claims = props.cards.filter((c) => c.lease);
  const agents = total(row?.counts);
  const rooms = row?.rooms ?? [];
  const hallway = office.files["team.hallway"];
  const showHallway = Object.values(office.summary.hallway.counts).some(Boolean);
  const controls = useTeamPerson(target, person.id, flags);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="person-panel">
      <header className="flex items-start gap-3 px-4 pt-4 pb-3">
        <PersonAvatar login={person.login} size={44} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base/[22px] font-semibold">{name}</h2>
          {flags.includes("presence") && person.presence && (
            <div
              className="mt-0.5 flex items-center gap-1.5 text-sm"
              {...toneProps(presenceTone[person.presence] ?? "muted", "fg")}
            >
              <span
                aria-hidden
                className={
                  person.presence === "off"
                    ? "size-2 rounded-full border border-current"
                    : "size-2 rounded-full bg-current"
                }
              />
              <span className="text-foreground">{capital(person.presence)}</span>
            </div>
          )}
          {flags.includes("status") && person.status && (
            <div className="mt-0.5 text-sm text-muted-foreground">{person.status.text}</div>
          )}
        </div>
        {/* The tab's own × shows only on hover; this is the visible way out. */}
        <Button
          size="icon-xs"
          variant="ghost"
          className="-me-1.5 -mt-1 shrink-0"
          aria-label="Close panel"
          onClick={props.close}
        >
          <XIcon aria-hidden />
        </Button>
      </header>
      <div className="flex flex-wrap gap-2 px-4 pb-3 empty:hidden">
        <Message person={person} target={target} primary />
        {controls?.canWake && (
          <WakeButton key={person.id} target={target} personId={person.id} login={person.login} />
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto border-t px-4 pb-4">
        {agents === 0 ? (
          <QuietLine fact="No agents running." className="mt-3.5" />
        ) : (
          <section className="pt-3.5">
            <h3 className="mb-1.5 flex items-baseline gap-1.5 text-sm font-semibold">
              Agents{" "}
              <span className="font-normal text-muted-foreground tabular-nums">{agents}</span>
            </h3>
            <ul>
              {rooms.map((r) => (
                <RoomAgents
                  key={r.board}
                  target={target}
                  board={r.board}
                  title={props.boardTitle(r.board)}
                  revision={office.files["team.room." + r.board]}
                  person={person}
                  viewer={props.viewer}
                  taskTitle={props.taskTitle}
                />
              ))}
              {showHallway && (
                <RoomAgents
                  target={target}
                  board={null}
                  title="Hallway"
                  revision={hallway}
                  person={person}
                  viewer={props.viewer}
                  taskTitle={props.taskTitle}
                />
              )}
            </ul>
          </section>
        )}
        {claims.length === 0 ? (
          <QuietLine fact="No tasks claimed." className="mt-3.5" />
        ) : (
          <section className="pt-3.5">
            <h3 className="mb-1.5 flex items-baseline gap-1.5 text-sm font-semibold">
              Claimed tasks{" "}
              <span className="font-normal text-muted-foreground tabular-nums">
                {claims.length}
              </span>
            </h3>
            <div className="flex flex-col items-start gap-2 text-sm">
              <Claims cards={claims} login={person.login} target={target} />
            </div>
          </section>
        )}
        {controls?.usage && <UsageSection usage={controls.usage} />}
        {flags.includes("sharing") && person.machines.length > 0 && (
          <section className="pt-3.5">
            <h3 className="mb-1.5 text-sm font-semibold">Machines</h3>
            <div className="flex flex-col gap-1">
              {person.machines.map((m) => (
                <SharedMachine
                  key={m.id}
                  machine={m}
                  owner={person.login}
                  target={target}
                  visible
                  pool={props.pool}
                />
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
