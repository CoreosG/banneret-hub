import { expect, it } from "vite-plus/test";

import {
  getDesktopUpdateReleaseHistoryUrl,
  getDesktopUpdateReleaseUrl,
} from "../components/desktopUpdate.logic";

it("uses the Hub repository when no custom upstream is supplied", () => {
  expect(getDesktopUpdateReleaseHistoryUrl("")).toBe(
    "https://github.com/CoreosG/banneret-hub/releases",
  );
  expect(getDesktopUpdateReleaseUrl("1.2.3", "")).toBe(
    "https://github.com/CoreosG/banneret-hub/releases/tag/v1.2.3",
  );
});
