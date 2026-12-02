import type { BanneretTeam, OfficeRoomPage } from "@t3tools/contracts";
import { personForLogin } from "../sprites";

export type Person = BanneretTeam["people"][number];
export type Session = OfficeRoomPage["sessions"][number];
type Sprite = ReturnType<typeof personForLogin>;
export type Desk = {
  presence?: string | undefined;
  person: Person;
  seated: boolean;
  /** The size step of the person's character, from {@link sizeStep}. */
  step?: number;
  sessions: readonly Session[];
  info: string;
};
export type Item = {
  machineId?: string | undefined;
  handle?: string | undefined;
  personId?: string;
  presence?: string | undefined;
  id: string;
  x: number;
  y: number;
  label: string;
  info: string;
};
export type Tile = {
  x: number;
  y: number;
  depth: number;
  sprite: Sprite;
  /** The size step of a person, 0 to 3. */
  step?: number;
  /** The person this tile belongs to. */
  owner?: string;
  /** The session of a robot. */
  ref?: string;
};
/** How many times larger each size step draws a person (PRD R6: none working, 1, 2 to 3, 4 or more). */
export const SIZE_STEPS = [1, 1.35, 1.7, 2] as const;
/** Furniture and people draw this much larger than the art's own pixel grid; robots a little less. */
export const FURNITURE_SCALE = 1.5;
export const ROBOT_SCALE = 1.15;
export const sizeStep = (working: number) =>
  working >= 4 ? 3 : working >= 2 ? 2 : working === 1 ? 1 : 0;
/** Rooms and the Hallway have at least the footprint of one desk row, so an empty room still reads as a room. */
export function dimensions(count: number) {
  const desks = Math.max(1, count);
  const columns = Math.min(4, Math.max(2, desks));
  const rows = Math.max(2, Math.ceil(Math.min(12, desks) / 4));
  return { columns, rows, width: (columns + rows) * 72 + 24, height: (columns + rows) * 36 + 86 };
}
export function layout(desks: readonly Desk[], viewer?: string) {
  const tiles: Tile[] = [],
    items: Item[] = [];
  const shown = desks.slice(0, 12);
  const { columns, rows } = dimensions(shown.length);
  // Desks sit in the middle of their room, not in its top corner.
  const usedColumns = Math.min(4, Math.max(1, shown.length));
  const usedRows = Math.max(1, Math.ceil(shown.length / 4));
  function place(
    gx: number,
    gy: number,
    sprite: Sprite,
    item?: Omit<Item, "x" | "y">,
    extra?: Pick<Tile, "step" | "owner" | "ref">,
  ) {
    const x = Math.round(12 + rows * 72 + (gx - gy) * 72);
    const y = Math.round(48 + (gx + gy) * 36);
    tiles.push({ x, y, depth: gx + gy, sprite, ...extra });
    if (item) items.push({ ...item, x, y });
  }
  shown.forEach(({ person: p, seated, sessions, info, presence, step = 0 }, i) => {
    const gx = (i % 4) + 0.3 + (columns - usedColumns) / 2,
      gy = Math.floor(i / 4) + 0.3 + (rows - usedRows) / 2;
    if (seated)
      place(gx - 0.1, gy - 0.05, personForLogin(p.login), undefined, { step, owner: p.id });
    place(
      gx + 0.12,
      gy + 0.12,
      { kind: "object", name: "desk" },
      { personId: p.id, id: "desk/" + p.id, label: p.displayName ?? p.login, info, presence },
      { owner: p.id },
    );
    // Robots stand in a row in front of the desk.
    sessions.slice(0, 6).forEach((s, j) => {
      const name =
        s.stopReason === "usage_limit"
          ? "usage-limit"
          : s.state === "waiting"
            ? p.login === viewer
              ? "waiting-on-you"
              : "waiting-on-someone-else"
            : s.state === "working" || s.state === "stopped" || s.state === "idle"
              ? s.state
              : "not-heard-from";
      place(
        gx + 0.02 + (j % 3) * 0.3,
        gy + 0.62 + Math.floor(j / 3) * 0.34,
        { kind: "agent", name },
        {
          personId: p.id,
          id: "agent/" + s.id,
          handle: s.handle,
          machineId: s.machineId,
          label: s.provider + " · " + s.state,
          info: p.login,
        },
        { owner: p.id, ref: s.id },
      );
    });
  });
  return { tiles: tiles.sort((a, b) => a.depth - b.depth), items };
}
