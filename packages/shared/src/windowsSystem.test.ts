import { assert, describe, it } from "vite-plus/test";

import { windowsPowerShellEnvironment } from "./windowsSystem.ts";

describe("windowsPowerShellEnvironment", () => {
  const env = { psmodulepath: "a", PSMODULEPATH: "b", HOME: "h" };

  it.each([
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\PowerShell.exe",
    "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
    "powershell.exe",
    "powershell",
  ])("drops every spelling of the module path for %s", (command) => {
    assert.deepStrictEqual(windowsPowerShellEnvironment(command, env), { HOME: "h" });
  });

  it.each(["pwsh.exe", "/bin/sh", "C:\\Windows\\System32\\schtasks.exe"])(
    "gives %s the environment unchanged",
    (command) => {
      assert.strictEqual(windowsPowerShellEnvironment(command, env), env);
    },
  );
});
