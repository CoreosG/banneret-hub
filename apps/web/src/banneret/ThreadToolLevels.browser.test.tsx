import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { LevelsPanel } from "./ThreadToolLevels";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

it("edits one tool source and explains the CLI boundary", async () => {
  const change = vi.fn().mockResolvedValue([{ source: "banneret", level: "none" }]);
  function ToolAccess() {
    const [rows, setRows] = useState<NonNullable<Parameters<typeof LevelsPanel>[0]["rows"]>>([
      { source: "banneret", level: "read_write" },
    ]);
    return (
      <LevelsPanel
        rows={rows}
        readError={undefined}
        writable
        change={async (source, level) => setRows(await change(source, level))}
      />
    );
  }
  await using _view = await render(<ToolAccess />);
  const selector = page.getByRole("combobox", { name: "Workspace tools" });
  await expect.element(selector).toHaveValue("read_write");
  await selector.selectOptions("none");
  await expect.element(selector).toHaveValue("none");
  expect(change).toHaveBeenCalledWith("banneret", "none");
  await expect.element(page.getByText(/Shell and file access follow/)).toBeVisible();
});
