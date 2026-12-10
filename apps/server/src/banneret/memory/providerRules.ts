// @effect-diagnostics nodeBuiltinImport:off - bounded, read-only access to provider rule files.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";
import { safeMemoryPayload, scanMemory } from "./files.ts";

const known = <T>(fact: { value: T } | { unknown: string }) =>
  "value" in fact ? fact.value : undefined;

/**
 * The folders under the home directory that are one provider's own, as its profile tells them: its home
 * folder, and the folders holding its personal agents and MCP files. Skill folders are left out, since
 * providers read each other's.
 */
function ownFolders(profile: (typeof builtInProfileData)[number], home: string) {
  const { homeFolder } = profile.instructions;
  const personalFiles = [
    ...(known(profile.agents.locations) ?? []),
    ...(known(profile.mcp.configs) ?? []),
  ];
  return [
    ...(known(homeFolder) ? [known(homeFolder)!.path] : []),
    ...personalFiles
      .filter(({ level, path }) => level === "user" && path.startsWith("~/"))
      .map(({ path }) => path.slice(0, path.lastIndexOf("/"))),
  ]
    .filter((path) => path !== "~")
    .map((path) => NodePath.resolve(home, path.replace(/^~\//, "")));
}

/**
 * The excerpts a provider's own model may read under "Same provider only": the project's files, and the
 * files in that provider's own folders under the home directory. Another provider's folders stay out.
 */
export function rulesOwnedBy<T extends { readonly path: string }>(
  rules: ReadonlyArray<T>,
  driver: string | undefined,
  home = NodeOS.homedir(),
): ReadonlyArray<T> {
  const folders = builtInProfileData.map((profile) => ({
    owner: profile.id,
    folders: ownFolders(profile, home),
  }));
  return rules.filter((rule) => {
    const path = NodePath.resolve(rule.path);
    const owners = folders.filter((each) =>
      each.folders.some((folder) => path.startsWith(folder + NodePath.sep)),
    );
    return !owners.length || owners.some(({ owner }) => owner === driver);
  });
}

function instructionFiles(root: string, home: string) {
  const project = builtInProfileData.flatMap((profile) =>
    (known(profile.instructions.project.names)?.names ?? []).map((name) =>
      NodePath.join(root, name),
    ),
  );
  const personal = builtInProfileData.flatMap((profile) => {
    const folder = known(profile.instructions.homeFolder);
    const files = known(profile.instructions.user);
    return folder && files
      ? files.names.map((name) => NodePath.resolve(home, folder.path.replace(/^~\//, ""), name))
      : [];
  });
  return [...new Set([...project, ...personal])];
}

function memoryFolders(driver: string, root: string, home: string) {
  const profile = builtInProfileData.find(({ id }) => id === driver);
  if (!profile) return [];
  const folder = known(profile.instructions.homeFolder);
  const project = NodePath.resolve(root).replace(/[^a-zA-Z0-9]/g, "-");
  return (known(profile.memory.location) ?? []).map((location) =>
    NodePath.resolve(
      home,
      location
        .replace(`$${folder?.env}`, folder?.path ?? "")
        .replace("<project>", project)
        .replace(/^~\//, ""),
    ),
  );
}

export async function providerRules(
  root: string,
  activity: string,
  home = NodeOS.homedir(),
  scan = scanMemory,
  includeLearned = true,
) {
  const memory = memoryFolders("claudeAgent", root, home)[0]!;
  const topics =
    includeLearned && (await NodeFSP.realpath(memory).catch(() => "")) === memory
      ? (await NodeFSP.readdir(memory).catch(() => []))
          .filter((n) => n.endsWith(".md") && n !== "MEMORY.md")
          .sort()
          .slice(0, 12)
      : [];
  const paths = [
    ...instructionFiles(root, home),
    ...(includeLearned
      ? [
          ...memoryFolders("codex", root, home).map((folder) => NodePath.join(folder, "MEMORY.md")),
          NodePath.join(memory, "MEMORY.md"),
          ...topics.map((n) => NodePath.join(memory, n)),
        ]
      : []),
  ];
  const words = new Set(activity.toLowerCase().match(/[a-z0-9_-]{3,}/g));
  const matches = await Promise.all(
    paths.map(async (path) => {
      if (!safeMemoryPayload(path, scan) || (await NodeFSP.realpath(path).catch(() => "")) !== path)
        return [];
      const file = await NodeFSP.open(
        path,
        NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
      ).catch(() => null);
      if (!file) return [];
      try {
        if (!(await file.stat()).isFile()) return [];
        const buffer = Buffer.alloc(65536);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        return buffer
          .toString("utf8", 0, bytesRead)
          .split("\n")
          .flatMap((line, i) => {
            const text = line.trim();
            if (!text || text.length > 512) return [];
            const rule = { path, source: path + ":" + (i + 1), text };
            if (!safeMemoryPayload(rule, scan)) return [];
            const score = [...new Set(text.toLowerCase().match(/[a-z0-9_-]{3,}/g))].filter((w) =>
              words.has(w),
            ).length;
            return score ? [{ rule, score }] : [];
          });
      } finally {
        await file.close();
      }
    }),
  );
  return matches
    .flat()
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map(({ rule }) => rule);
}
