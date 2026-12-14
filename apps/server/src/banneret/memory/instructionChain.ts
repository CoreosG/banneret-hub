// oxlint-disable effecttsgo/node-builtin-import -- bounded, read-only access to instruction files.
// Banneret Hub: the instruction files a provider reads for a folder, in order, with read-only checks
// on them (docs/hub/map/skills-and-instructions.md#what-this-chat-follows). Session reports refine
// the profile when available. It writes nothing and returns no file contents.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { ChatInstructionCheck, ChatInstructionFile } from "@t3tools/contracts";
import { parse as parseJsonc } from "jsonc-parser";
// By path, and only the parts that load no validator: the server executable cannot load zod.
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";
import { instructionLevels } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/levels.ts";
import { resolveInstructions } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/resolve.ts";
import type { ProviderProfile } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/schema.ts";
import { sharedFiles } from "../instructions/pointerNote.ts";

/** The open standard's file name. It belongs to no provider. */
const standard = "AGENTS.md";
const readLimit = 262_144;
const maxFiles = 200;
const maxChecks = 50;
// A repository's config file sets how far the search for its listed files goes, so both are bounded.
const maxListedEntries = 100;
const maxGlobbed = 5000;

type Level = "managed" | "user" | "project";
type Entry = { -readonly [K in keyof ChatInstructionFile]: ChatInstructionFile[K] };

const known = <T>(fact: { value: T } | { unknown: string }) =>
  "value" in fact ? fact.value : undefined;

// The profile resolver speaks POSIX paths; a Windows drive becomes a first folder.
const posix = (path: string) => path.replaceAll("\\", "/").replace(/^(?=[A-Za-z]:)/, "/");
const native = (path: string) => NodePath.normalize(path.replace(/^\/(?=[A-Za-z]:)/, ""));

const fileKey = (path: string) => (NodePath.sep === "\\" ? path.toLowerCase() : path);

/** A file's size and the start of its text. Links are followed, as providers follow them. */
async function look(path: string) {
  const file = await NodeFSP.open(
    path,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK,
  ).catch(() => null);
  if (!file) return undefined;
  try {
    const stat = await file.stat();
    if (!stat.isFile()) return undefined;
    const buffer = Buffer.alloc(Math.min(stat.size, readLimit));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return { bytes: stat.size, text: buffer.toString("utf8", 0, bytesRead) };
  } catch {
    return undefined;
  } finally {
    await file.close();
  }
}

/** `folder` and the folders above it, outermost first. */
function foldersTo(folder: string): string[] {
  const parent = NodePath.dirname(folder);
  return parent === folder ? [folder] : [...foldersTo(parent), folder];
}

const inside = (folder: string, path: string) => {
  const rest = NodePath.relative(folder, path);
  return !!rest && !rest.startsWith("..") && !NodePath.isAbsolute(rest);
};

/**
 * Whether a file, with its links followed, is still in the project it was found in (or else in its own
 * folder). The Hub reads what it sends itself, so a repository's link must not make it send another file.
 */
async function staysPut(path: string, projectRoot: string | undefined) {
  const home =
    projectRoot && inside(projectRoot, path)
      ? projectRoot
      : NodePath.dirname(NodePath.resolve(path));
  try {
    return inside(await NodeFSP.realpath(home), await NodeFSP.realpath(path));
  } catch {
    return false;
  }
}

/** The text's lines outside code blocks, with 1-based numbers. */
function proseLines(text: string) {
  let fenced = false;
  return text.split(/\r?\n/).flatMap((line, index) => {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      return [];
    }
    return fenced ? [] : [{ line: index + 1, text: line }];
  });
}

/** The paths a file imports with `@path`. Code spans and code blocks are not imports. */
const importTargets = (text: string) =>
  proseLines(text).flatMap(({ text }) =>
    Array.from(text.replace(/`[^`]*`/g, " ").matchAll(/(?:^|\s)@(\S+)/g), (match) =>
      match[1]!.replace(/[.,;:!?)\]]+$/, ""),
    ),
  );

const projectNames = (profile: ProviderProfile) => {
  const { names, fallback, alsoRead } = profile.instructions.project;
  const other = known(fallback);
  return [
    ...(known(names)?.names ?? []),
    ...(other && other.when !== "never" ? other.names : []),
    ...((alsoRead && known(alsoRead)) ?? []).map(({ name }) => name),
  ];
};

async function markdownUnder(folder: string, depth = 0): Promise<string[]> {
  const entries = await NodeFSP.readdir(folder, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = NodePath.join(folder, entry.name);
    if (entry.isDirectory() && depth < 3) found.push(...(await markdownUnder(path, depth + 1)));
    else if (/\.mdc?$/.test(entry.name)) found.push(path);
    if (found.length >= 64) break;
  }
  return found.slice(0, 64);
}

/**
 * What a path or glob names under `folder`, looking at no more than `budget.left` folder entries.
 * `**` does not walk into linked or hidden folders.
 */
async function matching(
  folder: string,
  segments: ReadonlyArray<string>,
  budget: { left: number },
  depth = 0,
): Promise<string[]> {
  const [segment, ...rest] = segments;
  if (segment === undefined) return [folder];
  if (!/[*?[{]/.test(segment)) return matching(NodePath.join(folder, segment), rest, budget);
  const any = segment === "**";
  const found = any ? await matching(folder, rest.length ? rest : ["*"], budget) : [];
  if (budget.left <= 0) return found;
  const entries = await NodeFSP.readdir(folder, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (budget.left-- <= 0) break;
    const path = NodePath.join(folder, entry.name);
    if (!any) {
      if (NodePath.posix.matchesGlob(entry.name, segment))
        found.push(...(await matching(path, rest, budget)));
    } else if (entry.isDirectory() && !entry.name.startsWith(".") && depth < 8)
      found.push(...(await matching(path, segments, budget, depth + 1)));
  }
  return found;
}

export interface ChainInput {
  readonly driver: string;
  /** Instruction paths and project byte budget from this provider session, when reported. */
  readonly session?: { readonly sources?: readonly string[]; readonly bytes?: number } | undefined;
  /** The folder the chat runs in. Without one, no project file is looked for. */
  readonly startFolder: string | undefined;
  readonly home: string;
  /** The provider's home when it was moved; undefined is the profile's, null cannot be told. */
  readonly providerHome?: string | null | undefined;
  /** False when the chat is not in full access. Some providers read no instruction file then. */
  readonly fullAccess?: boolean;
  /** True in a company workspace. Some providers read none there, and the Hub sends some of them. */
  readonly company?: boolean;
  readonly platform: NodeJS.Platform;
  /** Reports whether a file that is read contains this text. */
  readonly find?: string;
}

/**
 * The profile as a session the Hub starts behaves: where the Hub passes a setting for it, the
 * fallback names are read as well, after the provider's own.
 */
function inHubSession(profile: ProviderProfile): ProviderProfile {
  const { instructions } = profile;
  const { project, hubSessionSettings } = instructions;
  const names = known(project.names);
  const fallback = known(project.fallback);
  if (!hubSessionSettings || !known(hubSessionSettings) || !names) return profile;
  if (!fallback || fallback.when === "never") return profile;
  return {
    ...profile,
    instructions: {
      ...instructions,
      project: {
        ...project,
        names: {
          ...project.names,
          value: { ...names, names: [...names.names, ...fallback.names] },
        },
        fallback: { ...project.fallback, value: { when: "never" } },
      },
    },
  };
}

export async function instructionChain(input: ChainInput) {
  const shipped = builtInProfileData.find(({ id }) => id === input.driver);
  if (!shipped) {
    // Nothing is known about what it reads. These are the files the Hub's note names.
    const pointed = input.startFolder ? await sharedFiles(input.startFolder) : [];
    return {
      files: pointed.map(({ path, bytes }): Entry => ({
        path,
        level: "project",
        state: "onDemand",
        bytes,
        detail: "The Hub asks the agent to read this file.",
      })),
      unknownLevels: [...instructionLevels],
      checks: [] as ChatInstructionCheck[],
      found: false,
    };
  }
  const profile = inHubSession(shipped);
  const { instructions } = profile;
  const seen = new Map<string, ReturnType<typeof look>>();
  const read = (path: string) => {
    let found = seen.get(path);
    if (!found) seen.set(path, (found = look(path)));
    return found;
  };

  const home = NodePath.resolve(input.home);
  const system =
    input.platform === "win32" ? "windows" : input.platform === "darwin" ? "macos" : "linux";
  const homeFolder = known(instructions.homeFolder);
  const providerHome =
    input.providerHome === null
      ? null
      : input.providerHome
        ? NodePath.resolve(input.providerHome)
        : homeFolder && NodePath.resolve(home, homeFolder.path.slice(2));
  const managed = known(instructions.managed)?.[system];
  const userRule = known(instructions.user);
  const userPaths = providerHome
    ? [
        ...(userRule?.names ?? []).map((name) => NodePath.join(providerHome, name)),
        ...(userRule?.otherwise ?? []).map((path) => NodePath.join(home, path.slice(2))),
      ]
    : [];
  // A walk through the home folder meets every provider's personal files. They are not project files.
  const personal = new Set(
    builtInProfileData.flatMap((each) => {
      const folder = known(each.instructions.homeFolder);
      return (folder ? (known(each.instructions.user)?.names ?? []) : []).map((name) =>
        fileKey(NodePath.resolve(home, folder!.path.slice(2), name)),
      );
    }),
  );
  const start = input.startFolder ? NodePath.resolve(input.startFolder) : undefined;
  const folders = start ? foldersTo(start).slice(-32) : [];
  const names = [...new Set(builtInProfileData.flatMap(projectNames))];

  const present: string[] = [];
  const empty: string[] = [];
  const consider = async (path: string, as = posix(path)) => {
    const found = await read(path);
    if (!found) return;
    present.push(as);
    if (!found.text.trim()) empty.push(as);
  };
  // The organization's path is compared as the profile writes it.
  if (managed) await consider(managed, managed);
  for (const path of userPaths) await consider(path);
  for (const folder of folders)
    for (const name of names) await consider(NodePath.join(folder, name));
  const markers = known(instructions.project.root)?.markers ?? [".git"];
  let projectRoot = start;
  for (const folder of folders)
    for (const marker of markers) {
      const path = NodePath.join(folder, marker);
      if (!(await NodeFSP.stat(path).catch(() => undefined))) continue;
      present.push(posix(path));
      projectRoot = folder;
    }

  const resolved = resolveInstructions(profile, {
    home: posix(home),
    ...(providerHome === undefined
      ? {}
      : { providerHome: providerHome === null ? null : posix(providerHome) }),
    system,
    startFolder: posix(start ?? home),
    files: present,
    emptyFiles: empty,
    actions: [],
  });
  const unknown = new Set(resolved.unknownLevels);

  const files: Entry[] = [];
  const listed = new Set<string>();
  const add = (entry: Entry) => {
    if (files.length >= maxFiles || listed.has(fileKey(entry.path))) return false;
    listed.add(fileKey(entry.path));
    files.push(entry);
    return true;
  };

  const imports = known(instructions.imports);
  const follow = async (from: Entry, depth: number): Promise<void> => {
    if (imports?.syntax !== "@path" || depth >= imports.maxDepth) return;
    for (const target of importTargets((await read(from.path))?.text ?? "")) {
      // A repository's file must not make the Hub open a network share: on Windows that signs in to it.
      if (/^[\\/]{2}/.test(target)) continue;
      const path = target.startsWith("~/")
        ? NodePath.join(home, target.slice(2))
        : NodePath.resolve(
            imports.relativeTo === "importingFile" ? NodePath.dirname(from.path) : (start ?? home),
            target,
          );
      const found = await read(path);
      if (!found) continue;
      const outside =
        from.level === "project" &&
        !!projectRoot &&
        NodePath.relative(projectRoot, path).startsWith("..");
      const state = !found.text.trim()
        ? "empty"
        : !outside || imports.outsideProject === "loads"
          ? "loaded"
          : imports.outsideProject === "blocked"
            ? "notLoaded"
            : "unknown";
      const entry: Entry = {
        path,
        level: from.level,
        state,
        bytes: found.bytes,
        importedBy: from.path,
        ...(outside && state === "unknown"
          ? { detail: "Outside the project, so it is read only if you allowed it." }
          : outside && state === "notLoaded"
            ? { detail: "Outside the project." }
            : {}),
      };
      if (add(entry) && state === "loaded") await follow(entry, depth + 1);
    }
  };

  const ruleFiles = async (level: "user" | "project") => {
    const rules = known(instructions.rules);
    for (const { path } of rules?.folders.filter((folder) => folder.level === level) ?? []) {
      const places =
        level === "project"
          ? folders.map((folder) => NodePath.join(folder, path))
          : providerHome && homeFolder && path.startsWith(`${homeFolder.path}/`)
            ? [NodePath.join(providerHome, path.slice(homeFolder.path.length + 1))]
            : [];
      for (const place of places)
        for (const file of await markdownUnder(place)) {
          if (rules?.fileEnding && !file.endsWith(rules.fileEnding)) continue;
          const found = await read(file);
          if (!found) continue;
          const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(found.text)?.[1] ?? "";
          const fields = front.split(/\r?\n/);
          const scoped = rules?.alwaysField
            ? !fields.some((line) => line.trim() === `${rules.alwaysField}: true`)
            : !!rules?.pathScopeField &&
              fields.some((line) => line.startsWith(`${rules.pathScopeField}:`));
          add({
            path: file,
            level,
            state: unknown.has(level)
              ? "unknown"
              : !found.text.trim()
                ? "empty"
                : scoped
                  ? "onDemand"
                  : "loaded",
            bytes: found.bytes,
          });
        }
    }
  };

  // Only match paths we already inspected. A launch report must never expand the file walk.
  // An explicit empty list means the session started without any instruction files.
  const sources = input.session?.sources;
  const atStart =
    sources === undefined ? resolved.atStart.map(native) : reportedFiles(sources, seen.keys());
  const levelOf = (path: string): Level =>
    managed && fileKey(path) === fileKey(native(managed))
      ? "managed"
      : userPaths.some((user) => fileKey(user) === fileKey(path))
        ? "user"
        : "project";
  for (const level of known(instructions.precedence)?.order ?? []) {
    const before = files.length;
    for (const path of atStart.filter((candidate) => levelOf(candidate) === level)) {
      const found = await read(path);
      if (!found) continue;
      const entry: Entry = {
        path,
        level,
        state: found.text.trim() ? "loaded" : "empty",
        bytes: found.bytes,
      };
      if (add(entry)) await follow(entry, 0);
    }
    if (level === "managed") continue;
    await ruleFiles(level);
    applyLimit(
      profile,
      level,
      files.slice(before),
      level === "project" ? input.session?.bytes : undefined,
    );
  }

  // Files a project's own setting names come after the rest. Only their size is looked at.
  const bySetting = new Set<Entry>();
  const remote: ChatInstructionCheck[] = [];
  const setting = instructions.listedFiles && known(instructions.listedFiles);
  if (setting && start) {
    // The start folder first, then up to the project root.
    const inProject = folders.slice(folders.indexOf(projectRoot!)).reverse();
    const entries = new Map<string, string>();
    for (const group of setting.configFiles)
      for (const folder of inProject.toReversed())
        for (const name of group) {
          const config = NodePath.join(folder, name);
          const value: unknown = parseJsonc((await read(config))?.text ?? "", [], {
            allowTrailingComma: true,
          })?.[setting.key];
          if (!Array.isArray(value)) continue;
          for (const entry of value)
            if (typeof entry === "string" && !entries.has(entry)) entries.set(entry, config);
        }
    const budget = { left: maxGlobbed };
    const before = files.length;
    for (const [entry, config] of [...entries].slice(0, maxListedEntries)) {
      if (/^https?:\/\//i.test(entry)) {
        remote.push({
          kind: "remote",
          // A web address can carry a password or a token.
          path: entry.replace(/\/\/[^/?#]*@/, "//").replace(/[?#].*$/, ""),
          detail: `Named in ${NodePath.basename(config)}. The Hub does not fetch web addresses.`,
        });
        continue;
      }
      const given = entry.startsWith("~/") ? NodePath.join(home, entry.slice(2)) : entry;
      // As for imports: never open a network share a repository names.
      if (/^[\\/]{2}/.test(given)) continue;
      const root = NodePath.isAbsolute(given) ? NodePath.parse(given).root : "";
      const segments = given.slice(root.length).split(/[\\/]/).filter(Boolean);
      if (segments.length > 32) continue;
      const found: string[] = [];
      for (const folder of root ? [root] : inProject)
        found.push(...(await matching(folder, segments, budget)));
      for (const path of found.sort()) {
        const stat = await NodeFSP.stat(path).catch(() => undefined);
        if (!stat?.isFile()) continue;
        const listing: Entry = {
          path,
          level: "project",
          state: unknown.has("project") ? "unknown" : stat.size ? "loaded" : "empty",
          bytes: stat.size,
          importedBy: config,
        };
        if (add(listing)) bySetting.add(listing);
      }
    }
    applyLimit(profile, "project", files.slice(before));
  }

  const projectFiles = folders.flatMap((folder) =>
    names.map((name) => ({ folder, name, path: NodePath.join(folder, name) })),
  );
  // Where the profile cannot answer, its own files are shown as unknown rather than left out.
  if (unknown.has("user"))
    for (const path of userPaths) {
      const found = await read(path);
      if (found) add({ path, level: "user", state: "unknown", bytes: found.bytes });
    }
  if (unknown.has("project")) {
    const own = new Set(projectNames(profile));
    for (const { name, path } of projectFiles) {
      const found = own.has(name) && !personal.has(fileKey(path)) && (await read(path));
      if (found) add({ path, level: "project", state: "unknown", bytes: found.bytes });
    }
    await ruleFiles("project");
  }
  // What is on disk but not read from this folder.
  for (const path of userPaths) {
    const found = await read(path);
    if (found)
      add({
        path,
        level: "user",
        state: "notLoaded",
        bytes: found.bytes,
        detail: sources
          ? "The provider did not report this file at session start."
          : "Another personal file is read instead.",
      });
  }
  for (const { folder, path } of projectFiles) {
    const found = !personal.has(fileKey(path)) && (await read(path));
    if (!found || listed.has(fileKey(path))) continue;
    const instead = files.find(
      (file) =>
        file.level === "project" &&
        file.state !== "notLoaded" &&
        !file.importedBy &&
        fileKey(NodePath.dirname(file.path)) === fileKey(folder),
    );
    add({
      path,
      level: "project",
      state: "notLoaded",
      bytes: found.bytes,
      detail: sources
        ? "The provider did not report this file at session start."
        : instead
          ? `${NodePath.basename(instead.path)} is read instead.`
          : `${profile.name} does not read this file from here.`,
    });
  }

  const unread = (file: Entry, detail: string) => {
    file.state = "notLoaded";
    file.detail = detail;
    delete file.loadedBytes;
  };
  const hubSends =
    input.company && instructions.hubSendsInCompany
      ? known(instructions.hubSendsInCompany)
      : undefined;
  if (hubSends) {
    // The provider reads none of these itself here, whatever the chat's access.
    for (const file of files) {
      if (file.state === "empty") continue;
      const sends =
        (file.state === "loaded" || file.state === "cut") &&
        file.level === "project" &&
        !personal.has(fileKey(file.path)) &&
        hubSends.includes(NodePath.basename(file.path));
      if (!sends) unread(file, `${profile.name} does not read this file in a company workspace.`);
      else if (await staysPut(file.path, projectRoot))
        file.detail = "The Hub sends this file with the chat's instructions.";
      else unread(file, "It links outside its folder, so the Hub does not send it.");
    }
  } else if (input.fullAccess === false && instructions.fullAccessOnly) {
    if (known(instructions.fullAccessOnly))
      for (const file of files)
        unread(file, `${profile.name} reads this file only when the chat has full access.`);
  }

  const checks: ChatInstructionCheck[] = [...remote];
  for (const file of files) {
    if (file.state === "cut" || file.state === "skipped")
      checks.push({
        kind: "overLimit",
        path: file.path,
        detail:
          file.state === "cut"
            ? `Only the first ${file.loadedBytes} of ${file.bytes} bytes are read.`
            : "Over the size limit, so it is not read.",
      });
    if (file.state === "notLoaded")
      checks.push({ kind: "notLoaded", path: file.path, detail: file.detail ?? "Not read." });
  }
  // A provider's own main file beside AGENTS.md, saying something else without importing it.
  const ownNames = new Set(
    builtInProfileData
      .filter((each) => known(each.instructions.agentsMd) !== "native")
      .flatMap((each) => known(each.instructions.project.names)?.names.slice(0, 1) ?? [])
      .filter((name) => name !== standard),
  );
  for (const folder of folders) {
    const shared = NodePath.join(folder, standard);
    const text = (await read(shared))?.text.trim();
    if (!text) continue;
    for (const name of ownNames) {
      const path = NodePath.join(folder, name);
      const own = !personal.has(fileKey(path)) && (await read(path));
      if (!own || !own.text.trim() || own.text.trim() === text) continue;
      const importsIt = importTargets(own.text).some(
        (target) => fileKey(NodePath.resolve(NodePath.dirname(path), target)) === fileKey(shared),
      );
      if (!importsIt)
        checks.push({ kind: "differ", path, detail: `It says something else than ${standard}.` });
    }
  }
  const ownFolders = builtInProfileData.flatMap((each) => {
    const folder = known(each.instructions.homeFolder);
    return folder
      ? [
          {
            name: each.name,
            needles: [`${folder.path}/`, ...(folder.env ? [`$${folder.env}`] : [])],
          },
        ]
      : [];
  });
  for (const file of files.filter(
    (each) => !bySetting.has(each) && NodePath.basename(each.path) === standard,
  ))
    for (const { line, text } of proseLines((await read(file.path))?.text ?? "")) {
      const named = ownFolders.find((each) => each.needles.some((needle) => text.includes(needle)));
      const detail = /^\s*@\S+\.md\b/.test(text)
        ? "An @ import, which only some providers follow."
        : named && `Names ${named.name}'s own folder.`;
      if (detail) checks.push({ kind: "providerOnlyText", path: file.path, line, detail });
    }

  let found = false;
  if (input.find) {
    for (const file of files) {
      if (bySetting.has(file) || (file.state !== "loaded" && file.state !== "cut")) continue;
      const text = (await read(file.path))?.text ?? "";
      const loaded =
        file.loadedBytes === undefined
          ? text
          : Buffer.from(text).toString("utf8", 0, file.loadedBytes);
      if (loaded.includes(input.find)) {
        found = true;
        break;
      }
    }
  }

  return {
    files,
    unknownLevels: resolved.unknownLevels,
    checks: checks.slice(0, maxChecks),
    found,
  };
}

function reportedFiles(sources: readonly string[], inspected: Iterable<string>) {
  const candidates = new Map(Array.from(inspected, (path) => [fileKey(path), path]));
  return sources.flatMap((source) => {
    const path = candidates.get(fileKey(NodePath.normalize(source)));
    return path === undefined ? [] : [path];
  });
}

/** Marks what the provider's size limit for a level cuts or leaves out. An unknown limit marks nothing. */
function applyLimit(
  profile: ProviderProfile,
  level: "user" | "project",
  files: Entry[],
  sessionLimit?: number,
) {
  const cap = profile.instructions.sizeCaps[level];
  const size = known(cap.limit);
  const limit =
    sessionLimit ??
    size?.amounts.find(({ unit, when }) => !when && (unit === "bytes" || unit === "characters"))
      ?.amount;
  const counts = known(cap.counts);
  const over = known(cap.over);
  if (limit === undefined || !counts || !over) return;
  let left = limit;
  for (const file of files) {
    if (file.state !== "loaded") continue;
    if (size?.onlyNames && !size.onlyNames.includes(NodePath.basename(file.path))) continue;
    const room = counts === "allFilesTogether" ? left : limit;
    if (counts === "allFilesTogether") left = Math.max(0, left - file.bytes);
    if (file.bytes <= room) continue;
    if (over === "keepsStart" && room > 0) {
      file.state = "cut";
      file.loadedBytes = room;
    } else file.state = "skipped";
  }
}
