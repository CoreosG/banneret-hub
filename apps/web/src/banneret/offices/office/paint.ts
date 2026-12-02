import { createSpriteCache, palettes, type Detail, type Theme } from "../sprites";
import { dimensions } from "./layout";
import { roomCache } from "./roomCache";

/**
 * Paints rooms and sprites for one theme. A room's background depends only on its footprint, so rooms
 * with the same footprint share one picture; people and robots are drawn by the stage, which knows the
 * pixel size each one gets.
 */
export function officePaint(theme: Theme) {
  const sprites = createSpriteCache(),
    rooms = roomCache(),
    p = palettes[theme];
  function background(count: number, detail: Detail) {
    const { width, height, columns, rows } = dimensions(count);
    const canvas = new OffscreenCanvas(width, height);
    const c = canvas.getContext("2d")!;
    const iso = (a: number, b: number, h = 0) =>
      [12 + rows * 72 + (a - b) * 72, 48 + (a + b) * 36 - h] as const;
    function face(points: readonly (readonly [number, number])[], color: string) {
      c.fillStyle = color;
      c.beginPath();
      points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
      c.closePath();
      c.fill();
      c.strokeStyle = p.shade;
      c.lineWidth = 0.8;
      c.stroke();
    }
    face([iso(0, 0), iso(columns, 0), iso(columns, 0, 28), iso(0, 0, 28)], p.wood);
    face([iso(0, 0), iso(0, rows), iso(0, rows, 28), iso(0, 0, 28)], p.shade);
    // Each wall panel spans one floor tile. Windows follow the same isometric projection.
    if (detail === "full")
      for (let a = 0; a < columns; a++) {
        face(
          [iso(a + 0.12, 0, 7), iso(a + 0.87, 0, 7), iso(a + 0.87, 0, 22), iso(a + 0.12, 0, 22)],
          p.floor,
        );
        face(
          [iso(a + 0.14, 0, 9), iso(a + 0.47, 0, 9), iso(a + 0.47, 0, 20), iso(a + 0.14, 0, 20)],
          p.shade,
        );
      }
    const step = detail === "full" ? 0.5 : 1;
    for (let a = 0; a < columns; a += step)
      for (let b = 0; b < rows; b += step)
        face([iso(a, b), iso(a + step, b), iso(a + step, b + step), iso(a, b + step)], p.floor);
    // One panel per tile keeps the long notice board behind the desks on that tile.
    for (let b = 0; b < rows; b++) {
      face(
        [iso(0, b + 0.12, 6), iso(0, b + 0.8, 6), iso(0, b + 0.8, 22), iso(0, b + 0.12, 22)],
        p.ink,
      );
      face(
        [iso(0, b + 0.15, 8), iso(0, b + 0.77, 8), iso(0, b + 0.77, 20), iso(0, b + 0.15, 20)],
        p.floor,
      );
      for (const offset of [0.22, 0.42, 0.6]) {
        const [nx, ny] = iso(0, b + offset, 14);
        c.fillStyle = p.tones.info;
        c.fillRect(nx, ny, 4, 3);
      }
    }
    if (detail === "full") {
      const [dx, dy] = iso(columns - 0.08, 0.12);
      c.drawImage(
        sprites.get({ kind: "object", name: "door" }, 3, theme, detail),
        dx - 36,
        dy - 58,
      );
    }
    const [x, y] = iso(0.1, rows - 0.17);
    c.drawImage(sprites.get({ kind: "object", name: "plant" }, 3, theme, detail), x - 36, y - 58);
    return canvas;
  }
  return {
    /** The room's floor, walls and furniture; `count` is its desk count, and an empty room draws like a full one. */
    room(count: number, detail: Detail) {
      const { columns, rows } = dimensions(count);
      return rooms.get([columns, rows, detail].join("/"), () => background(count, detail));
    },
    sprite: sprites.get,
    get roomBytes() {
      return rooms.bytes;
    },
  };
}
export type OfficePaint = ReturnType<typeof officePaint>;
