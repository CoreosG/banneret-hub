// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - real processes and folders.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "vite-plus/test";

import { processInside } from "./processes.ts";

const temporary = async () => {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "processes-")),
  );
  const folder = NodePath.join(root, "worktree");
  await NodeFSP.mkdir(folder);
  return {
    root,
    folder,
    [Symbol.asyncDispose]: () => NodeFSP.rm(root, { recursive: true, force: true }),
  };
};

/** Starts a process and waits until it prints, so it is surely running with its files open. */
const started = async (script: string, args: string[], cwd: string) => {
  const child = NodeChildProcess.spawn(
    "sh",
    ["-c", `${script}; echo up; exec sleep 300`, "sh", ...args],
    {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  await new Promise((resolve) => child.stdout.once("data", resolve));
  return {
    pid: child.pid!,
    [Symbol.asyncDispose]: async () => {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGKILL");
      await exited;
    },
  };
};

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "processes inside a folder on Linux",
  () => {
    it("finds a process by its working directory", async () => {
      await using area = await temporary();
      await using child = await started(":", [], area.folder);
      expect(await processInside(area.folder, "linux")).toEqual({
        kind: "inside",
        detail: `sleep, pid ${child.pid}`,
      });
    });

    it("finds a process elsewhere that holds a file inside open", async () => {
      await using area = await temporary();
      const log = NodePath.join(area.folder, "server.log");
      await using _child = await started('exec 3>>"$1"', [log], area.root);
      expect((await processInside(area.folder, "linux")).kind).toBe("inside");
    });

    it("ignores processes beside the folder, including one in a folder sharing its prefix", async () => {
      await using area = await temporary();
      const sibling = `${area.folder}-2`;
      await NodeFSP.mkdir(sibling);
      await using _child = await started(":", [], sibling);
      expect(await processInside(area.folder, "linux")).toEqual({ kind: "none" });
    });

    it("answers unknown when the process list cannot be read", async () => {
      await using area = await temporary();
      expect(
        (await processInside(area.folder, "linux", { procRoot: `${area.root}/missing` })).kind,
      ).toBe("unknown");
      // An empty list is no proof that nothing runs.
      expect((await processInside(area.folder, "linux", { procRoot: area.folder })).kind).toBe(
        "unknown",
      );
    });
  },
);

describe("processes inside a folder on macOS", () => {
  const listing = (path: string) => `p41\ncfsevents\nn/\np42\ncnode\nn${path}\n`;

  it("finds a process lsof places inside, whatever the letter case", async () => {
    await using area = await temporary();
    expect(
      await processInside(area.folder, "darwin", {
        lsof: async () => listing(`${area.folder.toUpperCase()}/src`),
      }),
    ).toEqual({ kind: "inside", detail: "node, pid 42" });
  });

  it("finds nothing when every listed file is outside", async () => {
    await using area = await temporary();
    expect(
      await processInside(area.folder, "darwin", { lsof: async () => listing(area.root) }),
    ).toEqual({ kind: "none" });
  });

  it.each([
    [
      "lsof cannot run",
      async (): Promise<string> => {
        throw new Error("spawn lsof ENOENT");
      },
    ],
    ["lsof lists nothing", async () => ""],
  ])("answers unknown when %s", async (_name, lsof) => {
    await using area = await temporary();
    expect((await processInside(area.folder, "darwin", { lsof })).kind).toBe("unknown");
  });
});

describe("processes inside a folder on Windows", () => {
  it("answers none without moving or touching the folder", async () => {
    await using area = await temporary();
    await NodeFSP.writeFile(NodePath.join(area.folder, "kept.txt"), "kept");
    const before = await NodeFSP.stat(area.folder, { bigint: true });
    // Nothing can be renamed inside a read-only parent, so any attempt would change the answer.
    await NodeFSP.chmod(area.root, 0o500);
    try {
      expect(await processInside(area.folder, "win32")).toEqual({ kind: "none" });
      expect(await NodeFSP.readdir(area.root)).toEqual(["worktree"]);
      expect(await NodeFSP.readdir(area.folder)).toEqual(["kept.txt"]);
      expect((await NodeFSP.stat(area.folder, { bigint: true })).ctimeNs).toBe(before.ctimeNs);
    } finally {
      await NodeFSP.chmod(area.root, 0o700);
    }
  });
});

it("answers unknown on a system whose processes cannot be listed", async () => {
  await using area = await temporary();
  expect((await processInside(area.folder, "freebsd")).kind).toBe("unknown");
});
