// oxlint-disable effecttsgo/node-builtin-import -- replaces the child process call to see its environment.
import type * as NodeChildProcess from "node:child_process";

import { afterEach, assert, it, vi } from "vite-plus/test";

import { listWindowsProcesses } from "./windowsProcesses.ts";

const execFile = vi.hoisted(() =>
  vi.fn(
    (
      _file: string,
      _args: ReadonlyArray<string>,
      _options: { readonly env?: NodeJS.ProcessEnv },
      done: (error: null, result: { stdout: string }) => void,
    ) => done(null, { stdout: "" }),
  ),
);

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof NodeChildProcess>()),
  execFile,
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

it("lists processes without PowerShell 7's module path", async () => {
  vi.stubEnv("PSModulePath", "C:\\Program Files\\PowerShell\\7\\Modules");
  vi.stubEnv("BANNERET_KEPT", "kept");

  await listWindowsProcesses();

  const env = execFile.mock.calls[0]?.[2].env;
  assert.strictEqual(env?.BANNERET_KEPT, "kept");
  assert.notProperty(env, "PSModulePath");
});
