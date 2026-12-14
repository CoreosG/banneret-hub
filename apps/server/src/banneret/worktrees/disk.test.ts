// oxlint-disable effecttsgo/node-builtin-import -- real folders.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { createDiskReader, folderBytes } from "./disk.ts";

const temporary = async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "worktree-disk-"));
  return {
    root,
    [Symbol.asyncDispose]: () => NodeFSP.rm(root, { recursive: true, force: true }),
  };
};

it("counts a hard-linked file once, skips links and counts nested folders once", async () => {
  await using area = await temporary();
  await using outside = await temporary();
  const inner = NodePath.join(area.root, "inner");
  await NodeFSP.mkdir(inner);
  await NodeFSP.writeFile(NodePath.join(inner, "a"), Buffer.alloc(1 << 20, 1));
  const one = await folderBytes([area.root]);
  expect(one).toBeGreaterThanOrEqual(1 << 20);
  await NodeFSP.link(NodePath.join(inner, "a"), NodePath.join(area.root, "b"));
  await NodeFSP.writeFile(NodePath.join(outside.root, "big"), Buffer.alloc(4 << 20, 1));
  // Windows directory junctions work without Developer Mode.
  await NodeFSP.symlink(
    outside.root,
    NodePath.join(area.root, "link"),
    HostProcess.Platform.defaultValue() === "win32" ? "junction" : "dir",
  );
  expect(await folderBytes([area.root, inner])).toBe(one);
  expect(await folderBytes([`${area.root}/missing`])).toBe(0);
});

it("answers at once while one walk runs, reuses its total, then measures again", async () => {
  await using area = await temporary();
  let now = 0;
  let walks = 0;
  let gate = Promise.withResolvers<void>();
  const reader = createDiskReader(
    () => now,
    async () => {
      const walk = ++walks;
      await gate.promise;
      return walk * 100;
    },
  );
  const folder = NodePath.join(area.root, "not-created-yet");
  const first = await reader.read(folder, [folder]);
  expect(first).toMatchObject({ worktreesBytes: null, measuring: true });
  expect(first.freeBytes).toBeGreaterThan(0);
  expect(await reader.read(folder, [folder])).toMatchObject({ measuring: true });
  expect(walks).toBe(1);
  gate.resolve();
  await reader.settled();
  expect(await reader.read(folder, [folder])).toMatchObject({
    worktreesBytes: 100,
    measuring: false,
  });
  now = 10 * 60_000;
  gate = Promise.withResolvers<void>();
  expect(await reader.read(folder, [folder])).toMatchObject({
    worktreesBytes: 100,
    measuring: true,
  });
  gate.resolve();
  await reader.settled();
  expect((await reader.read(folder, [folder])).worktreesBytes).toBe(200);
});

it("reports a failed walk as a disk read error and measures again after it expires", async () => {
  await using area = await temporary();
  const gate = Promise.withResolvers<number>();
  let now = 0;
  const reader = createDiskReader(
    () => now,
    () => (now === 0 ? gate.promise : Promise.resolve(4096)),
  );
  expect(await reader.read(area.root, [area.root])).toMatchObject({ measuring: true });
  gate.reject(new Error("too many files to measure"));
  await reader.settled();
  await expect(reader.read(area.root, [area.root])).rejects.toThrow("Worktree measurement failed");
  now = 10 * 60_000;
  await reader.read(area.root, [area.root]);
  await reader.settled();
  expect(await reader.read(area.root, [area.root])).toMatchObject({ worktreesBytes: 4096 });
});
