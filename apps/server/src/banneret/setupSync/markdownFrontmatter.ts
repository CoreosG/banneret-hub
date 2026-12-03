import { parseDocument } from "yaml";
import type { SecretScanner } from "../safety/secretScan.ts";

const portable = new Set([
  "name",
  "description",
  "argument-hint",
  "license",
  "compatibility",
  "metadata",
  "disable-model-invocation",
  "user-invocable",
  "when_to_use",
]);
const sensitive = new Set(["hooks", "allowed-tools", "context", "agent", "model", "shell"]);

function readHeader(text: string | null, secrets: Pick<SecretScanner, "has">) {
  const opening = text?.match(/^\uFEFF?[ \t]*---[ \t]*\r?\n/);
  if (!opening || text === null) return null;
  const body = text.slice(opening[0].length);
  const closing = /^---[ \t]*\r?$/m.exec(body);
  if (!closing) throw new Error("unsupported");
  const document = parseDocument(body.slice(0, closing.index), {
    schema: "core",
    uniqueKeys: true,
  });
  if (document.errors.length || document.warnings.length) throw new Error("unsupported");
  const fields: unknown = document.toJS({ maxAliasCount: 0 }) ?? {};
  if (secrets.has(fields)) throw new Error("secret");
  if (typeof fields !== "object" || Array.isArray(fields)) throw new Error("unsupported");
  return {
    fields: fields as Record<string, unknown>,
    body: body.slice(closing.index + closing[0].length).replace(/^\n/, ""),
  };
}

function frontmatter(text: string | null, secrets: Pick<SecretScanner, "has">) {
  const fields = readHeader(text, secrets)?.fields ?? {};
  const keys = Object.keys(fields);
  if (keys.some((key) => !portable.has(key) && !sensitive.has(key))) throw new Error("unsupported");
  return fields;
}

export function cursorRuleInstructions(text: string, secrets: Pick<SecretScanner, "has">) {
  const rule = readHeader(text, secrets);
  if (
    !rule ||
    rule.fields.alwaysApply !== true ||
    Object.keys(rule.fields).some((key) => !["alwaysApply", "description", "globs"].includes(key))
  )
    return null;
  const { globs } = rule.fields;
  return globs == null || globs === "" || (Array.isArray(globs) && globs.length === 0)
    ? rule.body
    : null;
}

// All writable Markdown paths have already been scoped to provider directories.
export function markdownFrontmatter(
  path: string,
  text: string | null,
  secrets: Pick<SecretScanner, "has">,
) {
  return (
    /\.md$/i.test(path) && Object.keys(frontmatter(text, secrets)).some((key) => sensitive.has(key))
  );
}

const cursorSkillFields = new Set(["name", "description", "license", "compatibility", "metadata"]);

export function validateCursorMarkdown(
  text: string | null,
  secrets: Pick<SecretScanner, "has">,
  skill?: string,
) {
  if (text === null) return;
  const fields = frontmatter(text, secrets);
  if (
    skill === undefined
      ? Object.keys(fields).length > 0
      : fields.name !== skill ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill) ||
        skill.length > 64 ||
        typeof fields.description !== "string" ||
        !fields.description.trim() ||
        Object.keys(fields).some((key) => !cursorSkillFields.has(key))
  )
    throw new Error("unsupported");
}

export function classifyWrite(
  path: string,
  before: string | null,
  after: string | null,
  secrets: Pick<SecretScanner, "has">,
  approval: "automatic" | "confirm" | "hook",
  executableUndo = false,
) {
  const prior = markdownFrontmatter(path, before, secrets);
  const next = markdownFrontmatter(path, after, secrets);
  return executableUndo || (after !== null && (prior || next)) ? "hook" : approval;
}
