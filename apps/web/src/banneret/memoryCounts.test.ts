import { expect, it } from "vite-plus/test";
import { memoryCountsLabel } from "./memoryCounts";

it("uses the same order and pluralises confirmed notes", () => {
  expect(memoryCountsLabel({ total: 1, proposed: 1, disputed: 0 })).toBe(
    "0 confirmed notes · 1 proposed",
  );
  expect(memoryCountsLabel({ total: 6, proposed: 5, disputed: 0 })).toBe(
    "1 confirmed note · 5 proposed",
  );
  expect(memoryCountsLabel({ total: 1, proposed: 0, disputed: 0 })).toBe(
    "1 confirmed note · 0 proposed",
  );
  expect(memoryCountsLabel({ total: 7, proposed: 2, disputed: 1 })).toBe(
    "4 confirmed notes · 2 proposed · 1 disputed",
  );
  expect(memoryCountsLabel({ total: 2, proposed: 1, disputed: 1 })).toBe(
    "0 confirmed notes · 1 proposed · 1 disputed",
  );
  expect(memoryCountsLabel({ total: 0, proposed: 0, disputed: 0 })).toBe(
    "0 confirmed notes · 0 proposed",
  );
});
