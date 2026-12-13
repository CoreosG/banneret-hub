// oxlint-disable effecttsgo/node-builtin-import -- exercises startup through the Node CLI.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import type { PoolConfig } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { RelayClient } from "./client.ts";
import { type FakeRelay, parsePublicOrigin, startFakeRelay } from "./fake.ts";
import { generateMachineKey } from "./signing.ts";
import { readExample } from "./spec.ts";

const relays: FakeRelay[] = [];
afterEach(async () => {
  await Promise.all(relays.splice(0).map((relay) => relay.close()));
});

const startBrowserUrl = async (options: { publicOrigin?: string }): Promise<string> => {
  const relay = await startFakeRelay({ autoApprove: false, ...options });
  relays.push(relay);
  const key = generateMachineKey();
  const reply = await new RelayClient(relay.url).send(key, "POST", "/relay/v1/enroll/start", {
    body: {
      publicKey: key.publicKey,
      machine: {
        environmentId: "env_public_origin",
        label: "Public origin test",
        kind: "server",
        hostname: "test-host",
        os: "Ubuntu 24.04",
        hubVersion: "0.4.2",
        policyFingerprint: null,
        sandbox: { enabled: false, image: null },
      },
    },
  });
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return (reply.body as { browserUrl: string }).browserUrl;
};

describe("fake relay publicOrigin", () => {
  it("returns a browserUrl on the public origin", async () => {
    const browserUrl = await startBrowserUrl({ publicOrigin: "https://hub.example.ts.net:8443" });
    expect(new URL(browserUrl).origin).toBe("https://hub.example.ts.net:8443");
    expect(browserUrl).toMatch(/^https:\/\/hub\.example\.ts\.net:8443\/enroll\?pairing=/);
  });

  it("keeps the Host header origin when unset", async () => {
    expect(await startBrowserUrl({})).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/enroll\?pairing=/);
  });

  it.each(["https://h.example:8443/path", "ftp://h", "h:8443", "https://h?x=1", "https://u@h", ""])(
    "refuses %j at start",
    async (value) => {
      expect(() => parsePublicOrigin(value)).toThrow(/publicOrigin/);
      await expect(startFakeRelay({ publicOrigin: value })).rejects.toThrow(/publicOrigin/);
    },
  );

  it("accepts http and https origins with or without a port", () => {
    expect(parsePublicOrigin("https://h.example")).toBe("https://h.example");
    expect(parsePublicOrigin("http://h:80")).toBe("http://h");
    expect(parsePublicOrigin("https://h:8443/")).toBe("https://h:8443");
  });
});

describe("relay configuration", () => {
  it("keeps an invalid synthetic secret pattern out of startup errors and stderr", async () => {
    const pattern = "synthetic-secret-pattern(";
    const chat = {
      enabled: false,
      secretScan: { patterns: [{ id: "fixture", pattern, ignoreCase: false }] },
    };
    await expect(startFakeRelay({ chat })).rejects.toThrow(/^Invalid fake secret scan fixture\.$/);

    using directory = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "relay-config-"));
    const config = NodePath.join(directory.path, "config.json");
    NodeFS.writeFileSync(config, JSON.stringify({ chat }));
    const bin = NodeURL.fileURLToPath(new URL("./bin.ts", import.meta.url));
    const result = NodeChildProcess.spawnSync("node", [bin, "--config", config], {
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Error: Invalid fake secret scan fixture.");
    expect(result.stderr).not.toContain(pattern);
  });

  it.each([
    ["the Pool off", false, undefined],
    ["no sandbox images", true, []],
  ])("does not start from a config that requires sandboxes with %s", (_, enabled, images) => {
    const pool = readExample("pool-config.json") as PoolConfig;
    using directory = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "relay-config-"));
    const config = NodePath.join(directory.path, "config.json");
    const sandboxes = { ...pool.sandboxes, required: "on", ...(images && { images }) };
    NodeFS.writeFileSync(config, JSON.stringify({ pool: { ...pool, enabled, sandboxes } }));
    const bin = NodeURL.fileURLToPath(new URL("./bin.ts", import.meta.url));
    const result = NodeChildProcess.spawnSync("node", [bin, "--config", config], {
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "pool.sandboxes.required: on needs an enabled Pool and sandbox images.",
    );
  });

  it("rejects non-HTTPS dashboards and lease expiry at or before stale", async () => {
    await expect(
      startFakeRelay({
        dashboards: [{ id: "bad", title: "Metrics", url: "http://metrics.example.org" }],
      }),
    ).rejects.toThrow("dashboard");
    await expect(
      startFakeRelay({ board: { staleSeconds: 60, expirySeconds: 60 } }),
    ).rejects.toThrow("lease clocks");
  });
});
