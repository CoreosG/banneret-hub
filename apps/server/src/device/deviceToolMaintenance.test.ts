// oxlint-disable effecttsgo/node-builtin-import -- tests the same standalone script used by local and SSH hosts.
import { describe, expect, it } from "@effect/vitest";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import { deviceToolMaintenanceScript } from "./deviceToolMaintenance.ts";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);

describe.each([false, true])("device tool cleanup, flat=%s", (flat) => {
  it("keeps current, previous, active and incomplete installs, pruning unused completed versions", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-tool-cleanup-"));
    const name = "expo-device-hub";
    const directory = (version: string) =>
      flat ? NodePath.join(root, `${name}@${version}`) : NodePath.join(root, name, version);
    try {
      for (const version of ["0.1.0", "0.2.0", "0.3.0", "0.4.0", "0.5.0", "0.6.0"]) {
        await NodeFSP.mkdir(directory(version), { recursive: true });
        if (version === "0.5.0") continue;
        const sentinel = NodePath.join(directory(version), ".install-complete");
        await NodeFSP.writeFile(sentinel, version);
        await NodeFSP.utimes(
          sentinel,
          Number(version.split(".")[1]),
          Number(version.split(".")[1]),
        );
      }
      const script =
        deviceToolMaintenanceScript +
        `
(async () => {
  const root = ${JSON.stringify(root)};
  await pruneTools(root, [['${name}', '0.6.0']], ${flat});
})().catch(error => { console.error(error); process.exitCode = 1; });`;
      await exec(process.execPath, [
        "-e",
        script,
        NodePath.join(directory("0.2.0"), "active-helper.cjs"),
      ]);
      await expect(NodeFSP.stat(directory("0.1.0"))).rejects.toThrow();
      await expect(NodeFSP.stat(directory("0.3.0"))).rejects.toThrow();
      for (const version of ["0.2.0", "0.4.0", "0.5.0", "0.6.0"])
        expect((await NodeFSP.stat(directory(version))).isDirectory()).toBe(true);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});

it("lists Windows processes without PowerShell 7's module path", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-tool-env-"));
  const seen = NodePath.join(root, "env.json");
  try {
    // The script as a Windows host runs it, recording what its PowerShell would receive.
    const script =
      `
Object.defineProperty(process, 'platform', { value: 'win32' });
require('node:child_process').spawnSync = (command, args, options) => {
  require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify(options.env));
  return { status: 1 };
};` +
      deviceToolMaintenanceScript +
      `
pruneTools(${JSON.stringify(root)}, [], false).catch(error => { console.error(error); process.exitCode = 1; });`;
    await exec(process.execPath, ["-e", script], {
      env: { psModulePath: "C:\\Program Files\\PowerShell\\7\\Modules", KEPT: "kept" },
    });
    const env = JSON.parse(await NodeFSP.readFile(seen, "utf8"));
    expect(env.KEPT).toBe("kept");
    expect(env).not.toHaveProperty("psModulePath");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
