import * as Schema from "effect/Schema";
import { parse, stringify } from "yaml";
import { builtInSecrets, type SecretScanner } from "../safety/secretScan.ts";
import type { Proposal } from "./store.ts";

class MemoryFileError extends Schema.TaggedError<
  MemoryFileError,
  { readonly brand: unique symbol }
>()("MemoryFileError", { message: Schema.String }) {}
export const isMemoryFileError = Schema.is(MemoryFileError);
/** A refusal whose words reach the person as they are. */
export const memoryRefusal = (message: string) => new MemoryFileError({ message });

export type MemoryScan = (value: string) => void;

export const makeMemoryScan =
  (scanner: SecretScanner): MemoryScan =>
  (value) => {
    if (scanner.has(value))
      throw new MemoryFileError({
        message: "Refused: this note appears to contain a token, password or private key.",
      });
  };
export const scanMemory = makeMemoryScan(builtInSecrets);
export const memoryScanUnavailable: MemoryScan = () => {
  throw new MemoryFileError({
    message: "Could not check the note for secrets. Try again when the relay is available.",
  });
};

export function safeMemoryPayload(payload: string | object, scan: MemoryScan) {
  const scanValues = (value: unknown): void => {
    if (typeof value === "string") scan(value);
    else if (value && typeof value === "object") Object.values(value).forEach(scanValues);
  };
  try {
    if (typeof payload !== "string") scan(JSON.stringify(payload));
    scanValues(payload);
    return true;
  } catch (error) {
    if (!isMemoryFileError(error)) throw error;
    return false;
  }
}

export function formatNote(row: Record<string, unknown>) {
  const {
    key,
    kind,
    scope,
    source,
    createdAt,
    confirmedAt,
    lastUsedAt,
    useCount,
    pinned,
    disputedAt,
    disputeReason,
    trust,
    text,
    pathGlobs,
    providers,
    file,
  } = row;
  const header = stringify({
    name: key,
    description: String(text).split("\n")[0]?.slice(0, 160),
    type: kind,
    key,
    kind,
    scope,
    source,
    created: createdAt,
    confirmedAt,
    lastUsedAt,
    useCount,
    pinned,
    disputedAt,
    disputeReason,
    trust,
    pathGlobs,
    providers,
    file,
  });
  return `---\n${header}---\n${text}\n`;
}

export function parseNote(filename: string, content: string, scan = scanMemory) {
  if (!/^[^/\\\x00-\x1f]+\.md$/i.test(filename))
    throw new MemoryFileError({ message: "Choose a Markdown file." });
  scan(filename);
  scan(content);
  const normalized = content.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  const match = /^---\n([\s\S]*?)^---[ \t]*(?:\n|$)/m.exec(normalized);
  let meta: Record<string, unknown> = {};
  if (normalized.startsWith("---\n")) {
    if (!match || match.index !== 0)
      throw new MemoryFileError({ message: "Incomplete frontmatter." });
    try {
      const value: unknown = parse(match[1]!, { maxAliasCount: 0 });
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      meta = value as Record<string, unknown>;
    } catch {
      throw new MemoryFileError({ message: "Invalid note frontmatter." });
    }
  }
  const text = normalized
    .slice(normalized.startsWith("---\n") ? match![0].length : 0)
    .replace(/\n$/, "");
  const slug = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 96)
      .replace(/^-|-$/g, "");
  const key = meta.key ?? slug(typeof meta.name === "string" ? meta.name : filename.slice(0, -3));
  const kind = meta.kind ?? meta.type ?? "project";
  if (
    typeof key !== "string" ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key) ||
    key.length > 96 ||
    !text.trim() ||
    text.length > 4096
  )
    throw new MemoryFileError({
      message: "A note needs a valid key and 1 to 4096 characters of text.",
    });
  if (
    kind !== "project" &&
    kind !== "reference" &&
    kind !== "feedback" &&
    kind !== "user" &&
    kind !== "skill"
  )
    throw new MemoryFileError({ message: "Unknown note type." });
  const note: Proposal = {
    key,
    text,
    kind,
    scope:
      meta.scope === "personal" ? "personal" : meta.scope === "workspace" ? "workspace" : "project",
    source: typeof meta.source === "string" ? meta.source.slice(0, 512) : filename,
    why: "Imported from " + filename,
    ...(Array.isArray(meta.pathGlobs) && meta.pathGlobs.every((glob) => typeof glob === "string")
      ? { pathGlobs: meta.pathGlobs }
      : {}),
    ...(Array.isArray(meta.providers) &&
    meta.providers.every((provider) => typeof provider === "string")
      ? { providers: meta.providers }
      : {}),
    ...(typeof meta.file === "string" ? { file: meta.file } : {}),
  };
  return { note, meta };
}

export function parseImport(name: string, content: string, scan = scanMemory) {
  if (!/^(?:AGENTS|CLAUDE|MEMORY|memory_summary)\.md$/i.test(name) || content.length <= 4096)
    return [parseNote(name, content, scan).note];
  scan(name);
  scan(content);
  const parts: Proposal[] = [];
  let rest = content.replaceAll("\r\n", "\n");
  while (rest.length) {
    let end = Math.min(4096, rest.length);
    if (end < rest.length) {
      const newline = rest.lastIndexOf("\n", end - 1);
      if (newline >= 0) end = newline + 1;
      else if (/[\uD800-\uDBFF]/.test(rest[end - 1]!)) end--;
    }
    const part = rest.slice(0, end);
    rest = rest.slice(end);
    if (part.trim()) {
      const stem = name.slice(0, -3).toLowerCase().replaceAll("_", "-");
      parts.push({
        key: stem + "-" + (parts.length + 1),
        kind: "project",
        scope: "project",
        source: name,
        why: "Imported from " + name,
        text: part,
      });
    }
  }
  if (!parts.length) throw new MemoryFileError({ message: "The rules file is empty." });
  return parts;
}
