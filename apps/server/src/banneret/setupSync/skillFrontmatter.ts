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

export function skillFrontmatter(text: string | null, secrets: Pick<SecretScanner, "has">) {
  const opening = text?.match(/^\uFEFF?[ \t]*---[ \t]*\r?\n/);
  if (!opening || text === null) return false;
  const body = text.slice(opening[0].length);
  const closing = /^---[ \t]*\r?$/m.exec(body);
  if (!closing) throw new Error("unsupported");
  const document = parseDocument(body.slice(0, closing.index), {
    schema: "core",
    uniqueKeys: true,
  });
  if (document.errors.length || document.warnings.length) throw new Error("unsupported");
  const fields: unknown = document.toJS({ maxAliasCount: 0 });
  if (secrets.has(fields)) throw new Error("secret");
  if (fields === null) return false;
  if (typeof fields !== "object" || Array.isArray(fields)) throw new Error("unsupported");
  const keys = Object.keys(fields);
  if (keys.some((key) => !portable.has(key) && !sensitive.has(key))) throw new Error("unsupported");
  return keys.some((key) => sensitive.has(key));
}
