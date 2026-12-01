// What each office room holds: who has a desk there, who is seated, which agents stand by it.
// A pure function of the team files, so the rules are testable without drawing anything.
import type { BanneretBoardCard, BanneretBoardEntry, OfficeSummary } from "@t3tools/contracts";
import { dimensions, layout, sizeStep, type Desk, type Person, type Session } from "./layout";
import type { DeskInput, RoomInput } from "./stage";

type Room = OfficeSummary["rooms"][number];
export type OfficeSlot = {
  room: Room;
  /** The board this room shows; null for the Hallway. */
  boardId: string | null;
  sessions: readonly Session[] | null | undefined;
};
export type RoomRules = {
  people: readonly Person[];
  boards: ReadonlyMap<string, BanneretBoardEntry>;
  flags: readonly string[];
  viewer: string | undefined;
  seatFor: (p: Person, board: string) => string | undefined;
  hasBoardDesk: (p: Person) => boolean;
  /** Agents working now, across every room, from the relay's counts. */
  working: (p: Person) => number | undefined;
  cardsOf: (board: BanneretBoardEntry | undefined, login: string) => readonly BanneretBoardCard[];
};

const MAX_DESKS = 12;

/**
 * Whether a person sits in their chair: with presence off everyone with a desk sits, and so does a person who
 * never set one. Away and Off, when a person chose them, leave the chair empty.
 */
export const seatedBy = (presence: string | undefined, flags: readonly string[]) =>
  !flags.includes("presence") ||
  presence === undefined ||
  presence === "available" ||
  presence === "focusing";

const firstName = (name: string) => name.split(/\s+/)[0] || name;
const initialsOf = (name: string) =>
  name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase())
    .slice(0, 3)
    .join("");

export const personName = (p: Person) => p.displayName ?? p.login;

export type RoomModel = {
  key: string;
  boardId: string | null;
  title: string;
  desks: Desk[];
  /** Desks beyond the twelve drawn. */
  more: number;
  meetingUrl: string | undefined;
  /** The agents this room's file lists for each person. */
  agents: ReadonlyMap<string, readonly Session[]>;
  loaded: boolean | null;
};

export function roomModels(slots: readonly OfficeSlot[], rules: RoomRules): RoomModel[] {
  const { flags } = rules;
  return slots.map(({ room, boardId, sessions }) => {
    const agents = new Map<string, Session[]>();
    for (const s of sessions ?? []) {
      const own = agents.get(s.personId);
      if (own) own.push(s);
      else agents.set(s.personId, [s]);
    }
    const board = rules.boards.get(boardId ?? "");
    const desks: Desk[] = [];
    for (const p of rules.people) {
      const here = agents.get(p.id) ?? [];
      const claims = boardId === null ? [] : rules.cardsOf(board, p.login);
      const resident = boardId === null ? !rules.hasBoardDesk(p) : false;
      if (!here.length && !claims.length && !resident) continue;
      const sits = boardId === null ? resident : rules.seatFor(p, boardId) === boardId;
      const working = rules.working(p) ?? here.filter((s) => s.state === "working").length;
      desks.push({
        person: p,
        presence: flags.includes("presence") ? p.presence : undefined,
        seated: sits && seatedBy(p.presence, flags),
        step: sizeStep(working),
        sessions: here,
        info: [p.login, ...claims.map((c) => c.task.title)].join(" · "),
      });
    }
    return {
      key: boardId === null ? "team.hallway" : "team.room." + boardId,
      boardId,
      title: boardId === null ? "Hallway" : (board?.title ?? boardId),
      desks,
      more: Math.max(0, desks.length - MAX_DESKS, room.desks - MAX_DESKS),
      meetingUrl: boardId === null ? undefined : room.meetingUrl,
      agents,
      loaded: sessions === undefined ? null : sessions !== null,
    };
  });
}

/** One room as the stage places it. */
export function roomInput(
  model: RoomModel,
  options: { link: boolean; menu: boolean },
  viewer: string | undefined,
  room: Room,
): RoomInput {
  const shown = model.desks.slice(0, MAX_DESKS);
  const { tiles } = layout(shown, viewer);
  const count = Math.max(shown.length, Math.min(MAX_DESKS, room.desks));
  const { width, height } = dimensions(count);
  const desks: DeskInput[] = shown.map((d) => {
    const name = personName(d.person);
    return {
      owner: d.person.id,
      full: name,
      first: firstName(name),
      initials: initialsOf(name),
      presence: d.presence,
      agents: d.sessions.length,
      bubble: d.person.login === viewer && d.sessions.some((s) => s.state === "waiting"),
    };
  });
  return {
    key: model.key,
    title: model.title,
    footprint: { width, height },
    count,
    menu: options.menu,
    tiles,
    desks,
    link: options.link,
    more: model.more,
  };
}
