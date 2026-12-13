// oxlint-disable effecttsgo/node-builtin-import -- read-only inspection of provider MCP configuration.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";

import cursor from "../../../../../packages/banneret-plugin-kit/src/providerProfile/profiles/cursor.json" with { type: "json" };
import { suppressedCompanyCopies, type OwnServer } from "./ownCopies.ts";

async function configuredServers(file: string, key: string): Promise<ReadonlyArray<OwnServer>> {
  try {
    await using handle = await NodeFSP.open(
      file,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
    );
    const limit = 256 * 1024;
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) return [];
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > stat.size) return [];
    const config: unknown = JSON.parse(buffer.toString("utf8", 0, bytesRead));
    const servers: unknown =
      config && typeof config === "object" ? Reflect.get(config, key) : undefined;
    return servers && typeof servers === "object" ? Object.entries(servers) : [];
  } catch {
    return [];
  }
}

async function projectRoot(cwd: string): Promise<string> {
  for (let folder = cwd; ; folder = NodePath.dirname(folder)) {
    if (
      await NodeFSP.lstat(NodePath.join(folder, ".git")).then(
        () => true,
        () => false,
      )
    ) {
      return folder;
    }
    if (NodePath.dirname(folder) === folder) return cwd;
  }
}

export const cursorOwnCopies = (servers: unknown, cwd: string | undefined) =>
  Effect.promise(async () => {
    const root = cwd === undefined ? undefined : await projectRoot(cwd);
    // oxlint-disable-next-line effecttsgo/promise-all-in-effect -- The config paths come from the fixed list of Cursor settings locations.
    const configs = await Promise.all(
      cursor.mcp.configs.value.map(({ level, path, key }) => {
        if (level === "user") {
          return configuredServers(NodePath.join(NodeOS.homedir(), path.slice(2)), key);
        }
        return root === undefined ? [] : configuredServers(NodePath.join(root, path), key);
      }),
    );
    return suppressedCompanyCopies(servers, configs.flat());
  });
