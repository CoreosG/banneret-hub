// oxlint-disable effecttsgo/node-builtin-import -- reads the committed listing.
import * as NodeFSP from "node:fs/promises";

import { describe, expect, it } from "vite-plus/test";

import { communityListingSchema, renderCommunityListing } from "./communityListing.ts";

const docs = "../../../docs/banneret/plugins/";
const entry = {
  name: "Example tasks",
  description: "Tasks from an example tracker",
  repository: "https://example.org/tasks",
  publisher: "Example",
  version: "1.0.0",
};
const accepts = (plugin: object) => communityListingSchema.safeParse({ plugins: [plugin] }).success;

describe("community plugin listing", () => {
  it("keeps the committed page rendered from the committed list", async () => {
    const listing = communityListingSchema.parse(
      JSON.parse(await NodeFSP.readFile(new URL(`${docs}community.json`, import.meta.url), "utf8")),
    );
    await expect(renderCommunityListing(listing)).toMatchFileSnapshot(`${docs}community.md`);
  });

  it("takes a repository, an installer, or both", () => {
    const { repository, ...without } = entry;
    expect(accepts(entry)).toBe(true);
    expect(accepts({ ...without, installer: repository })).toBe(true);
    expect(accepts({ ...entry, installer: "https://example.org/install" })).toBe(true);
    expect(accepts(without)).toBe(false);
  });

  it.each([
    ["a missing field", { ...entry, publisher: undefined }],
    ["an extra field", { ...entry, rating: 5 }],
    ["a repository without HTTPS", { ...entry, repository: "http://example.org/tasks" }],
    ["an installer without HTTPS", { ...entry, installer: "javascript:alert(1)" }],
    ["a second line", { ...entry, description: "One\nTwo" }],
    ["a long name", { ...entry, name: "n".repeat(81) }],
  ])("refuses %s", (_, plugin) => {
    expect(accepts(plugin)).toBe(false);
  });

  it("renders each entry's fields and links, with its words kept as words", () => {
    const page = renderCommunityListing({
      plugins: [
        {
          ...entry,
          name: "Zeta [click](x) <img>",
          installer: "https://example.org/a_(b)",
        },
        { ...entry, name: "Alpha" },
      ],
    });
    expect(page).toContain("### Zeta \\[click\\](x) \\<img\\>");
    expect(page).toContain("- Publisher: Example");
    expect(page).toContain("- Version checked: 1.0.0");
    expect(page).toContain("- [Repository](https://example.org/tasks)");
    expect(page).toContain("- [Install instructions](https://example.org/a_%28b%29)");
    expect(page.indexOf("### Alpha")).toBeLessThan(page.indexOf("### Zeta"));
  });
});
