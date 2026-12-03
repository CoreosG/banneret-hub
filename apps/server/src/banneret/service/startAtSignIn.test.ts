import { expect, it } from "vite-plus/test";

import { forgetStartAtSignIn } from "./startAtSignIn.ts";

it("removes the pending sign-in restart when uninstalling the Windows service", () => {
  expect(forgetStartAtSignIn("C:\\Windows")).toMatchObject({
    command: "C:\\Windows\\System32\\reg.exe",
    args: [
      "delete",
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce",
      "/v",
      "BanneretHubServiceStart",
      "/f",
    ],
    optional: true,
  });
});
