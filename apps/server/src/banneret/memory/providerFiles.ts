// oxlint-disable effecttsgo/node-builtin-import -- bounded, read-only access to provider memory files.
// Banneret Hub: the instruction and memory files Claude and Codex keep, split into rules with line
// numbers (docs/hub/map/memory.md#provider-files). Memory only reads them and never writes them.
import type { CodexInstructions } from "./modeLaunch.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
// By path: the server executable cannot load the validator the package's index brings.
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";

export type FileDriver = "claudeAgent" | "codex";
export const fileDrivers: readonly FileDriver[] = ["claudeAgent", "codex"];
export const isFileDriver = (driver: string | undefined): driver is FileDriver =>
  driver === "claudeAgent" || driver === "codex";

export interface ProviderFile {
  readonly driver: FileDriver;
  readonly path: string;
  /** What the person is shown, for example "CLAUDE.md" or "~/.codex/AGENTS.md". */
  readonly label: string;
  /** A project file belongs to the repository's notes; a home file is the person's own. */
  readonly where: "project" | "home";
  /** The provider's learned memory, off in Banneret-only mode. Instruction files are not. */
  readonly learned: boolean;
  /**
   * How much of the file the provider loads when a session starts. Absent for a file it only reads on
   * demand, which therefore never holds a note back.
   */
  readonly atStart?: { readonly bytes: number; readonly lines?: number | undefined };
  /** A topic file of Claude's memory is one note, not a list of rules. */
  readonly topic?: boolean;
}

const readLimit = 65536;

// How a provider's learned memory is named to the person.
const memoryNames: Record<FileDriver, string> = { claudeAgent: "Claude", codex: "Codex" };

const known = <T>(fact: { value: T } | { unknown: string } | undefined) =>
  fact && "value" in fact ? fact.value : undefined;

const profileOf = (driver: string) => builtInProfileData.find(({ id }) => id === driver);

/**
 * What a provider loads of an instruction file: up to its profile's size limit for that level, and
 * never more than the Hub reads.
 */
function instructionsAtStart(driver: FileDriver, level: "user" | "project") {
  const { limit } = profileOf(driver)!.instructions.sizeCaps[level];
  const cap =
    "value" in limit
      ? limit.value?.amounts.find(({ unit, when }) => unit === "bytes" && !when)
      : undefined;
  return { bytes: Math.min(cap?.amount ?? readLimit, readLimit) };
}

const samePath = (a: string, b: string) =>
  NodePath.sep === "\\" ? a.toLowerCase() === b.toLowerCase() : a === b;

/**
 * A folder the person chose, a project or a provider's home, with its symlinks resolved. It may be
 * reached through one (macOS `/tmp`, a home linked from dotfiles); nothing below it may be one.
 */
export const realFolder = (folder: string) =>
  NodeFSP.realpath(folder).catch(() => NodePath.resolve(folder));

/** A regular file reached through no symlink, or nothing. */
async function openPlain(path: string) {
  if (!samePath(await NodeFSP.realpath(path).catch(() => ""), path)) return null;
  const file = await NodeFSP.open(
    path,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  ).catch(() => null);
  if (!file) return null;
  if ((await file.stat()).isFile()) return file;
  await file.close();
  return null;
}

const exists = async (path: string, requireContent: boolean) => {
  const file = await openPlain(path);
  if (!file) return false;
  try {
    if (!requireContent) return true;
    const { size } = await file.stat();
    // A blank prefix cannot prove that a longer file is empty. Avoid matching the fallback.
    if (size > readLimit) return true;
    if (size === 0) return false;
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await file.read(buffer, 0, size, 0);
    return bytesRead < size || !!buffer.toString("utf8").trim();
  } finally {
    await file.close();
  }
};

export const digestOf = (text: string) =>
  NodeCrypto.createHash("sha256").update(text).digest("hex");

/** The first 64 KiB of the file and its digest; undefined when it is not a plain file. */
export async function readProviderFile(path: string) {
  const file = await openPlain(path);
  if (!file) return undefined;
  try {
    const buffer = Buffer.alloc(readLimit);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const content = buffer.toString("utf8", 0, bytesRead);
    return { content, digest: digestOf(content) };
  } finally {
    await file.close();
  }
}

// A source list is evidence of loading, never permission to read another path.
// An earlier project file outside this scope consumed an unknown share of the cap.
export function launchLimit(
  file: ProviderFile,
  files: readonly ProviderFile[],
  instructions?: CodexInstructions,
) {
  if (!instructions || file.driver !== "codex" || file.learned || !file.atStart)
    return file.atStart;
  const { sources, bytes } = instructions;
  if (sources) {
    const at = sources.findIndex((path) => samePath(path, file.path));
    if (at < 0) return undefined;
    if (file.where === "project" && at > 0) {
      const home = files.find(
        (other) => other.driver === "codex" && !other.learned && other.where === "home",
      );
      if (at !== 1 || !home || !samePath(sources[0]!, home.path)) return undefined;
    }
  }
  if (file.where !== "project" || bytes === undefined) return file.atStart;
  return bytes === 0 ? undefined : { bytes: Math.min(bytes, readLimit) };
}

/** Only the part of the file the provider loads at start, cut at a whole line. */
export function loadedPart(content: string, atStart: NonNullable<ProviderFile["atStart"]>) {
  let part = content;
  const bytes = Buffer.from(content);
  if (bytes.length > atStart.bytes) {
    part = bytes.toString("utf8", 0, atStart.bytes);
    part = part.slice(0, part.lastIndexOf("\n") + 1);
  }
  return atStart.lines ? part.split("\n").slice(0, atStart.lines).join("\n") : part;
}

/**
 * The learned memory files a provider's profile names, under the home folder that provider is using.
 * A profile that names no location for its memory has none. A file kept for each project needs one.
 */
export function memoryFiles(driver: string, home: string, project: string | undefined) {
  const profile = profileOf(driver);
  const homeFolder = profile && known(profile.instructions.homeFolder);
  if (!profile || !homeFolder || !known(profile.memory.location)) return [];
  // The profile writes the home folder as its usual path or as the variable that moves it.
  const prefixes = [`${homeFolder.path}/`, `$${homeFolder.env}/`];
  return (known(profile.memory.files) ?? []).flatMap((file) => {
    const prefix = prefixes.find((each) => file.path.startsWith(each));
    const perProject = file.path.includes("<project>");
    if (!prefix || (perProject && !project)) return [];
    // The provider names a project's folder after the path it runs in.
    const path = NodePath.join(
      home,
      file.path
        .slice(prefix.length)
        .replace("<project>", project?.replace(/[^a-zA-Z0-9]/g, "-") ?? ""),
    );
    return [{ ...file, path, folder: NodePath.dirname(path), perProject }];
  });
}

/**
 * The files each provider has for a project, those that exist, at the places its profile names. A home
 * left undefined is one the Hub could not resolve, so nothing is read from it.
 */
export async function providerFiles(input: {
  readonly root: string | undefined;
  readonly claudeHome: string | undefined;
  readonly codexHome: string | undefined;
  /** Codex keeps its memories in the account's own home when one is set; null reads none. */
  readonly codexMemoryHome?: string | null | undefined;
}): Promise<ProviderFile[]> {
  const [root, claudeHome, codexHome, codexMemoryHome] = await Promise.all(
    [input.root, input.claudeHome, input.codexHome, input.codexMemoryHome].map((folder) =>
      folder ? realFolder(folder) : undefined,
    ),
  );
  const found: ProviderFile[] = [];
  const add = async (file: ProviderFile, requireContent = false) => {
    if (!(await exists(file.path, requireContent))) return false;
    found.push(file);
    return true;
  };

  /** One folder's instruction files: all of them, or only the first that is there. */
  const addInstructions = async (driver: FileDriver, folder: string, where: "project" | "home") => {
    const { instructions } = profileOf(driver)!;
    const rule = where === "project" ? known(instructions.project.names) : known(instructions.user);
    const homeName = known(instructions.homeFolder)?.path;
    for (const name of rule?.names ?? []) {
      const added = await add(
        {
          driver,
          path: NodePath.join(folder, name),
          label: where === "project" ? name : `${homeName}/${name}`,
          where,
          learned: false,
          atStart: instructionsAtStart(driver, where === "project" ? "project" : "user"),
        },
        rule?.take === "firstNonEmpty",
      );
      if (added && rule?.take !== "all") break;
    }
  };

  const addMemory = async (driver: FileDriver, home: string) => {
    const files = memoryFiles(driver, home, root);
    for (const file of files) {
      const addNamed = (name: string, rest: Pick<ProviderFile, "atStart" | "topic">) =>
        add({
          driver,
          path: NodePath.join(file.folder, name),
          label: `${memoryNames[driver]} ${NodePath.basename(file.folder)}/${name}`,
          where: file.perProject ? "project" : "home",
          learned: true,
          ...rest,
        });
      const beside = files.filter((each) => each.folder === file.folder);
      if (NodePath.basename(file.path) === "*.md") {
        const listed = samePath(await NodeFSP.realpath(file.folder).catch(() => ""), file.folder)
          ? await NodeFSP.readdir(file.folder).catch(() => [])
          : [];
        for (const name of listed
          .filter((name) => name.endsWith(".md"))
          .sort()
          .slice(0, 64)) {
          const named = beside.find((each) => NodePath.basename(each.path) === name);
          await addNamed(
            name,
            named ? (named.atStart ? { atStart: named.atStart } : {}) : { topic: true },
          );
        }
      } else if (!beside.some((each) => NodePath.basename(each.path) === "*.md")) {
        // Where every file of a folder is listed, a named one was added with the rest.
        await addNamed(NodePath.basename(file.path), file.atStart ? { atStart: file.atStart } : {});
      }
    }
  };

  if (root) for (const driver of fileDrivers) await addInstructions(driver, root, "project");
  const homes = {
    claudeAgent: { own: claudeHome, memory: claudeHome },
    codex: {
      own: codexHome,
      memory: input.codexMemoryHome === null ? undefined : (codexMemoryHome ?? codexHome),
    },
  };
  for (const driver of fileDrivers) {
    const { own, memory } = homes[driver];
    if (!own) continue;
    await addInstructions(driver, own, "home");
    if (memory) await addMemory(driver, memory);
  }
  return found;
}

export interface RuleEntry {
  /** 1-based line the rule starts on. */
  readonly line: number;
  readonly text: string;
}

const listItem = /^(?:[-*+]|\d+[.)])\s+/;

/**
 * A file's rules: each top-level list item with what is indented under it, and each paragraph.
 * Frontmatter, headings, code blocks, comments and `@file` includes are not rules.
 */
export function ruleEntries(content: string, topic = false): RuleEntry[] {
  const lines = content.replace(/^﻿/, "").split(/\r?\n/);
  let start = 0;
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) start = end + 1;
  }
  if (topic) {
    const body = lines.slice(start);
    const first = body.findIndex((line) => line.trim());
    return first < 0 ? [] : [{ line: start + first + 1, text: body.join("\n").trim() }];
  }
  const entries: RuleEntry[] = [];
  let open: { line: number; lines: string[] } | undefined;
  let fence = false;
  const close = () => {
    const text = open?.lines.join("\n").trim();
    if (open && text && !text.startsWith("@")) entries.push({ line: open.line, text });
    open = undefined;
  };
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*(?:```|~~~)/.test(line)) {
      fence = !fence;
      close();
    } else if (fence) continue;
    else if (!line.trim() || /^#{1,6}\s|^(?:---|\*\*\*|___)\s*$|^\s*<!--.*-->\s*$/.test(line))
      close();
    else if (listItem.test(line)) {
      close();
      open = { line: i + 1, lines: [line.replace(listItem, "")] };
    } else if (open) open.lines.push(line.trimEnd());
    else open = { line: i + 1, lines: [line.trim()] };
  }
  close();
  return entries;
}

/** A rule's words, without the Markdown around them, so the same rule written twice compares equal. */
const plainWords = (text: string) =>
  text
    .toLowerCase()
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!;:]+$/, "");

/**
 * The line a note is on when the file says it word for word: the note as one rule, or every rule in
 * it. A note with a code block is compared whole, since a file's code blocks are not rules.
 */
export function exactLine(note: string, entries: ReadonlyArray<RuleEntry>): number | undefined {
  const lines = new Map<string, number>();
  for (const entry of entries) {
    const words = plainWords(entry.text);
    if (words && !lines.has(words)) lines.set(words, entry.line);
  }
  const whole = lines.get(plainWords(note));
  if (whole !== undefined) return whole;
  if (/```|~~~/.test(note)) return undefined;
  const pieces = ruleEntries(note).map((entry) => lines.get(plainWords(entry.text)));
  return pieces.length && pieces.every((line) => line !== undefined) ? pieces[0] : undefined;
}
