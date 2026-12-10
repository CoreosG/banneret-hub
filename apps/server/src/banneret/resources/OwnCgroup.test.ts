// @effect-diagnostics nodeBuiltinImport:off globalDate:off - Native filesystem statistics, cgroup paths and the injected sampling clock.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it, expect } from "vite-plus/test";
import { createResourceReader } from "./OwnCgroup.ts";

const policy = {
  quota_percent: 85,
  memory_percent: 80,
  cpu_throttled_percent: 20,
  pids_percent: 80,
  pressure: { cpu: 40, memory: 10, io: 10 },
  host_busy: { memory_full_avg60: 2, io_some_avg60: 20, cpu_some_avg60: 50 },
};

it("reads only the matching v2 user slice and measures five minutes of throttling", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "own-cgroup-"));
  try {
    const slice = NodePath.join(root, "user.slice/user-123.slice");
    await NodeFSP.mkdir(slice, { recursive: true });
    await NodeFSP.mkdir(NodePath.join(root, "self"));
    await NodeFSP.writeFile(
      NodePath.join(root, "self/cgroup"),
      "0::/user.slice/user-123.slice/session.scope\n",
    );
    await NodeFSP.writeFile(NodePath.join(slice, "cpu.max"), "max 100000");
    await NodeFSP.writeFile(NodePath.join(slice, "pids.current"), "7");
    await NodeFSP.writeFile(NodePath.join(slice, "pids.max"), "max");
    let now = 0;
    const read = createResourceReader({
      proc: root,
      cgroups: root,
      uid: 123,
      platform: "linux",
      home: root,
      now: () => now,
    });
    await NodeFSP.writeFile(
      NodePath.join(slice, "cpu.stat"),
      "usage_usec 100\nnr_periods 20\nnr_throttled 5\nthrottled_usec 10",
    );
    const first = await read();
    expect(first.cpu).toBeNull();
    expect(first.memory).toBeNull();
    const pressure =
      "some avg10=22.20 avg60=21.00 avg300=15.00 total=1000\nfull avg10=1.20 avg60=1.00 avg300=0.90 total=100";
    await NodeFSP.writeFile(NodePath.join(slice, "memory.pressure"), pressure);
    await NodeFSP.writeFile(NodePath.join(slice, "memory.max"), "1000");
    await NodeFSP.writeFile(NodePath.join(slice, "memory.current"), "100");
    await NodeFSP.writeFile(NodePath.join(slice, "memory.low"), "50");
    await NodeFSP.writeFile(NodePath.join(slice, "memory.events"), "high 0\nmax 0\noom_kill 2");
    const baseline = await read();
    expect(baseline.memory?.warn).toBe(false);
    // Pressure only warns against a company pool's thresholds.
    expect(baseline.pressure.memory?.warn).toBe(false);
    expect((await read(policy)).pressure.memory?.warn).toBe(true);
    await NodeFSP.writeFile(NodePath.join(slice, "memory.events"), "high 0\nmax 1\noom_kill 3");

    expect(first.pids).toEqual({ used: 7, limit: null, warn: false });
    now = 300000;
    await NodeFSP.writeFile(
      NodePath.join(slice, "cpu.stat"),
      "usage_usec 300000100\nnr_periods 120\nnr_throttled 35\nthrottled_usec 20",
    );
    const second = await read();
    expect(second.cpu).toEqual({
      quotaUsec: null,
      periodUsec: 100000,
      throttledPercent: 30,
      warn: true,
    });
    expect(second.cpuCores).toBe(1);
    expect(second.recentOomKill).toBe(true);
    expect(second.memory?.warn).toBe(true);
    await NodeFSP.writeFile(
      NodePath.join(root, "self/cgroup"),
      "0::/user.slice/user-987.slice/session.scope",
    );
    const moved = await read();
    expect(moved.pids).toBeNull();
    expect(moved.cpu).toBeNull();
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it.each([
  ["darwin", "macos"],
  ["win32", "windows"],
])("reads no cgroup limits on %s", async (platform, reason) => {
  const reading = await createResourceReader({
    platform,
    uid: 123,
    home: "",
    proc: "",
    cgroups: "",
    now: () => 0,
  })();
  expect(reading.notMeasured).toBe(reason);
  expect(reading.memory).toBeNull();
  expect(reading.pids).toBeNull();
  expect(reading.inodes).toBeNull();
});
