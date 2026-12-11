// @effect-diagnostics nodeBuiltinImport:off -- Instruction comparisons use only fixed native paths.
import * as NodePath from "node:path";
import type { SetupSyncView } from "@t3tools/contracts";

import { safeText } from "./adapters.ts";
import { nativeFiles } from "./files.ts";
import { cursorRuleInstructions } from "./markdownFrontmatter.ts";
import { requireUniformLineEndings } from "./textStyle.ts";
import type { SecretScanner } from "../safety/secretScan.ts";
import type { Provider } from "./model.ts";

export async function instructionNotices(
  home: string,
  project: string | null,
  platform: NodeJS.Platform,
  secrets: Pick<SecretScanner, "has">,
) {
  const root = project ?? home;
  const canonicalPath = NodePath.join(root, "AGENTS.md");
  // This read-only comparison can include tracked instruction files.
  const reader = nativeFiles(null, platform);
  const skips: SetupSyncView["skips"][number][] = [];
  const notices: SetupSyncView["instructions"][number][] = [];
  const skip = (
    provider: Provider,
    id: string,
    reason: SetupSyncView["skips"][number]["reason"],
    detail?: string,
  ) => {
    if (!skips.some((item) => item.provider === provider && item.id === id))
      skips.push({ provider, id, reason, ...(detail ? { detail } : {}) });
  };
  const read = async (path: string, provider: Provider, id = "instructions") => {
    if (!safeText(path) || secrets.has(path)) return undefined;
    try {
      const file = await reader.read(path);
      if (file && (secrets.has(file.text) || !safeText(file.text))) {
        skip(provider, id, "secret");
        return undefined;
      }
      requireUniformLineEndings(file?.text ?? null);
      return file?.text ?? null;
    } catch (error) {
      const reason = (error as Error).message;
      if (reason === "mixedLineEndings" || (provider === "cursor" && reason === "protected"))
        skip(provider, id, reason);
      return undefined;
    }
  };
  const canonical = await read(canonicalPath, "codex");
  const sources: ReadonlyArray<readonly [Provider, string]> = project
    ? [
        ["claudeCode", NodePath.join(project, "CLAUDE.md")],
        ["claudeCode", NodePath.join(project, ".claude", "CLAUDE.md")],
        ["cursor", NodePath.join(project, ".cursorrules")],
      ]
    : [
        ["claudeCode", NodePath.join(home, ".claude", "CLAUDE.md")],
        ["codex", NodePath.join(home, ".codex", "AGENTS.md")],
      ];
  for (const [provider, path] of sources) {
    const source = await read(path, provider);
    if (canonical === undefined) continue;
    if (!source?.trim() || source.trim() === canonical?.trim()) continue;
    // An import may spell a Windows path with either separator.
    const imported = /^@(.+)$/.exec(source.trim())?.[1];
    if (imported && NodePath.normalize(imported) === canonicalPath) continue;
    notices.push({
      provider,
      source: { path, text: source },
      canonical: { path: canonicalPath, text: canonical },
    });
  }
  // Cursor project rules preserve their native scope. Only always-applied text is comparable with AGENTS.md.
  const rules = NodePath.join(root, ".cursor", "rules");
  let remaining = 128;
  async function readRules(folder: string, depth: number) {
    if (depth > 4) throw new Error("unsupported");
    const entries = await reader.list(folder);
    remaining -= entries.length;
    if (remaining < 0) throw new Error("unsupported");
    for (const name of entries) {
      const path = NodePath.join(folder, name);
      if (!safeText(path) || secrets.has(path)) continue;
      if (/\.mdc?$/.test(name)) {
        const id = `rule:${NodePath.relative(rules, path)}`;
        const text = await read(path, "cursor", id);
        if (!text?.trim()) continue;
        let rule: string | null;
        try {
          rule = cursorRuleInstructions(text, secrets);
        } catch (error) {
          skip("cursor", id, (error as Error).message === "secret" ? "secret" : "unsupported");
          continue;
        }
        if (!project || depth || !rule) {
          skip(
            "cursor",
            id,
            "unsupported",
            "Cursor rule scope or activation cannot be represented in shared instructions.",
          );
        } else if (canonical !== undefined && rule.trim() !== canonical?.trim()) {
          notices.push({
            provider: "cursor",
            source: { path, text: rule },
            canonical: { path: canonicalPath, text: canonical },
          });
        }
      } else if (!NodePath.extname(name)) {
        try {
          await readRules(path, depth + 1);
        } catch {
          skip(
            "cursor",
            "rules",
            "unsupported",
            "A Cursor rule directory could not be read safely.",
          );
        }
      }
    }
  }
  try {
    await readRules(rules, 0);
  } catch (error) {
    skip("cursor", "rules", (error as Error).message === "protected" ? "protected" : "unsupported");
  }
  return { notices, skips };
}
