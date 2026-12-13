import { describe, expect, it } from "vite-plus/test";
import { pluginAddressError } from "./pluginAddress";

describe("workspace plugin links", () => {
  it.each([
    "https://example.test/notes/mcp",
    " http://127.0.0.1:8787/mcp ",
    "http://localhost:9090",
  ])("allows %s", (link) => {
    expect(pluginAddressError(link, "plugin")).toBeNull();
  });
  it("only allows an empty address for automatic manifest discovery", () => {
    expect(pluginAddressError("  ", "plugin")).toContain("Paste");
    expect(pluginAddressError("  ", "manifest")).toBeNull();
    expect(pluginAddressError("bad", "manifest")).toContain("manifest");
  });
  it.each([
    "bad",
    "http://example.test/mcp",
    "file:///plugin.json",
    "https://example.test/mcp?key=demo",
    "https://example.test/mcp#section",
  ])("flags %s before submitting", (link) => {
    expect(pluginAddressError(link, "plugin")).toBeTruthy();
    expect(pluginAddressError(link, "manifest")).toBeTruthy();
  });
});
