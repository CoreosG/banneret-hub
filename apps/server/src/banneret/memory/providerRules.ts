// @effect-diagnostics nodeBuiltinImport:off - bounded, read-only access to provider rule files.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";
import { safeMemoryPayload, scanMemory } from "./files.ts";
import { realFolder } from "./providerFiles.ts";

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

function providerHome(driver: string, home: string) {
  const profile = builtInProfileData.find(({ id }) => id === driver);
  const folder = profile && known(profile.instructions.homeFolder);
  return folder && NodePath.resolve(home, folder.path.replace(/^~\//, ""));
}

/** Each instruction file with the folder it belongs to: the project, or a provider's home. */
function instructionFiles(root: string, home: string) {
  const project = builtInProfileData.flatMap((profile) =>
    (known(profile.instructions.project.names)?.names ?? []).map(
      (name) => [NodePath.join(root, name), root] as const,
    ),
  );
  const personal = builtInProfileData.flatMap((profile) => {
    const folder = providerHome(profile.id, home);
    const files = known(profile.instructions.user);
    return folder && files
      ? files.names.map((name) => [NodePath.resolve(folder, name), folder] as const)
      : [];
  });
  return [...project, ...personal];
}

/** Whether `path` is reached through no symlink below `folder`. */
async function plainBelow(folder: string, path: string) {
  const expected = NodePath.join(await realFolder(folder), NodePath.relative(folder, path));
  return (await NodeFSP.realpath(path).catch(() => "")) === expected;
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
  const claudeHome = providerHome("claudeAgent", home)!;
  const codexHome = providerHome("codex", home)!;
  // Claude names a project's memory folder after the resolved path it runs in.
  const memory = memoryFolders("claudeAgent", await realFolder(root), home)[0]!;
  const topics =
    includeLearned && (await plainBelow(claudeHome, memory))
      ? (await NodeFSP.readdir(memory).catch(() => []))
          .filter((n) => n.endsWith(".md") && n !== "MEMORY.md")
          .sort()
          .slice(0, 12)
      : [];
  // Keyed by path, so a file that two providers name is read once.
  const paths = new Map([
    ...instructionFiles(root, home),
    ...(includeLearned
      ? [
          ...memoryFolders("codex", root, home).map(
            (folder) => [NodePath.join(folder, "MEMORY.md"), codexHome] as const,
          ),
          ...["MEMORY.md", ...topics].map((n) => [NodePath.join(memory, n), claudeHome] as const),
        ]
      : []),
  ]);
  const words = new Set(activity.toLowerCase().match(/[a-z0-9_-]{3,}/g));
  const matches = await Promise.all(
    Array.from(paths, async ([path, folder]) => {
      if (!safeMemoryPayload(path, scan) || !(await plainBelow(folder, path))) return [];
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
