// The office stage: where every room, sprite, label and room name goes for one window size and zoom.
// Pure functions of their inputs (text is measured by the caller), so the placement is testable
// without a browser. The painter and the HTML overlay both read the same plan.
import { spriteBounds, spriteSize } from "../sprites";
import type { Detail } from "../sprites";
import { clampPan } from "./camera";
import { FURNITURE_SCALE, ROBOT_SCALE, SIZE_STEPS, type Tile } from "./layout";

export type Box = { x: number; y: number; w: number; h: number };
export type LabelMode = "full" | "first" | "initials" | "tiny";
export type DeskInput = {
  owner: string;
  full: string;
  first: string;
  initials: string;
  /** Presence, when the company shows it. */
  presence?: string | undefined;
  agents: number;
  /** The viewer has an agent waiting on them. */
  bubble: boolean;
};
export type RoomInput = {
  key: string;
  title: string;
  footprint: { width: number; height: number };
  /** The desk count the footprint and the room's picture are drawn for. */
  count: number;
  /** The chip has a menu button. */
  menu: boolean;
  /** In the room's own units, from `layout()`. */
  tiles: readonly Tile[];
  desks: readonly DeskInput[];
  /** A meeting link shows its marker on the room chip. */
  link: boolean;
  /** Desks beyond the twelve drawn. */
  more: number;
};
export type Measure = (text: string, size: number, weight: number) => number;

/** Sizes of the fixed-pixel parts of the stage at ui scale 1. They scale with `ui`, never with the zoom. */
const CHIP_H = 24,
  CHIP_GAP = 6,
  LABEL_H = 20,
  BUBBLE_H = 18,
  BUBBLE_GAP = 2,
  ROW_GAP = 12,
  MARGIN_X = 16,
  MARGIN_Y = 12;
/** Clear space between a label and the sprite it hangs from. */
const LABEL_CLEAR = 4;
const HAIRLINE = 2;
const MAX_FIT = 12;
/** Below this zoom a room is too small to carry names: the rooms and their chips stay, the labels go. */
export const LABEL_MIN_ZOOM = 0.22;
const MIN_FIT = 0.05;

export const stageMargin = (ui: number) => ({ x: MARGIN_X * ui, y: MARGIN_Y * ui });
export const metrics = (ui: number) => ({
  chipH: CHIP_H * ui,
  chipGap: CHIP_GAP * ui,
  labelH: LABEL_H * ui,
  bubbleH: BUBBLE_H * ui,
  bubbleGap: BUBBLE_GAP * ui,
  clear: LABEL_CLEAR,
  font: 11 * ui,
  chipFont: 12 * ui,
});

/** The ui scale: text and chips grow in a large window so a 4K screen reads, and never shrink. */
export const uiScale = (width: number) => Math.min(1.5, Math.max(1, width / 1500));

export type SnapPlan = "art-pixel" | "height";
export const snapPlan = (zoom: number, dpr: number): SnapPlan =>
  Math.round(FURNITURE_SCALE * 2 * zoom * dpr) >= 2 ? "art-pixel" : "height";

/**
 * The four size steps in device pixels, always different. In the art-pixel plan every size is a whole
 * multiple of the art and a merged step grows by one whole art pixel; in the height plan (a zoom too small
 * for whole art pixels) a merged step grows by one device pixel. Rounding each step on its own would merge
 * them at a small zoom.
 */
export function personSizes(zoom: number, dpr: number, plan: SnapPlan) {
  const base = FURNITURE_SCALE * 2 * zoom * dpr;
  const out: number[] = [];
  SIZE_STEPS.forEach((step, i) => {
    const wanted =
      plan === "art-pixel"
        ? Math.round(base * step) * spriteSize
        : Math.round(spriteSize * base * step);
    const least = i ? out[i - 1]! + (plan === "art-pixel" ? spriteSize : 1) : 1;
    out.push(Math.max(wanted, least));
  });
  return out;
}

export type Placed = {
  tile: Tile;
  /** Device pixels. */
  size: number;
  left: number;
  top: number;
  /** The sprite's visible pixels in CSS pixels, from the top left of the stage. */
  box: Box;
};

type Frame = {
  zoom: number;
  dpr: number;
  plan: SnapPlan;
  sizes: number[];
  detail: Detail;
};
/** Below this zoom the art draws in its simple form. */
const detailAt = (zoom: number): Detail => (zoom < 0.62 ? "simple" : "full");
const frame = (zoom: number, dpr: number): Frame => {
  const plan = snapPlan(zoom, dpr);
  return { zoom, dpr, plan, sizes: personSizes(zoom, dpr, plan), detail: detailAt(zoom) };
};

function drawnSize(tile: Tile, f: Frame) {
  if (tile.sprite.kind === "person") return f.sizes[tile.step ?? 0]!;
  const a = 2 * (tile.sprite.kind === "agent" ? ROBOT_SCALE : FURNITURE_SCALE) * f.zoom * f.dpr;
  return Math.max(1, a >= 2 ? Math.round(a) * spriteSize : Math.round(spriteSize * a));
}

/** Where `tile` lands when its room's top left is at `(ox, oy)` device pixels. */
function placeTile(tile: Tile, ox: number, oy: number, f: Frame): Placed {
  const size = drawnSize(tile, f);
  const left = Math.round(ox + tile.x * f.zoom * f.dpr - size / 2);
  const top = Math.round(oy + (tile.y + 21) * f.zoom * f.dpr - size);
  const b = spriteBounds(tile.sprite, f.detail);
  const k = size / spriteSize / f.dpr;
  return {
    tile,
    size,
    left,
    top,
    box: {
      x: left / f.dpr + b.left * k,
      y: top / f.dpr + b.top * k,
      w: (b.right - b.left) * k,
      h: (b.bottom - b.top) * k,
    },
  };
}

export type Label = {
  room: string;
  owner: string;
  text: string;
  mode: LabelMode;
  /** The label's own box, hung above its desk's topmost sprite. */
  box: Box;
  bubble?: Box & { text: string };
  desk: DeskInput;
};

/**
 * One room's labels, each hung `LABEL_CLEAR` pixels above the top of its own desk's visible sprites. A label
 * that would touch another goes up to just above it (`moved`), so no two ever touch. `reach` is how far the
 * topmost label or sprite stands above the room's top edge (negative: below it).
 */
function stackLabels(
  room: RoomInput,
  sprites: readonly Placed[],
  mode: LabelMode,
  ui: number,
  measure: Measure,
) {
  const m = metrics(ui);
  const own = new Map<string, number>();
  const centre = new Map<string, number>();
  let spriteTop = Infinity;
  for (const s of sprites) {
    spriteTop = Math.min(spriteTop, s.box.y);
    const t = s.tile;
    if (!t.owner || t.sprite.kind === "agent") continue;
    own.set(t.owner, Math.min(own.get(t.owner) ?? Infinity, s.box.y));
    // The desk is where the person works; a seated person sits just before it.
    if (t.sprite.kind === "object" || !centre.has(t.owner))
      centre.set(t.owner, s.box.x + s.box.w / 2);
  }
  const wanted = room.desks
    .filter((d) => own.has(d.owner))
    .map((d) => ({ d, top: own.get(d.owner)!, x: centre.get(d.owner)! }))
    .sort((a, b) => b.top - a.top);
  // Every sprite in the room is in the way too, not only the label's own desk.
  const placed: Box[] = sprites.map((s) => s.box);
  const labels: Label[] = [];
  let moved = false;
  let reach = Number.isFinite(spriteTop) ? -spriteTop : -Infinity;
  for (const { d, top, x } of wanted) {
    const w = labelWidth(d, mode, measure, ui);
    const bw = d.bubble ? bubbleWidth(mode, measure, ui) : 0;
    const extra = d.bubble ? m.bubbleGap + m.bubbleH : 0;
    let y = top - m.clear - m.labelH;
    const left = Math.min(x - w / 2, x - bw / 2);
    const span = Math.max(x + w / 2, x + bw / 2) - left;
    for (let guard = 0; guard < 64; guard++) {
      const stack = { x: left, y: y - extra, w: span, h: m.labelH + extra };
      const blocker = placed.find(
        (p) =>
          stack.x < p.x + p.w + HAIRLINE &&
          p.x < stack.x + stack.w + HAIRLINE &&
          stack.y < p.y + p.h + HAIRLINE &&
          p.y < stack.y + stack.h + HAIRLINE,
      );
      if (!blocker) break;
      moved = true;
      y = Math.min(y, blocker.y - HAIRLINE - m.labelH);
    }
    const box = { x: x - w / 2, y, w, h: m.labelH };
    const label: Label = {
      room: room.key,
      owner: d.owner,
      text: labelText(d, mode),
      mode,
      box,
      desk: d,
    };
    if (d.bubble)
      label.bubble = {
        x: x - bw / 2,
        y: y - m.bubbleGap - m.bubbleH,
        w: bw,
        h: m.bubbleH,
        text: bubbleText(mode),
      };
    labels.push(label);
    placed.push({ x: left, y: y - extra, w: span, h: m.labelH + extra });
    reach = Math.max(reach, -(y - extra));
  }
  return { labels, moved, reach };
}

/** The top of a room's walls inside its picture, in room units: the picture has empty space above it. */
const WALL_TOP = 20;

/**
 * The top of the highest thing in the room (its walls, or a label, bubble or sprite above them), in CSS
 * pixels below the picture's top edge. The room's name chip hangs just above this line.
 */
function topOfRoom(room: RoomInput, f: Frame, ui: number, measure: Measure) {
  const sprites = room.tiles.map((tile) => placeTile(tile, 0, 0, f));
  // Below the label zoom there are no labels, only sprites to clear.
  const reach =
    f.zoom < LABEL_MIN_ZOOM
      ? -Math.min(Infinity, ...sprites.map((s) => s.box.y))
      : stackLabels(room, sprites, "tiny", ui, measure).reach;
  return Math.min(WALL_TOP * f.zoom, Number.isFinite(reach) ? -reach : Infinity);
}

export type RoomChip = { room: string; cx: number; top: number; w: number; h: number };
export type RoomPlace = {
  room: RoomInput;
  /** Top left of the room's picture, in CSS pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  chip: RoomChip;
  sprites: Placed[];
};

export type StageInput = {
  rooms: readonly RoomInput[];
  width: number;
  height: number;
  dpr: number;
  ui: number;
  measure: Measure;
  /** Null: fit every room. A number: a fixed zoom, a multiple of the fit that the caller read before. */
  zoom: number | null;
  /** The column count that the fit chose, kept while zoomed by hand. */
  columns?: number | undefined;
  /** Top left of the content when it is larger than the stage. */
  pan?: { x: number; y: number } | undefined;
  /** Space on the stage that rooms avoid (the zoom group). */
  reserve?: { right: number; bottom: number } | undefined;
};

/** Width of a room chip: its name, the meeting link marker and its menu button. */
function chipWidth(room: RoomInput, measure: Measure, ui: number) {
  const m = metrics(ui);
  return Math.ceil(
    measure(room.title, m.chipFont, 500) +
      (8 + 4) * ui +
      (room.menu ? 22 * ui : 0) +
      (room.link ? 16 * ui : 0) +
      2,
  );
}

function labelText(d: DeskInput, mode: LabelMode) {
  return mode === "full" ? d.full : mode === "first" ? d.first : d.initials;
}
const showsCount = (d: DeskInput, mode: LabelMode) =>
  d.agents > 0 && (mode === "full" || mode === "first");
function labelWidth(d: DeskInput, mode: LabelMode, measure: Measure, ui: number) {
  const m = metrics(ui);
  const text = measure(labelText(d, mode), m.font, 500);
  const dot = d.presence && mode !== "tiny" ? (8 + 5) * ui : 0;
  const count = showsCount(d, mode) ? 5 + measure(String(d.agents), m.font, 400) : 0;
  const pad = (mode === "tiny" ? 8 : 12) * ui;
  return Math.ceil(text + dot + count + pad + 2);
}
const bubbleText = (mode: LabelMode) =>
  mode === "initials" || mode === "tiny" ? "!" : "Needs you";
function bubbleWidth(mode: LabelMode, measure: Measure, ui: number) {
  return Math.ceil(measure(bubbleText(mode), metrics(ui).font, 500) + 14 * ui);
}

type Candidate = {
  rows: readonly (readonly number[])[];
  z: number;
  width: number;
  height: number;
  info: { rowH: number; band: number; slots: number[]; gap: number; width: number }[];
};

/** The same room at the same zoom comes up for every column count tried, so each is computed once. */
function cachedTop(
  tops: Map<string, number>,
  index: number,
  room: RoomInput,
  f: Frame,
  ui: number,
  measure: Measure,
) {
  const key = index + "|" + f.zoom;
  let top = tops.get(key);
  if (top === undefined) {
    top = topOfRoom(room, f, ui, measure);
    tops.set(key, top);
  }
  return top;
}

function arrange(
  input: StageInput,
  f: (z: number) => Frame,
  widths: number[],
  columns: number,
  z: number,
  tops: Map<string, number>,
): Candidate {
  const { rooms, ui } = input;
  const m = metrics(ui);
  const idx = rooms.map((_, i) => i);
  const rows: number[][] = [];
  for (let i = 0; i < idx.length; i += columns) rows.push(idx.slice(i, i + columns));
  const fr = f(z);
  let height = ROW_GAP * ui * (rows.length - 1),
    width = 0;
  const info = rows.map((row) => {
    const rowH = Math.max(...row.map((i) => rooms[i]!.footprint.height));
    const band = Math.max(
      0,
      ...row.map(
        (i) =>
          m.chipH +
          m.chipGap -
          cachedTop(tops, i, rooms[i]!, fr, ui, input.measure) -
          ((rowH - rooms[i]!.footprint.height) * z) / 2,
      ),
    );
    const slots = row.map((i) => Math.max(rooms[i]!.footprint.width * z, widths[i]!));
    const gap = Math.max(12, 16 * z);
    const w = slots.reduce((a, b) => a + b, 0) + gap * (row.length - 1);
    height += band + rowH * z;
    width = Math.max(width, w);
    return { rowH, band, slots, gap, width: w };
  });
  return { rows, z, width, height, info };
}

/**
 * Places every room. With `zoom` null the rooms fit the stage as large as they can, in whichever column
 * count gives the largest fit; the result reports that `fit` and `columns`. With a number, the rooms keep
 * those columns at that zoom and the content pans.
 */
export function planStage(input: StageInput) {
  const { rooms, width, height, dpr, ui, measure } = input;
  const m = metrics(ui);
  const reserve = input.reserve ?? { right: 0, bottom: 0 };
  const availW = width - 2 * MARGIN_X * ui;
  const availH = height - 2 * MARGIN_Y * ui - reserve.bottom;
  const widths = rooms.map((r) => chipWidth(r, measure, ui));
  const f = (z: number) => frame(z, dpr);
  const tops = new Map<string, number>();
  const fitsAt = (columns: number) => (z: number) => {
    const c = arrange(input, f, widths, columns, z, tops);
    return c.width <= availW && c.height <= availH;
  };
  // The fit: the biggest zoom at which everything fits, over every sensible column count.
  const n = rooms.length;
  const guess = Math.ceil(Math.sqrt(Math.max(1, n)));
  // A big company tries only the columns near a square grid.
  const lowest = n > 24 ? Math.max(1, guess - 1) : 1;
  const highest = n > 24 ? Math.min(n, guess + 2) : n;
  let best: { z: number; columns: number } | null = null;
  const search = (columns: number) => {
    const fits = fitsAt(columns);
    let lo = MIN_FIT,
      hi = MAX_FIT,
      z: number;
    if (fits(hi)) z = hi;
    else {
      for (let k = 0; k < 28; k++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      z = lo;
    }
    if (!best || z > best.z + 1e-9) best = { z, columns };
    return z;
  };
  if (n === 0) best = { z: 1, columns: 1 };
  else for (let columns = lowest; columns <= highest; columns++) search(columns);
  const fit = best!.z;
  const columns =
    input.zoom === null || input.columns === undefined ? best!.columns : input.columns;
  const z = input.zoom === null ? fit : Math.max(fit, input.zoom);
  const fr = f(z);
  const layoutNow = n === 0 ? null : arrange(input, f, widths, columns, z, tops);
  const places: RoomPlace[] = [];
  let content = { width: 0, height: 0 };
  let origin = { x: 0, y: 0 };
  const margin = { x: MARGIN_X * ui, y: MARGIN_Y * ui };
  const pan = clampPan(
    input.pan ?? { x: 0, y: 0 },
    layoutNow ?? content,
    { width, height: height - reserve.bottom },
    margin,
  );
  if (layoutNow) {
    content = { width: layoutNow.width, height: layoutNow.height };
    const fitted = input.zoom === null || z === fit;
    const startX =
      fitted || content.width <= availW ? (width - content.width) / 2 : MARGIN_X * ui + pan.x;
    const startY =
      fitted || content.height <= availH
        ? (height - reserve.bottom - content.height) / 2
        : MARGIN_Y * ui + pan.y;
    origin = { x: startX, y: startY };
    let y = startY;
    layoutNow.rows.forEach((row, ri) => {
      const inf = layoutNow.info[ri]!;
      let x = startX + (content.width - inf.width) / 2;
      row.forEach((roomIndex, ci) => {
        const room = rooms[roomIndex]!;
        const top = y + inf.band + ((inf.rowH - room.footprint.height) * z) / 2;
        const slot = inf.slots[ci]!;
        const left = x + (slot - room.footprint.width * z) / 2;
        const ox = Math.round(left * dpr),
          oy = Math.round(top * dpr);
        const sprites = room.tiles.map((tile) => placeTile(tile, ox, oy, fr));
        // placeTile measured from the rounded device origin; box is already absolute in CSS pixels.
        const topmost = topOfRoom(room, fr, ui, measure);
        places.push({
          room,
          x: left,
          y: top,
          w: room.footprint.width * z,
          h: room.footprint.height * z,
          chip: {
            room: room.key,
            cx: x + slot / 2,
            top: top + topmost - m.chipGap - m.chipH,
            w: widths[roomIndex]!,
            h: m.chipH,
          },
          sprites,
        });
        x += slot + inf.gap;
      });
      y += inf.band + inf.rowH * z + ROW_GAP * ui;
    });
  }
  return {
    zoom: z,
    fit,
    columns,
    plan: fr.plan,
    places,
    content,
    origin,
    pan,
    margin,
    frame: fr,
    widths,
  };
}

const LABEL_MODES = ["full", "first", "initials", "tiny"] as const;

/**
 * Each room picks its own wording: the richest that costs no label more height than the shortest does. Labels
 * of desks in front of one another stack in every wording, and a longer one identifies them better. A room
 * steps down when its labels would meet its chip or another room's sprites, chips or labels.
 */
export function placeLabels(stage: ReturnType<typeof planStage>, input: StageInput) {
  const { measure, ui, width } = input;
  if (stage.zoom < LABEL_MIN_ZOOM) return { labels: [] as Label[] };
  const clampX = (box: Box) => ({
    ...box,
    x: Math.min(Math.max(box.x, 2), Math.max(2, width - box.w - 2)),
  });
  const build = (place: RoomPlace, mode: LabelMode) => {
    const r = stackLabels(place.room, place.sprites, mode, ui, measure);
    return {
      labels: r.labels.map((l) => ({
        ...l,
        box: clampX(l.box),
        ...(l.bubble ? { bubble: { ...l.bubble, ...clampX(l.bubble) } } : {}),
      })),
    };
  };
  // Labels come in the same order in every wording, so they compare one to one.
  const modes = stage.places.map((place) => {
    const tiny = build(place, "tiny").labels;
    let at = 0;
    while (
      at < LABEL_MODES.length - 1 &&
      build(place, LABEL_MODES[at]!).labels.some((l, i) => l.box.y < tiny[i]!.box.y - 0.5)
    )
      at++;
    return at;
  });
  const boxesOf = (labels: readonly Label[]) =>
    labels.flatMap((l) => (l.bubble ? [l.box, l.bubble] : [l.box]));
  const chips: Box[] = stage.places.map((p) => ({
    x: p.chip.cx - p.chip.w / 2,
    y: p.chip.top,
    w: p.chip.w,
    h: p.chip.h,
  }));
  let built = stage.places.map((place, i) => build(place, LABEL_MODES[modes[i]!]!));
  stage.places.forEach((_, i) => {
    const clear = () => {
      const mine = boxesOf(built[i]!.labels);
      return !stage.places.some((other, j) =>
        [
          ...(j === i ? [] : other.sprites.map((s) => s.box)),
          chips[j]!,
          ...(j === i ? [] : boxesOf(built[j]!.labels)),
        ].some((b) => mine.some((a) => overlaps(a, b))),
      );
    };
    while (modes[i]! < LABEL_MODES.length - 1 && !clear()) {
      modes[i] = modes[i]! + 1;
      built = built.map((b, k) => (k === i ? build(stage.places[i]!, LABEL_MODES[modes[i]!]!) : b));
    }
  });
  return { labels: built.flatMap((b) => b.labels) };
}

/** Whether two boxes share any area. */
export const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
