import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { expect, test } from "vite-plus/test";

import { banneretBrandPlugin } from "../brand.mjs";

test("the server bundle embeds the same skill defaults for both path separators", () => {
  const file = NodeURL.fileURLToPath(
    new URL("../../../apps/server/src/banneret/skills/defaults.ts", import.meta.url),
  );
  const plugin = banneretBrandPlugin({ cli: true });
  const embedded = plugin.load(file.replaceAll("\\", "/"));
  expect(embedded.code).toContain("export const defaultText = [");
  expect(plugin.load(file.replaceAll("/", "\\"))).toEqual(embedded);
});

test("the offline probe logs a blocked connection without opening it and emits an error asynchronously", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "egress-probe-"));
  try {
    const log = NodePath.join(dir, "requests.jsonl");
    const probe = NodeURL.fileURLToPath(new URL("./probe.cjs", import.meta.url));
    const result = NodeChildProcess.spawnSync(
      process.execPath,
      [
        "-e",
        `
      const net = require("node:net");
      net.Socket.prototype.connect = () => { throw new Error("real connect called"); };
      require(process.argv[1]);
      const socket = net.connect({ host: "example.invalid", port: 443 });
      socket.once("error", (error) => process.stdout.write(error.message));
    `,
        probe,
      ],
      { env: { ...process.env, EGRESS_LOG: log }, encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("Offline egress test intercepted example.invalid");
    expect(NodeFS.readFileSync(log, "utf8").trim()).toBe('"tcp://example.invalid"');
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});
