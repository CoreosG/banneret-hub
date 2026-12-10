// @effect-diagnostics nodeBuiltinImport:off - bounded, read-only access to provider memory files.
// Banneret Hub: the instruction and memory files Claude and Codex keep, split into rules with line
// numbers (docs/hub/map/memory.md#provider-files). Memory only reads them and never writes them.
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
  readonly atStart?: { readonly bytes: number; readonly lines?: number };
  /** A topic file of Claude's memory is one note, not a list of rules. */
  readonly topic?: boolean;
}

const readLimit = 65536;

/**
 * What a provider loads of an instruction file: up to its profile's size limit for that level, and
 * never more than the Hub reads.
 */
function instructionsAtStart(driver: FileDriver, level: "user" | "project") {
  const profile = builtInProfileData.find(({ id }) => id === driver)!;
  const { limit } = profile.instructions.sizeCaps[level];
  const cap =
    "value" in limit
      ? limit.value?.amounts.find(({ unit, when }) => unit === "bytes" && !when)
      : undefined;
  return { bytes: Math.min(cap?.amount ?? readLimit, readLimit) };
}

// Claude loads the first 200 lines of its memory index.
const claudeIndex = { bytes: 25000, lines: 200 };
const codexSummary = { bytes: 20000 };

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

const exists = async (path: string) => {
  const file = await openPlain(path);
  await file?.close();
  return !!file;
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
 * The files each provider has for a project, those that exist. A home left undefined is one the Hub
 * could not resolve, so nothing is read from it.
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
  const add = async (file: ProviderFile) => {
    if (!(await exists(file.path))) return false;
    found.push(file);
    return true;
  };
  if (root) {
    for (const name of ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"])
      await add({
        driver: "claudeAgent",
        path: NodePath.join(root, name),
        label: name,
        where: "project",
        learned: false,
        atStart: instructionsAtStart("claudeAgent", "project"),
      });
    // In one folder Codex reads the override instead of AGENTS.md.
    for (const name of ["AGENTS.override.md", "AGENTS.md"])
      if (
        await add({
          driver: "codex",
          path: NodePath.join(root, name),
          label: name,
          where: "project",
          learned: false,
          atStart: instructionsAtStart("codex", "project"),
        })
      )
        break;
  }
  if (claudeHome) {
    await add({
      driver: "claudeAgent",
      path: NodePath.join(claudeHome, "CLAUDE.md"),
      label: "~/.claude/CLAUDE.md",
      where: "home",
      learned: false,
      atStart: instructionsAtStart("claudeAgent", "user"),
    });
    if (root) {
      const memory = NodePath.join(
        claudeHome,
        "projects",
        root.replace(/[^a-zA-Z0-9]/g, "-"),
        "memory",
      );
      const names = samePath(await NodeFSP.realpath(memory).catch(() => ""), memory)
        ? (await NodeFSP.readdir(memory).catch(() => []))
            .filter((name) => name.endsWith(".md"))
            .sort()
            .slice(0, 64)
        : [];
      for (const name of names)
        await add({
          driver: "claudeAgent",
          path: NodePath.join(memory, name),
          label: `Claude memory/${name}`,
          where: "project",
          learned: true,
          ...(name === "MEMORY.md" ? { atStart: claudeIndex } : { topic: true }),
        });
    }
  }
  if (codexHome) {
    for (const name of ["AGENTS.override.md", "AGENTS.md"])
      if (
        await add({
          driver: "codex",
          path: NodePath.join(codexHome, name),
          label: `~/.codex/${name}`,
          where: "home",
          learned: false,
          atStart: instructionsAtStart("codex", "user"),
        })
      )
        break;
    const memories =
      input.codexMemoryHome === null
        ? undefined
        : NodePath.join(codexMemoryHome ?? codexHome, "memories");
    for (const [name, atStart] of [
      ["memory_summary.md", codexSummary],
      ["MEMORY.md", undefined],
    ] as const) {
      if (!memories) break;
      await add({
        driver: "codex",
        path: NodePath.join(memories, name),
        label: `Codex memories/${name}`,
        where: "home",
        learned: true,
        ...(atStart ? { atStart } : {}),
      });
    }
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
