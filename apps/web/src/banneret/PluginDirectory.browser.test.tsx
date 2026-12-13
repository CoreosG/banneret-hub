import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { PluginDirectory } from "./PluginDirectory";
import "~/index.css";

it("offers setup help even without published listings", async () => {
  await using _view = await render(<PluginDirectory entries={[]} />);
  await page.getByText("Find a plugin").click();
  await expect.element(page.getByText(/No community plugins/)).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "Starter project" }))
    .toHaveAttribute("target", "_blank");
  await expect
    .element(page.getByRole("link", { name: "Latest community list" }))
    .toHaveAttribute("rel", "noreferrer");
});

it("filters third-party references by publisher and feature without opening them", async () => {
  await using _view = await render(
    <PluginDirectory
      entries={[
        {
          name: "Pulse",
          publisher: "Example team",
          description: "Service checks",
          repository: "https://example.test/pulse",
          version: "v1",
        },
        {
          name: "Queue",
          publisher: "Test group",
          description: "Track customer requests",
          installer: "https://example.test/setup",
          version: "v2",
        },
      ]}
    />,
  );
  await page.getByText("Find a plugin").click();
  const field = page.getByRole("textbox", { name: "Search community plugins" });
  await field.fill("TEAM");
  await expect.element(page.getByText("Pulse", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Queue", { exact: true })).not.toBeInTheDocument();
  await field.fill(" customer ");
  await expect
    .element(page.getByRole("link", { name: "Installer" }))
    .toHaveAttribute("href", "https://example.test/setup");
  await field.fill("missing");
  await expect.element(page.getByRole("status")).toBeVisible();
});
