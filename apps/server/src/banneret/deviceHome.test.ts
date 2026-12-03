// @effect-diagnostics nodeBuiltinImport:off globalFetchInEffect:off - verifies generated remote scripts using real shell and Node processes.
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { remoteDeviceScript } from "../device/sshDeviceScript.ts";

it.effect("uses the Banneret device state when stopping a saved daemon", () =>
  Effect.gen(function* () {
    if ((yield* HostProcess.Platform) === "win32") return;
    yield* Effect.promise(async () => {
      const home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "banneret-device-"));
      try {
        const state = NodePath.join(home, ".banneret/device/hosts/owner");
        const calls = NodePath.join(home, "calls.json");
        const entry = NodePath.join(home, "agent-device.cjs");
        await NodeFSP.mkdir(state, { recursive: true });
        await NodeFSP.writeFile(
          entry,
          `require("node:fs").writeFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)))`,
        );
        await NodeFSP.writeFile(
          NodePath.join(state, "agent.json"),
          JSON.stringify({ entryPath: entry }),
        );

        const result = NodeChildProcess.spawnSync(process.execPath, [], {
          input: remoteDeviceScript("owner", "stop-agent"),
          env: { HOME: home, PATH: "" },
          encoding: "utf8",
        });
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(await NodeFSP.readFile(calls, "utf8"))).toEqual([
          "daemon",
          "stop",
          "--state-dir",
          state,
        ]);
      } finally {
        await NodeFSP.rm(home, { recursive: true, force: true });
      }
    });
  }),
);
