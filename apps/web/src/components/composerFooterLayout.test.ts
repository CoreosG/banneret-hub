import { describe, expect, it } from "vite-plus/test";
import {
  resolveRestingComposerControlsLayout,
  restingComposerControlsHaveRoomForLabels,
} from "./composerFooterLayout";

describe("progressive composer controls", () => {
  const measurement = {
    gap: 4,
    naturalFixedWidth: 140,
    minimumFixedWidth: 80,
    blockWidths: [80, 140],
    iconOnlyBlockWidths: [40, 60],
    overflowWidth: 24,
  };

  it("settles through fractional label-width changes at each threshold", () => {
    for (const hostWidth of [368, 288, 248]) {
      let previous = resolveRestingComposerControlsLayout({ ...measurement, hostWidth });
      for (let index = 0; index < 10; index += 1) {
        const next = resolveRestingComposerControlsLayout({
          ...measurement,
          hostWidth,
          previous,
          naturalFixedWidth: 140 + (index % 2) * 0.5,
        });
        if (index > 1) expect(next).toEqual(previous);
        previous = next;
      }
    }
  });
});

it("gives the fork's chips their labels only when every other control keeps its own", () => {
  // 140 fixed + 80 + 140 + two gaps = 368, and the chips' labels need 200 more.
  const input = {
    gap: 4,
    naturalFixedWidth: 140,
    minimumFixedWidth: 80,
    blockWidths: [80, 140],
    overflowWidth: 24,
    fixedLabelsWidth: 200,
  };
  expect(restingComposerControlsHaveRoomForLabels({ ...input, hostWidth: 568 })).toBe(true);
  expect(restingComposerControlsHaveRoomForLabels({ ...input, hostWidth: 567 })).toBe(false);
});
