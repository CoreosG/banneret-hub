import type { BanneretRelayMachine } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { teamSetup } from "./teamSetup.logic";

const machine = (id: string, extra: Partial<BanneretRelayMachine> = {}): BanneretRelayMachine => ({
  id,
  label: id,
  kind: "laptop",
  hostname: id,
  os: "linux",
  ownerLogin: "member",
  connected: true,
  lastHeardAt: null,
  revocable: false,
  thisMachine: false,
  ...extra,
});

describe("team setup", () => {
  it("counts a machine as in sync only on the latest set, and puts the ones that differ first", () => {
    const setup = teamSetup("new", [
      machine("none"),
      machine("current", { setup: { state: "up_to_date", bundleSha: "new" } }),
      machine("unaware", { setup: { state: "up_to_date", bundleSha: "old" } }),
      machine("busy", { setup: { state: "updating", bundleSha: "old" } }),
      machine("edited", { setup: { state: "changed", bundleSha: "new" } }),
      machine("gone", { revokedAt: "2026-01-01T00:00:00Z" }),
    ]);
    expect(
      setup.state === "machines" && setup.machines.map((row) => [row.name, row.status]),
    ).toEqual([
      ["unaware", "behind"],
      ["edited", "changed"],
      ["current", "inSync"],
      ["busy", "updating"],
      ["none", "off"],
    ]);
  });

  it("says when no machine installs skills, and when the company offers none", () => {
    expect(teamSetup("new", [machine("none")])).toEqual({ state: "off" });
    expect(teamSetup(null, [machine("none")])).toEqual({ state: "unavailable" });
  });
});
