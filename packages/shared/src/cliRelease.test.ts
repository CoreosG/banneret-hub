import { describe, expect, it } from "vite-plus/test";

import {
  cliArchiveTarCommand,
  cliReleaseAssetUrl,
  cliReleaseBaseUrlParts,
  newestCliReleaseVersion,
  parseChecksums,
  releaseAssetUrl,
} from "./cliRelease.ts";

describe("cliRelease", () => {
  it("parses sha256sum output including binary-mode markers", () => {
    const checksums = parseChecksums(
      [
        `${"a".repeat(64)}  t3-1.2.3-linux-x64.tar.gz`,
        `${"B".repeat(64)} *t3-1.2.3-win32-x64.zip`,
        "not a checksum line",
        "",
      ].join("\n"),
    );
    expect(checksums.get("t3-1.2.3-linux-x64.tar.gz")).toBe("a".repeat(64));
    expect(checksums.get("t3-1.2.3-win32-x64.zip")).toBe("b".repeat(64));
    expect(checksums.size).toBe(2);
  });

  it("extracts with the System32 bsdtar on Windows and plain tar elsewhere", () => {
    expect(cliArchiveTarCommand("linux", {})).toBe("tar");
    expect(cliArchiveTarCommand("win32", { SystemRoot: "D:\\Win" })).toBe(
      "D:\\Win\\System32\\tar.exe",
    );
    expect(cliArchiveTarCommand("win32", {})).toBe("C:\\Windows\\System32\\tar.exe");
  });

  it.each([
    ["without a query", "https://mirror.example/hub", ""],
    ["with a trailing slash", "https://mirror.example/hub/", ""],
    ["with a query", "https://mirror.example/hub", "?sig=a%2Fb&se=2030"],
    ["with a slash before and inside the query", "https://mirror.example/hub/", "?sig=a/b/"],
  ])("puts a release file's path before the query of a base %s", (_, base, query) => {
    const root = "https://mirror.example/hub";
    expect(releaseAssetUrl(base + query, "latest.yml")).toBe(`${root}/latest.yml${query}`);
    expect(cliReleaseAssetUrl("1.2.3", "SHA256SUMS", base + query)).toBe(
      `${root}/v1.2.3/SHA256SUMS${query}`,
    );
    expect(cliReleaseBaseUrlParts(base + query)).toEqual({ path: root, query });
  });

  it("splits the GitHub download base when no mirror is set", () => {
    for (const unset of [undefined, "", "  "]) {
      expect(cliReleaseBaseUrlParts(unset)).toEqual({
        path: "https://github.com/pingdotgg/t3code/releases/download",
        query: "",
      });
    }
  });

  it("picks the newest non-draft release on the requested channel", () => {
    const releases = [
      { tag_name: "v1.2.4-preview.20260912.9", draft: true },
      { tag_name: "v1.2.4-preview.20260912.8" },
      { tag_name: "v1.2.4-nightly.20260912.7" },
      { tag_name: "desktop-preview" },
      { tag_name: "v1.2.3" },
      { tag_name: "v1.2.3-nightly.20260911.2" },
    ];
    expect(newestCliReleaseVersion(releases, "preview")).toBe("1.2.4-preview.20260912.8");
    expect(newestCliReleaseVersion(releases, "preview", { includeDrafts: true })).toBe(
      "1.2.4-preview.20260912.9",
    );
    expect(newestCliReleaseVersion(releases, "nightly")).toBe("1.2.4-nightly.20260912.7");
    expect(newestCliReleaseVersion(releases, "stable")).toBe("1.2.3");
    expect(newestCliReleaseVersion([{ tag_name: "v1.2.3" }], "preview")).toBeUndefined();
  });
});
