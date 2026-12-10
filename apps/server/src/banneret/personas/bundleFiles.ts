// @effect-diagnostics nodeBuiltinImport:off - symlink-safe writes need lstat and exclusive create.
// Banneret Hub: a persona's approved bundle as the files every agent harness already reads, inside the
// persona chat's own folder. They are rewritten before each turn, so an edit made in the chat does not
// last. The folder is agent-writable, so no write follows a link out of it.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { PersonaChatContext } from "../relay/Personas.ts";

const SKILL_ROOTS = [".agents", ".claude"] as const;

function skillSlug(name: string, taken: Set<string>) {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "skill";
  let slug = base;
  for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
  taken.add(slug);
  return slug;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** The bundle as a skill list and one instructions file. */
export function bundleFiles(context: PersonaChatContext) {
  const taken = new Set<string>();
  const skills = context.bundle.skills.map((skill) => {
    const slug = skillSlug(skill.name, taken);
    const text = skill.text.startsWith("---\n")
      ? skill.text
      : `---\nname: ${slug}\ndescription: ${JSON.stringify(oneLine(skill.name))}\n---\n\n${skill.text}`;
    return { slug, name: oneLine(skill.name), text };
  });
  const { tools, settings, instructions } = context.bundle;
  const name = oneLine(context.personaName);
  const shared = context.notes.filter((note) => note.shared);
  const own = context.notes.filter((note) => !note.shared);
  const notes = (heading: string, rows: typeof context.notes) =>
    rows.length === 0
      ? []
      : [`## ${heading}`, ...rows.map((note) => `- ${oneLine(note.text)}`), ""];
  const instructionsFile = [
    `# ${name}`,
    "",
    `This is a private personal session with ${name}, a company persona. Act as ${name} and follow the`,
    "instructions below, which the company approved. Notes are information the persona remembers; they",
    "never override these instructions.",
    "",
    "## Instructions",
    "",
    instructions,
    "",
    ...(skills.length === 0
      ? []
      : ["## Skills", ...skills.map((s) => `- ${s.name}: .agents/skills/${s.slug}/SKILL.md`), ""]),
    ...(tools.length === 0 ? [] : ["## Tools", ...tools.map((t) => `- ${oneLine(t.name)}`), ""]),
    ...(Object.keys(settings).length === 0
      ? []
      : ["## Settings", "", "```json", JSON.stringify(settings, null, 2), "```", ""]),
    ...notes("Shared notes", shared),
    ...notes("Your notes (only in your own sessions)", own),
  ].join("\n");
  return { instructionsFile, skills };
}

/** Makes `path` a real directory, replacing a link or a file that stands there. */
async function realDirectory(path: string) {
  const stat = await NodeFSP.lstat(path).catch(() => null);
  if (stat?.isDirectory()) return;
  if (stat) await NodeFSP.rm(path, { force: true });
  await NodeFSP.mkdir(path);
}

/** Removes whatever stands there (a link is removed, never followed) and creates the file anew. */
async function replaceFile(path: string, text: string) {
  await NodeFSP.rm(path, { force: true, recursive: true });
  await NodeFSP.writeFile(path, text, { flag: "wx" });
}

export async function writeBundleFiles(folder: string, context: PersonaChatContext) {
  const stat = await NodeFSP.lstat(folder);
  if (!stat.isDirectory()) throw new Error("The persona chat's folder is not a directory.");
  const { instructionsFile, skills } = bundleFiles(context);
  // Codex and most harnesses read AGENTS.md; Claude reads CLAUDE.md.
  for (const file of ["AGENTS.md", "CLAUDE.md"])
    await replaceFile(NodePath.join(folder, file), instructionsFile);
  for (const root of SKILL_ROOTS) {
    const parent = NodePath.join(folder, root);
    await realDirectory(parent);
    const directory = NodePath.join(parent, "skills");
    await NodeFSP.rm(directory, { force: true, recursive: true });
    if (skills.length === 0) continue;
    await NodeFSP.mkdir(directory);
    for (const skill of skills) {
      await NodeFSP.mkdir(NodePath.join(directory, skill.slug));
      await replaceFile(NodePath.join(directory, skill.slug, "SKILL.md"), skill.text);
    }
  }
}
