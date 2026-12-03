// @effect-diagnostics nodeBuiltinImport:off -- Instruction comparisons use only fixed native paths.
import * as NodePath from "node:path";
import type { SetupSyncView } from "@t3tools/contracts";

import { safeText } from "./adapters.ts";
import { nativeFiles } from "./files.ts";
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
  const read = async (path: string, provider: Provider) => {
    if (!safeText(path) || secrets.has(path)) return undefined;
    try {
      const file = await reader.read(path);
      if (file && secrets.has(file.text)) {
        if (!skips.some((skip) => skip.provider === provider))
          skips.push({ provider, id: "instructions", reason: "secret" });
        return undefined;
      }
      return file === null ? null : safeText(file.text) ? file.text : undefined;
    } catch {
      return undefined;
    }
  };
  const canonical = await read(canonicalPath, "codex");
  const sources: ReadonlyArray<readonly [Provider, string]> = project
    ? [
        ["claudeCode", NodePath.join(project, "CLAUDE.md")],
        ["claudeCode", NodePath.join(project, ".claude", "CLAUDE.md")],
      ]
    : [
        ["claudeCode", NodePath.join(home, ".claude", "CLAUDE.md")],
        ["codex", NodePath.join(home, ".codex", "AGENTS.md")],
      ];
  for (const [provider, path] of sources) {
    const source = await read(path, provider);
    if (canonical === undefined) continue;
    if (!source?.trim() || source.trim() === canonical?.trim()) continue;
    if (source.trim() === `@${canonicalPath}`) continue;
    notices.push({
      provider,
      source: { path, text: source },
      canonical: { path: canonicalPath, text: canonical },
    });
  }
  return { notices, skips };
}
