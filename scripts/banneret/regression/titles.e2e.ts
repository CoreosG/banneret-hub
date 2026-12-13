// oxlint-disable effecttsgo/node-builtin-import -- Installs a fake codex for title generation.
// Generated titles never show the folders a title was written in, and keep a leading label
// such as "UITEST X1" from the first message. The fake codex answers with exactly those names.
import * as NodePath from "node:path";

import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import { expect } from "e2e";

import { TITLE_WRITER } from "./agents.ts";
import { HUB_HOME, test, WEB } from "./hub.ts";
import { editSettings, noProjectId, startThread, threadTitle } from "./support.ts";

/** Folder-like words: hex runs, dated scratch names, temp and title folders. */
const FOLDERISH = /[0-9a-f]{6,}|\d{4}-\d{2}-\d{2}|t3code-|\btmp\b|scratch|workspace|\//i;

test("generated titles name no folders and keep the message's label", WEB, async ({ t3, app }) => {
  await t3.project("titles");
  const codex = writeFakeCli({
    directory: NodePath.join(HUB_HOME, "regression-agents"),
    name: "codex-titles",
    source: TITLE_WRITER,
  });
  const restore = await editSettings((settings) => {
    const instances = (settings.providerInstances ?? {}) as Record<string, unknown>;
    instances.codex = { driver: "codex", enabled: true, config: { binaryPath: codex } };
    settings.providerInstances = instances;
  });
  try {
    const noProject = await noProjectId(app.baseUrl ?? "");
    const title = async (message: string) => {
      const { threadId } = await startThread({
        project: noProject,
        message,
        provider: "devReplay",
        model: "multi-turn",
      });
      // The title arrives after the turn; "New thread" is the placeholder until then.
      let shown = "";
      await expect
        .poll(async () => {
          shown = await threadTitle(threadId);
          return shown;
        })
        .toMatch(/reply check/i);
      return shown;
    };

    const plain = await title("Please reply to this message.");
    expect(plain).not.toMatch(FOLDERISH);

    const labelled = await title("UITEST X1: reply with OK only.");
    expect(labelled).toMatch(/^UITEST X1\b/);
    expect(labelled).not.toMatch(FOLDERISH);
  } finally {
    await restore();
  }
});
