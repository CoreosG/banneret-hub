// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - real processes and folders.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import { describe, expect, it } from "vite-plus/test";

import { processInside } from "./processes.ts";
import { WINDOWS_CWD_TYPE } from "./windowsProcesses.ts";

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

const host = HostProcess.Platform.defaultValue();

describe.skipIf(host !== "linux" && host !== "darwin")(
  "processes inside a folder, against real processes",
  () => {
    it("finds a process by its working directory", async () => {
      await using area = await temporary();
      await using child = await started(":", [], area.folder);
      expect(await processInside(area.folder, host)).toEqual({
        kind: "inside",
        detail: `sleep, pid ${child.pid}`,
      });
    });

    it("finds a process elsewhere that holds a file inside open", async () => {
      await using area = await temporary();
      const log = NodePath.join(area.folder, "server.log");
      await using _child = await started('exec 3>>"$1"', [log], area.root);
      expect((await processInside(area.folder, host)).kind).toBe("inside");
    });

    it("finds a process in a folder whose name is not ASCII", async () => {
      await using area = await temporary();
      const folder = NodePath.join(area.folder, "ação \\ 🚀");
      await NodeFSP.mkdir(folder);
      await using child = await started(":", [], folder);
      expect(await processInside(folder, host)).toEqual({
        kind: "inside",
        detail: `sleep, pid ${child.pid}`,
      });
    });

    it("ignores processes beside the folder, including one in a folder sharing its prefix", async () => {
      await using area = await temporary();
      const sibling = `${area.folder}-2`;
      await NodeFSP.mkdir(sibling);
      await using _child = await started(":", [], sibling);
      expect(await processInside(area.folder, host)).toEqual({ kind: "none" });
    });

    it.skipIf(host !== "linux")("answers unknown when /proc cannot be read", async () => {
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

  // A Windows folder name cannot hold a backslash.
  it.skipIf(host === "win32")("reads the bytes and backslashes lsof escapes", async () => {
    await using area = await temporary();
    const folder = NodePath.join(area.folder, "ação \\ b");
    await NodeFSP.mkdir(folder);
    // As macOS prints that name in the C locale.
    const printed = `${area.folder}/${String.raw`a\xc3\xa7\xc3\xa3o \\ b`}`;
    expect(await processInside(folder, "darwin", { lsof: async () => listing(printed) })).toEqual({
      kind: "inside",
      detail: "node, pid 42",
    });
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
  const line = (cwd: string, executable = "", commandLine = "", pid = 42) =>
    [pid, "node.exe", cwd, executable, commandLine].join("\t");
  const check = (folder: string, ...lines: string[]) =>
    processInside(folder, "win32", {
      windowsCheck: true,
      selfPid: 7,
      windowsProcesses: async () => lines.join("\r\n"),
    });

  it("finds a process by its working directory, executable or command line", async () => {
    await using area = await temporary();
    const inside = { kind: "inside", detail: "node.exe, pid 42" };
    const shouted = area.folder.toUpperCase().replaceAll("/", "\\");
    expect(await check(area.folder, line(`${shouted}\\`))).toEqual(inside);
    expect(await check(area.folder, line("", `${area.folder}/bin/tool.exe`))).toEqual(inside);
    expect(
      await check(area.folder, line("", "", `node "${area.folder}/server.js" --watch`)),
    ).toEqual(inside);
  });

  it("ignores the server itself and processes beside the folder", async () => {
    await using area = await temporary();
    expect(
      await check(
        area.folder,
        line(area.folder, "", "", 7),
        line(area.root, `${area.folder}-2/tool.exe`, `git -C ${area.folder}-2 status`),
      ),
    ).toEqual({ kind: "none" });
  });

  it("answers unknown when the processes cannot be listed", async () => {
    await using area = await temporary();
    expect((await check(area.folder)).kind).toBe("unknown");
    expect(
      (
        await processInside(area.folder, "win32", {
          windowsCheck: true,
          windowsProcesses: async () => {
            throw new Error("spawn powershell.exe ENOENT");
          },
        })
      ).kind,
    ).toBe("unknown");
  });

  // Reads only a process this test started.
  it.skipIf(HostProcess.Platform.defaultValue() !== "win32")(
    "reads another process's working directory",
    async () => {
      await using area = await temporary();
      const child = NodeChildProcess.spawn(
        process.execPath,
        ["-e", "console.log('up'); setInterval(() => {}, 1000)"],
        { cwd: area.folder, stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
      );
      try {
        await new Promise((resolve) => child.stdout.once("data", resolve));
        const read = NodeChildProcess.spawnSync(
          windowsPowerShellPath(process.env),
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `${WINDOWS_CWD_TYPE}\n[BanneretCwd]::Of(${child.pid})`,
          ],
          { encoding: "utf8", windowsHide: true },
        );
        expect(read.stderr).toBe("");
        expect(read.stdout.trim().replace(/\\$/, "").toLowerCase()).toBe(area.folder.toLowerCase());
      } finally {
        const exited = new Promise((resolve) => child.once("exit", resolve));
        child.kill();
        await exited;
      }
    },
  );

  it("answers none while the check is off, without moving or touching the folder", async () => {
    await using area = await temporary();
    await NodeFSP.writeFile(NodePath.join(area.folder, "kept.txt"), "kept");
    const before = await NodeFSP.stat(area.folder, { bigint: true });
    // Nothing can be renamed inside a read-only parent, so any attempt would change the answer.
    await NodeFSP.chmod(area.root, 0o500);
    try {
      expect(await processInside(area.folder, "win32", { windowsCheck: false })).toEqual({
        kind: "none",
      });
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
