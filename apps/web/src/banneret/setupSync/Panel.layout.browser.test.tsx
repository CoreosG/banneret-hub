import "../../index.css";
import type { SetupSyncView } from "@t3tools/contracts";
import { expect } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { expectClickable, expectUnclipped, forEachViewport } from "../test/viewports";
import { SetupSyncPanel } from "./Panel";

const before = {
  path: "/fixture/project/.agents/skills/a-deliberately-long-skill-name-for-wrapping/SKILL.md",
  text: "Check headings.",
};
const view: SetupSyncView = {
  enabled: true,
  supported: true,
  instructions: [],
  batchMinutes: 5,
  status: "attention",
  deadline: null,
  preview: {
    token: "fixture-preview",
    kind: "confirm",
    deadline: null,
    changes: [
      {
        id: "skill:review",
        provider: "codex",
        before,
        after: { ...before, text: "Check heading levels and cross-references." },
        approval: "confirm",
      },
    ],
  },
  conflicts: [],
  skips: [],
  hooks: [],
  outcomes: [],
  canUndo: false,
};

forEachViewport("agent setup sync preview fits", async (at) => {
  await using screen = await render(
    <main className="mx-auto max-w-[48rem] space-y-4 p-4">
      <SetupSyncPanel
        view={view}
        project="Field Notes"
        machine="Fixture machine"
        disabled={false}
        send={async () => view}
        fix={async () => true}
      />
    </main>,
  );
  await screen.getByRole("button", { name: "Sync details · Needs attention" }).click();
  await page.getByRole("button", { name: "Review changes" }).click();
  const dialog = page.getByRole("dialog", { name: "Review agent setup changes" });
  await expect.element(dialog.getByText(before.path)).toBeVisible();
  expectUnclipped(dialog.element(), "setup sync preview");
  expectClickable(dialog.getByRole("button", { name: "Apply changes" }).element(), "Apply changes");
  await at.screenshot();
});
