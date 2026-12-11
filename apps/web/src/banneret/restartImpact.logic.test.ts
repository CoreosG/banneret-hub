import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  mayStopWork,
  restartConfirmation,
  restartTargets,
  type RestartReading,
} from "./restartImpact.logic";
import { readRestartImpact } from "./restartImpactRead";

const app = EnvironmentId.make("this-computer");
const server = EnvironmentId.make("build-server");
const other = EnvironmentId.make("studio");

const machine = (environmentId: EnvironmentId, hostedByThisApp = false, connected = true) => ({
  environmentId,
  hostedByThisApp,
  connected,
});

const idle = { replies: 0, terminalCommands: 0, otherProcesses: 0, threads: 0, keptJobs: 0 };
const busy = { replies: 2, terminalCommands: 1, otherProcesses: 0, threads: 2, keptJobs: 1 };
const rows = [
  { environmentId: app, label: "This computer" },
  { environmentId: server, label: "Build server" },
];

describe("restartTargets", () => {
  it("restarts what the app hosts when it reinstalls, and updates the servers that move", () => {
    expect(
      restartTargets(
        [machine(app, true), machine(server), machine(other)],
        [{ environmentId: server }],
        true,
      ),
    ).toEqual([
      { environmentId: app, connected: true, restart: "restart" },
      { environmentId: server, connected: true, restart: "update" },
    ]);
  });

  it("leaves a hosted server alone when the app does not reinstall", () => {
    expect(restartTargets([machine(app, true)], [], false)).toEqual([]);
  });

  it("keeps a disconnected server the reinstall would restart", () => {
    expect(restartTargets([machine(app, true, false)], [], true)).toEqual([
      { environmentId: app, connected: false, restart: "restart" },
    ]);
  });
});

describe("restartConfirmation", () => {
  it("totals only the machines still ticked", () => {
    const readings = new Map([
      [app, busy],
      [server, busy],
    ]);
    expect(restartConfirmation(rows, readings, new Set([server]))).toMatchObject({
      counted: [{ label: "This computer", impact: busy }],
      keptJobs: 1,
      stopsWork: true,
    });
  });

  it("asks for nothing more when the ticked machines are idle", () => {
    const readings = new Map([
      [app, idle],
      [server, busy],
    ]);
    expect(restartConfirmation(rows, readings, new Set([server])).stopsWork).toBe(false);
  });

  it("treats a machine that did not answer as one with work", () => {
    expect(restartConfirmation(rows, new Map([[app, null]]), new Set()).stopsWork).toBe(true);
  });

  it("waits for every ticked machine before it decides", () => {
    const readings = new Map<EnvironmentId, RestartReading>([
      [app, busy],
      [server, "checking"],
    ]);
    expect(restartConfirmation(rows, readings, new Set())).toMatchObject({
      counting: true,
      stopsWork: false,
    });
    expect(restartConfirmation(rows, readings, new Set([server])).counting).toBe(false);
  });

  it("says nothing was at stake while machines are idle or still counting", () => {
    expect(mayStopWork(new Map([[app, idle]]))).toBe(false);
    expect(mayStopWork(new Map([[app, "checking" as const]]))).toBe(false);
    expect(mayStopWork(new Map([[app, busy]]))).toBe(true);
  });
});

describe("readRestartImpact", () => {
  const target = { environmentId: app, restart: "update" as const, connected: true };

  it("does not ask a disconnected machine", async () => {
    const ask = vi.fn(async () => idle);
    expect(await readRestartImpact({ ...target, connected: false }, ask)).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it("reads null from a machine that fails", async () => {
    expect(
      await readRestartImpact(target, () => Promise.reject(new Error("no method"))),
    ).toBeNull();
  });

  it("gives a silent machine three seconds", async () => {
    vi.useFakeTimers();
    try {
      const read = readRestartImpact(target, () => new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await read).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
