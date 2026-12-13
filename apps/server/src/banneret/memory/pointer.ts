// oxlint-disable effecttsgo/node-builtin-import -- the file handle bounds the read before decoding.
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { MemoryScan } from "./files.ts";

export const maxPointerBytes = 16_384;

export async function readPointer(
  root: string,
  file: string,
  scan: MemoryScan,
  platform: NodeJS.Platform,
) {
  const base = await NodeFSP.realpath(root);
  const requested = NodePath.resolve(base, file);
  const inside = (target: string) => {
    const relative = NodePath.relative(base, target);
    if (
      !NodePath.isAbsolute(target) ||
      !relative ||
      NodePath.isAbsolute(relative) ||
      relative.split(NodePath.sep)[0] === ".."
    )
      throw new Error("The memory file must be inside this project.");
    return target;
  };
  const target = inside(await NodeFSP.realpath(requested));
  if (!(await NodeFSP.stat(target)).isFile())
    throw new Error("The memory pointer must name a file.");
  const flags =
    NodeFS.constants.O_RDONLY |
    (NodeFS.constants.O_NOFOLLOW ?? 0) |
    (NodeFS.constants.O_NONBLOCK ?? 0);
  const handle = await NodeFSP.open(target, flags);
  try {
    const opened = await handle.stat({ bigint: true });
    const verify = async () => {
      const real = inside(await NodeFSP.realpath(requested));
      const current = await NodeFSP.stat(real, { bigint: true });
      const openedPath =
        platform === "linux" ? inside(await NodeFSP.readlink(`/proc/self/fd/${handle.fd}`)) : real;
      if (
        !opened.isFile() ||
        real !== target ||
        openedPath !== target ||
        opened.dev !== current.dev ||
        opened.ino !== current.ino
      )
        throw new Error("The memory file changed while it was being opened or read.");
    };
    await verify();
    const buffer = Buffer.alloc(maxPointerBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    // On macOS and Windows, someone with write access to the project can swap and restore a parent between checks.
    await verify();
    const truncated = bytesRead > maxPointerBytes;
    const value = buffer.subarray(0, bytesRead);
    scan(value.toString("utf8"));
    const content = new TextDecoder().decode(value.subarray(0, maxPointerBytes), {
      stream: truncated,
    });
    return { content, truncated };
  } finally {
    await handle.close();
  }
}
