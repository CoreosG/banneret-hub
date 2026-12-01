import type { OfficeSummary } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { catalog, createSpriteCache, spriteSize } from "../sprites";
import { FITTED, clampPan, zoomed } from "./camera";
import { SIZE_STEPS, dimensions, layout, sizeStep, type Person, type Session } from "./layout";
import { officePaint } from "./paint";
import { roomInput, roomModels, seatedBy } from "./rooms";
import { roomCache } from "./roomCache";
import {
  overlaps,
  personSizes,
  placeLabels,
  planStage,
  snapPlan,
  stageMargin,
  uiScale,
  type Box,
  type StageInput,
} from "./stage";

type Room = OfficeSummary["rooms"][number];
const counts = { working: 0, waiting: 0, idle: 0, notHeardFrom: 0, stopped: 0 };

const FIRST = [
  "Ada",
  "Bo",
  "Cleo",
  "Dara",
  "Emil",
  "Fay",
  "Gus",
  "Hana",
  "Ivo",
  "June",
  "Kai",
  "Lena",
];
const LAST = ["Brandt", "Okafor", "Silva", "Tanaka", "Moreau", "Novak", "Haddad", "Lindqvist"];
/** Distinct names, so a capture shows whether a label tells one person from the next. */
const nameOf = (id: string) => {
  const n = Number(id.replace(/\D/g, "")) || 0;
  return `${FIRST[n % FIRST.length]} ${LAST[Math.floor(n / FIRST.length) % LAST.length]}`;
};
const person = (id: string, over: Partial<Person> = {}): Person => ({
  id,
  login: id,
  displayName: nameOf(id),
  role: { id: "staff", name: "Staff" },
  admission: "member",
  sessions: [],
  machines: [],
  presence: "available",
  ...over,
});
const session = (personId: string, n: number, state = "working"): Session => ({
  personId,
  id: personId + "/" + n,
  state,
  provider: "codex",
  since: "2026-12-01T10:00:00.000Z",
});

/** A company: `people` desks spread over `rooms` rooms, person i running `i % 7` agents. */
function company(people: number, rooms: number) {
  const everyone = Array.from({ length: people }, (_, i) =>
    person("p" + String(i).padStart(3, "0")),
  );
  const slots = Array.from({ length: rooms }, (_, r) => {
    const room: Room = { board: "b" + r, counts, desks: 0, active: 0 };
    const mine = everyone.filter((_, i) => i % rooms === r);
    const sessions = mine.flatMap((p, i) =>
      Array.from({ length: (i + r) % 7 }, (_, n) =>
        session(p.id, n, p.id === "p001" ? "waiting" : n === 5 ? "idle" : "working"),
      ),
    );
    return { room: { ...room, desks: mine.length }, boardId: room.board, sessions };
  });
  const models = roomModels(slots, {
    people: everyone,
    boards: new Map(),
    flags: ["presence"],
    viewer: "p001",
    seatFor: (_p, board) => board,
    hasBoardDesk: () => true,
    working: (p) =>
      slots.flatMap((s) => s.sessions).filter((s) => s.personId === p.id && s.state === "working")
        .length,
    cardsOf: () => [],
  });
  return models.map((model, i) =>
    roomInput(model, { link: i === 0, menu: true }, "p001", slots[i]!.room),
  );
}

// Text widths stand in for the page's own font, so the placement does not depend on the machine.
const measure = (text: string, size: number) => text.length * size * 0.56;
const stageInput = (
  rooms: ReturnType<typeof company>,
  width: number,
  height: number,
  dpr = 1,
): StageInput => ({
  rooms,
  width,
  height,
  dpr,
  ui: uiScale(width),
  measure,
  zoom: null,
  reserve: { right: 0, bottom: 44 * uiScale(width) },
});
const SIZES = [
  [900, 600, 1],
  [1900, 900, 1],
  [1900, 900, 2],
  [2400, 900, 1],
  [2400, 1200, 1],
  [2400, 1900, 1],
] as const;

it("fits every room inside the stage, centred, and scales a small company up with the stage", () => {
  for (const [width, height, dpr] of SIZES) {
    for (const rooms of [1, 3, 6]) {
      const input = stageInput(company(rooms * 3, rooms), width, height, dpr);
      const stage = planStage(input);
      const margin = stageMargin(input.ui);
      const lefts = stage.places.map((p) => Math.min(p.x, p.chip.cx - p.chip.w / 2));
      const rights = stage.places.map((p) => Math.max(p.x + p.w, p.chip.cx + p.chip.w / 2));
      expect(Math.min(...lefts)).toBeGreaterThanOrEqual(margin.x - 1);
      expect(Math.max(...rights)).toBeLessThanOrEqual(width - margin.x + 1);
      expect(Math.min(...stage.places.map((p) => p.chip.top))).toBeGreaterThanOrEqual(0);
      expect(
        Math.max(...stage.places.map((p) => p.y + p.h)),
        "rooms stay above the zoom group",
      ).toBeLessThanOrEqual(height - input.reserve!.bottom);
      // Centred: the empty space left and right differs by less than a slot.
      expect(Math.abs(Math.min(...lefts) - (width - Math.max(...rights)))).toBeLessThanOrEqual(24);
    }
  }
  const one = planStage(stageInput(company(3, 1), 3000, 2000));
  expect(one.fit, "one room is not capped to a small poster").toBeGreaterThan(2.4);
});

it("draws the four size steps at four different heights at every size", () => {
  for (const [width, height, dpr] of SIZES) {
    const input = stageInput(company(12, 1), width, height, dpr);
    const stage = planStage(input);
    const heights = new Map<number, Set<number>>();
    for (const place of stage.places)
      for (const s of place.sprites)
        if (s.tile.sprite.kind === "person")
          heights.set(s.tile.step ?? 0, (heights.get(s.tile.step ?? 0) ?? new Set()).add(s.size));
    const one = [...heights.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => [...v][0]!);
    expect(one.length, `all four steps are seated at ${width}x${height}@${dpr}`).toBe(4);
    for (let i = 1; i < one.length; i++) expect(one[i]!).toBeGreaterThan(one[i - 1]!);
  }
});

it("keeps neighbouring size steps a whole art pixel apart at every zoom", () => {
  for (const dpr of [1, 2]) {
    for (let zoom = 0.2; zoom <= 2.5; zoom += 0.01) {
      const plan = snapPlan(zoom, dpr);
      const sizes = personSizes(zoom, dpr, plan);
      const where = `zoom ${zoom.toFixed(2)} at scale ${dpr} (${plan})`;
      expect(sizes, where).toHaveLength(4);
      for (let i = 1; i < sizes.length; i++) {
        const before = sizes[i - 1]!;
        // One art pixel of the smaller size: a whole `spriteSize` once the art draws in whole pixels.
        expect(sizes[i]! - before, where).toBeGreaterThanOrEqual(
          plan === "art-pixel" ? spriteSize : before / spriteSize,
        );
      }
      if (plan === "art-pixel")
        for (const size of sizes) expect(size % spriteSize, `${where}: ${size}`).toBe(0);
    }
  }
});

it("picks each room's label wording on its own, and keeps full names where they cost no height", () => {
  const wording = (people: number, rooms: number, width: number, height: number, dpr = 1) => {
    const input = stageInput(company(people, rooms), width, height, dpr);
    const { labels } = placeLabels(planStage(input), input);
    const byRoom = new Map<string, typeof labels>();
    for (const l of labels) byRoom.set(l.room, [...(byRoom.get(l.room) ?? []), l]);
    return byRoom;
  };
  // A roomy office reads full names at every size, and each name tells its person apart.
  for (const [width, height] of [
    [3840, 2160],
    [1920, 1080],
    [900, 700],
  ] as const) {
    for (const [room, labels] of wording(12, 1, width, height)) {
      expect(new Set(labels.map((l) => l.mode)), `${room} at ${width}x${height}`).toEqual(
        new Set(["full"]),
      );
      expect(new Set(labels.map((l) => l.text)).size).toBe(labels.length);
    }
  }
  // Rooms of one office do not share a wording: a crowded room shortens its own names only.
  const rooms = wording(30, 6, 1900, 900, 2);
  const used = [...rooms.values()].map((labels) => new Set(labels.map((l) => l.mode)));
  for (const modes of used) expect(modes.size).toBe(1);
  expect(new Set(used.map((m) => [...m][0])).size).toBeGreaterThan(1);
});

it("keeps every label and room chip clear of sprites, and of each other", () => {
  for (const [width, height, dpr] of SIZES) {
    for (const [people, rooms] of [
      [3, 3],
      [12, 1],
      [30, 6],
      [60, 12],
    ] as const) {
      const input = stageInput(company(people, rooms), width, height, dpr);
      const stage = planStage(input);
      const { labels } = placeLabels(stage, input);
      const where = `${people} people in ${rooms} rooms at ${width}x${height}@${dpr}`;
      const chips: Box[] = stage.places.map((p) => ({
        x: p.chip.cx - p.chip.w / 2,
        y: p.chip.top,
        w: p.chip.w,
        h: p.chip.h,
      }));
      for (const place of stage.places) {
        const chip = chips[stage.places.indexOf(place)]!;
        for (const s of place.sprites)
          expect(overlaps(chip, s.box), `a chip meets a sprite, ${where}`).toBe(false);
        // Every room's labels against every room's sprites: a label shifted into the next room meets them.
        for (const label of labels)
          for (const s of place.sprites)
            expect(
              overlaps(label.box, s.box) || (label.bubble ? overlaps(label.bubble, s.box) : false),
              `${label.text} (${label.room}) meets a ${s.tile.sprite.kind} of ${place.room.key}, ${where}`,
            ).toBe(false);
      }
      const boxes = [...chips, ...labels.flatMap((l) => (l.bubble ? [l.box, l.bubble] : [l.box]))];
      boxes.forEach((a, i) =>
        boxes
          .slice(i + 1)
          .forEach((b) =>
            expect(overlaps(a, b), `two boxes meet, ${where}: ${JSON.stringify([a, b])}`).toBe(
              false,
            ),
          ),
      );
      // Clear space: the label's bottom is at least 4 px above its desk's topmost sprite.
      for (const place of stage.places)
        for (const label of labels.filter((l) => l.room === place.room.key)) {
          const top = Math.min(
            ...place.sprites
              .filter((t) => t.tile.owner === label.owner && t.tile.sprite.kind !== "agent")
              .map((t) => t.box.y),
          );
          expect(label.box.y + label.box.h).toBeLessThanOrEqual(top - 4 + 0.01);
        }
    }
  }
});

it("seats everyone with a desk when presence is off, and by presence when it is on", () => {
  expect(seatedBy("away", [])).toBe(true);
  expect(seatedBy(undefined, [])).toBe(true);
  expect(seatedBy(undefined, ["presence"]), "never set: not an empty chair").toBe(true);
  expect(seatedBy("available", ["presence"])).toBe(true);
  expect(seatedBy("focusing", ["presence"])).toBe(true);
  expect(seatedBy("away", ["presence"])).toBe(false);
  expect(seatedBy("off", ["presence"])).toBe(false);
});

it("sizes a person by the agents working at once: none, one, two or three, four or more", () => {
  expect([0, 1, 2, 3, 4, 5, 9].map(sizeStep)).toEqual([0, 1, 2, 2, 3, 3, 3]);
  expect(SIZE_STEPS).toHaveLength(4);
  const steps = [0, 1, 3, 5, 9].map((n) => sizeStep(n));
  expect(new Set(steps).size).toBe(4);
});

it("puts an agent with no board task in the Hallway beside its owner, and shows an empty room", () => {
  const ada = person("ada"),
    bo = person("bo");
  const room: Room = { board: "b1", counts, desks: 1, active: 0 };
  const hall: Room = { board: "", counts, desks: 0, active: 0 };
  const models = roomModels(
    [
      { room, boardId: "b1", sessions: [session("ada", 0), session("ada", 1, "idle")] },
      { room: hall, boardId: null, sessions: [session("ada", 2)] },
    ],
    {
      people: [ada, bo],
      boards: new Map(),
      flags: [],
      viewer: undefined,
      seatFor: (_p, board) => board,
      hasBoardDesk: (p) => p.id === "ada",
      working: () => undefined,
      cardsOf: () => [],
    },
  );
  expect(models[1]!.desks.map((d) => [d.person.id, d.sessions.length, d.seated])).toEqual([
    ["ada", 1, false],
    ["bo", 0, true],
  ]);
  expect(models[0]!.desks[0]!.seated).toBe(true);
  const empty = roomInput(
    { ...models[0]!, desks: [], more: 0 },
    { link: false, menu: false },
    undefined,
    { ...room, desks: 0 },
  );
  expect([empty.footprint.width, empty.footprint.height]).toEqual([
    dimensions(1).width,
    dimensions(1).height,
  ]);
  expect(dimensions(0)).toEqual(dimensions(1));
});

it("refits only while fitted: zoom by hand stays until Fit", () => {
  const fit = { zoom: 0.4, columns: 2 };
  const origin = { x: 100, y: 50 };
  const focus = { x: 300, y: 200 };
  const margin = { x: 16, y: 12 };
  const manual = zoomed(FITTED, 1.25, fit, origin, focus, margin, 0.4);
  expect(manual.mode).toBe("manual");
  if (manual.mode !== "manual") return;
  expect(manual.zoom).toBeCloseTo(0.5);
  expect(manual.columns).toBe(2);
  // Zooming back out to the fit returns to the fitted camera.
  expect(zoomed(manual, 1 / 1.25, fit, origin, focus, margin, 0.5)).toEqual(FITTED);
  // Never beyond six times the fit, never below it.
  const far = zoomed(manual, 100, fit, origin, focus, margin, 0.5);
  expect(far.mode === "manual" && far.zoom).toBeCloseTo(2.4);
  expect(
    clampPan({ x: 500, y: 500 }, { width: 900, height: 700 }, { width: 600, height: 400 }, margin),
  ).toEqual({ x: 0, y: 0 });
  expect(
    clampPan(
      { x: -900, y: -900 },
      { width: 900, height: 700 },
      { width: 600, height: 400 },
      margin,
    ),
  ).toEqual({ x: -(900 - 568), y: -(700 - 376) });
  expect(
    clampPan({ x: -50, y: -50 }, { width: 300, height: 200 }, { width: 600, height: 400 }, margin),
  ).toEqual({ x: 0, y: 0 });
});

it("keeps a 50-room, 500-person office within the sprite and pixel budgets", () => {
  const rooms = company(500, 50);
  const input = stageInput(rooms, 2400, 1600);
  const stage = planStage(input);
  expect(stage.places).toHaveLength(50);
  const sprites = stage.places.reduce((n, p) => n + p.sprites.length, 0);
  expect(sprites).toBeLessThan(12_000);
  for (const place of stage.places)
    for (const s of place.sprites) expect(s.size).toBeGreaterThan(0);
  const pictures = roomCache();
  for (let i = 0; i < 50; i++) {
    pictures.get(String(i), () => new OffscreenCanvas(550, 540));
    expect(pictures.bytes).toBeLessThanOrEqual(48 * 1024 * 1024);
  }
  const cache = createSpriteCache();
  const bytes = catalog.reduce((sum, s) => {
    const image = cache.get(s, 2, "light", "full");
    return sum + image.width * image.height * 4;
  }, 0);
  expect(bytes).toBeLessThan(1024 * 1024);
});

it("lays out the same desks the same way, and keeps every tile inside its footprint", () => {
  const desks = Array.from({ length: 12 }, (_, i) => ({
    person: person("d" + i),
    seated: true,
    step: 3,
    info: "",
    sessions: [session("d" + i, 0)],
  }));
  expect(layout(desks)).toEqual(layout([...desks]));
  const { width, height } = dimensions(12);
  for (const tile of layout(desks).tiles) {
    expect(tile.x - 24).toBeGreaterThanOrEqual(-60);
    expect(tile.x + 24).toBeLessThanOrEqual(width + 60);
    expect(tile.y).toBeLessThanOrEqual(height);
  }
});

it("reuses room backgrounds and sprite images until the theme changes", () => {
  const spy = vi.spyOn(OffscreenCanvasRenderingContext2D.prototype, "drawImage");
  const light = officePaint("light");
  const a = light.room(3, "full");
  expect(light.room(3, "full")).toBe(a);
  expect(light.room(0, "full"), "an empty room draws like a one-desk room").toBe(
    light.room(1, "full"),
  );
  expect(light.room(2, "full")).not.toBe(a);
  const s = light.sprite({ kind: "agent", name: "working" }, 1.5, "light", "full");
  expect(light.sprite({ kind: "agent", name: "working" }, 1.5, "light", "full")).toBe(s);
  const dark = officePaint("dark");
  expect(dark.room(3, "full")).not.toBe(a);
  spy.mockRestore();
});
