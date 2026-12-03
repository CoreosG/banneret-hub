import { expect, it } from "vite-plus/test";
import { memoryCountsLabel } from "./memoryCounts";

it("counts each note in just one category and leaves out empty categories", () => {
  expect(memoryCountsLabel({ total: 1, proposed: 1, disputed: 0 })).toBe("1 proposed");
  expect(memoryCountsLabel({ total: 7, proposed: 2, disputed: 1 })).toBe(
    "4 confirmed notes · 2 proposed · 1 disputed",
  );
  expect(memoryCountsLabel({ total: 2, proposed: 1, disputed: 1 })).toBe("1 proposed · 1 disputed");
  expect(memoryCountsLabel({ total: 0, proposed: 0, disputed: 0 })).toBe("");
});
