import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { ProviderNotice } from "./OwnedElsewhere";
import "~/index.css";

const url = "https://tracker.example.test/work";
const owner = { owner: "external", source: "selected", prefix: "", title: "Desk" } as const;
const entry = {
  id: "desk",
  title: "Desk",
  mcp: { sourceId: "selected", contractVersion: 1 },
  view: { url },
};
const feed = {
  joined: true,
  live: true,
  unreachable: false,
  elsewhere: { tasks: owner },
  workspacePlugins: [
    {
      ...entry,
      id: "other",
      mcp: { ...entry.mcp, sourceId: "other" },
      view: { url: "https://other.example.test" },
    },
    entry,
  ],
};
const button = page.getByRole("button", { name: "Open Desk" });
it.each(["tasks", "chat"] as const)(
  "offers the selected %s view once on click",
  async (capability) => {
    const open = vi.fn();
    await using _view = await render(
      <ProviderNotice
        company="Example"
        capability={capability}
        feed={{ ...feed, elsewhere: { [capability]: owner } }}
        open={open}
        error={false}
      />,
    );
    await expect.element(page.getByText("tracker.example.test")).toBeVisible();
    expect(open).not.toHaveBeenCalled();
    await button.click();
    expect(open.mock.calls).toEqual([["desk", url]]);
  },
);
it("does not open off, mismatched, tools-only, view-only or invalid destinations", async () => {
  const open = vi.fn();
  const props = { company: "Example", capability: "tasks" as const, error: false, open };
  await using screen = await render(<ProviderNotice {...props} feed={feed} />);
  for (const change of [
    { elsewhere: { tasks: { owner: "off" as const } } },
    { workspacePlugins: feed.workspacePlugins.slice(0, 1) },
    { workspacePlugins: [{ id: "task", title: "Desk", mcp: entry.mcp }] },
    { workspacePlugins: [{ id: "task", title: "Desk", view: entry.view }] },
    { workspacePlugins: [{ ...entry, view: { url: "http://example.test/" } }] },
  ]) {
    await screen.rerender(<ProviderNotice {...props} feed={{ ...feed, ...change }} />);
    await expect.element(button).not.toBeInTheDocument();
  }
  expect(open).not.toHaveBeenCalled();
});
it("disables unavailable providers and surfaces a browser launch failure", async () => {
  const props = { company: "Example", capability: "tasks" as const, open: vi.fn() };
  await using screen = await render(<ProviderNotice {...props} feed={feed} error />);
  await expect.element(page.getByRole("alert")).toBeVisible();
  for (const change of [
    { live: false },
    { joined: false },
    { unreachable: true },
    { pluginsStale: true },
  ]) {
    await screen.rerender(
      <ProviderNotice {...props} error={false} feed={{ ...feed, ...change }} />,
    );
    await expect.element(button).toBeDisabled();
  }
});
